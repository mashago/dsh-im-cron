/**
 * Model-facing tools for dsh-im-cron (M3).
 *
 * Ten tools, three of them create work, one initialises per-chat settings:
 *   imcron_remind  fixed text at the scheduled time (no model, no shell)
 *   imcron_run     one configuration-declared command
 *   imcron_ask     one agent turn in the job's dedicated task session
 * and six manage existing jobs (list / update / remove / pause / resume / trigger).
 *
 * Target isolation: a model can never name a bot or a chat. The target comes from
 * `describeConversation(exec.agent.session.id)`, and management tools only see
 * jobs whose frozen target matches the calling chat.
 *
 * These are plain `ToolDefinition` objects rather than `defineTool()` results: the
 * plugin keeps no `@deepseek-ai/dsh*` runtime dependency, so each execute
 * validates its own arguments (the schema is still checked by the host).
 */
import { randomBytes } from 'node:crypto'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { hostTimezone } from './config.js'
import { describeSchedule, formatLocalInstant, nextDue, nextRuns, parseSchedule } from './core/schedule.js'
import { withoutExecutionState } from './core/scheduler.js'
import { ScriptError, isInsideDirectory, resolveScriptPath } from './core/scripts.js'
import { routeForConversation } from './channel/dsh-im.js'
import { getAgentSettings } from './agent-settings.js'
import { MARKER_NAME, SETTING_FIELDS, allowGroupScriptOf, botChatUidOf, labelFor, scriptDirFor, sourceInfoOf } from './target-settings.js'

export const name = 'im-cron-tools'
export const inject = ['tools', 'imCron']

class ToolError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ToolError'
    this.code = code
  }
}

/**
 * A `ToolError` whose message carries `code` in parentheses, plus the recovery
 * hint for a few codes the model used to explain away as "wrong path".
 */
function toolError(code, message) {
  return new ToolError(code, `${message}（${code}）`)
}

/** Codes whose recovery is worth spelling out; anything else keeps the hint out. */
const RECOVERY_HINTS = Object.freeze({
  'script-other-target': '这不是路径拼错：那个目录属于另一个聊天。改用本聊天目录里的脚本'
    + '（必要时先把脚本复制过来），或共享目录里 operator 放的脚本。',
  'command-not-allowed-in-group': '这是群聊的脚本权限没开，不是参数错误；先在群里调用 imcron_init，'
    + '再到插件页 → dsh-im-cron → 会话设置打开「允许在这个群里创建脚本任务」。',
})

/**
 * The text the model receives when a tool throws.
 *
 * The Host renders a thrown error as `Error: <message>` and drops every other
 * field, so the code and the recovery hint have to live in the message; a
 * message-only refusal left the model answering "no error code".
 */
const TOOL_ERROR = 'ToolError'

export function modelFacingToolError(error) {
  if (error?.name !== TOOL_ERROR || typeof error.message !== 'string') return undefined
  const hint = RECOVERY_HINTS[error.code]
  if (hint === undefined) return error.message
  // A caller that composed its message by hand (the ScriptError pass-through)
  // still needs the code the model can quote.
  const withCode = error.message.includes(`（${error.code}）`) ? error.message : `${error.message}（${error.code}）`
  return `${withCode}\n${hint}`
}

/** Wrap one tool definition so a thrown `ToolError` is what the model actually sees. */
function withModelFacingErrors(definition) {
  const execute = definition.execute
  return {
    ...definition,
    async execute(args, exec) {
      try {
        return await execute(args, exec)
      } catch (error) {
        const text = modelFacingToolError(error)
        if (text === undefined) throw error
        const wrapped = new Error(text)
        wrapped.name = error.name
        wrapped.code = error.code
        throw wrapped
      }
    },
  }
}

/**
 * The three schedule inputs are mutually exclusive: pick exactly one of `at`,
 * `cron` or `every`. Each description names its own shape so the model can tell
 * them apart at the point it fills the field.
 */
const AT_SCHEMA = {
  oneOf: [
    { type: 'string', description: 'Once at this instant (RFC3339 with an offset), e.g. 2026-11-21T09:00:00+08:00. '
      + 'Must be strictly in the future. This is the canonical ONE-OFF form: a bare weekday ("周六", "下周三", '
      + '"this Saturday"), "tomorrow", "tonight" or "in 2 hours" means ONE occurrence — resolve it to the nearest '
      + 'future date and use `at`. Use `cron` or `every` only when the user says it repeats.' },
    {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD (local date)' },
        time: { type: 'string', description: 'HH:mm, defaults to 00:00' },
        timezone: { type: 'string', description: 'IANA zone for this wall clock' },
      },
      required: ['date'],
      additionalProperties: false,
    },
  ],
}

const CRON_SCHEMA = {
  type: 'string',
  description: 'Recurring wall-clock pattern, five fields: minute hour day-of-month month day-of-week (0-7, 0/7 = Sunday). '
    + 'Write the local wall time directly — never convert it to UTC; the expression is read in `timezone`. '
    + 'Use it ONLY when the user states the recurrence explicitly: 每周 / 每个周X / 每天 / 每个工作日 / 每月N号 / '
    + '一天多次 ("every Saturday", "weekdays at 9", "the 1st of each month"). A bare weekday or a one-off date '
    + 'without a recurrence word is ONE occurrence — use `at`: "周六早上8点" → at (this Saturday); '
    + '"每周六早上8点" → "0 8 * * 6". '
    + 'Examples: "0 9 * * 1-5" (weekdays 09:00), "0 9,18 * * *" (09:00 and 18:00), "0 9 1 * *" (1st of each month), '
    + '"0 9 L * *" (last day of each month). '
    + 'No seconds, no macros, no "value/step". '
    + 'Do not use it for "every N days": "*/15" means the 1st, 16th and 31st, not every 15 days.',
}

const EVERY_SCHEMA = {
  type: 'object',
  description: 'Interval cadence: the distance between runs. '
    + 'Use it for "every N minutes/hours/days/weeks", including intervals cron cannot express (every 90 minutes, every 15 days). '
    + 'minute/hour count from when the job is created; day/week fire at `at` on the calendar grid.',
  properties: {
    unit: { type: 'string', enum: ['minute', 'hour', 'day', 'week'], description: 'Interval unit.' },
    count: { type: 'integer', description: 'Interval size: minute 1-1440, hour 1-168, day 1-365, week 1-52.' },
    at: {
      type: 'string',
      description: 'every-only wall time as HH:mm for unit day/week (defaults to 00:00); not an instant. '
        + 'The first run is the NEXT occurrence of this time (today if still ahead, otherwise tomorrow), '
        + 'then every `count` units from there — tell the user the first run. '
        + 'Not accepted for unit minute/hour, which start from the creation minute.',
    },
    timezone: { type: 'string', description: 'IANA zone for the day/week wall clock; required semantics for day/week.' },
  },
  required: ['unit', 'count'],
  additionalProperties: false,
}

const MAX_RUNS_SCHEMA = {
  type: 'integer',
  description: 'Stop after this many SCHEDULED runs (1-10000). Manual imcron_trigger does not count. '
    + 'Use it for "do this 3 times"; omit for an open-ended schedule.',
}

const TIMEZONE_SCHEMA = {
  type: 'string',
  description: 'IANA zone for this schedule, e.g. "Asia/Shanghai". Defaults to the host zone.',
}

const NAME_SCHEMA = {
  type: 'string',
  minLength: 1,
  maxLength: 80,
  description: 'Optional display name for this task. Omit to derive one from the payload.',
}

function textResult(text) {
  return [{ type: 'text', text }]
}

function outputSchema(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}

const CREATED_SCHEMA = {
  ok: { type: 'boolean' },
  id: { type: 'string' },
  name: { type: 'string' },
  schedule: { type: 'string' },
  nextRunAt: { type: 'string' },
  nextRunLocal: { type: 'string' },
  next3: { type: 'array', items: { type: 'string' } },
}

const JOB_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    payload: { type: 'string' },
    schedule: { type: 'string' },
    nextRunAt: { type: 'string' },
    nextRunLocal: { type: 'string' },
    deliver: { type: 'string' },
    enabled: { type: 'boolean' },
    ended: { type: 'boolean' },
    maxRuns: { type: 'integer' },
    runsDone: { type: 'integer' },
    state: { type: 'string' },
    lastRunAt: { type: 'string' },
    lastResult: { type: 'string' },
    lastDeliver: { type: 'string' },
  },
  required: ['id', 'name', 'payload', 'schedule', 'deliver', 'enabled'],
  additionalProperties: false,
}

/**
 * One job's status for the list rendering: a finished one-shot is not a paused
 * job, and calling it 暂停 invites the user to try resuming something that will
 * never run again.
 */
/** What a job does when it fires, in the words the list renders. */
const PAYLOAD_LABELS = Object.freeze({ notify: '提醒', command: '命令', agent: '模型' })

function payloadLabel(job) {
  const kind = typeof job.payload === 'string' && job.payload !== '' ? job.payload : 'unknown'
  return PAYLOAD_LABELS[kind] ?? kind
}

function jobStatus(job) {
  if (job.ended === true) return '已结束'
  return job.enabled === true ? '启用' : '暂停'
}

/** Human-readable form of a job's internal `state` for the list render. */
function jobStateLabel(state) {
  if (state === 'needs-rebind') return '投递目标失效（修复后用 imcron_resume）'
  if (state === 'invalid') return '载荷无效（修复后用 imcron_resume 重新启用）'
  return String(state)
}

function createToolRuntime(ctx) {
  const runtime = () => {
    const service = ctx.get('imCron')
    if (service === undefined || service === null) {
      throw toolError('cron-unavailable', '定时任务插件尚未就绪')
    }
    return service
  }

  /**
   * The script directory the model should name scripts from, for the schema it
   * reads before its first call.
   *
   * Never throws: the tool table is built while the service that owns the
   * configuration may not exist yet, and a description must not break loading.
   * @returns {string|null}
   */
  function scriptDirNow() {
    try {
      const dir = ctx.get('imCron')?.config?.scriptDir
      return typeof dir === 'string' && dir !== '' ? dir : null
    } catch {
      return null
    }
  }

  /**
   * Resolve the model's script reference, reporting refusals as tool errors so
   * the model can explain them and pick another file.
   * @param {string} scriptDir
   * @param {string} input
   * @returns {Promise<string>}
   */
  async function resolveScript(scriptDir, input) {
    try {
      return await resolveScriptPath(scriptDir, input)
    } catch (error) {
      if (error instanceof ScriptError) throw toolError(error.code, error.message)
      throw error
    }
  }

  /**
   * The channel facade, or a tool error when dsh-im has not provided one yet.
   *
   * `im.channel` is a lazy facade that always exists, so checking it proved
   * nothing; `im.available` is the live probe. Management tools need this too:
   * without a channel every job looks "not found", which is a worse answer than
   * saying the channel is down.
   */
  function channelOrThrow(im) {
    if (im.available !== true) {
      throw toolError('channel-unavailable', '当前没有可用的 IM 渠道，暂时无法创建或管理定时任务')
    }
    return im.channel
  }

  function sessionIdOf(exec) {
    const sessionId = exec?.agent?.session?.id
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw toolError('no-session', '无法确定当前会话，请在聊天里调用')
    }
    return sessionId
  }

  /**
   * The group switch that applies to this chat: its own override when the target
   * is known, else the live global one.
   *
   * A target only becomes discoverable once dsh-im knows this conversation, so a
   * failed lookup falls back to the global switch instead of failing the call.
   */
  async function allowGroupFor(im, sessionId) {
    const globalAllowed = typeof im.isGroupAllowed === 'function' ? im.isGroupAllowed() : im.config.allowGroup
    if (typeof im.isGroupAllowed !== 'function') return { allowed: globalAllowed, source: 'global', chatType: null }
    let target = null
    try {
      target = await im.channel.describeTarget(sessionId)
    } catch {
      target = null
    }
    if (target === null) return { allowed: globalAllowed, source: 'global', chatType: null }
    const entry = im.targetSettings?.get(botChatUidOf(target))
    return {
      allowed: im.isGroupAllowed(target),
      source: entry !== undefined && typeof entry.allowGroup === 'boolean' ? 'target' : 'global',
      chatType: target.chatType ?? null,
    }
  }

  /**
   * `group-disabled` comes from the shared routing table, which cannot know
   * whether this chat's own settings or the deployment row turned groups off.
   * Say which one, so the reader knows where to flip it.
   */
  function groupDisabledError(source) {
    return new ToolError('group-disabled', source === 'target'
      ? '这个聊天的会话设置关闭了群定时任务；请到插件页 → dsh-im-cron → 会话设置，打开「允许在这个聊天里使用定时任务」'
      : '部署的全局设置关闭了群定时任务（im-cron 行的 allowGroup）；也可以先在本聊天里初始化独立配置，再单独打开它的开关')
  }

  /** This chat's `targets.json` entry, when it has one. */
  async function targetEntryFor(im, sessionId) {
    if (im.targetSettings === undefined || im.targetSettings === null) return undefined
    try {
      const target = await im.channel.describeTarget(sessionId)
      const key = target === null ? null : botChatUidOf(target)
      return key === null ? undefined : im.targetSettings.get(key)
    } catch {
      return undefined
    }
  }

  /**
   * Allowed script roots for this chat, in resolution order: its own directory
   * (when it has one) then the shared one. A name present in both prefers the
   * chat's own file.
   * @returns {Promise<string[]>}
   */
  async function scriptRootsFor(im, sessionId) {
    const shared = im.config.scriptDir
    const own = scriptDirFor(await targetEntryFor(im, sessionId), shared)
    return own === shared ? [shared] : [own, shared]
  }

  /**
   * Per-chat script directories directly under the shared root that belong to
   * another chat. The shared root is the parent of every `<targetId>` directory,
   * so without this any chat could reach any other chat's scripts by naming the
   * directory. The marker file `ensureScriptDir` writes is the authority; a
   * directory with an unreadable marker is treated as someone else's rather
   * than as plain shared content.
   * @returns {Promise<string[]>} canonical directories to exclude
   */
  async function foreignScriptDirsFor(im, sessionId, shared) {
    let canonical
    try {
      canonical = await realpath(shared)
    } catch {
      return []
    }
    let target = null
    try {
      target = await im.channel.describeTarget(sessionId)
    } catch {
      target = null
    }
    const ownBotId = typeof target?.botId === 'string' ? target.botId : ''
    const ownTargetId = typeof target?.targetId === 'string' ? target.targetId : ''
    let entries
    try {
      entries = await readdir(canonical, { withFileTypes: true })
    } catch {
      return []
    }
    const out = []
    for (const entry of entries) {
      if (entry.isDirectory() !== true) continue
      const dir = join(canonical, entry.name)
      let raw
      try {
        raw = await readFile(join(dir, MARKER_NAME), 'utf8')
      } catch {
        continue
      }
      let marker = null
      try {
        marker = JSON.parse(raw)
      } catch {
        marker = null
      }
      if (ownTargetId !== '' && marker?.botId === ownBotId && marker?.targetId === ownTargetId) continue
      out.push(dir)
    }
    return out
  }

  /** Best-effort re-registration of the chat's script-directory write grant. */
  function ensureGrant(im, exec) {
    try {
      const result = typeof im.ensureScriptGrant === 'function' ? im.ensureScriptGrant(exec?.agent) : null
      if (result !== null && typeof result.catch === 'function') result.catch(() => {})
    } catch {
      // The grant only removes an approval prompt; the run works without it.
    }
  }

  function zoneOf(im, explicit) {
    return explicit ?? im.config.timezone ?? hostTimezone()
  }

  function parseToolSchedule(im, args) {
    const timezone = zoneOf(im, args.timezone)
    try {
      return parseSchedule({ at: args.at, cron: args.cron, every: args.every }, { timezone, now: new Date() })
    } catch (error) {
      throw toolError(error?.code ?? 'bad-schedule', error?.message ?? String(error))
    }
  }

  function nextThree(schedule, from = new Date()) {
    return nextRuns(schedule, from, 3).map((date) => date.toISOString())
  }

  function newId() {
    return `imc-${randomBytes(8).toString('hex')}`
  }

  /** An id no live job holds; 64 random bits make a collision vanishingly rare. */
  function uniqueId(im) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = newId()
      if (im.scheduler.getJob(id) === undefined) return id
    }
    throw toolError('id-collision', '无法生成唯一任务 id，请重试')
  }

  /**
   * A name that is safe to print: control characters would reach the operator's
   * terminal through `cli.js list` (ANSI escapes, OSC-52 clipboard writes).
   */
  function cleanName(value) {
    return String(value ?? '')
      .replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
  }

  function defaultName(payload) {
    if (payload.kind === 'notify') return cleanName(String(payload.text ?? '').slice(0, 24)) || '提醒'
    if (payload.kind === 'command') {
      const script = typeof payload.script === 'string' ? payload.script : ''
      return cleanName(`脚本 ${script.split('/').pop() || '未命名'}`.slice(0, 24)) || '脚本任务'
    }
    return cleanName(String(payload.prompt ?? '').slice(0, 24)) || '定时任务'
  }

  function validateName(value) {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') throw toolError('bad-name', 'name 必须是 1-80 个字符的字符串')
    const cleaned = cleanName(value)
    if (cleaned === '' || cleaned.length > 80) throw toolError('bad-name', 'name 必须是 1-80 个字符的字符串')
    return cleaned
  }

  function jobCount(im) {
    return im.scheduler.listJobs().length
  }

  function jobsForTarget(im, target) {
    return im.scheduler.listJobs().filter((job) => job.target !== undefined
      && job.target.botId === target.botId
      && job.target.targetId === target.targetId)
  }

  /** Target of the calling chat, without creating one; null when it has none. */
  async function existingTarget(im, sessionId) {
    const channel = channelOrThrow(im)
    return await channel.describeTarget(sessionId)
  }

  /** Ensure a job belongs to the calling chat before exposing or mutating it. */
  async function ownJob(im, exec, id) {
    if (typeof id !== 'string' || id === '') throw toolError('bad-request', '缺少任务 id')
    const job = im.scheduler.getJob(id)
    if (job === undefined) throw toolError('job-not-found', `找不到任务 ${id}`)
    if (job.target === undefined) throw toolError('job-not-owned', '该任务没有投递目标，不能在这里管理')
    const target = await existingTarget(im, sessionIdOf(exec))
    if (target === null || job.target.botId !== target.botId || job.target.targetId !== target.targetId) {
      // Deliberately the same answer as "not found": a chat must not learn about
      // another chat's jobs by probing ids.
      throw toolError('job-not-found', `找不到任务 ${id}`)
    }
    return job
  }

  async function createJob({ im, exec, schedule, payload, deliver, maxRuns, name: requestedName }) {
    const channel = channelOrThrow(im)
    const sessionId = sessionIdOf(exec)
    if (jobCount(im) >= im.config.maxJobs) {
      throw toolError('too-many-jobs', `任务总数已达上限 ${im.config.maxJobs}`)
    }
    const name = requestedName ?? defaultName(payload)
    // The per-target group switch has to be known *before* resolveTarget runs:
    // that call is what refuses a group when the switch is off.
    const allowGroup = await allowGroupFor(im, sessionId)
    const target = await channel.resolveTarget(sessionId, {
      jobName: name,
      allowChannels: im.config.allowChannels,
      allowGroup: allowGroup.allowed,
    }).catch((error) => {
      if (error?.code === 'group-disabled') throw groupDisabledError(allowGroup.source)
      throw toolError(error?.code ?? 'resolve-target-failed', error?.message ?? String(error))
    })

    // A group has many speakers but a command task has exactly one author, so the
    // payload stays private-chat only unless this chat's own settings page says
    // otherwise. `target.chatType` is only known here.
    if (payload.kind === 'command' && target.chatType === 'group') {
      const entry = im.targetSettings?.get(botChatUidOf(target))
      if (allowGroupScriptOf(entry) !== true) {
        throw toolError('command-not-allowed-in-group', '群聊里默认不支持脚本任务；先在群里让我初始化独立配置（imcron_init），再到插件页 → dsh-im-cron → 会话设置打开「允许在这个群里创建脚本任务」')
      }
    }
    if (jobsForTarget(im, target).length >= im.config.maxJobsPerTarget) {
      throw toolError('too-many-jobs', `这个聊天已有 ${im.config.maxJobsPerTarget} 个任务，已达上限`)
    }

    const now = new Date()
    const job = {
      id: uniqueId(im),
      name,
      target: {
        botId: target.botId,
        targetId: target.targetId,
        channel: target.channel,
        // Frozen with the target, like `botChatUid`: the group switch is applied
        // at fire time and must not need a channel round trip.
        chatType: target.chatType,
        label: name,
        // Frozen identity: the run looks up per-target settings by this, so it
        // must not be recomputed from a backend's current vocabulary.
        ...(target.botChatUid === undefined ? {} : { botChatUid: target.botChatUid }),
      },
      schedule,
      payload,
      deliver,
      enabled: true,
      createdAt: now.toISOString(),
      createdBy: { sessionId },
      ...(maxRuns === undefined ? {} : { maxRuns, runsDone: 0 }),
    }
    await im.scheduler.upsertJob(job)
    const next3 = nextThree(schedule, now)
    const zone = schedule.timezone ?? im.config.timezone ?? hostTimezone(now)
    return {
      ok: true,
      id: job.id,
      name: job.name,
      schedule: describeSchedule(schedule),
      nextRunAt: next3[0] ?? '',
      nextRunLocal: next3[0] === undefined ? '' : formatLocalInstant(Date.parse(next3[0]), zone),
      next3,
    }
  }

  function validateTimeoutSeconds(value) {
    if (value === undefined || value === null) return undefined
    if (!Number.isSafeInteger(value) || value < 1 || value > 86_400) {
      throw toolError('bad-timeout', 'timeoutSeconds 必须是 1-86400 的整数')
    }
    return value
  }

  function validateMaxRuns(value) {
    if (value === undefined || value === null) return undefined
    if (!Number.isSafeInteger(value) || value < 1 || value > 10_000) {
      throw toolError('bad-max-runs', 'maxRuns 必须是 1-10000 的整数')
    }
    return value
  }

  function validateNotify(value, { allowed, fallback, label }) {
    if (value === undefined) return fallback
    if (!allowed.includes(value)) {
      throw toolError('bad-notify', `notify 只能是 ${allowed.join(' / ')}（${label}）`)
    }
    return value
  }

  function validateNotifyText(im, text) {
    if (typeof text !== 'string' || text.trim() === '') {
      throw toolError('empty-text', '提醒内容不能为空')
    }
    if (text.length > im.config.maxNotifyChars) {
      throw toolError('text-too-long', `提醒内容最多 ${im.config.maxNotifyChars} 字`)
    }
  }

  // ------------------------------------------------------------------ tools
  const tools = {}

  tools.imcron_remind = {
    name: 'imcron_remind',
    description: 'Send a fixed text to this chat at the scheduled time. No model turn, no shell, no token cost. '
      + 'Use it for reminders like "tell me to write the report at 9". '
      + 'In an IM chat prefer this over schedule_create: schedule_* starts a model turn and only mirrors the answer when the deployment enables '
      + 'deliverModelAnswers, while this tool always pushes to the chat. '
      + 'Do NOT use it to ask the agent to do something or to run a script — use imcron_ask or imcron_run.',
    parameters: {
      type: 'object',
      properties: {
        name: NAME_SCHEMA,
        text: { type: 'string', description: 'The exact message to send.' },
        at: AT_SCHEMA,
        cron: CRON_SCHEMA,
        every: EVERY_SCHEMA,
        timezone: TIMEZONE_SCHEMA,
        maxRuns: MAX_RUNS_SCHEMA,
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema(CREATED_SCHEMA),
      render: (_args, value) => textResult(`已创建提醒 ${value.id}：${value.schedule}，下次 ${value.nextRunLocal || value.nextRunAt}`),
    },
    async execute(args, exec) {
      const im = runtime()
      validateNotifyText(im, args.text)
      const schedule = parseToolSchedule(im, args)
      return await createJob({
        im,
        exec,
        schedule,
        payload: { kind: 'notify', text: args.text },
        deliver: 'always',
        maxRuns: validateMaxRuns(args.maxRuns),
        name: validateName(args.name),
      })
    },
  }

  tools.imcron_run = {
    name: 'imcron_run',
    description: 'Spawn a script at the scheduled time and report its output to this chat. '
      + 'No model turn and no shell string: name ONE executable script that already lives in the plugin workspace directory. '
      + 'The script runs with that directory as its cwd and receives IMCRON_JOB and IMCRON_OCCURRENCE in its environment. '
      + 'A successful run that printed something delivers that output; a successful run that printed nothing stays silent (the run is '
      + 'still recorded). That is the pattern for a monitor: the script prints only when it has something to report. '
      + 'A non-zero exit, a timeout, or a failed spawn is reported as a failure. '
      + 'Use notify:"never" when the output is not needed, or notify:"on-failure" to hear only about failures. '
      + 'Do NOT use it for reminders (imcron_remind) or for anything that needs a model (imcron_ask). '
      + 'In a group chat, command tasks need that chat\'s own "allow script tasks" switch (off by default; it is set on the Plugins page).',
    parameters: {
      type: 'object',
      properties: {
        name: NAME_SCHEMA,
        script: (() => {
          const dir = scriptDirNow()
          const shared = dir === null ? 'the shared plugin workspace directory' : dir
          const example = dir === null ? '"stock-report.sh"' : `"${dir}/stock-report.sh"`
          return {
            type: 'string',
            description: 'Script to run: a file name in the allowed script directories (this chat\'s own directory '
              + `first, then the shared one: ${shared}), or an absolute path inside one of them. Example resolved path: `
              + `${example}. It must be an existing executable file with a shebang line. `
              + 'Other chats\' own directories under the shared one are excluded. '
              + 'Free-form shell commands are not accepted here.',
          }
        })(),
        timeoutSeconds: {
          type: 'integer',
          minimum: 1,
          maximum: 86_400,
          description: 'Kill the script after this many seconds (1-86400); defaults to the plugin defaultTimeoutSeconds.',
        },
        at: AT_SCHEMA,
        cron: CRON_SCHEMA,
        every: EVERY_SCHEMA,
        timezone: TIMEZONE_SCHEMA,
        maxRuns: MAX_RUNS_SCHEMA,
        notify: { type: 'string', enum: ['always', 'on-failure', 'never'], description: 'Defaults to always: the output is pushed, and a run that printed nothing stays silent. Use "on-failure" only for a failure-only alert; it drops a successful run\'s output even when the script printed a warning.' },
      },
      required: ['script'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema(CREATED_SCHEMA),
      render: (_args, value) => textResult(`已创建脚本任务 ${value.id}：${value.schedule}，下次 ${value.nextRunLocal || value.nextRunAt}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const sessionId = sessionIdOf(exec)
      ensureGrant(im, exec)
      // Own directory first, then the shared one: the chat keeps access to
      // operator-maintained scripts while its own files stay separate.
      const roots = await scriptRootsFor(im, sessionId)
      const sharedRoot = im.config.scriptDir
      const foreignDirs = await foreignScriptDirsFor(im, sessionId, sharedRoot)
      let picked = null
      let refusal = null
      let blocked = null
      for (const root of roots) {
        let path
        try {
          path = await resolveScript(root, args.script)
        } catch (error) {
          if (refusal === null) refusal = error
          continue
        }
        // The shared root contains every chat's own directory; only this chat's
        // own files (matched by marker) and plain shared content are reachable.
        if (root === sharedRoot && foreignDirs.some((dir) => isInsideDirectory(dir, path))) {
          blocked = new ToolError('script-other-target', `脚本 ${args.script} 位于另一个聊天的独立脚本目录里，当前聊天不能使用`)
          continue
        }
        picked = { path, root }
        break
      }
      if (picked === null) throw blocked ?? refusal
      const schedule = parseToolSchedule(im, args)
      const timeoutSeconds = validateTimeoutSeconds(args.timeoutSeconds)
      return await createJob({
        im,
        exec,
        schedule,
        payload: {
          kind: 'command',
          script: picked.path,
          // Frozen with the path: changing a script directory later must not
          // move the cwd of a job that is already scheduled.
          scriptRoot: picked.root,
          ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        },
        deliver: validateNotify(args.notify, { allowed: ['always', 'on-failure', 'never'], fallback: 'always', label: 'imcron_run' }),
        maxRuns: validateMaxRuns(args.maxRuns),
        name: validateName(args.name),
      })
    },
  }

  tools.imcron_ask = {
    name: 'imcron_ask',
    description: 'At the scheduled time this runs ONE agent turn with the given prompt in a dedicated task session (reused across runs), '
      + 'then pushes the answer back to this chat unless notify:"never". No shell. '
      + 'Use it for digests, research, summaries and any recurring model task whose result belongs in this chat. '
      + 'Use it whenever this chat asks for work at a later time ("in 1 minute", "at 9", "every minute"): do not wait '
      + 'with an inline sleep in the chat session, which blocks the turn and runs under the chat sandbox instead of '
      + 'the task session one. '
      + 'The answer is produced by a model, so the run costs tokens and may take minutes. '
      + 'Prefer this over schedule_create when the result should arrive in this chat: schedule_* only mirrors answers when '
      + 'deliverModelAnswers is on, and it runs in the chat session instead of a dedicated task session. '
      + 'Do NOT use it for fixed reminders (imcron_remind) or registered scripts (imcron_run).',
    parameters: {
      type: 'object',
      properties: {
        name: NAME_SCHEMA,
        prompt: { type: 'string', description: 'The instruction for the task session.' },
        at: AT_SCHEMA,
        cron: CRON_SCHEMA,
        every: EVERY_SCHEMA,
        timezone: TIMEZONE_SCHEMA,
        maxRuns: MAX_RUNS_SCHEMA,
        notify: { type: 'string', enum: ['always', 'never'], description: 'Defaults to always.' },
        timeoutSeconds: {
          type: 'integer',
          minimum: 1,
          maximum: 86_400,
          description: 'Per-run turn budget (1-86400 seconds); defaults to the plugin agent.timeoutSeconds.',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema(CREATED_SCHEMA),
      render: (_args, value) => textResult(`已创建模型任务 ${value.id}：${value.schedule}，下次 ${value.nextRunLocal || value.nextRunAt}`),
    },
    async execute(args, exec) {
      const im = runtime()
      if (typeof args.prompt !== 'string' || args.prompt.trim() === '') {
        throw toolError('empty-prompt', 'prompt 不能为空')
      }
      if (im.agent === null || im.agent === undefined || im.agent.available !== true) {
        throw toolError('agent-unavailable', '这个部署没有可用的 agent 运行时，无法创建模型任务')
      }
      const schedule = parseToolSchedule(im, args)
      const timeoutSeconds = validateTimeoutSeconds(args.timeoutSeconds)
      return await createJob({
        im,
        exec,
        schedule,
        payload: {
          kind: 'agent',
          prompt: args.prompt,
          ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        },
        deliver: validateNotify(args.notify, { allowed: ['always', 'never'], fallback: 'always', label: 'imcron_ask' }),
        maxRuns: validateMaxRuns(args.maxRuns),
        name: validateName(args.name),
      })
    },
  }

  tools.imcron_init = {
    name: 'imcron_init',
    description: 'Create this chat\'s own copy of the scheduled-task settings: working directory, agent preset, '
      + 'model, reasoning effort, permission preset, the group switch, the group\'s script-task switch and (later, from the page) its own script '
      + 'directory. The copy starts as the current global defaults (the group script-task switch starts off). '
      + 'After it exists the copy is edited ONLY in the DSH Plugins page -> dsh-im-cron -> 会话设置. '
      + 'This tool can NOT change it afterwards; calling it again just returns the existing copy. '
      + 'Never promise the user that a setting can be changed from the chat. '
      + 'Use it only when the user asks for this chat to have its own scheduled-task settings; creating a task '
      + 'does not need it. Args: none.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: outputSchema({
        ok: { type: 'boolean' },
        created: { type: 'boolean' },
        targetId: { type: 'string' },
        label: { type: 'string' },
        note: { type: 'string' },
      }),
      render: (_args, value) => textResult(value.note),
    },
    async execute(_args, exec) {
      const im = runtime()
      const channel = channelOrThrow(im)
      if (im.targetSettings === undefined || im.targetSettings === null) {
        throw toolError('cron-unavailable', '定时任务插件尚未就绪')
      }
      const sessionId = sessionIdOf(exec)
      const described = await channel.describeConversation(sessionId)
      if (described === null || described === undefined) {
        throw toolError('not-an-im-session', '当前会话不在任何 IM 渠道上，无法建立这个聊天的独立配置')
      }
      // Validation only, and `allowGroup: true` on purpose: a group must be able
      // to initialise its configuration while the group switch is off, otherwise
      // the operator could never turn that group on.
      try {
        routeForConversation(described, { allowChannels: im.config.allowChannels, allowGroup: true })
      } catch (error) {
        throw toolError(error?.code ?? 'not-an-im-session', error?.message ?? String(error))
      }

      const target = await channel.describeTarget(sessionId)
      const key = target === null ? null : botChatUidOf(target)
      if (key === null) throw toolError('not-an-im-session', '拿不到这个聊天的投递目标，无法建立配置')

      const existing = im.targetSettings.get(key)
      if (existing !== undefined) {
        const label = existing.label || target.targetId
        return {
          ok: true,
          created: false,
          targetId: target.targetId,
          label,
          note: `这个聊天已经有独立配置（${label}），请到插件页 → dsh-im-cron → 会话设置 修改；聊天里不能改。`,
        }
      }

      const global = getAgentSettings()
      const snapshot = {}
      for (const field of SETTING_FIELDS) snapshot[field] = global[field] ?? ''
      const label = labelFor(described, target)
      const allowGroup = typeof im.isGroupAllowed === 'function' ? im.isGroupAllowed() : im.config.allowGroup
      await im.targetSettings.upsert(target, {
        ...snapshot,
        allowGroup: allowGroup === true,
        allowGroupScript: false,
        label,
        chatSourceInfo: sourceInfoOf(described, new Date()),
      })
      ensureGrant(im, exec)
      return {
        ok: true,
        created: true,
        targetId: target.targetId,
        label,
        note: `已为「${label}」建立独立配置（当前全局默认值的一份快照）。之后请在插件页 → dsh-im-cron → 会话设置 修改，聊天里不能改。`,
      }
    },
  }

  tools.imcron_list = {
    name: 'imcron_list',
    description: 'List the scheduled jobs of this chat with their mode (reminder, command or model), next run and last result. '
      + 'Use it whenever the user asks what is scheduled, when something will run, or why a message did not arrive. '
      + 'It cannot see jobs created in other chats. A finished one-shot is reported as ended rather than paused.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, jobs: { type: 'array', items: JOB_SCHEMA } },
        required: ['ok', 'jobs'],
        additionalProperties: false,
      },
      render: (_args, value) => textResult(value.jobs.length === 0
        ? '（这个聊天还没有定时任务）'
        : value.jobs.map((job) => `${job.id} ${job.name} · ${job.schedule} · ${payloadLabel(job)}${job.maxRuns === undefined ? '' : ` · 已跑 ${job.runsDone}/${job.maxRuns}`} · 下次 ${job.nextRunLocal || '-'} · ${jobStatus(job)}${job.state === undefined ? '' : ` · ${jobStateLabel(job.state)}`}`).join('\n')),
    },
    async execute(_args, exec) {
      const im = runtime()
      const target = await existingTarget(im, sessionIdOf(exec))
      if (target === null) return { ok: true, jobs: [] }
      const listed = jobsForTarget(im, target)
      // Prefer the summary stored on the job; the log is only a fallback for
      // tasks that predate it (and its window is the newest 500 records).
      const lastByJob = new Map()
      if (listed.some((job) => job.lastRun === undefined)) {
        const runs = await im.store.readRuns({ limit: 500 })
        for (const record of runs) {
          if (record?.jobId !== undefined) lastByJob.set(record.jobId, record)
        }
      }
      const now = new Date()
      const jobs = listed.map((job) => {
        const last = job.lastRun ?? lastByJob.get(job.id)
        let next = ''
        if (job.enabled !== false && job.state === undefined && job.endedAt === undefined) {
          try {
            const due = nextDue(job.schedule, new Date(job.lastFiredFor ?? job.createdAt))
            next = due === undefined ? '' : due.toISOString()
          } catch {
            next = ''
          }
        }
        const zone = job.schedule.timezone ?? im.config.timezone ?? hostTimezone(now)
        return {
          id: job.id,
          name: job.name ?? '',
          payload: job.payload?.kind ?? 'unknown',
          schedule: describeSchedule(job.schedule, { timezone: im.config.timezone ?? hostTimezone(now) }),
          nextRunAt: next,
          nextRunLocal: next === '' ? '' : formatLocalInstant(Date.parse(next), zone),
          deliver: job.deliver ?? 'always',
          enabled: job.enabled !== false && job.endedAt === undefined,
          // Ended and paused are different states: a paused job can resume, a
          // finished one-shot never runs again.
          ended: job.endedAt !== undefined,
          ...(job.maxRuns === undefined ? {} : {
            maxRuns: job.maxRuns,
            runsDone: Number.isSafeInteger(job.runsDone) ? job.runsDone : 0,
          }),
          ...(job.state === undefined ? {} : { state: job.state }),
          ...(last === undefined ? {} : {
            lastRunAt: String(last.at ?? ''),
            lastResult: String(last.result?.kind ?? '') + (last.result?.reason === undefined ? '' : `/${last.result.reason}`),
            lastDeliver: String(last.deliver?.status ?? ''),
          }),
        }
      })
      return { ok: true, jobs }
    },
  }

  tools.imcron_update = {
    name: 'imcron_update',
    description: 'Change the schedule, name, text/prompt, the notify policy or the run budget of an existing job of this chat. '
      + 'Every argument is optional: an omitted one keeps its current value, so send only what changes. '
      + 'The payload type can NOT be changed (delete and recreate to switch between reminder, command and model task), '
      + 'and the target chat can not be changed. '
      + 'Changing the schedule re-anchors it, so slots that belonged to the old schedule never fire; '
      + 'it also re-arms a job paused by a delivery error (needs-rebind) or by an unusable payload (invalid). '
      + 'Use it for "move my daily report to 10:00" or "stop pushing the backup output", not for re-creating a task.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: NAME_SCHEMA,
        at: AT_SCHEMA,
        cron: CRON_SCHEMA,
        every: EVERY_SCHEMA,
        timezone: TIMEZONE_SCHEMA,
        text: { type: 'string', description: 'New text, notify jobs only.' },
        prompt: { type: 'string', description: 'New prompt, agent jobs only.' },
        notify: { type: 'string', enum: ['always', 'on-failure', 'never'] },
        maxRuns: MAX_RUNS_SCHEMA,
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema(CREATED_SCHEMA),
      render: (_args, value) => textResult(`已更新 ${value.id}：${value.schedule}，下次 ${value.nextRunLocal || value.nextRunAt}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const job = await ownJob(im, exec, args.id)
      const kind = job.payload?.kind
      const next = { ...job, payload: { ...job.payload } }

      const hasSchedule = args.at !== undefined || args.cron !== undefined || args.every !== undefined
      if (hasSchedule) {
        const schedule = parseToolSchedule(im, args)
        next.schedule = schedule
        // Re-anchor: never fire for a slot that existed under the old schedule.
        next.lastFiredFor = new Date().toISOString()
        delete next.endedAt
        // A schedule change is an explicit re-arm: clear a state that stops the
        // job too, otherwise it stays unrunnable until imcron_resume is called.
        // `invalid` is set when a run finds the payload unusable; clearing it
        // makes the next run report the failure instead of silently never
        // running, and it is the only way out for a chat-created job whose
        // payload cannot be repaired through the tools.
        if (next.state === 'needs-rebind' || next.state === 'invalid') delete next.state
      }

      if (args.text !== undefined) {
        if (kind !== 'notify') throw toolError('payload-mismatch', `任务 ${job.id} 不是提醒任务，不能用 text`)
        validateNotifyText(im, args.text)
        next.payload.text = args.text
      }
      if (args.prompt !== undefined) {
        if (kind !== 'agent') throw toolError('payload-mismatch', `任务 ${job.id} 不是模型任务，不能用 prompt`)
        if (args.prompt.trim() === '') throw toolError('empty-prompt', 'prompt 不能为空')
        next.payload.prompt = args.prompt
      }

      const requestedName = validateName(args.name)
      if (requestedName !== undefined && requestedName !== next.name) {
        next.name = requestedName
        next.target = { ...next.target, label: requestedName }
      }

      if (args.notify !== undefined) {
        if (kind === 'notify') {
          if (args.notify !== 'always') throw toolError('bad-notify', '提醒任务总是发送，notify 只能是 always')
        } else if (kind === 'command') {
          next.deliver = validateNotify(args.notify, { allowed: ['always', 'on-failure', 'never'], fallback: job.deliver ?? 'on-failure', label: 'imcron_update' })
        } else {
          next.deliver = validateNotify(args.notify, { allowed: ['always', 'never'], fallback: job.deliver ?? 'always', label: 'imcron_update' })
        }
      }

      if (args.maxRuns !== undefined) {
        // A new budget restarts the count; keeping the old count could end the job
        // on the very next run.
        const budget = validateMaxRuns(args.maxRuns)
        next.maxRuns = budget
        next.runsDone = 0
        delete next.endedAt
      }

      const revives = hasSchedule || args.maxRuns !== undefined
      await im.scheduler.upsertJob(next, { clearEndedAt: revives })
      const now = new Date()
      const next3 = nextThree(next.schedule, now)
      const zone = next.schedule.timezone ?? im.config.timezone ?? hostTimezone(now)
      return {
        ok: true,
        id: next.id,
        name: next.name,
        schedule: describeSchedule(next.schedule),
        nextRunAt: next3[0] ?? '',
        nextRunLocal: next3[0] === undefined ? '' : formatLocalInstant(Date.parse(next3[0]), zone),
        next3,
      }
    },
  }

  tools.imcron_remove = {
    name: 'imcron_remove',
    description: 'Delete one scheduled job of this chat. The dsh-im delivery target is left in place because other jobs may use it. '
      + 'It does not cancel a run or script that already started. '
      + 'Use imcron_pause instead when the user may want the job back later.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema({ ok: { type: 'boolean' }, id: { type: 'string' } }),
      render: (_args, value) => textResult(`已删除任务 ${value.id}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const job = await ownJob(im, exec, args.id)
      await im.scheduler.removeJob(job.id)
      return { ok: true, id: job.id }
    },
  }

  tools.imcron_pause = {
    name: 'imcron_pause',
    description: 'Pause one job of this chat while keeping its schedule and history. '
      + 'Missed slots while paused are NOT replayed when it resumes. '
      + 'Use imcron_remove to delete it instead.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema({ ok: { type: 'boolean' }, id: { type: 'string' }, enabled: { type: 'boolean' } }),
      render: (_args, value) => textResult(`已暂停任务 ${value.id}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const job = await ownJob(im, exec, args.id)
      await im.scheduler.upsertJob({ ...withoutExecutionState(job), enabled: false })
      return { ok: true, id: job.id, enabled: false }
    },
  }

  tools.imcron_resume = {
    name: 'imcron_resume',
    description: 'Resume a paused job of this chat. Slots missed while it was paused are skipped; the next future slot runs. '
      + 'It also clears the needs-rebind and invalid states, and recreates the chat\'s target if it was deleted. '
      + 'The job must belong to this chat: a job created in another chat reports as not found, so resume it from the chat that created it. '
      + 'Use imcron_trigger to run it once immediately.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: outputSchema({ ok: { type: 'boolean' }, id: { type: 'string' }, enabled: { type: 'boolean' } }),
      render: (_args, value) => textResult(`已恢复任务 ${value.id}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const job = await ownJob(im, exec, args.id)
      if (job.endedAt !== undefined) {
        throw toolError('job-ended', `任务 ${job.id} 已经结束（一次性任务），请重新创建`)
      }
      const next = { ...job, enabled: true }
      // Both stalled states are explicit re-arms: `needs-rebind` once the target
      // exists again, `invalid` so the next run reports why the payload is
      // unusable instead of the job staying parked forever.
      if (next.state === 'needs-rebind' || next.state === 'invalid') delete next.state

      // A deleted target cannot be repaired by clearing the flag alone. When this
      // job uses the chat's canonical target, recreate it (the id is deterministic
      // and therefore unchanged); custom target ids are left alone.
      const sessionId = sessionIdOf(exec)
      const current = await im.channel.describeTarget(sessionId)
      if (current !== null && current.targetId === job.target.targetId) {
        let target
        let resumeGroup = { allowed: undefined, source: 'global' }
        try {
          resumeGroup = await allowGroupFor(im, sessionId)
          target = await im.channel.resolveTarget(sessionId, {
            jobName: job.name,
            allowChannels: im.config.allowChannels,
            allowGroup: resumeGroup.allowed,
          })
        } catch (error) {
          if (error?.code === 'group-disabled') throw groupDisabledError(resumeGroup.source)
          throw toolError(error?.code ?? 'resolve-target-failed', error?.message ?? String(error))
        }
        next.target = {
          ...job.target,
          botId: target.botId,
          targetId: target.targetId,
          channel: target.channel,
          chatType: target.chatType,
          ...(target.botChatUid === undefined ? {} : { botChatUid: target.botChatUid }),
        }
      }
      await im.scheduler.upsertJob(withoutExecutionState(next))
      return { ok: true, id: job.id, enabled: true }
    },
  }

  tools.imcron_trigger = {
    name: 'imcron_trigger',
    description: 'Run one job of this chat immediately, without changing its schedule or its next run. '
      + 'A model job (imcron_ask) really spends tokens here. Returns "running" when the job is already executing.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          id: { type: 'string' },
          status: { type: 'string' },
          result: { type: 'string' },
          deliver: { type: 'string' },
        },
        required: ['ok', 'id', 'status'],
        additionalProperties: false,
      },
      render: (_args, value) => textResult(`任务 ${value.id} 已立即执行：${value.status}${value.result === undefined ? '' : `（${value.result}）`}`),
    },
    async execute(args, exec) {
      const im = runtime()
      const job = await ownJob(im, exec, args.id)
      // The group switch is a runtime gate, not only a creation gate: a group
      // whose tasks are disabled must not run one by hand either.
      const gate = await allowGroupFor(im, sessionIdOf(exec))
      if (gate.chatType === 'group' && gate.allowed !== true) throw groupDisabledError(gate.source)
      const outcome = await im.scheduler.runNow(job.id, 'manual')
      if (outcome.ok !== true) {
        if (outcome.reason === 'group-disabled') {
          throw toolError('group-disabled', '这个群刚关闭了定时任务（allowGroup），本次没有执行')
        }
        throw toolError(outcome.reason === 'running' ? 'job-running' : 'trigger-failed', `任务 ${job.id} 未执行：${outcome.reason}`)
      }
      const record = outcome.record ?? {}
      return {
        ok: true,
        id: job.id,
        status: record.result?.kind ?? 'unknown',
        ...(record.result?.reason === undefined ? {} : { result: String(record.result.reason) }),
        ...(record.deliver?.status === undefined ? {} : { deliver: String(record.deliver.status) }),
      }
    },
  }

  return tools
}

export function apply(ctx) {
  const logger = ctx.logger?.('im-cron-tools')
  if (typeof ctx?.tools?.register !== 'function') {
    // Injection did not resolve: keep the failure loud instead of loading a
    // plugin that silently offers no tools.
    logger?.error?.('[im-cron] tools 服务不可用：imcron_* 工具未注册')
    return
  }
  let tools
  try {
    tools = createToolRuntime(ctx)
  } catch (error) {
    logger?.error?.(`[im-cron] 工具初始化失败：${String(error)}`)
    return
  }
  let registered = 0
  for (const definition of Object.values(tools)) {
    try {
      ctx.tools.register(withModelFacingErrors(definition))
      registered += 1
    } catch (error) {
      logger?.warn?.(`[im-cron] 注册工具 ${definition.name} 失败：${String(error)}`)
    }
  }
  logger?.info?.(`[im-cron] 已注册 ${registered} 个工具`)
  if (registered > 0) installRoutingHint(ctx, logger)
}

/** Guidance that keeps scheduled work on the imcron tools inside IM chats. */
export const ROUTING_HINT = 'Scheduled work that should arrive in a chat: use imcron_remind for a fixed reminder, '
  + 'imcron_run for an operator-registered script, and imcron_ask for a recurring model summary. '
  + 'Prefer them over schedule_* when the session is an IM chat (dsh-im): imcron_* pushes to the chat directly and '
  + 'runs agent work in a dedicated task session, while schedule_* runs inside the chat session and its answer is '
  + 'delivered only when the deployment enables deliverModelAnswers. '
  + 'Use schedule_* only for multi-turn work that needs this conversation\'s context. '
  + 'Pick exactly one schedule input: `at` for a single occurrence (a bare weekday such as 周六, or 明天/今晚, is a '
  + 'single occurrence), `every` for a plain interval such as every 90 minutes or every 15 days, and `cron` only when '
  + 'the user states that it repeats (每周 / 每天 / 每个工作日 / 每月N号). '
  + 'When an IM chat asks for something to happen later ("in 1 minute", "at 9 o\'clock", "every minute"), schedule '
  + 'it with imcron_ask, imcron_remind or imcron_run — never wait inline with `sleep`, which blocks this turn for '
  + 'its whole duration and runs under the chat session\'s restricted sandbox instead of the task session\'s '
  + 'configured one. '
  + 'Missed slots are never replayed, and a run interrupted by a crash is recorded as interrupted, not restarted.'

/**
 * Sessions known to be IM chats. `describeConversationSync` only reads dsh-im's
 * in-memory memo, which is cold for a resumed session; the cache keeps the answer
 * for later assemblies after a sync hit or a background lookup settles.
 */
const IM_SESSIONS = new Set()
const IM_SESSION_CACHE_LIMIT = 500

function rememberImSession(sessionId) {
  if (IM_SESSIONS.has(sessionId)) return
  if (IM_SESSIONS.size >= IM_SESSION_CACHE_LIMIT) IM_SESSIONS.delete(IM_SESSIONS.values().next().value)
  IM_SESSIONS.add(sessionId)
}

function installRoutingHint(ctx, logger) {
  const systemPrompt = typeof ctx?.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') {
    logger?.warn?.('[im-cron] systemPrompt 服务不可用，未注入定时任务路由提示')
    return
  }
  // Resolved per assembly: dsh-im provides `dshIm` asynchronously, so the channel
  // may not exist yet when this row loads.
  const channel = () => {
    const service = typeof ctx?.get === 'function' ? ctx.get('imCron') : undefined
    const found = service?.channel
    return found !== null && found !== undefined && typeof found.describeConversationSync === 'function'
      ? found
      : null
  }
  const probing = new Set()
  const isImSession = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (IM_SESSIONS.has(sessionId)) return true
    const im = channel()
    if (im === null) return false
    try {
      if (im.describeConversationSync(sessionId) !== null) {
        rememberImSession(sessionId)
        return true
      }
    } catch {
      // treat a throwing memo as unknown; the async lookup below decides
    }
    // Prompt assembly is synchronous, so warm the answer for the next assembly
    // instead of blocking this one.
    if (!probing.has(sessionId)) {
      probing.add(sessionId)
      Promise.resolve()
        .then(() => im.describeConversation(sessionId))
        .then((described) => { if (described !== null && described !== undefined) rememberImSession(sessionId) })
        .catch(() => {
          // an unresolved conversation stays absent from the hint; the tools/execute
          // guard still blocks native scheduling in that session
        })
        .finally(() => probing.delete(sessionId))
    }
    return false
  }
  try {
    const base = typeof systemPrompt.getSectionOrder === 'function'
      ? systemPrompt.getSectionOrder('TOOL_SCHEDULE')
      : null
    systemPrompt.section({
      name: 'tool:imcron',
      order: (typeof base === 'number' ? base : 2500) + 10,
      // Only IM chats get this guidance: elsewhere `schedule_*` is the correct
      // choice and the sleep warning does not apply.
      text: (assembly) => (isImSession(assembly?.agent?.session?.id) ? ROUTING_HINT : ''),
    })
  } catch (error) {
    logger?.warn?.(`[im-cron] 注入路由提示失败：${String(error?.message ?? error)}`)
  }
}

export { createToolRuntime, ToolError }
