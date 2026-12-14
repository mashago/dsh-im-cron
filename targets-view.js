/**
 * Read model and write path for the Plugins-page "会话设置" dialog.
 *
 * The page lists the union of two sources: every target that already has a job,
 * and every target that has a `targets.json` entry (which may exist before its
 * first job). A target with no entry is read-only: entries are created by
 * `imcron_init` from the chat, never by the page.
 *
 * `applyTargetAction` is the owner-side write path. It deliberately skips the
 * chat-ownership check of `imcron_*` (the page has no chat): the HTTP route
 * enforces `owner` instead.
 */
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { getAgentSettings } from './agent-settings.js'
import { collectJobs } from './jobs-view.js'
import {
  MAX_LABEL_LENGTH,
  SETTING_FIELDS,
  allowGroupOf,
  allowGroupScriptOf,
  clipLabel,
  dirNameFor,
  ensureScriptDir,
  botChatUidOf,
  mergeSettings,
} from './target-settings.js'

/** Longest accepted value for one text setting (paths / model ids). */
export const MAX_SETTING_LENGTH = 2000

/** Actions the route accepts. */
export const TARGET_ACTIONS = Object.freeze(['save', 'restore'])

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function pickSettings(entry) {
  const out = {}
  for (const field of SETTING_FIELDS) out[field] = entry?.[field] ?? ''
  out.allowGroup = typeof entry?.allowGroup === 'boolean' ? entry.allowGroup : null
  out.allowGroupScript = typeof entry?.allowGroupScript === 'boolean' ? entry.allowGroupScript : null
  return out
}

function rowOf(row, global, service) {
  const entry = row.entry
  const ownScriptDir = textOf(entry?.scriptDir)
  const label = textOf(entry?.label) || row.jobLabel || `${row.channel || '聊天'} · ${row.targetId.slice(0, 8)}`
  return {
    key: row.key,
    botChatUid: row.key,
    botId: row.botId,
    targetId: row.targetId,
    channel: row.channel,
    label,
    initialized: entry !== undefined,
    jobCount: row.jobCount,
    // The entry's own values (`''` / null = inherit) and the values in force.
    settings: pickSettings(entry),
    effective: mergeSettings(global, entry),
    allowGroup: allowGroupOf(entry, typeof service.isGroupAllowed === 'function' ? service.isGroupAllowed() : false),
    allowGroupScript: allowGroupScriptOf(entry),
    scriptDir: ownScriptDir,
    hasOwnScriptDir: ownScriptDir !== '',
    scriptDirMissing: false,
    sourceInfo: entry?.chatSourceInfo ?? null,
    updatedAt: entry?.updatedAt ?? '',
  }
}

/**
 * Every target the page can show, sorted by channel then label.
 * @param {{scheduler: object, store: object, config: object, targetSettings: object}} service
 * @param {Date} [now]
 */
export async function collectTargets(service, now = new Date()) {
  const rows = new Map()

  for (const entry of service.targetSettings.list()) {
    const key = botChatUidOf(entry)
    if (key === null) continue
    rows.set(key, {
      key,
      botId: entry.botId,
      targetId: entry.targetId,
      channel: textOf(entry.channel),
      entry,
      jobCount: 0,
      jobLabel: '',
    })
  }

  for (const job of await collectJobs(service, now)) {
    const target = job.target ?? {}
    const targetId = textOf(target.targetId)
    const botId = textOf(target.botId)
    if (targetId === '' || botId === '') continue
    const key = botChatUidOf(target)
    let row = rows.get(key)
    if (row === undefined) {
      row = { key, botId, targetId, channel: textOf(target.channel), entry: undefined, jobCount: 0, jobLabel: '' }
      rows.set(key, row)
    }
    row.jobCount += 1
    // `job.target.label` is the job name (createJob writes it that way); it is
    // only a fallback for a target that has never been initialised.
    if (row.jobLabel === '') row.jobLabel = textOf(target.label)
  }

  const global = getAgentSettings()
  const out = [...rows.values()].map((row) => rowOf(row, global, service))
  for (const row of out) {
    if (row.hasOwnScriptDir) row.scriptDirMissing = !(await exists(row.scriptDir))
  }
  out.sort((left, right) => (left.channel === right.channel
    ? left.label.localeCompare(right.label)
    : left.channel.localeCompare(right.channel)))
  return out
}

function readTarget(body) {
  return {
    botId: textOf(body?.botId),
    targetId: textOf(body?.targetId),
    channel: textOf(body?.channel),
    botChatUid: textOf(body?.botChatUid),
  }
}

function normalizeSettingPatch(settings) {
  if (settings === undefined) return { ok: true, patch: {} }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    return { ok: false, code: 'bad-settings' }
  }
  const patch = {}
  for (const [field, value] of Object.entries(settings)) {
    if (!SETTING_FIELDS.includes(field)) return { ok: false, code: 'unknown-setting', detail: field }
    if (typeof value !== 'string') return { ok: false, code: 'bad-setting', detail: field }
    const text = value.trim()
    if (text.length > MAX_SETTING_LENGTH) return { ok: false, code: 'setting-too-long', detail: field }
    patch[field] = text
  }
  return { ok: true, patch }
}

/**
 * Apply one page action.
 *
 * `save` merges only the fields the page sent, so a partial form cannot wipe the
 * others. `restore` deletes the entry (the target falls back to the global row)
 * and never touches the script directory, which may still hold user scripts.
 *
 * @param {object} service - the imCron service
 * @param {object} body - `{ action, botId, targetId, channel?, settings?, label?, allowGroup?, allowGroupScript?, enableScriptDir? }`
 * @returns {Promise<{ok: true, ...} | {ok: false, code: string, detail?: string}>}
 */
export async function applyTargetAction(service, body = {}) {
  const action = typeof body?.action === 'string' ? body.action : 'save'
  if (!TARGET_ACTIONS.includes(action)) return { ok: false, code: 'bad-action' }

  const target = readTarget(body)
  const key = botChatUidOf(target)
  if (key === null) return { ok: false, code: 'bad-target' }

  if (action === 'restore') {
    const removed = await service.targetSettings.remove(key)
    return { ok: true, removed }
  }

  const parsed = normalizeSettingPatch(body.settings)
  if (!parsed.ok) return parsed
  const patch = parsed.patch

  if (body.label !== undefined) {
    if (typeof body.label !== 'string') return { ok: false, code: 'bad-label' }
    const raw = body.label.replace(/[\r\n\t]+/gu, ' ').trim()
    if (raw.length > MAX_LABEL_LENGTH) return { ok: false, code: 'label-too-long' }
    patch.label = clipLabel(raw)
  }

  if (body.allowGroup !== undefined) {
    if (typeof body.allowGroup !== 'boolean') return { ok: false, code: 'bad-allow-group' }
    patch.allowGroup = body.allowGroup
  }

  if (body.allowGroupScript !== undefined) {
    if (typeof body.allowGroupScript !== 'boolean') return { ok: false, code: 'bad-allow-group-script' }
    patch.allowGroupScript = body.allowGroupScript
  }

  if (body.enableScriptDir !== undefined) {
    if (typeof body.enableScriptDir !== 'boolean') return { ok: false, code: 'bad-script-dir' }
    if (body.enableScriptDir) {
      const base = service.config?.scriptDir
      if (typeof base !== 'string' || base === '') return { ok: false, code: 'script-dir-unavailable' }
      const dir = join(base, dirNameFor(target))
      try {
        // The marker is for humans reading the directory; keep the saved label
        // when the enable action itself did not carry one.
        const markerLabel = textOf(patch.label ?? body.label ?? service.targetSettings.get(key)?.label)
        await ensureScriptDir(dir, target, { label: markerLabel })
      } catch (error) {
        return { ok: false, code: error?.code ?? 'script-dir-failed', detail: String(error?.message ?? error) }
      }
      patch.scriptDir = dir
    } else {
      patch.scriptDir = ''
    }
  }

  try {
    const entry = await service.targetSettings.upsert(target, patch)
    return {
      ok: true,
      target: {
        key,
        label: entry.label,
        scriptDir: entry.scriptDir,
        updatedAt: entry.updatedAt,
      },
    }
  } catch (error) {
    return { ok: false, code: error?.code ?? 'save-failed', detail: String(error?.message ?? error) }
  }
}
