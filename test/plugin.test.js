import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Config, apply, applyDeclaredJobs, createLazyChannel, installScriptDirGrants, startPlugin } from '../index.js'
import { DEFAULT_CONFIG } from '../config.js'
import { parseConfig } from '../config.js'

function fakeLogger() {
  const lines = { info: [], warn: [], error: [] }
  return {
    lines,
    info: (message) => lines.info.push(String(message)),
    warn: (message) => lines.warn.push(String(message)),
    error: (message) => lines.error.push(String(message)),
  }
}

function fakeCtx({ service = null, services = {}, logger = fakeLogger(), on = null } = {}) {
  const provided = new Map()
  const effects = []
  const listeners = new Map()
  const emit = (name, payload) => {
    for (const listener of listeners.get(name) ?? []) listener(payload)
  }
  const defaultOn = (name, listener) => {
    if (name === 'session/event') return () => {}
    const set = listeners.get(name) ?? new Set()
    set.add(listener)
    listeners.set(name, set)
    return () => set.delete(listener)
  }
  const listenersFor = (name) => [...(listeners.get(name) ?? [])]
  // Waterfall dispatch: listeners run in registration order, and the caller's
  // final `next` runs once every listener delegated.
  const dispatch = async (name, ...args) => {
    const finalNext = args.pop()
    let index = 0
    const step = async () => {
      const listener = listenersFor(name)[index]
      index += 1
      return listener === undefined ? await finalNext() : await listener(...args, step)
    }
    return await step()
  }
  return {
    logger: () => logger,
    emit,
    dispatch,
    on: on ?? defaultOn,
    get: (name) => (services[name] !== undefined ? services[name] : (name === 'dshIm' ? service : undefined)),
    provide: (name, value) => provided.set(name, value),
    effect: (fn) => { effects.push(fn) },
    provided,
    effects,
    loggerObj: logger,
  }
}

function fakeDshIm({ onSend } = {}) {
  const sent = []
  return {
    sent,
    service: {
      contractVersion: 1,
      async send(botId, targetId, text, options) {
        sent.push({ botId, targetId, text, options })
        onSend?.(botId, targetId, text)
        return { sent: true }
      },
      async describeConversation() {
        return { channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1' }
      },
      async listTargets(botId) {
        return { botId, channel: 'qq', targets: [] }
      },
      async createTarget(botId, target) {
        return target
      },
    },
  }
}

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'imcron-plugin-'))
}

const iso = (ms) => new Date(ms).toISOString()

/** A real executable in the plugin workspace, the way the resolver expects. */
async function helloScript(dir) {
  const scripts = join(dir, 'workspace')
  await mkdir(scripts, { recursive: true })
  const file = join(scripts, 'hello.sh')
  await writeFile(file, '#!/bin/sh\nprintf "任务输出"\n')
  await chmod(file, 0o755)
  return file
}

test('apply: a declared command job fires and pushes through dshIm', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const clock = () => new Date(nowMs)
  const ctx = fakeCtx({ service: dshIm.service })

  const runtime = startPlugin(ctx, {
    stateDir: dir,
    pollSeconds: 30,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-hello',
      name: '问候',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'command', script: await helloScript(dir) },
      // No `deliver`: a declared command job must push by default.
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: clock })

  await runtime.ready
  assert.equal(runtime.available, true)

  const idle = await runtime.scheduler.tick()
  assert.deepEqual(idle.fired, [])
  assert.equal(dshIm.sent.length, 0)

  nowMs += 61_000
  const due = await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.deepEqual(due.fired.map((entry) => entry.jobId), ['decl-hello'])
  assert.equal(dshIm.sent.length, 1)
  assert.equal(dshIm.sent[0].text, '任务输出')
  assert.deepEqual(dshIm.sent[0].options, { format: 'markdown' })
  assert.equal(dshIm.sent[0].botId, 'bot-1')
  assert.equal(dshIm.sent[0].targetId, 'cron-1')

  // The run summary lives on the job, so listing tasks never reads the log.
  const stored = runtime.scheduler.getJob('decl-hello')
  assert.equal(stored.lastRun?.result?.kind, 'ok')
  assert.equal(stored.lastRun?.deliver?.status, 'sent')

  const imCron = ctx.provided.get('imCron')
  assert.equal(imCron.version, 1)
  assert.equal(imCron.available, true)
  assert.equal(imCron.scheduler.listJobs().length, 1)
  runtime.stop()
})

test('apply: without dshIm the plugin still runs commands and records skipped delivery', async () => {
  const dir = await tempDir()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx()
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-hello',
      name: '问候',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'command', script: await helloScript(dir) },
      // Explicit so this stays about "the command ran without dshIm": under the
      // default `always` a successful run with output would probe the missing
      // channel and sit out the 5s/30s backoff (covered in job tests).
      deliver: 'on-failure',
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.equal(runtime.available, false)
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /delivery=pending/u)

  nowMs += 61_000
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  const runs = await runtime.store.readRuns({ limit: 5 })
  assert.equal(runs.length, 1)
  assert.equal(runs[0].result.kind, 'ok')
  assert.equal(runs[0].deliver.status, 'skipped')
  assert.equal(ctx.provided.get('imCron').available, false)
  runtime.stop()
})

test('apply: a broken declared job is skipped, the rest still load', async () => {
  const dir = await tempDir()
  const ctx = fakeCtx()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    jobs: [
      { id: 'decl-bad', name: '坏任务', schedule: { at: '2020-01-01T00:00:00Z' }, payload: { kind: 'notify', text: 'x' } },
      { id: 'decl-ok', name: '好任务', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'y' } },
    ],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.deepEqual(runtime.scheduler.listJobs().map((job) => job.id), ['decl-ok'])
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /排期非法/u)
  runtime.stop()
})

test('apply: a declared job removed from config is deleted on the next start', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const first = startPlugin(fakeCtx(), {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
      { id: 'decl-drop', name: '删除', schedule: { cron: '0 10 * * *' }, payload: { kind: 'notify', text: 'b' } },
    ],
  }, { now: () => new Date(nowMs) })
  await first.ready
  // A chat-created task has no `declared` flag and must survive the sweep.
  await first.scheduler.upsertJob({
    id: 'imc-manual',
    name: '手动',
    enabled: true,
    schedule: { kind: 'at', at: new Date(nowMs + 3_600_000).toISOString() },
    payload: { kind: 'notify', text: 'm' },
    deliver: 'never',
    createdAt: new Date(nowMs).toISOString(),
    target: { botId: 'bot-1', targetId: 'cron-1' },
  })
  first.stop()

  const ctx = fakeCtx()
  const second = startPlugin(ctx, {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
    ],
  }, { now: () => new Date(nowMs) })
  await second.ready
  assert.deepEqual(second.scheduler.listJobs().map((job) => job.id).sort(), ['decl-keep', 'imc-manual'])
  assert.match(ctx.loggerObj.lines.info.join('\n'), /decl-drop.*已从配置移除/u)
  second.stop()
})

test('apply: changing a declared payload replaces the job instead of duplicating it', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const configWith = (text) => ({
    stateDir: dir,
    jobs: [{ name: '日报', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text } }],
  })

  const first = startPlugin(fakeCtx(), configWith('v1'), { now: () => new Date(nowMs) })
  await first.ready
  first.stop()

  const second = startPlugin(fakeCtx(), configWith('v2'), { now: () => new Date(nowMs) })
  await second.ready
  const jobs = second.scheduler.listJobs()
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].payload.text, 'v2')
  assert.equal(jobs[0].declared, true)
  second.stop()
})

test('apply: an invalid declaration does not prune the other declared jobs', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const first = startPlugin(fakeCtx(), {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
      { id: 'decl-drop', name: '暂时缺失', schedule: { cron: '0 10 * * *' }, payload: { kind: 'notify', text: 'b' } },
    ],
  }, { now: () => new Date(nowMs) })
  await first.ready
  first.stop()

  const ctx = fakeCtx()
  const second = startPlugin(ctx, {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
      { id: 'decl-bad', name: '坏的', schedule: { at: '2020-01-01T00:00:00Z' }, payload: { kind: 'notify', text: 'x' } },
    ],
  }, { now: () => new Date(nowMs) })
  await second.ready
  // The typo must not delete a working declaration.
  assert.deepEqual(second.scheduler.listJobs().map((job) => job.id).sort(), ['decl-drop', 'decl-keep'])
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /本轮不清理/u)
  second.stop()
})

test('apply: a malformed declaration does not stop the plugin or the other tasks', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const first = startPlugin(fakeCtx(), {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
      { id: 'decl-drop', name: '暂时缺失', schedule: { cron: '0 10 * * *' }, payload: { kind: 'notify', text: 'b' } },
    ],
  }, { now: () => new Date(nowMs) })
  await first.ready
  first.stop()

  const ctx = fakeCtx()
  // Missing `schedule` and `payload`: this used to fail the row and stop every task.
  const second = startPlugin(ctx, {
    stateDir: dir,
    jobs: [
      { id: 'decl-keep', name: '保留', schedule: { cron: '0 9 * * *' }, payload: { kind: 'notify', text: 'a' } },
      { name: '坏的' },
    ],
  }, { now: () => new Date(nowMs) })
  await second.ready

  // Starts, keeps the valid declaration live, and does not prune the missing one.
  assert.notEqual(second.scheduler.armedDeadline(), null)
  assert.deepEqual(second.scheduler.listJobs().map((job) => job.id).sort(), ['decl-drop', 'decl-keep'])
  assert.equal(second.scheduler.getJob('decl-keep').enabled, true)
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /jobs\[1\]/u)
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /本轮不清理/u)
  second.stop()
})

test('apply: an invalid config is marked degraded and does not prune declared jobs', async () => {
  // A typo elsewhere makes parseConfig fall back to defaults; that reads as
  // "no declared jobs", which must not be allowed to delete a working task.
  const { degraded } = parseConfig({ pollSeconds: 'not-a-number', jobs: [] })
  assert.equal(degraded, true)

  const removed = []
  const logger = fakeLogger()
  const scheduler = {
    listJobs: () => [{ id: 'decl-survivor', declared: true }, { id: 'imc-manual' }],
    getJob: () => undefined,
    upsertJob: async () => {},
    removeJob: async (id) => { removed.push(id); return true },
  }
  const applied = await applyDeclaredJobs(scheduler, { jobs: [], timezone: 'Asia/Shanghai' }, logger, new Date(), { prune: false })
  assert.equal(applied, 0)
  assert.deepEqual(removed, [])
  assert.match(logger.lines.warn.join('\n'), /配置不完整.*不清理/u)
})

test('apply: the removed catchUp setting warns and is ignored', async () => {
  const dir = await tempDir()
  const ctx = fakeCtx()
  const runtime = startPlugin(ctx, { stateDir: dir, catchUp: 'once' }, { now: () => new Date() })
  await runtime.ready
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /catchUp 已移除/u)
  assert.equal(runtime.config.catchUp, undefined)
  runtime.stop()
})

test('apply: an invalid config fails the row instead of silently using defaults', async () => {
  const dir = await tempDir()
  const ctx = fakeCtx()
  assert.throws(
    () => startPlugin(ctx, { stateDir: dir, pollSeconds: 'not-a-number', activeHours: 'nope' }),
    (error) => error.code === 'config-invalid' && /pollSeconds/.test(error.message) && /activeHours/u.test(error.message),
  )
  // apply() rethrows config errors so the Loader marks this row failed...
  assert.throws(() => apply(ctx, { stateDir: dir, pollSeconds: 'not-a-number' }), (error) => error.code === 'config-invalid')
})

test('effect: the registered disposer stops polling', async () => {
  const dir = await tempDir()
  const ctx = fakeCtx()
  const runtime = startPlugin(ctx, { stateDir: dir }, { now: () => new Date() })
  await runtime.ready
  assert.equal(typeof ctx.effects[0], 'function')
  const disposer = ctx.effects[0]()
  assert.equal(typeof disposer, 'function')
  assert.doesNotThrow(() => disposer())
})

test('apply: exported entry never throws even without a usable context', () => {
  assert.doesNotThrow(() => apply({}, {}))
})

function agentHarness() {
  const listeners = new Set()
  const sessions = new Map()
  let counter = 0

  const emit = (sessionId, event) => {
    for (const listener of [...listeners]) listener({ id: sessionId }, event)
  }

  function makeAgent(sessionId) {
    const agent = {
      session: { id: sessionId },
      status: 'idle',
      followup(message) {
        setTimeout(() => {
          emit(sessionId, { type: 'turn/start', data: { turn: 1 } })
          emit(sessionId, { type: 'user/message', data: { id: message.id, role: 'user', content: message.content, source: message.source } })
          emit(sessionId, {
            type: 'assistant/message',
            data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '汇总结果：三条要闻' }] } },
          })
          emit(sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
        }, 0)
      },
    }
    return agent
  }

  const controller = {
    async create() {
      const sessionId = `session-${++counter}`
      const agent = makeAgent(sessionId)
      sessions.set(sessionId, agent)
      return { sessionId, agentPreset: 'standard' }
    },
    async selectModel(request) { return { selected: request } },
    async resolveAgent(sessionId) {
      const agent = sessions.get(sessionId)
      return agent === undefined
        ? { error: Object.assign(new Error('not found'), { code: 'session/not-found' }) }
        : { agent }
    },
  }

  return {
    services: { sessionController: controller },
    on: (name, handler) => {
      if (name !== 'session/event') return () => {}
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    sessions,
  }
}

test('apply: an agent job runs a turn, delivers the answer and remembers the session', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  const agents = agentHarness()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({
    services: { dshIm: dshIm.service, ...agents.services },
    on: agents.on,
  })

  const runtime = startPlugin(ctx, {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-news',
      name: '新闻汇总',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'agent', prompt: '汇总今天的重点新闻' },
      deliver: 'always',
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.equal(runtime.agent.available, true)

  nowMs += 61_000
  const tick = await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.deepEqual(tick.fired.map((entry) => entry.jobId), ['decl-news'])
  assert.equal(dshIm.sent.length, 1)
  assert.equal(dshIm.sent[0].text, '汇总结果：三条要闻')

  const job = runtime.scheduler.getJob('decl-news')
  assert.equal(job.task.sessionId, 'session-1')
  assert.equal(job.task.runs, 1)

  const runs = await runtime.store.readRuns({ limit: 5 })
  assert.equal(runs[0].mode, 'agent')
  assert.equal(runs[0].result.kind, 'ok')
  assert.equal(runs[0].sessionId, 'session-1')
  assert.equal(runs[0].turn, 1)
  runtime.stop()
})

test('apply: agent payload with deliver "never" records the answer without sending', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  const agents = agentHarness()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({ services: { dshIm: dshIm.service, ...agents.services }, on: agents.on })

  const runtime = startPlugin(ctx, {
    stateDir: dir,
    jobs: [{
      id: 'decl-quiet',
      name: '静默汇总',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'agent', prompt: 'quiet please' },
      deliver: 'never',
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  nowMs += 61_000
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.equal(dshIm.sent.length, 0)
  const runs = await runtime.store.readRuns({ limit: 5 })
  assert.equal(runs[0].deliver.status, 'skipped')
  assert.match(runs[0].textTail, /汇总结果/u)
  runtime.stop()
})


test('apply: a long body is handed to dsh-im whole (no pre-chunking)', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({ service: dshIm.service })
  const body = 'x'.repeat(3_000)

  const runtime = startPlugin(ctx, {
    stateDir: dir,
    maxNotifyChars: 5_000,
    jobs: [{
      id: 'decl-long',
      name: '长文',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'notify', text: body },
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  nowMs += 61_000
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.equal(dshIm.sent.length, 1, 'one send call, dsh-im owns the chunking')
  assert.equal(dshIm.sent[0].text.length, 3_000)
  runtime.stop()
})

test('apply: delivery keeps working after the chat session is rebound (/new)', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({ service: dshIm.service })

  const runtime = startPlugin(ctx, {
    stateDir: dir,
    jobs: [{
      id: 'decl-rebind',
      name: '斜杠新会话后仍推送',
      schedule: { cron: '0 9 * * *' },
      payload: { kind: 'notify', text: '仍然送达' },
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  // Simulate `/new`: the harness session is no longer the chat binding, so the
  // reverse lookup stops answering. Delivery must not depend on it.
  dshIm.service.describeConversation = async () => null

  nowMs = Date.parse('2026-11-20T09:00:30+08:00')
  await runtime.scheduler.tick()
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.equal(dshIm.sent.length, 1)
  assert.equal(dshIm.sent[0].targetId, 'cron-1')
  runtime.stop()
})


test('apply: native schedule tools are denied for IM-bound agents only', async () => {
  const dir = await tempDir()
  const restricted = []
  const dshIm = fakeDshIm()
  dshIm.service.describeConversationSync = (sessionId) => (
    sessionId === 'session-im' ? { channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1' } : null
  )
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, { stateDir: dir }, { now: () => new Date() })
  await runtime.ready

  const agent = (sessionId) => ({
    session: { id: sessionId },
    ctx: { tools: { restrict: (filter) => restricted.push({ sessionId, filter }) } },
  })
  ctx.emit('agent/created', { agent: agent('session-im'), source: 'fresh' })
  ctx.emit('agent/created', { agent: agent('session-web'), source: 'fresh' })

  assert.equal(restricted.length, 1)
  assert.equal(restricted[0].sessionId, 'session-im')
  assert.deepEqual(restricted[0].filter.deny, ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'])
  runtime.stop()
})

test('apply: hideNativeSchedule=false leaves the native tools to IM sessions', async () => {
  const dir = await tempDir()
  const restricted = []
  const dshIm = fakeDshIm()
  dshIm.service.describeConversationSync = () => ({ channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1' })
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, { stateDir: dir, hideNativeSchedule: false }, { now: () => new Date() })
  await runtime.ready

  ctx.emit('agent/created', {
    agent: { session: { id: 'session-im' }, ctx: { tools: { restrict: (filter) => restricted.push(filter) } } },
  })
  // Neither layer acts: no restrict at creation, and the guard passes the call on.
  assert.equal(restricted.length, 0)

  const next = async () => ({ content: [{ type: 'text', text: 'ran' }] })
  const allowed = await ctx.dispatch(
    'tools/execute',
    { name: 'schedule_create', agent: { session: { id: 'session-im' } } },
    next,
  )
  assert.equal(allowed.isError, undefined)
  assert.equal(allowed.content[0].text, 'ran')
  runtime.stop()
})

test('apply: an agent without a scoped tools service does not break creation', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  dshIm.service.describeConversationSync = () => ({ chatType: 'dm' })
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, { stateDir: dir }, { now: () => new Date() })
  await runtime.ready
  assert.doesNotThrow(() => ctx.emit('agent/created', { agent: { session: { id: 'session-1' } } }))
  runtime.stop()
})


test('guard: native schedule calls from an IM session are blocked with an imcron hint', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  // The live sync memo can be cold for a resumed session; the async lookup is
  // the authoritative answer and must be enough on its own.
  dshIm.service.describeConversationSync = () => null
  dshIm.service.describeConversation = async (sessionId) => (
    sessionId === 'session-im' ? { channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1' } : null
  )
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, { stateDir: dir }, { now: () => new Date() })
  await runtime.ready

  const calls = []
  const next = async () => { calls.push('next'); return { content: [{ type: 'text', text: 'ran' }] } }
  const blocked = await ctx.dispatch(
    'tools/execute',
    { name: 'schedule_create', agent: { session: { id: 'session-im' } } },
    next,
  )
  assert.equal(calls.length, 0, 'the native tool must not run')
  assert.equal(blocked.isError, true)
  assert.match(blocked.content[0].text, /imcron_remind/u)

  const allowed = await ctx.dispatch(
    'tools/execute',
    { name: 'schedule_create', agent: { session: { id: 'session-web' } } },
    next,
  )
  assert.equal(calls.length, 1, 'web sessions keep the native tool')
  assert.equal(allowed.content[0].text, 'ran')

  const other = await ctx.dispatch(
    'tools/execute',
    { name: 'bash', agent: { session: { id: 'session-im' } } },
    next,
  )
  assert.equal(calls.length, 2, 'unrelated tools are untouched')
  assert.equal(other.content[0].text, 'ran')
  runtime.stop()
})


test('apply: the channel is resolved lazily when dsh-im appears after boot', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  const services = {}
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({ services })
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    jobs: [{
      id: 'decl-late',
      name: '晚到的渠道',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'notify', text: '渠道稍后才就绪' },
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.equal(ctx.provided.get('imCron').available, false)

  // dsh-im's own async apply finishes after ours: the service shows up late.
  services.dshIm = dshIm.service

  nowMs += 61_000
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.equal(dshIm.sent.length, 1)
  assert.equal(dshIm.sent[0].text, '渠道稍后才就绪')
  assert.equal(ctx.provided.get('imCron').available, true)
  runtime.stop()
})

test('apply: the IM schedule guard works even when dsh-im resolves late', async () => {
  const dir = await tempDir()
  const dshIm = fakeDshIm()
  dshIm.service.describeConversationSync = () => null
  dshIm.service.describeConversation = async () => ({ chatType: 'dm' })
  const services = {}
  const ctx = fakeCtx({ services })
  const runtime = startPlugin(ctx, { stateDir: dir }, { now: () => new Date() })
  await runtime.ready
  services.dshIm = dshIm.service

  const next = async () => ({ content: [{ type: 'text', text: 'ran' }] })
  const blocked = await ctx.dispatch(
    'tools/execute',
    { name: 'schedule_create', agent: { session: { id: 'session-im' } } },
    next,
  )
  assert.equal(blocked.isError, true)
  runtime.stop()
})

test('plugin: the default task-session and script directories exist after startup', async () => {
  const dir = await tempDir()
  const runtime = startPlugin(fakeCtx(), { stateDir: dir })
  try {
    assert.ok((await stat(join(dir, 'agent'))).isDirectory())
    assert.ok((await stat(join(dir, 'workspace'))).isDirectory())
  } finally {
    runtime.stop()
  }
})

test('plugin: a configured script directory is not created at startup', async () => {
  const dir = await tempDir()
  const custom = join(dir, 'custom-scripts')
  const runtime = startPlugin(fakeCtx(), { stateDir: dir, scriptDir: custom })
  try {
    await assert.rejects(() => stat(custom), (error) => error.code === 'ENOENT')
  } finally {
    runtime.stop()
  }
})

test('plugin config: allowGroup defaults to off and stays live through the Loader reference', () => {
  // Every field the plugin acts on is declared in the Loader schema, so the
  // Loader (and the plugin page) can see it instead of letting it pass through
  // unvalidated.
  for (const key of Object.keys(DEFAULT_CONFIG)) assert.ok(Object.hasOwn(Config.dict, key), `${key} must be declared`)

  const accepted = Config['~standard'].validate({ stateDir: '/tmp/state', timezone: 'Asia/Shanghai' })
  assert.equal(accepted.issues, undefined)
  assert.equal(accepted.value.allowGroup.get(), false)
  assert.equal(accepted.value.hideNativeSchedule.get(), true)
  assert.equal(accepted.value.pollSeconds, 30)
  assert.equal(accepted.value.agent.maxConcurrent, 2)
  assert.notEqual(Config['~standard'].validate({ pollSeconds: 'not-a-number' }).issues, undefined)
  // The partial schema must not drop the row's other keys.
  assert.equal(accepted.value.stateDir, '/tmp/state')
  assert.equal(typeof accepted.value.allowGroup.get, 'function')

  // A resolved config carries the switch as a reference; parseConfig snapshots
  // the value read at startup.
  assert.equal(parseConfig({}).config.allowGroup, false)
  assert.equal(parseConfig({ allowGroup: { get: () => true } }).config.allowGroup, true)
  assert.equal(parseConfig({}).config.hideNativeSchedule, true)
  assert.equal(parseConfig({ hideNativeSchedule: { get: () => false } }).config.hideNativeSchedule, false)
})

test('script grants: a turn start gives the live chat session its own directory', async () => {
  const listeners = new Map()
  const registrations = []
  const releases = []
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler)
      return () => listeners.delete(name)
    },
    get: (name) => (name === 'sandboxPolicy'
      ? {
        registerWritableRoot(session, dir) {
          registrations.push({ sessionId: session.id, dir })
          const dispose = () => releases.push(dir)
          return dispose
        },
      }
      : undefined),
  }
  const channel = {
    describeConversationSync: () => ({ chatType: 'dm' }),
    describeConversation: async () => ({ chatType: 'dm' }),
    describeTarget: async () => ({
      botId: 'bot-1', targetId: 'cron-1', channel: 'qq', chatType: 'dm', botChatUid: 'bot-1:cron-1',
    }),
  }
  const targetSettings = { list: () => [{}], get: () => ({ scriptDir: '/own-scripts' }) }
  const grants = installScriptDirGrants(ctx, channel, targetSettings, null)

  await listeners.get('session/event')({ id: 'session-1' }, { type: 'turn/start' })
  assert.deepEqual(registrations, [{ sessionId: 'session-1', dir: '/own-scripts' }])
  // A second turn re-registers only when the directory changed.
  await listeners.get('session/event')({ id: 'session-1' }, { type: 'turn/start' })
  assert.equal(registrations.length, 1)
  // Other events are ignored entirely.
  await listeners.get('session/event')({ id: 'session-1' }, { type: 'assistant/message' })
  assert.equal(registrations.length, 1)

  grants.dispose()
  assert.deepEqual(releases, ['/own-scripts'])
})

test('script grants: nothing is registered while no target has a directory', async () => {
  const listeners = new Map()
  const registrations = []
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler)
      return () => {}
    },
    get: () => ({
      registerWritableRoot(session, dir) {
        registrations.push({ sessionId: session.id, dir })
        return () => {}
      },
    }),
  }
  const channel = {
    describeConversationSync: () => ({ chatType: 'dm' }),
    describeConversation: async () => ({ chatType: 'dm' }),
    describeTarget: async () => ({ botId: 'b', targetId: 't', channel: 'qq', chatType: 'dm' }),
  }
  installScriptDirGrants(ctx, channel, { list: () => [], get: () => undefined }, null)
  await listeners.get('session/event')({ id: 'session-1' }, { type: 'turn/start' })
  assert.deepEqual(registrations, [])
})

test('apply: a plugin stopped before init finishes never runs a declared job', async () => {
  const dir = await tempDir()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx()
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-late',
      name: '迟到',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'notify', text: 'x' },
    }],
  }, { now: () => new Date(nowMs) })

  runtime.stop()
  await runtime.ready
  nowMs += 61_000
  const outcome = await runtime.scheduler.tick()
  assert.deepEqual(outcome.fired, [])
  assert.equal((await runtime.store.readRuns({ limit: 5 })).length, 0)
})

test('script grants: clearing the directory revokes a live grant', async () => {
  const listeners = new Map()
  const registrations = []
  const releases = []
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler)
      return () => listeners.delete(name)
    },
    get: (name) => (name === 'sandboxPolicy'
      ? {
        registerWritableRoot(session, dir) {
          registrations.push(dir)
          return () => releases.push(dir)
        },
      }
      : undefined),
  }
  const channel = {
    describeConversationSync: () => ({ chatType: 'dm' }),
    describeConversation: async () => ({ chatType: 'dm' }),
    describeTarget: async () => ({
      botId: 'bot-1', targetId: 'cron-1', channel: 'qq', chatType: 'dm', botChatUid: 'bot-1:cron-1',
    }),
  }
  let entry = { scriptDir: '/own-scripts' }
  const targetSettings = { list: () => [entry], get: () => entry }
  const grants = installScriptDirGrants(ctx, channel, targetSettings, null)

  await listeners.get('session/event')({ id: 'session-1' }, { type: 'turn/start' })
  assert.deepEqual(registrations, ['/own-scripts'])

  // The page clears the directory: the next turn must hand the grant back
  // instead of leaving it active until a restart.
  entry = {}
  await listeners.get('session/event')({ id: 'session-1' }, { type: 'turn/start' })
  assert.deepEqual(releases, ['/own-scripts'])
  grants.dispose()
})

test('apply: a declared command job resolves a bare script name in the workspace', async () => {
  const dir = await tempDir()
  await helloScript(dir)
  const dshIm = fakeDshIm()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    pollSeconds: 30,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-rel',
      name: '相对脚本',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'command', script: 'hello.sh' },
      deliver: 'always',
      target: { botId: 'bot-1', targetId: 'cron-1' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  nowMs += 61_000
  await runtime.scheduler.tick()
  await runtime.scheduler.settle()
  assert.equal(dshIm.sent.length, 1)
  assert.equal(dshIm.sent[0].text, '任务输出')
})

test('apply: a declared command job outside the script directory is skipped', async () => {
  const dir = await tempDir()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  const ctx = fakeCtx()
  const runtime = startPlugin(ctx, {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
    jobs: [{
      id: 'decl-outside',
      name: '越界脚本',
      schedule: { at: iso(nowMs + 60_000) },
      payload: { kind: 'command', script: '/bin/sh' },
    }],
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.equal(runtime.scheduler.listJobs().length, 0)
  assert.match(ctx.loggerObj.lines.warn.join('\n'), /脚本不可用/u)
})

function legacyJob(nowMs, overrides = {}) {
  return {
    id: 'imc-old',
    name: '老任务',
    schedule: { kind: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' },
    payload: { kind: 'notify', text: 'x' },
    deliver: 'never',
    enabled: true,
    createdAt: new Date(nowMs).toISOString(),
    target: { botId: 'bot-1', targetId: 'cron-1', channel: 'qq' },
    ...overrides,
  }
}

test('apply: startup backfill learns the chat type of an older task', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, jobs: [legacyJob(nowMs)] }))
  const dshIm = fakeDshIm()
  dshIm.service.listTargets = async (botId) => ({
    botId,
    channel: 'qq',
    targets: [{ targetId: 'cron-1', kind: 'group', route: { groupOpenId: 'G' } }],
  })
  const ctx = fakeCtx({ service: dshIm.service })
  const runtime = startPlugin(ctx, { stateDir: dir, timezone: 'Asia/Shanghai' }, { now: () => new Date(nowMs) })
  await runtime.ready
  assert.equal(runtime.scheduler.getJob('imc-old').target.chatType, 'group')
})

test('apply: startup backfill is skipped when dsh-im never arrives', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, jobs: [legacyJob(nowMs)] }))
  const runtime = startPlugin(fakeCtx(), { stateDir: dir, timezone: 'Asia/Shanghai' }, { now: () => new Date(nowMs) })
  await runtime.ready
  assert.equal(runtime.scheduler.getJob('imc-old').target.chatType, undefined)
})

test('apply: a group task stops at fire time when its switch is off', async () => {
  const dir = await tempDir()
  let nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  await writeFile(join(dir, 'state.json'), JSON.stringify({
    version: 1,
    jobs: [legacyJob(nowMs, {
      schedule: { kind: 'at', at: new Date(nowMs + 60_000).toISOString(), timezone: 'Asia/Shanghai' },
      deliver: 'always',
      target: { botId: 'bot-1', targetId: 'cron-1', channel: 'qq', chatType: 'group' },
    })],
  }))
  const dshIm = fakeDshIm()
  const runtime = startPlugin(fakeCtx({ service: dshIm.service }), {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
    allowGroup: false,
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  nowMs += 61_000
  const outcome = await runtime.scheduler.tick()
  assert.deepEqual(outcome.fired, [])
  assert.deepEqual(outcome.skipped.map((entry) => entry.reason), ['group-disabled'])
  assert.equal(dshIm.sent.length, 0)
  assert.equal((await runtime.store.readRuns({ limit: 5 })).length, 0)
  // A one-shot caught by the switch is finished, not postponed.
  assert.notEqual(runtime.scheduler.getJob('imc-old').endedAt, undefined)
})

test('channel: a replaced dsh-im service is used without a restart', async () => {
  // A GUI update reloads dsh-im in place: the service is provided again and the
  // previous instance is disposed. A cached adapter would keep the dead one.
  const services = {}
  const seen = []
  const fake = (name, describe) => ({
    contractVersion: 1,
    send: async () => { seen.push(name) },
    describeConversation: describe,
    describeConversationSync: () => null,
    createTarget: async () => {},
    listTargets: async () => [],
  })
  services.dshIm = fake('old', async () => null)
  const ctx = { get: (name) => services[name] }
  const channel = createLazyChannel(ctx, { channel: 'dshIm' }, null)

  await channel.send({ target: { botId: 'b', targetId: 't' } }, 'x')
  assert.equal(await channel.describeTarget('session-1'), null)

  services.dshIm = fake('new', async () => ({ channel: 'qq', botId: 'b', chatType: 'dm', senderId: 'U1' }))
  assert.equal(channel.available, true)
  await channel.send({ target: { botId: 'b', targetId: 't' } }, 'x')
  const resolved = await channel.describeTarget('session-1')
  assert.equal(resolved.botId, 'b')
  assert.match(resolved.targetId, /^cron-/u)
  assert.deepEqual(seen, ['old', 'new'])
})

test('channel: onAvailable fires when dsh-im appears, and immediately when ready', async () => {
  const services = {}
  const ctx = { get: (name) => services[name] }
  const channel = createLazyChannel(ctx, { channel: 'dshIm' }, null)
  assert.equal(channel.available, false)
  let hits = 0
  channel.onAvailable(() => { hits += 1 })
  assert.equal(hits, 0)

  services.dshIm = {
    contractVersion: 1,
    send() {},
    describeConversation() {},
    createTarget() {},
    listTargets() {},
  }
  assert.equal(channel.available, true)
  assert.equal(hits, 1)
  channel.onAvailable(() => { hits += 1 })
  assert.equal(hits, 2)
})

test('apply: chat types are backfilled when dsh-im appears after startup', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, jobs: [legacyJob(nowMs)] }))
  const services = {}
  const runtime = startPlugin(fakeCtx({ services }), {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  // The ready chain ran before dsh-im answered.
  assert.equal(runtime.scheduler.getJob('imc-old').target.chatType, undefined)

  const dshIm = fakeDshIm()
  dshIm.service.listTargets = async (botId) => ({
    botId,
    channel: 'qq',
    targets: [{ targetId: 'cron-1', kind: 'group', route: { groupOpenId: 'G' } }],
  })
  services.dshIm = dshIm.service
  // Any channel use probes the backend; the hook then fills what it can.
  assert.equal(runtime.channel.available, true)
  await new Promise((resolve) => { setTimeout(resolve, 25) })
  assert.equal(runtime.scheduler.getJob('imc-old').target.chatType, 'group')
})

test('apply: a channel that answers during startup still gets its backfill', async () => {
  const dir = await tempDir()
  const nowMs = Date.parse('2026-11-20T01:00:00+08:00')
  await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, jobs: [legacyJob(nowMs)] }))
  const dshIm = fakeDshIm()
  dshIm.service.listTargets = async (botId) => ({
    botId,
    channel: 'qq',
    targets: [{ targetId: 'cron-1', kind: 'group', route: { groupOpenId: 'G' } }],
  })
  // dsh-im is already there when the plugin applies: the hook fires before the
  // ready chain has loaded the state.
  const runtime = startPlugin(fakeCtx({ service: dshIm.service }), {
    stateDir: dir,
    timezone: 'Asia/Shanghai',
  }, { now: () => new Date(nowMs) })

  await runtime.ready
  assert.equal(runtime.scheduler.getJob('imc-old').target.chatType, 'group')
})
