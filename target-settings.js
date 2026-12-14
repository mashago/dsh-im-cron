/**
 * Per-target ("chat") overrides of the scheduled-task settings.
 *
 * One file holds every entry, keyed by `<botId>:<targetId>`:
 *   targets.json                `{ version: 1, targets: { "<key>": entry } }`
 *   targets.json.bak            previous good copy
 *   targets.json.corrupt-<ts>   quarantined copy of an unreadable file
 *
 * Values are **snapshots**: `imcron_init` copies the global settings row into a
 * new entry, and from then on that target no longer follows the global row. An
 * empty string / null / missing value still means "inherit", so a target without
 * an entry behaves exactly like 0.3.3.
 *
 * The key is never parsed. Entries carry their own `botId` / `targetId`, because
 * `targetId` itself may contain the separator.
 *
 * `scriptDir` follows the same rule: empty means the shared `config.scriptDir`,
 * non-empty is that target's own directory. Creating it and validating the
 * `.imcron-target.json` marker live here too, so the HTTP layer stays thin.
 */
import { copyFile, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { diag } from './diag.js'

export const TARGET_SETTINGS_VERSION = 1

/** Fields that fall back to the global `im-cron-agent` row when empty. */
export const SETTING_FIELDS = Object.freeze(['cwd', 'agentPreset', 'provider', 'model', 'reasoningEffort', 'permissionPreset'])

/** dsh-im accepts a target name up to 80 chars; keep the label in the same range. */
export const MAX_LABEL_LENGTH = 80

/** Written inside a target's own script directory so a collision is detectable. */
export const MARKER_NAME = '.imcron-target.json'

/** Fields copied verbatim out of `describeConversation`. */
const SOURCE_FIELDS = Object.freeze([
  'channel',
  'botId',
  'botName',
  'conversationKey',
  'chatType',
  'chatId',
  'threadId',
  'chatTitle',
  'senderId',
  'senderName',
  'senderUsername',
  'senderIsBot',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textOrEmpty(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function shortId(value) {
  const text = typeof value === 'string' ? value : ''
  return text.length <= 8 ? text : text.slice(0, 8)
}

/** Trim, drop control characters and clip to {@link MAX_LABEL_LENGTH}. */
export function clipLabel(value) {
  const text = typeof value === 'string' ? value.replace(/[\r\n\t]+/gu, ' ').trim() : ''
  return text.length <= MAX_LABEL_LENGTH ? text : text.slice(0, MAX_LABEL_LENGTH)
}

/**
 * The plugin's identity for one target, used as the `targets.json` key.
 *
 * The backend owns this: `resolveTarget` / `describeTarget` return `botChatUid`,
 * and shared code must not compose one for a backend that knows better. The
 * composite fallback only covers records written before the field existed
 * (dsh-im's historical `${botId}:${targetId}`).
 *
 * Never split the result: a backend's uid may contain `:`.
 * @param {{botChatUid?: string, botId?: string, targetId?: string} | null | undefined} target
 * @returns {string | null}
 */
export function botChatUidOf(target) {
  const own = textOrEmpty(target?.botChatUid)
  if (own !== '') return own
  const botId = textOrEmpty(target?.botId)
  const targetId = textOrEmpty(target?.targetId)
  if (botId === '' || targetId === '') return null
  return `${botId}:${targetId}`
}

/** Filesystem-safe directory name for one target (Windows cannot use `:`). */
export function dirNameFor(target) {
  const id = typeof target?.targetId === 'string' ? target.targetId : ''
  const safe = id.replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^\.+/u, '_')
  return safe === '' ? 'unknown' : safe
}

/**
 * Settings in force for one target: the entry's own value, else the global row.
 * @param {object} globalSettings - normalized `getAgentSettings()` output
 * @param {object | undefined} entry - the target's `targets.json` entry
 */
export function mergeSettings(globalSettings = {}, entry = undefined) {
  const out = {}
  for (const field of SETTING_FIELDS) {
    const own = entry?.[field]
    out[field] = typeof own === 'string' && own !== '' ? own : (globalSettings?.[field] ?? undefined)
  }
  return out
}

/** The target's own boolean, else the live global switch. */
export function allowGroupOf(entry, fallback) {
  if (entry !== undefined && entry !== null && typeof entry.allowGroup === 'boolean') return entry.allowGroup
  return fallback === true
}

/**
 * Whether this chat may create script (`command`) tasks although it is a group.
 *
 * Group chats are multi-user, so the answer defaults to "no" and only the chat's
 * own settings page can turn it on. There is no global counterpart: a deployment
 * switch would read as one broad permission over every group at once.
 */
export function allowGroupScriptOf(entry) {
  return entry !== undefined && entry !== null && entry.allowGroupScript === true
}

/** The target's own script directory, else the shared one. */
export function scriptDirFor(entry, globalScriptDir) {
  const own = typeof entry?.scriptDir === 'string' ? entry.scriptDir.trim() : ''
  return own !== '' ? own : globalScriptDir
}

/**
 * Default label for a chat. dsh-im hard-codes `chatTitle: null`, so a group has
 * no name to use; `senderName` is the last speaker, never the group.
 * @param {object | null | undefined} described - `describeConversation()` result
 * @param {{targetId?: string, channel?: string}} target
 * @returns {string}
 */
export function labelFor(described, target) {
  const chatType = described?.chatType
  const targetId = typeof target?.targetId === 'string' ? target.targetId : ''
  if (chatType === 'dm') {
    const name = textOrEmpty(described?.senderName) || textOrEmpty(described?.senderUsername)
    return clipLabel(name !== '' ? name : `私聊 · ${shortId(targetId)}`)
  }
  if (chatType === 'group' || chatType === 'thread') {
    const groupId = textOrEmpty(described?.chatId) || shortId(targetId)
    return clipLabel(`群 · ${shortId(groupId)}`)
  }
  const channel = textOrEmpty(described?.channel) || textOrEmpty(target?.channel) || '聊天'
  return clipLabel(`${channel} · ${shortId(targetId)}`)
}

/**
 * The identification snapshot shown on the Plugins page. Read-only at runtime.
 * @param {object | null | undefined} described - `describeConversation()` result
 * @param {Date} [now]
 */
export function sourceInfoOf(described, now = new Date()) {
  const out = {}
  for (const field of SOURCE_FIELDS) out[field] = described?.[field] ?? null
  out.capturedAt = now.toISOString()
  return out
}

function normalizeEntry(raw) {
  if (!isRecord(raw)) return null
  const botId = textOrEmpty(raw.botId)
  const targetId = textOrEmpty(raw.targetId)
  if (botId === '' || targetId === '') return null
  const entry = { ...raw, botId, targetId, botChatUid: textOrEmpty(raw.botChatUid) }
  for (const field of SETTING_FIELDS) entry[field] = textOrEmpty(raw[field]) || ''
  entry.scriptDir = typeof raw.scriptDir === 'string' ? raw.scriptDir.trim() : ''
  entry.label = clipLabel(raw.label)
  // Preset names live in the deployment's permission table, not here; an unknown
  // value is reported by the run, never silently dropped.
  entry.allowGroup = typeof raw.allowGroup === 'boolean' ? raw.allowGroup : null
  entry.allowGroupScript = typeof raw.allowGroupScript === 'boolean' ? raw.allowGroupScript : null
  return entry
}

/** Write text through a temp file + fsync + rename, so a crash never tears it. */
async function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

function settingsError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * Create (or adopt) one target's script directory and validate its marker.
 *
 * - missing directory → create it
 * - directory without a marker → adopt it: the path is generated by the plugin,
 *   so an unmarked directory at that exact path is ours (or an operator's)
 * - marker for another target → refuse; a shared directory would leak writes
 *   between chats
 *
 * @param {string} dir - absolute directory
 * @param {{botId: string, targetId: string, channel?: string}} target
 * @param {{now?: () => Date, label?: string}} [options]
 * @returns {Promise<{path: string, adopted: boolean}>}
 */
export async function ensureScriptDir(dir, target, { now = () => new Date(), label = '' } = {}) {
  await mkdir(dir, { recursive: true })
  const markerPath = join(dir, MARKER_NAME)
  let raw = null
  try {
    raw = await readFile(markerPath, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw settingsError('marker-unreadable', `无法读取脚本目录标记 ${markerPath}：${String(error?.message ?? error)}`)
    }
  }
  const expected = { botId: textOrEmpty(target?.botId), targetId: textOrEmpty(target?.targetId) }
  if (expected.botId === '' || expected.targetId === '') throw settingsError('bad-target', '缺少 botId / targetId，无法创建脚本目录')

  if (raw === null) {
    const marker = { ...expected, label: clipLabel(label), createdAt: now().toISOString() }
    await writeAtomic(markerPath, `${JSON.stringify(marker, null, 2)}\n`)
    return { path: dir, adopted: true }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw settingsError('marker-invalid', `脚本目录标记 ${markerPath} 不是合法 JSON，请人工确认`)
  }
  if (!isRecord(parsed) || parsed.botId !== expected.botId || parsed.targetId !== expected.targetId) {
    throw settingsError('dir-conflict', `${dir} 已属于另一个 target（${String(parsed?.botId ?? '?')}:${String(parsed?.targetId ?? '?')}），请人工处理`)
  }
  return { path: dir, adopted: false }
}

/**
 * Durable per-target overrides.
 *
 * Reads are synchronous after {@link TargetSettings#load}; writes are serialized
 * and atomic. A corrupt file is copied aside and the plugin starts with no
 * overrides, which is exactly the pre-feature behaviour.
 */
export class TargetSettings {
  /**
   * @param {string} dir - plugin state directory
   * @param {{logger?: object, now?: () => Date}} [options]
   */
  constructor(dir, { logger = null, now = () => new Date() } = {}) {
    this.dir = dir
    this.logger = logger
    this.now = now
    this.path = join(dir, 'targets.json')
    this.backupPath = join(dir, 'targets.json.bak')
    this.targets = new Map()
    this.loaded = false
    this.queue = Promise.resolve()
  }

  /** Serialize one filesystem mutation behind the previous one. */
  #enqueue(task) {
    const next = this.queue.then(task, task)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  /**
   * Read the file once. Missing / unreadable content degrades to "no overrides"
   * instead of blocking the plugin.
   * @returns {Promise<object[]>} every entry
   */
  async load() {
    if (this.loaded) return this.list()
    this.loaded = true
    let raw
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return this.list()
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.#quarantine('unparseable JSON')
      return this.list()
    }
    if (!isRecord(parsed) || !isRecord(parsed.targets)) {
      await this.#quarantine('unexpected shape')
      return this.list()
    }
    for (const [key, value] of Object.entries(parsed.targets)) {
      const entry = normalizeEntry(value)
      if (entry === null) {
        this.logger?.warn?.(`[im-cron] 丢弃无法识别的 target 配置：${String(key)}`)
        continue
      }
      this.targets.set(key, entry)
    }
    diag('target-settings:loaded', { count: this.targets.size })
    return this.list()
  }

  async #quarantine(reason) {
    const target = `${this.path}.corrupt-${this.now().toISOString().replace(/[:.]/gu, '-')}`
    try {
      await copyFile(this.path, target)
      this.logger?.warn?.(`[im-cron] targets.json 损坏（${reason}），已备份到 ${target}，按「全部继承全局」启动`)
    } catch (error) {
      this.logger?.warn?.(`[im-cron] targets.json 损坏（${reason}）且备份失败：${String(error)}`)
    }
  }

  /** One entry, or `undefined` when the target inherits everything. */
  get(key) {
    if (typeof key !== 'string' || key === '') return undefined
    return this.targets.get(key)
  }

  /** Every entry (insertion order). */
  list() {
    return [...this.targets.values()]
  }

  has(key) {
    return typeof key === 'string' && this.targets.has(key)
  }

  /**
   * Merge one patch into a target's entry and persist it.
   * @param {{botId: string, targetId: string, channel?: string}} target
   * @param {object} patch - settings, `allowGroup`, `scriptDir`, `label` …
   * @returns {Promise<object>} the stored entry
   */
  async upsert(target, patch = {}) {
    const key = botChatUidOf(target)
    if (key === null) throw settingsError('bad-target', '缺少 botId / targetId，无法保存 target 配置')
    const previous = this.targets.get(key)
    const now = this.now().toISOString()
    const entry = normalizeEntry({
      ...previous,
      ...patch,
      botId: target.botId,
      targetId: target.targetId,
      botChatUid: patch.botChatUid ?? target.botChatUid ?? previous?.botChatUid ?? '',
      channel: patch.channel ?? previous?.channel ?? target.channel ?? '',
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    })
    if (entry === null) throw settingsError('bad-target', 'target 配置无法归一化')
    this.targets.set(key, entry)
    await this.save()
    return entry
  }

  /** Drop one entry. Returns whether anything was removed. */
  async remove(key) {
    if (!this.has(key)) return false
    this.targets.delete(key)
    await this.save()
    return true
  }

  /** Atomically persist every entry (previous copy kept as `.bak`). */
  async save() {
    const payload = `${JSON.stringify({
      version: TARGET_SETTINGS_VERSION,
      targets: Object.fromEntries(this.targets),
    }, null, 2)}\n`
    diag('target-settings:save', { count: this.targets.size })
    return this.#enqueue(async () => {
      await mkdir(this.dir, { recursive: true })
      try {
        await copyFile(this.path, this.backupPath)
      } catch (error) {
        if (error?.code !== 'ENOENT') this.logger?.warn?.(`[im-cron] 备份 targets.json 失败：${String(error)}`)
      }
      await writeAtomic(this.path, payload)
    })
  }
}

export default TargetSettings