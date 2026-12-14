import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  MARKER_NAME,
  TargetSettings,
  allowGroupOf,
  allowGroupScriptOf,
  dirNameFor,
  ensureScriptDir,
  botChatUidOf,
  labelFor,
  mergeSettings,
  scriptDirFor,
  sourceInfoOf,
} from '../target-settings.js'

async function tempSettings(options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'imcron-targets-'))
  return { dir, settings: new TargetSettings(dir, options) }
}

const TARGET = { botId: 'bot-1', targetId: 'cron-aaaaaaaaaaaa', channel: 'qq' }

test('target-settings: missing file loads as empty', async () => {
  const { settings } = await tempSettings()
  assert.deepEqual(await settings.load(), [])
  assert.equal(settings.get(botChatUidOf(TARGET)), undefined)
})

test('target-settings: round trip keeps the entry and refreshes updatedAt', async () => {
  let tick = 0
  const { dir, settings } = await tempSettings({ now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, tick++)) })
  await settings.load()
  const created = await settings.upsert(TARGET, { cwd: '/srv/reports', model: 'm1' })
  assert.equal(created.cwd, '/srv/reports')
  assert.equal(created.createdAt, created.updatedAt)

  const reopened = new TargetSettings(dir)
  await reopened.load()
  const entry = reopened.get(botChatUidOf(TARGET))
  assert.equal(entry.cwd, '/srv/reports')
  assert.equal(entry.botId, 'bot-1')
  assert.equal(entry.targetId, 'cron-aaaaaaaaaaaa')
  assert.equal(entry.channel, 'qq')
})

test('target-settings: the previous file is kept as .bak', async () => {
  const { dir, settings } = await tempSettings()
  await settings.load()
  await settings.upsert(TARGET, { cwd: '/a' })
  await settings.upsert(TARGET, { cwd: '/b' })
  const backup = JSON.parse(await readFile(join(dir, 'targets.json.bak'), 'utf8'))
  const only = Object.values(backup.targets)[0]
  assert.equal(only.cwd, '/a')
})

test('target-settings: a corrupt file is quarantined and the plugin starts empty', async () => {
  const { dir, settings } = await tempSettings()
  await writeFile(join(dir, 'targets.json'), '{not json', 'utf8')
  assert.deepEqual(await settings.load(), [])
  const names = await readdir(dir)
  assert.ok(names.some((name) => name.startsWith('targets.json.corrupt-')), names.join(','))
})

test('target-settings: entries without botId/targetId are dropped', async () => {
  const { dir, settings } = await tempSettings()
  await writeFile(join(dir, 'targets.json'), JSON.stringify({
    version: 1,
    targets: {
      'bot-1:cron-a': { botId: 'bot-1', targetId: 'cron-a', cwd: '/x' },
      broken: { cwd: '/y' },
    },
  }), 'utf8')
  const entries = await settings.load()
  assert.deepEqual(entries.map((entry) => entry.targetId), ['cron-a'])
})

test('target-settings: unknown keys survive a round trip', async () => {
  const { dir, settings } = await tempSettings()
  await settings.load()
  await settings.upsert(TARGET, { cwd: '/a', futureField: { keep: true } })
  const reopened = new TargetSettings(dir)
  await reopened.load()
  assert.deepEqual(reopened.get(botChatUidOf(TARGET)).futureField, { keep: true })
})

test('target-settings: concurrent writes are serialized, both entries survive', async () => {
  const { settings } = await tempSettings()
  await settings.load()
  await Promise.all([
    settings.upsert(TARGET, { cwd: '/a' }),
    settings.upsert({ botId: 'bot-2', targetId: 'cron-bbbbbbbbbbbb' }, { cwd: '/b' }),
  ])
  assert.equal(settings.list().length, 2)
})

test('target-settings: remove drops one entry only', async () => {
  const { settings } = await tempSettings()
  await settings.load()
  await settings.upsert(TARGET, { cwd: '/a' })
  const other = { botId: 'bot-2', targetId: 'cron-bbbbbbbbbbbb' }
  await settings.upsert(other, { cwd: '/b' })
  assert.equal(await settings.remove(botChatUidOf(TARGET)), true)
  assert.equal(await settings.remove(botChatUidOf(TARGET)), false)
  assert.deepEqual(settings.list().map((entry) => entry.targetId), ['cron-bbbbbbbbbbbb'])
})

test('target-settings: botChatUidOf includes the bot so two bots never collide', () => {
  const left = botChatUidOf({ botId: 'bot-1', targetId: 'cron-same' })
  const right = botChatUidOf({ botId: 'bot-2', targetId: 'cron-same' })
  assert.notEqual(left, right)
  assert.equal(botChatUidOf({ targetId: 'cron-same' }), null)
  assert.equal(botChatUidOf(null), null)
})

test('target-settings: mergeSettings falls back per field', () => {
  const global = { cwd: '/global', model: 'gm', provider: undefined }
  const merged = mergeSettings(global, { cwd: '/own', model: '', provider: '' })
  assert.equal(merged.cwd, '/own')
  assert.equal(merged.model, 'gm')
  assert.equal(merged.provider, undefined)
  assert.equal(merged.agentPreset, undefined)
})

test('target-settings: mergeSettings without an entry is the global row', () => {
  const global = { cwd: '/global', model: 'gm' }
  assert.deepEqual(mergeSettings(global, undefined), mergeSettings(global, {}))
  assert.equal(mergeSettings(global, undefined).cwd, '/global')
})

test('target-settings: allowGroup and scriptDir fall back independently', () => {
  assert.equal(allowGroupOf(undefined, true), true)
  assert.equal(allowGroupOf({ allowGroup: false }, true), false)
  assert.equal(allowGroupOf({ allowGroup: null }, false), false)
  assert.equal(scriptDirFor(undefined, '/shared'), '/shared')
  assert.equal(scriptDirFor({ scriptDir: '' }, '/shared'), '/shared')
  assert.equal(scriptDirFor({ scriptDir: '/own' }, '/shared'), '/own')
})

test('target-settings: the group script switch is off unless a real true was saved', async () => {
  assert.equal(allowGroupScriptOf(undefined), false)
  assert.equal(allowGroupScriptOf({ allowGroupScript: null }), false)
  assert.equal(allowGroupScriptOf({ allowGroupScript: false }), false)
  assert.equal(allowGroupScriptOf({ allowGroupScript: 'true' }), false)
  assert.equal(allowGroupScriptOf({ allowGroupScript: true }), true)

  const { settings } = await tempSettings()
  await settings.load()
  await settings.upsert(TARGET, { allowGroupScript: true })
  assert.equal(settings.get(botChatUidOf(TARGET)).allowGroupScript, true)
  // Anything that is not a boolean normalises back to "unset" rather than truthy.
  await settings.upsert(TARGET, { allowGroupScript: 'yes' })
  assert.equal(settings.get(botChatUidOf(TARGET)).allowGroupScript, null)
})

test('target-settings: labelFor uses senderName for a dm and never a group name', () => {
  assert.equal(labelFor({ chatType: 'dm', senderName: '张三' }, TARGET), '张三')
  assert.equal(labelFor({ chatType: 'dm', senderName: null }, TARGET), '私聊 · cron-aaa')
  assert.equal(labelFor({ chatType: 'group', chatId: 'GROUP-123456789', senderName: '张三' }, TARGET), '群 · GROUP-12')
  assert.equal(labelFor(null, TARGET), 'qq · cron-aaa')
})

test('target-settings: sourceInfoOf keeps the known fields and stamps capturedAt', () => {
  const info = sourceInfoOf({ channel: 'qq', chatType: 'dm', senderName: '张三', chatTitle: null }, new Date('2026-12-03T00:00:00Z'))
  assert.equal(info.channel, 'qq')
  assert.equal(info.senderName, '张三')
  assert.equal(info.chatTitle, null)
  assert.equal(info.conversationKey, null)
  assert.equal(info.capturedAt, '2026-12-03T00:00:00.000Z')
})

test('target-settings: dirNameFor sanitizes characters Windows cannot use', () => {
  assert.equal(dirNameFor({ targetId: 'cron-aaaaaaaaaaaa' }), 'cron-aaaaaaaaaaaa')
  assert.equal(dirNameFor({ targetId: 'a:b/c' }), 'a_b_c')
  assert.equal(dirNameFor({ targetId: '..' }), '_')
  assert.equal(dirNameFor({}), 'unknown')
})

test('target-settings: ensureScriptDir creates, adopts and refuses foreign markers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'imcron-scripts-'))
  const dir = join(root, 'cron-aaaaaaaaaaaa')

  const created = await ensureScriptDir(dir, TARGET, { label: '张三' })
  assert.deepEqual(created, { path: dir, adopted: true })
  const marker = JSON.parse(await readFile(join(dir, MARKER_NAME), 'utf8'))
  assert.equal(marker.botId, 'bot-1')
  assert.equal(marker.label, '张三')

  const again = await ensureScriptDir(dir, TARGET)
  assert.equal(again.adopted, false)

  const other = { botId: 'bot-2', targetId: 'cron-aaaaaaaaaaaa' }
  await assert.rejects(ensureScriptDir(dir, other), (error) => error.code === 'dir-conflict')
})

test('target-settings: an unmarked directory is adopted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'imcron-scripts-'))
  const dir = join(root, 'cron-aaaaaaaaaaaa')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'leftover.sh'), '#!/bin/sh\n', 'utf8')

  const result = await ensureScriptDir(dir, TARGET)
  assert.equal(result.adopted, true)
  const marker = JSON.parse(await readFile(join(dir, MARKER_NAME), 'utf8'))
  assert.equal(marker.targetId, TARGET.targetId)
})

test('target-settings: an unreadable marker refuses instead of guessing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'imcron-scripts-'))
  const dir = join(root, 'cron-aaaaaaaaaaaa')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, MARKER_NAME), '{nope', 'utf8')
  await assert.rejects(ensureScriptDir(dir, TARGET), (error) => error.code === 'marker-invalid')
})
test('target-settings: botChatUidOf prefers the backend uid over the legacy composite', () => {
  assert.equal(botChatUidOf({ botChatUid: 'qqbot:42', botId: 'b', targetId: 't' }), 'qqbot:42')
  // Records written before the field existed keep working: dsh-im's old format.
  assert.equal(botChatUidOf({ botId: 'b', targetId: 't' }), 'b:t')
  assert.equal(botChatUidOf({ botChatUid: '' , botId: 'b', targetId: 't' }), 'b:t')
  assert.equal(botChatUidOf({ targetId: 't' }), null)
  assert.equal(botChatUidOf(null), null)
})

test('target-settings: upsert keeps the backend uid as the key and stores it', async () => {
  const { dir, settings } = await tempSettings()
  await settings.load()
  const target = { botId: 'b', targetId: 't', channel: 'qq', botChatUid: 'qqbot:42' }
  const entry = await settings.upsert(target, { cwd: '/x' })
  assert.equal(entry.botChatUid, 'qqbot:42')
  assert.equal(settings.get('qqbot:42')?.cwd, '/x')
  assert.equal(settings.get('b:t'), undefined)

  const reopened = new TargetSettings(dir)
  await reopened.load()
  assert.equal(reopened.get('qqbot:42')?.botChatUid, 'qqbot:42')
})
