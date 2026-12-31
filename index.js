/**
 * dsh-im-cron plugin entry.
 *
 * `apply` rethrows configuration errors so the Loader fails this row loudly; a
 * missing channel or an unreadable state file still degrades to log lines while
 * DSH keeps running.
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { ConfigError, DEFAULT_CONFIG, hostTimezone, parseConfig } from './config.js'
import { Store } from './core/store.js'
import { createJobRunner } from './core/job.js'
import { createScheduler } from './core/scheduler.js'
import { parseSchedule } from './core/schedule.js'
import { resolveScriptPath } from './core/scripts.js'
import { backendFor } from './channel/index.js'
import { createAgentTurn } from './core/agent-turn.js'
import { TargetSettings, allowGroupOf, botChatUidOf } from './target-settings.js'
import { installJobsRoutes } from './http-api.js'
import { readSessionEvent } from './core/session-events.js'

export const name = 'im-cron'
export const inject = []

/**
 * The Plugins page form for this row. `allowGroup` is the one runtime switch:
 * marking it volatile lets a save land in place, and the tools read the live
 * reference instead of the startup snapshot.
 */
export const Config = z.object({
  channel: z.string().default(DEFAULT_CONFIG.channel)
    .description('渠道 id（目前只有 dsh-im）'),
  stateDir: z.union([z.string(), z.const(null)]).default(null)
    .description('状态目录；留空 = $DSH_HOME/im-cron'),
  scriptDir: z.union([z.string(), z.const(null)]).default(null)
    .description('脚本目录；留空 = <stateDir>/workspace'),
  timezone: z.union([z.string(), z.const(null)]).default(null)
    .description('默认 IANA 时区；留空 = 宿主时区'),
  pollSeconds: z.number().default(DEFAULT_CONFIG.pollSeconds)
    .description('兜底扫描间隔（秒）'),
  defaultTimeoutSeconds: z.number().default(DEFAULT_CONFIG.defaultTimeoutSeconds)
    .description('脚本默认超时（秒）'),
  maxJobs: z.number().default(DEFAULT_CONFIG.maxJobs),
  maxJobsPerTarget: z.number().default(DEFAULT_CONFIG.maxJobsPerTarget),
  endedRetentionHours: z.number().default(DEFAULT_CONFIG.endedRetentionHours)
    .description('已结束的一次性任务保留小时数；0 = 不清理'),
  maxNotifyChars: z.number().default(DEFAULT_CONFIG.maxNotifyChars)
    .description('提醒文本上限'),
  allowChannels: z.array(z.string()).default([...DEFAULT_CONFIG.allowChannels])
    .description('允许创建任务的渠道'),
  allowGroup: z.boolean().default(DEFAULT_CONFIG.allowGroup).volatile()
    .description('群聊里是否允许使用定时任务；默认关闭'),
  hideNativeSchedule: z.boolean().default(DEFAULT_CONFIG.hideNativeSchedule).volatile()
    .description('聊天会话里隐藏并拒绝 DSH 原生 schedule_* 工具；默认开启'),
  activeHours: z.union([
    z.object({
      start: z.string(),
      end: z.string(),
      timezone: z.union([z.string(), z.const(null)]).default(null),
    }),
    z.const(null),
  ]).default(null).description('执行时间窗 {start,end,timezone?}；null = 全天'),
  agent: z.object({
    enabled: z.boolean().default(DEFAULT_CONFIG.agent.enabled),
    timeoutSeconds: z.number().default(DEFAULT_CONFIG.agent.timeoutSeconds),
    stuckGraceSeconds: z.union([z.number(), z.const(null)]).default(DEFAULT_CONFIG.agent.stuckGraceSeconds),
    maxConcurrent: z.number().default(DEFAULT_CONFIG.agent.maxConcurrent),
    permissionPreset: z.union([z.string(), z.const(null)]).default(DEFAULT_CONFIG.agent.permissionPreset),
    taskSessionMaxAgeDays: z.number().default(DEFAULT_CONFIG.agent.taskSessionMaxAgeDays),
  }).default({ ...DEFAULT_CONFIG.agent }).description('agent 任务会话设置'),
  jobs: z.array(z.any()).default([]).description('运维声明式任务（按 id upsert）'),
})

/** Native scheduling is unreliable inside a chat; imcron_* owns those tools there. */
export const NATIVE_SCHEDULE_TOOLS = Object.freeze([
  'schedule_create',
  'schedule_edit',
  'schedule_list',
  'schedule_view',
])

function resolveLogger(ctx) {
  try {
    if (typeof ctx?.logger === 'function') return ctx.logger('im-cron')
    if (ctx?.logger !== undefined && ctx.logger !== null) return ctx.logger
  } catch {
    // fall through to console
  }
  return console
}

function declarationId(decl) {
  const digest = createHash('sha256')
    .update(`${decl.name ?? ''}|${JSON.stringify(decl.payload ?? {})}`)
    .digest('hex')
  return `decl-${digest.slice(0, 10)}`
}

/**
 * Resolve the dsh-im service on demand.
 *
 * `dshIm` may be provided by dsh-im's own async `apply`, which can finish after
 * this plugin starts. Probing once at startup therefore races the provider, so
 * every use retries until the service answers.
 */
export function createLazyChannel(ctx, config, logger) {
  const backend = backendFor(config.channel)
  let built = null
  /** Service instance `built` wraps; a replaced provide must rebuild the adapter. */
  let builtService = null
  let lastReason = backend === null ? `unknown-backend:${String(config.channel)}` : 'service-missing'
  /** Callbacks waiting for the first successful probe (dsh-im loads asynchronously). */
  let readyCallbacks = []
  const markReady = () => {
    const callbacks = readyCallbacks
    readyCallbacks = []
    for (const callback of callbacks) {
      try {
        callback()
      } catch {
        // A listener must never break the channel probe.
      }
    }
  }
  /**
   * The adapter around the *current* service instance.
   *
   * dsh-im can be reloaded in place (a plugin update through the GUI) without
   * restarting DSH: the `dshIm` service is provided again and the previous
   * instance is disposed, so an adapter built around the old object keeps a
   * dead state store and channel registry. Probe on every use and rebuild
   * whenever the service identity changes; the probe itself is a cheap
   * `ctx.get` + contract check.
   */
  const current = () => {
    if (backend === null) return null
    const result = backend.probe(ctx, config)
    if (!result.available) {
      lastReason = result.reason
      // A disposed service must not keep answering through the stale adapter.
      built = null
      return null
    }
    lastReason = null
    if (built === null || builtService !== result.service) {
      built = backend.create(result.service, { logger })
      builtService = result.service
      markReady()
    }
    return built
  }
  return {
    get available() { return current() !== null },
    /** Run once when the backend answers; immediately when it already has. */
    onAvailable(callback) {
      if (typeof callback !== 'function') return
      if (built !== null || current() !== null) {
        callback()
        return
      }
      readyCallbacks.push(callback)
    },
    get reason() { return lastReason },
    send(job, text, options) {
      const channel = current()
      // The backend is not up yet: that is a "try again later", not a bad job.
      return channel === null
        ? Promise.resolve({ status: 'pending', code: 'transient', detail: 'channel-unavailable' })
        : channel.send(job, text, options)
    },
    resolveTarget(sessionId, options) {
      const channel = current()
      if (channel === null) {
        const error = new Error('dsh-im 渠道尚未就绪')
        error.code = 'channel-unavailable'
        return Promise.reject(error)
      }
      return channel.resolveTarget(sessionId, options)
    },
    describeTarget(sessionId) {
      const channel = current()
      return channel === null ? Promise.resolve(null) : channel.describeTarget(sessionId)
    },
    describeConversation(sessionId) {
      const channel = current()
      return channel === null ? Promise.resolve(null) : channel.describeConversation(sessionId)
    },
    describeConversationSync(sessionId) {
      const channel = current()
      return channel === null ? null : channel.describeConversationSync(sessionId)
    },
    /** Saved targets of one bot; used to learn a legacy task's chat type. */
    listTargets(botId) {
      const channel = current()
      if (channel === null) {
        const error = new Error('dsh-im 渠道尚未就绪')
        error.code = 'channel-unavailable'
        return Promise.reject(error)
      }
      return channel.listTargets(botId)
    },
  }
}

/**
 * Block native schedule calls that come from an IM-bound session.
 *
 * Hiding the tools is the first line of defence (`installImSchedulePolicy`), but
 * tool visibility can lag an agent's creation. This `tools/execute` guard is the
 * deterministic backstop: the model gets a normal tool error naming the imcron
 * alternative, and the call never runs.
 * @returns {() => void} disposer
 */
export function installImScheduleGuard(ctx, channel, logger, hidden = () => true) {
  if (channel === null || channel === undefined || typeof channel.describeConversationSync !== 'function') {
    return () => {}
  }
  if (typeof ctx?.on !== 'function') return () => {}
  const denied = new Set(NATIVE_SCHEDULE_TOOLS)
  const message = '在 IM 聊天里 schedule_* 不可用：它的回答默认不会推送到聊天。'
    + '请改用 imcron_remind（固定提醒）、imcron_run（跑脚本）或 imcron_ask（模型汇总）。'
  const listener = async (exec, next) => {
    if (!denied.has(exec?.name)) return next()
    // The operator may keep the native tools; then the guard stays out of the way
    // instead of blocking calls the tool list still advertises.
    if (hidden() !== true) return next()
    const sessionId = exec?.agent?.session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return next()
    // Sync lookup is the fast path; the async reverse lookup is authoritative
    // (the sync memo in dsh-im can be cold for a resumed session).
    let described = null
    try {
      described = channel.describeConversationSync(sessionId)
    } catch {
      described = null
    }
    if (described === null) {
      try {
        described = await channel.describeConversation(sessionId)
      } catch {
        described = null
      }
    }
    if (described === null) return next()
    logger?.info?.(`[im-cron] 拦截 IM 会话 ${sessionId} 里的 ${exec.name} 调用`)
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
      error: { message, info: { name: 'ImCronRoutingError', code: 'IMCRON_SCHEDULE_DISABLED' } },
    }
  }
  try {
    return ctx.on('tools/execute', listener, { global: true })
  } catch (error) {
    logger?.warn?.(`[im-cron] 无法注册 tools/execute 守卫：${String(error?.message ?? error)}`)
    return () => {}
  }
}

/**
 * Deny the native schedule tools for agents whose session belongs to a chat.
 * dsh-im binds the conversation before the session exists, so the synchronous
 * lookup answers during `agent/created` and the first prompt already sees the
 * restricted set. Web/desktop sessions keep the native tools.
 * @returns {() => void} disposer (no-op when the policy cannot be installed)
 */
export function installImSchedulePolicy(ctx, channel, logger, hidden = () => true) {
  if (channel === null || channel === undefined || typeof channel.describeConversationSync !== 'function') {
    return () => {}
  }
  if (typeof ctx?.on !== 'function') return () => {}
  const deny = { deny: [...NATIVE_SCHEDULE_TOOLS] }
  const listener = async (payload) => {
    // A switched-off option must leave both layers alone; hiding only the guard
    // would show tools that still refuse to run.
    if (hidden() !== true) return
    const agent = payload?.agent
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    try {
      let described = channel.describeConversationSync(sessionId)
      if (described === null) described = await channel.describeConversation(sessionId)
      if (described === null) return
      agent.ctx?.tools?.restrict?.(deny)
      logger?.info?.(`[im-cron] IM 会话 ${sessionId} 已屏蔽原生 schedule_*`)
    } catch (error) {
      logger?.warn?.(`[im-cron] 屏蔽原生 schedule_* 失败（${sessionId}）：${String(error?.message ?? error)}`)
    }
  }
  try {
    return ctx.on('agent/created', listener, { global: true })
  } catch (error) {
    logger?.warn?.(`[im-cron] 无法监听 agent/created：${String(error?.message ?? error)}`)
    return () => {}
  }
}

/**
 * Give each chat session write access to its own script directory.
 *
 * The entry's `scriptDir` is the whole decision: a target with its own directory
 * gets a session-scoped writable root (so the chat can create scripts without an
 * approval prompt); a target using the shared directory gets nothing, so that
 * directory stays operator-only.
 *
 * The host keeps the grant in memory only — it is lost on restart and on resume —
 * so this runs on every `agent/created` and is idempotent per session.
 * @returns {{ensure: (agent: object) => Promise<boolean>, dispose: () => void}}
 */
export function installScriptDirGrants(ctx, channel, targetSettings, logger) {
  /** @type {Map<string, {dir: string, dispose: () => void}>} */
  const grants = new Map()

  const sandboxPolicy = () => {
    try {
      const service = typeof ctx?.get === 'function' ? ctx.get('sandboxPolicy') : undefined
      return service !== null && service !== undefined && typeof service.registerWritableRoot === 'function'
        ? service
        : null
    } catch {
      return null
    }
  }

  const release = (sessionId) => {
    const current = grants.get(sessionId)
    if (current === undefined) return
    grants.delete(sessionId)
    try {
      current.dispose()
    } catch {
      // the host is already gone
    }
  }

  async function ensure(agentOrSession) {
    const session = agentOrSession?.session ?? agentOrSession
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return false
    // Cheap exit for the common deployment: no per-chat entries at all.
    if (targetSettings.list().length === 0) return false
    const policy = sandboxPolicy()
    if (policy === null) return false

    let described = null
    try {
      described = channel.describeConversationSync(sessionId)
    } catch {
      described = null
    }
    // The sync lookup is cold for a resumed session; the async one is authoritative.
    if (described === null || described === undefined) {
      try {
        described = await channel.describeConversation(sessionId)
      } catch {
        described = null
      }
    }
    if (described === null || described === undefined) return false

    let target = null
    try {
      // Not `targetIdFor(described)`: a chat may already have a manually named
      // target, and that id is the one the settings entry is keyed by.
      target = await channel.describeTarget(sessionId)
    } catch {
      target = null
    }
    if (target === null) return false
    const key = botChatUidOf(target)
    if (key === null) return false
    const dir = targetSettings.get(key)?.scriptDir
    if (typeof dir !== 'string' || dir === '') {
      // Clearing the setting (or deleting the entry) must also drop a grant this
      // session already holds, or the write permission survives until a restart.
      release(sessionId)
      return false
    }

    const current = grants.get(sessionId)
    if (current !== undefined && current.dir === dir) return true
    release(sessionId)
    try {
      const dispose = policy.registerWritableRoot(session, dir)
      grants.set(sessionId, { dir, dispose })
      logger?.info?.(`[im-cron] 已授权聊天会话写脚本目录 ${dir}（${sessionId}）`)
      return true
    } catch (error) {
      logger?.warn?.(`[im-cron] 给聊天会话授权写 ${dir} 失败：${String(error?.message ?? error)}`)
      return false
    }
  }

  // `agent/created` covers new/resumed sessions; `turn/start` covers a session
  // that is already live when the page enables a directory. Both handlers return
  // the promise so tests can await them (the emitter ignores the result).
  const onAgentCreated = (payload) => ensure(payload?.agent)
  const onTurnStart = (session, event) => (
    readSessionEvent(event)?.kind === 'turn-start' ? ensure(session) : undefined
  )

  const disposes = []
  for (const [name, handler] of [['agent/created', onAgentCreated], ['session/event', onTurnStart]]) {
    try {
      disposes.push(ctx.on(name, handler, { global: true }))
    } catch (error) {
      logger?.warn?.(`[im-cron] 无法监听 ${name}（脚本目录授权）：${String(error?.message ?? error)}`)
    }
  }

  return {
    ensure,
    dispose() {
      for (const dispose of disposes) {
        try {
          dispose()
        } catch {
          // already disposed
        }
      }
      for (const sessionId of [...grants.keys()]) release(sessionId)
    },
  }
}

/**
 * Parse and upsert operator-declared jobs from configuration. A malformed row
 * disables only that row.
 */
export async function applyDeclaredJobs(scheduler, config, logger, now = new Date(), { prune = true } = {}) {
  const timezone = config.timezone ?? hostTimezone(now)
  const applied = new Set()
  let invalid = false
  for (const decl of config.jobs ?? []) {
    let schedule
    try {
      schedule = parseSchedule(decl.schedule ?? {}, { timezone, now })
    } catch (error) {
      invalid = true
      logger?.warn?.(`[im-cron] 声明任务 "${decl.name ?? '?'}" 排期非法，已跳过：${error?.message ?? error}`)
      continue
    }
    const id = decl.id ?? declarationId(decl)
    applied.add(id)
    const existing = scheduler.getJob(id)
    let payload = decl.payload ?? {}
    if (payload.kind === 'command') {
      // The config is operator-authored, but it must still obey the same rule as
      // `imcron_run`: an existing executable inside the script directory. A bare
      // name used to spawn through PATH and fail with ENOENT, and an absolute
      // path outside the directory used to run unchecked.
      try {
        const script = await resolveScriptPath(config.scriptDir, payload.script)
        payload = { ...payload, script, scriptRoot: config.scriptDir }
      } catch (error) {
        invalid = true
        logger?.warn?.(`[im-cron] 声明任务 "${decl.name ?? '?'}" 的脚本不可用，已跳过：${error?.message ?? error}`)
        continue
      }
    }
    const job = {
      id,
      name: decl.name ?? id,
      schedule,
      payload,
      deliver: decl.deliver ?? 'always',
      enabled: decl.enabled !== false,
      createdAt: existing?.createdAt ?? now.toISOString(),
      declared: true,
      ...(decl.target === undefined ? {} : { target: { channel: 'qq', ...decl.target } }),
      ...(existing?.lastFiredFor === undefined ? {} : { lastFiredFor: existing.lastFiredFor }),
      // A declared one-shot job that already ran must stay finished after a restart.
      ...(existing?.endedAt === undefined ? {} : { endedAt: existing.endedAt }),
      ...(existing?.task === undefined ? {} : { task: existing.task }),
      ...(existing?.lastRun === undefined ? {} : { lastRun: existing.lastRun }),
    }
    await scheduler.upsertJob(job)
  }
  // The config is the source of truth for declared jobs: dropping an entry (or
  // changing a name/payload, which changes the generated id) must not leave the
  // old task running forever. Only jobs marked `declared` are touched, so tasks
  // created from a chat survive. A single invalid entry skips the sweep: a typo
  // must not delete a working task.
  if (!prune) {
    logger?.warn?.('[im-cron] 声明任务配置不完整，本轮不清理已移除的声明任务')
  } else if (invalid) {
    logger?.warn?.('[im-cron] 声明任务里有非法条目，本轮不清理已移除的声明任务')
  } else {
    for (const job of scheduler.listJobs()) {
      if (job.declared === true && !applied.has(job.id)) {
        await scheduler.removeJob(job.id)
        logger?.info?.(`[im-cron] 声明任务 ${job.id} 已从配置移除，已删除`)
      }
    }
  }
  return applied.size
}

/**
 * Build and start the plugin runtime.
 * @param {object} ctx - Cordis plugin context.
 * @param {object} [rawConfig]
 */
export function startPlugin(ctx, rawConfig = {}, deps = {}) {
  const logger = deps.logger ?? resolveLogger(ctx)
  const clock = deps.now ?? (() => new Date())
  const { config, warnings, degraded, jobsTrusted } = parseConfig(rawConfig)
  for (const warning of warnings) logger.warn?.(`[im-cron] ${warning}`)
  // Fail loudly, as DSH's plugin guide asks: a typo must not silently turn into
  // default values. Per-field fallback remains available to the CLI, which uses
  // parseConfig directly.
  if (degraded) throw new ConfigError(warnings)

  // An `agent` task creates its session in `<stateDir>/agent` unless a setting
  // says otherwise, and a session cannot be created in a directory that does not
  // exist. Make it once per start so the first scheduled run never depends on
  // the operator having created it by hand.
  if (config.agent?.enabled !== false) {
    const taskDir = join(config.stateDir, 'agent')
    try {
      mkdirSync(taskDir, { recursive: true })
    } catch (error) {
      logger.warn?.(`[im-cron] 无法创建任务会话目录 ${taskDir}：${String(error?.message ?? error)}`)
    }
  }

  // Create the shared script directory only when it is the built-in default. A
  // configured path is operator territory: inventing it would hide a mount that
  // failed to attach behind an empty directory.
  const defaultScriptDir = join(config.stateDir, 'workspace')
  if (config.scriptDir === defaultScriptDir) {
    try {
      mkdirSync(defaultScriptDir, { recursive: true })
    } catch (error) {
      logger.warn?.(`[im-cron] 无法创建脚本目录 ${defaultScriptDir}：${String(error?.message ?? error)}`)
    }
  }

  // The Loader's resolved config object: a volatile save updates these
  // references in place, so the group switch needs no restart.
  const liveConfig = rawConfig !== null && typeof rawConfig === 'object' ? rawConfig : {}
  const globalGroupAllowed = () => {
    const value = liveConfig.allowGroup
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
      try {
        return value.get() === true
      } catch {
        return config.allowGroup
      }
    }
    return value === undefined ? config.allowGroup : value === true
  }

  /**
   * Whether the native `schedule_*` tools stay hidden from chat sessions.
   *
   * Default on: those tools answer into the session and only reach the chat when
   * `deliverModelAnswers` is enabled, so a chat user who reaches for them gets a
   * task that never speaks. The switch exists for the operator who knows that and
   * wants them anyway. Read live so a saved toggle applies without a restart.
   */
  const nativeScheduleHidden = () => {
    const value = liveConfig.hideNativeSchedule
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
      try {
        return value.get() !== false
      } catch {
        return config.hideNativeSchedule !== false
      }
    }
    return value === undefined ? config.hideNativeSchedule !== false : value !== false
  }

  const store = new Store(config.stateDir, { logger, now: clock })
  // Per-target overrides live next to the job state but in their own file: the
  // scheduler rewrites `state.json` on every claim, and a half-written settings
  // file must never be able to take the scheduling watermarks down with it.
  const targetSettings = new TargetSettings(config.stateDir, { logger, now: clock })
  /**
   * The group switch in force for one target: its own value, else the global
   * row. A target with no entry keeps following the live global switch.
   */
  const liveGroupAllowed = (target = undefined) => {
    const key = target === undefined || target === null ? null : botChatUidOf(target)
    const entry = key === null ? undefined : targetSettings.get(key)
    return allowGroupOf(entry, globalGroupAllowed())
  }
  const backend = backendFor(config.channel)
  const initial = backend === null
    ? { available: false, reason: `unknown-backend:${String(config.channel)}` }
    : backend.probe(ctx, config)
  const im = createLazyChannel(ctx, config, logger)
  if (!initial.available) {
    logger.warn?.(`[im-cron] delivery=pending（${initial.reason}）—— 每次使用时会重试探测`)
  }

  const agentTurn = createAgentTurn({ ctx, config, logger, now: clock, pollMs: (config.pollSeconds ?? 30) * 1000, targetSettings })
  if (!agentTurn.available) logger.warn?.(`[im-cron] agent=unavailable（${agentTurn.reason}）`)

  const disposeSchedulePolicy = installImSchedulePolicy(ctx, im, logger, nativeScheduleHidden)
  const disposeScheduleGuard = installImScheduleGuard(ctx, im, logger, nativeScheduleHidden)
  const scriptGrants = installScriptDirGrants(ctx, im, targetSettings, logger)

  const runner = createJobRunner({
    store,
    config,
    logger,
    now: clock,
    send: im.send,
    // Passed unconditionally: the runtime re-probes its services on every run, so
    // a provider that loads late is still picked up.
    agent: agentTurn,
  })

  /**
   * The kind of chat a job targets.
   *
   * New jobs freeze `target.chatType` when they are created. Older ones are
   * filled at startup (`backfillTargetKinds`) and, when that was not possible,
   * looked up once here and written back. `null` means "could not tell".
   */
  const targetKindCache = new Map() // botId → { at, byId: Map<targetId, 'dm'|'group'> }
  async function targetKindOf(job, { writeBack = true } = {}) {
    const frozen = job?.target?.chatType
    if (frozen === 'group' || frozen === 'dm') return frozen
    const botId = job?.target?.botId
    const targetId = job?.target?.targetId
    if (typeof botId !== 'string' || typeof targetId !== 'string') return null
    const cached = targetKindCache.get(botId)
    let byId = cached !== undefined && Date.now() - cached.at < 60_000 ? cached.byId : null
    if (byId === null) {
      byId = new Map()
      try {
        for (const target of await im.listTargets(botId)) {
          byId.set(target?.targetId, target?.kind === 'group' ? 'group' : 'dm')
        }
        targetKindCache.set(botId, { at: Date.now(), byId })
      } catch {
        return null
      }
    }
    const kind = byId.get(targetId) ?? null
    if (kind !== null && writeBack) {
      try {
        await scheduler.patchJobs(new Map([[job.id, { target: { ...job.target, chatType: kind } }]]))
      } catch {
        // A failed write-back only costs one more lookup next time.
      }
    }
    return kind
  }

  /**
   * Fill `target.chatType` for every job that lacks one, once per start.
   *
   * Best effort by design: dsh-im is provided asynchronously, so the channel may
   * not be up yet, and a `needs-rebind` target may no longer exist. Whatever is
   * left is covered by `jobAllowed` at fire time.
   */
  async function backfillTargetKinds() {
    // The `onAvailable` hook can fire before the ready chain loads the state (the
    // channel may answer during startup), so never trust the job list to be there.
    await scheduler.ensureLoaded()
    if (im.available !== true) return { filled: 0, unknown: 0 }
    const pending = scheduler.listJobs().filter((job) => job?.target !== undefined && job.target.chatType === undefined)
    if (pending.length === 0) return { filled: 0, unknown: 0 }
    const patches = new Map()
    for (const job of pending) {
      const kind = await targetKindOf(job, { writeBack: false })
      if (kind !== null) patches.set(job.id, { target: { ...job.target, chatType: kind } })
    }
    if (patches.size > 0) {
      try {
        await scheduler.patchJobs(patches)
      } catch (error) {
        logger?.warn?.(`[im-cron] 回填 chatType 失败：${String(error?.message ?? error)}`)
      }
    }
    const unknown = pending.length - patches.size
    if (patches.size > 0 || unknown > 0) {
      logger?.info?.(`[im-cron] 回填 ${patches.size} 个任务的 chatType${unknown > 0 ? `；${unknown} 个暂时无法确定（运行时按需重试）` : ''}`)
    }
    return { filled: patches.size, unknown }
  }

  /**
   * Whether a job may run right now; only the group switch is enforced.
   *
   * A private chat has no switch, and an unknown kind is allowed rather than
   * silently stopped: a channel lookup failure must not become a missed reminder.
   */
  async function jobAllowed(job) {
    const kind = await targetKindOf(job)
    if (kind !== 'group') return { allowed: true }
    if (liveGroupAllowed(job.target) === true) return { allowed: true }
    return { allowed: false, reason: 'group-disabled' }
  }
  const scheduler = createScheduler({ store, config, runner, logger, now: clock, jobAllowed })


  let disposeJobsApi = null
  /** Set by `stop()`; a disposed instance must not apply config or arm timers. */
  let stopped = false
  /** Startup channel probes; the first one to succeed fires the backfill hook. */
  const channelProbeTimers = []
  const stop = () => {
    stopped = true
    try {
      scheduler.stop()
    } catch (error) {
      logger.warn?.(`[im-cron] 停止调度器失败：${String(error)}`)
    }
    try {
      agentTurn.detach()
    } catch (error) {
      logger.warn?.(`[im-cron] 卸载回合运行时失败：${String(error)}`)
    }
    for (const dispose of [disposeSchedulePolicy, disposeScheduleGuard]) {
      try {
        dispose()
      } catch (error) {
        logger.warn?.(`[im-cron] 卸载工具策略失败：${String(error)}`)
      }
    }
    try {
      scriptGrants.dispose()
    } catch (error) {
      logger.warn?.(`[im-cron] 撤销脚本目录授权失败：${String(error)}`)
    }
    if (disposeJobsApi !== null) {
      try {
        disposeJobsApi()
      } catch (error) {
        logger.warn?.(`[im-cron] 卸载任务页面接口失败：${String(error)}`)
      }
    }
    for (const timer of channelProbeTimers) clearTimeout(timer)
  }

  // dsh-im is provided asynchronously, so the ready chain often runs before it
  // answers. Fill the chat types as soon as the channel is up; until then the
  // fire-time lookup in `jobAllowed` keeps working.
  im.onAvailable?.(() => {
    if (stopped) return
    void backfillTargetKinds().catch((error) => {
      logger.warn?.(`[im-cron] 回填 chatType 失败：${String(error?.message ?? error)}`)
    })
  })
  // Nothing probes the channel just because the process started, and dsh-im may
  // answer a few seconds after us. Poke it a few times so the hook above can run;
  // any failure only postpones the backfill, because the fire-time lookup still
  // fills a task's chat type on demand.
  for (const delay of [1_000, 3_000, 10_000]) {
    const timer = setTimeout(() => {
      if (stopped) return
      void im.available
    }, delay)
    timer.unref?.()
    channelProbeTimers.push(timer)
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => stop)
  }

  // `targets.json` must be in memory before the first deadline can fire: a job
  // that ran on the global row would freeze that row into `task.config` and
  // rebuild its session on the next run. Loading both, then arming, keeps the
  // first run honest.
  const ready = Promise.all([scheduler.ensureLoaded(), targetSettings.load()])
    .then(() => (stopped ? 0 : applyDeclaredJobs(scheduler, config, logger, clock(), { prune: jobsTrusted })))
    .then(async (count) => {
      // After the declared jobs: their targets come from config and would
      // otherwise be recreated without the kind this backfill just learned.
      if (!stopped) await backfillTargetKinds()
      return count
    })
    .then((count) => {
      if (!stopped) {
        logger.info?.(`[im-cron] delivery=${im.available ? 'dshIm' : 'pending'} agent=${agentTurn.available ? 'on' : 'off'} jobs=${count} stateDir=${config.stateDir}`)
      }
      return count
    })
    .catch((error) => {
      logger.error?.(`[im-cron] 初始化失败：${String(error?.message ?? error)}`)
      return 0
    })
    .finally(() => {
      if (!stopped) scheduler.start()
    })

  const service = {
    version: 1,
    scheduler,
    store,
    targetSettings,
    config,
    channel: im,
    agent: agentTurn,
    isGroupAllowed: liveGroupAllowed,
    ensureScriptGrant: scriptGrants.ensure,
    get available() { return im.available },
    get reason() { return im.reason },
  }
  if (typeof ctx?.provide === 'function') ctx.provide('imCron', Object.freeze(service))

  // The owner's Plugins-page jobs dialog talks to the Host through two Web
  // routes; profiles without a Web server simply skip them.
  try {
    disposeJobsApi = installJobsRoutes({ ctx, service, logger })
  } catch (error) {
    logger.warn?.(`[im-cron] 注册任务页面接口失败：${String(error?.message ?? error)}`)
  }

  return {
    scheduler,
    store,
    targetSettings,
    config,
    channel: im,
    agent: agentTurn,
    stop,
    ready,
    get available() { return im.available },
    get reason() { return im.reason },
  }
}

export function apply(ctx, rawConfig = {}) {
  try {
    startPlugin(ctx, rawConfig)
  } catch (error) {
    // A configuration error is rethrown so the Loader marks this row failed with
    // the real reason; every other failure stays contained.
    if (error?.code === 'config-invalid') throw error
    const logger = resolveLogger(ctx)
    logger.error?.(`[im-cron] 插件加载失败（DSH 继续运行）：${String(error?.message ?? error)}`)
  }
}
