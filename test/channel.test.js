import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDshImChannel, probeDshIm, routeForConversation } from '../channel/dsh-im.js'
import { backendFor } from '../channel/index.js'
import { deliveryOutcome } from '../channel/contract.js'
import { createLazyChannel } from '../index.js'
import { SUPPORTED_CHANNELS } from '../config.js'

function fakeService(overrides = {}) {
  const calls = { send: [], createTarget: [], listTargets: [] }
  const service = {
    contractVersion: 1,
    async send(botId, targetId, text, options) {
      calls.send.push({ botId, targetId, text, options })
      return { sent: true }
    },
    async describeConversation() {
      return { channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1' }
    },
    async listTargets(botId) {
      calls.listTargets.push(botId)
      // The live `dshIm` service unwraps deliveryService.listTargets and
      // returns the plain array; the wrapper shape is covered by its own test.
      return []
    },
    async createTarget(botId, target) {
      calls.createTarget.push({ botId, target })
      return target
    },
    ...overrides,
  }
  return { service, calls }
}

test('probe: a complete contract is available', () => {
  const { service } = fakeService()
  const result = probeDshIm({ get: () => service }, { channel: 'dshIm' })
  assert.equal(result.available, true)
})

test('probe: missing service or method is reported, not thrown', () => {
  assert.deepEqual(probeDshIm({ get: () => undefined }, {}), { available: false, reason: 'service-missing' })
  const { service } = fakeService({ send: undefined })
  const result = probeDshIm({ get: () => service }, {})
  assert.equal(result.available, false)
  assert.match(result.reason, /missing:send/u)
  assert.equal(probeDshIm({ get: () => ({ ...service, contractVersion: 0 }) }, {}).available, false)
})

test('resolveTarget: private chat uses senderId, not chatId', async () => {
  const { service, calls } = fakeService()
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-1', { jobName: '日报' })
  assert.equal(target.botId, 'bot-1')
  assert.match(target.targetId, /^cron-[0-9a-f]{12}$/u)
  assert.equal(calls.createTarget.length, 1)
  assert.equal(calls.createTarget[0].target.kind, 'user')
  assert.deepEqual(calls.createTarget[0].target.route, { userOpenId: 'OPENID-1' })
  assert.equal(calls.createTarget[0].target.name, '定时任务 日报')
})

test('resolveTarget: group chat uses chatId as groupOpenId', async () => {
  const { service, calls } = fakeService({
    async describeConversation() {
      return { channel: 'qq', botId: 'bot-1', chatType: 'group', chatId: 'GROUP-1', senderId: 'MEMBER' }
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-1', { allowGroup: true })
  assert.equal(target.chatType, 'group')
  assert.equal(calls.createTarget[0].target.kind, 'group')
  assert.deepEqual(calls.createTarget[0].target.route, { groupOpenId: 'GROUP-1' })
})

test('routes: every supported channel maps a direct chat to its dsh-im route', () => {
  const expected = {
    qq: { userOpenId: 'U-1' },
    feishu: { openId: 'U-1' },
    weixin: { toUserId: 'U-1' },
    dingtalk: { userId: 'U-1' },
    wecom: { chatId: 'U-1' },
  }
  for (const channel of SUPPORTED_CHANNELS) {
    const located = routeForConversation({ channel, botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'U-1' })
    assert.equal(located.kind, 'user', channel)
    assert.deepEqual(located.route, expected[channel], channel)
    assert.equal(located.channel, channel)
    assert.equal(located.chatType, 'dm')
  }
})

test('routes: group chats map to the group route where the channel supports one', () => {
  assert.deepEqual(routeForConversation({ channel: 'qq', botId: 'b', chatType: 'group', chatId: 'G' }).route, { groupOpenId: 'G' })
  assert.deepEqual(routeForConversation({ channel: 'feishu', botId: 'b', chatType: 'group', chatId: 'G' }).route, { chatId: 'G' })
  assert.deepEqual(routeForConversation({ channel: 'dingtalk', botId: 'b', chatType: 'group', chatId: 'G' }).route, { openConversationId: 'G' })
  assert.deepEqual(routeForConversation({ channel: 'wecom', botId: 'b', chatType: 'group', chatId: 'G' }).route, { chatId: 'G' })
})

test('routes: unsupported channel × chat-type combinations are explicit errors', () => {
  assert.throws(
    () => routeForConversation({ channel: 'weixin', botId: 'b', chatType: 'group', chatId: 'G' }),
    (error) => error.code === 'channel-unsupported',
  )
  assert.throws(
    () => routeForConversation({ channel: 'slack', botId: 'b', chatType: 'dm', senderId: 'U' }, { allowChannels: [...SUPPORTED_CHANNELS, 'slack'] }),
    (error) => error.code === 'channel-unsupported',
  )
})

test('routes: a thread and unknown chat types are rejected before addressing', () => {
  assert.throws(
    () => routeForConversation({ channel: 'feishu', botId: 'b', chatType: 'thread', chatId: 'G', threadId: 'T' }),
    (error) => error.code === 'thread-unsupported',
  )
  assert.throws(
    () => routeForConversation({ channel: 'qq', botId: 'b', chatType: 'channel' }),
    (error) => error.code === 'unsupported-chat-type',
  )
})

test('routes: allowChannels and allowGroup still gate creation', () => {
  assert.throws(
    () => routeForConversation({ channel: 'feishu', botId: 'b', chatType: 'dm', senderId: 'U' }, { allowChannels: ['qq'] }),
    (error) => error.code === 'channel-disabled',
  )
  assert.throws(
    () => routeForConversation({ channel: 'qq', botId: 'b', chatType: 'group', chatId: 'G' }, { allowGroup: false }),
    (error) => error.code === 'group-disabled',
  )
  assert.throws(
    () => routeForConversation({ channel: 'qq', botId: 'b', chatType: 'dm', chatId: null, senderId: '' }),
    (error) => error.code === 'no-address',
  )
})

test('resolveTarget: a Feishu direct chat creates the openId route', async () => {
  const { service, calls } = fakeService({
    async describeConversation() {
      return { channel: 'feishu', botId: 'bot-fs', chatType: 'dm', chatId: null, senderId: 'ou_user' }
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-fs', { jobName: '日报' })
  assert.equal(target.channel, 'feishu')
  assert.equal(calls.createTarget[0].target.kind, 'user')
  assert.deepEqual(calls.createTarget[0].target.route, { openId: 'ou_user' })
  assert.match(target.targetId, /^cron-[0-9a-f]{12}$/u)
})

test('resolveTarget: a Feishu group creates the chatId route, not a topic', async () => {
  const { service, calls } = fakeService({
    async describeConversation() {
      return { channel: 'feishu', botId: 'bot-fs', chatType: 'group', chatId: 'oc_group', senderId: null }
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-fs-group', { jobName: '日报' })
  assert.equal(target.channel, 'feishu')
  assert.equal(target.chatType, 'group')
  assert.equal(calls.createTarget[0].target.kind, 'group')
  assert.deepEqual(calls.createTarget[0].target.route, { chatId: 'oc_group' })
})

test('describeTarget: a deleted target falls back to the canonical id', async () => {
  const { service } = fakeService({ async listTargets() { return [] } })
  const channel = createDshImChannel(service)
  const target = await channel.describeTarget('session-1')
  assert.equal(target.botId, 'bot-1')
  assert.equal(target.channel, 'qq')
  assert.match(target.targetId, /^cron-[0-9a-f]{12}$/u)
})

test('describeTarget: an existing target keeps its saved id', async () => {
  const { service } = fakeService({
    async listTargets() {
      return [{ targetId: 'cron-existing', kind: 'user', route: { userOpenId: 'OPENID-1' } }]
    },
  })
  const channel = createDshImChannel(service)
  assert.equal((await channel.describeTarget('session-1')).targetId, 'cron-existing')
})

test('resolveTarget: an existing target is reused without creating another', async () => {
  const { service, calls } = fakeService({
    async listTargets(botId) {
      calls.listTargets.push(botId)
      return [{ targetId: 'cron-existing', kind: 'user', route: { userOpenId: 'OPENID-1' }, sessionSync: { enabled: false, state: 'off' } }]
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-1')
  assert.equal(target.targetId, 'cron-existing')
  assert.equal(calls.createTarget.length, 0)
})

test('resolveTarget: target-conflict is recovered by re-reading', async () => {
  let listCalls = 0
  const { service } = fakeService({
    async listTargets(botId) {
      listCalls += 1
      return listCalls === 1 ? [] : [{ targetId: 'cron-raced', kind: 'user', route: { userOpenId: 'OPENID-1' } }]
    },
    async createTarget() {
      const error = new Error('Target already exists')
      error.code = 'target-conflict'
      throw error
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-1')
  // Two listTargets calls: the pre-create check and the conflict re-read.
  assert.equal(listCalls, 2)
  // The re-read adopts the target that already holds this route.
  assert.equal(target.targetId, 'cron-raced')
})

test('resolveTarget: non-IM session and disabled group are explicit errors', async () => {
  const { service } = fakeService({ async describeConversation() { return null } })
  const channel = createDshImChannel(service)
  await assert.rejects(() => channel.resolveTarget('web-session'), (error) => error.code === 'not-an-im-session')

  const group = fakeService({
    async describeConversation() {
      return { channel: 'qq', botId: 'bot-1', chatType: 'group', chatId: 'GROUP-1', senderId: null }
    },
  })
  await assert.rejects(
    () => createDshImChannel(group.service).resolveTarget('session-1', { allowGroup: false }),
    (error) => error.code === 'group-disabled',
  )
})

test('send: success, pending and terminal codes are mapped', async () => {
  const job = { target: { botId: 'bot-1', targetId: 'cron-1' } }
  const ok = createDshImChannel(fakeService().service)
  assert.deepEqual(await ok.send(job, 'hi'), { status: 'sent' })

  const offline = createDshImChannel(fakeService({
    async send() { const error = new Error('offline'); error.code = 'bot-not-connected'; throw error },
  }).service)
  assert.deepEqual(await offline.send(job, 'hi'), { status: 'pending', code: 'transient', detail: 'bot-not-connected' })

  const unknown = createDshImChannel(fakeService({
    async send() { const error = new Error('gone'); error.code = 'unknown-target'; throw error },
  }).service)
  assert.deepEqual(await unknown.send(job, 'hi'), { status: 'failed', code: 'target-invalid', detail: 'unknown-target' })
})

test('send: a job without a frozen target is skipped, never thrown', async () => {
  const channel = createDshImChannel(fakeService().service)
  assert.deepEqual(await channel.send({}, 'hi'), { status: 'failed', code: 'permanent', detail: 'no-target' })
})

test('channel: the synchronous conversation lookup is exposed when supported', async () => {
  const { service } = fakeService({ describeConversationSync: () => ({ chatType: 'dm' }) })
  const channel = createDshImChannel(service)
  assert.deepEqual(channel.describeConversationSync('session-1'), { chatType: 'dm' })
  assert.equal(channel.describeConversationSync(''), null)

  const bare = createDshImChannel(fakeService().service)
  assert.equal(bare.describeConversationSync('session-1'), null)
})


test('channel: the async conversation lookup is exposed', async () => {
  const { service } = fakeService()
  const channel = createDshImChannel(service)
  assert.deepEqual(await channel.describeConversation('session-1'), {
    channel: 'qq', botId: 'bot-1', chatType: 'dm', chatId: null, senderId: 'OPENID-1',
  })
  assert.equal(await channel.describeConversation(''), null)
  const broken = createDshImChannel(fakeService({
    async describeConversation() { throw new Error('down') },
  }).service)
  assert.equal(await broken.describeConversation('session-1'), null)
})


test('channel: the { targets } wrapper shape is accepted too', async () => {
  const { service } = fakeService({
    async listTargets(botId) {
      return { botId, channel: 'qq', targets: [{ targetId: 'cron-wrapped', kind: 'user', route: { userOpenId: 'OPENID-1' } }] }
    },
  })
  const channel = createDshImChannel(service)
  const target = await channel.resolveTarget('session-1')
  assert.equal(target.targetId, 'cron-wrapped')
})

test('channel: every target carries the plugin-wide botChatUid', async () => {
  const channel = createDshImChannel(fakeService().service)
  const resolved = await channel.resolveTarget('session-1', { jobName: '日报' })
  assert.equal(resolved.botChatUid, `bot-1:${resolved.targetId}`)
  const described = await channel.describeTarget('session-1')
  assert.equal(described.botChatUid, resolved.botChatUid)
})

test('channel: a refused markdown payload becomes a format outcome', async () => {
  const channel = createDshImChannel(fakeService({
    async send() { const error = new Error('refused'); error.code = 'delivery-failed'; throw error },
  }).service)
  assert.deepEqual(await channel.send({ target: { botId: 'bot-1', targetId: 'cron-1' } }, 'hi'), {
    status: 'failed', code: 'format', detail: 'delivery-failed',
  })
})

test('contract: delivery outcomes stay inside the normalized vocabulary', () => {
  assert.deepEqual(deliveryOutcome('sent'), { status: 'sent' })
  assert.deepEqual(deliveryOutcome('pending', 'transient'), { status: 'pending', code: 'transient' })
  assert.deepEqual(deliveryOutcome('failed', 'target-invalid', 'unknown-target'), {
    status: 'failed', code: 'target-invalid', detail: 'unknown-target',
  })
  // A backend that invents a code must not make job.js retry forever.
  assert.deepEqual(deliveryOutcome('failed', 'made-up'), { status: 'failed', code: 'permanent' })
  assert.deepEqual(deliveryOutcome('weird'), { status: 'failed', code: 'permanent' })
})

test('backend registry: the shipped backend is reachable and unknown ones are refused', () => {
  assert.equal(typeof backendFor('dshIm').create, 'function')
  assert.equal(backendFor('nope'), null)
  assert.equal(backendFor(''), null)
  assert.equal(backendFor(undefined), null)
})

test('lazy channel: an unknown backend degrades to a transient delivery', async () => {
  const channel = createLazyChannel({ get: () => undefined }, { channel: 'nope' }, null)
  assert.equal(channel.available, false)
  assert.match(channel.reason, /^unknown-backend:nope$/u)
  assert.deepEqual(await channel.send({ target: {} }, 'hi'), {
    status: 'pending', code: 'transient', detail: 'channel-unavailable',
  })
})
