/**
 * The chat-backend contract.
 *
 * A backend lives in `channel/<id>.js` and exports exactly two entry points:
 *
 *   probe(ctx, config)            -> { available: true, service } | { available: false, reason }
 *   create(service, { logger })   -> Channel
 *
 * The `channel` config value is both the backend id and the Cordis service id it
 * probes, so a new backend is `BACKENDS[name]` in `channel/index.js` plus that
 * module. Everything below the adapter — scheduling, retries, state, script
 * directories, agent sessions — is backend-neutral and must not learn a backend's
 * vocabulary.
 *
 * A Channel is:
 *
 *   send(job, text, { format })                                    -> DeliveryOutcome
 *   resolveTarget(sessionId, { jobName, allowChannels, allowGroup }) -> Promise<Target>
 *        Resolve or create the delivery target for the session's chat.
 *   describeTarget(sessionId)                                      -> Promise<Target | null>
 *        Same lookup, never creating anything; `null` when the session is not on
 *        this backend.
 *   describeConversation(sessionId)                                -> Promise<Described | null>
 *   describeConversationSync(sessionId)                            -> Described | null
 *        Optional synchronous fast path; prompt assembly and `agent/created`
 *        cannot await, so a backend that omits it only loses that shortcut.
 *
 * @typedef {object} Target
 * @property {string} channel - backend-specific platform label ("qq", "dsh-im", …)
 * @property {string} botId
 * @property {string} targetId - backend's delivery-target id
 * @property {string} botChatUid - stable identity of "this bot in this chat"; the
 *   plugin keys its per-chat settings on it, so it must survive `/new` and any
 *   session lifecycle. Never derived by shared code.
 * @property {'dm'|'group'|'thread'} chatType
 *
 * @typedef {object} Described
 * @property {string} channel
 * @property {string} botId
 * @property {'dm'|'group'|'thread'} chatType - shared code branches on this
 * @property {string|null} [chatId] - group id; `null` for a direct chat
 * @property {string|null} [senderId] - the peer in a direct chat
 * @property {string|null} [senderName]
 * @property {string|null} [senderUsername]
 * @property {string|null} [chatTitle] - a group name when the platform has one
 * @property {string|null} [conversationKey] - the backend's raw conversation key
 * @property {string|null} [threadId]
 * @property {string|null} [botName]
 * @property {boolean|null} [senderIsBot]
 *
 * @typedef {{status: 'sent'}} SentOutcome
 * @typedef {{status: 'pending'|'failed', code: DeliveryCode, detail?: string}} FailedOutcome
 * @typedef {SentOutcome | FailedOutcome} DeliveryOutcome
 */

/**
 * Why one delivery did not succeed, in backend-neutral terms. A backend maps its
 * own error vocabulary into this set; `core/job.js` only ever sees these.
 *
 * - `transient` — retry later (bot offline, provider down, cancelled)
 * - `format` — the rich-text payload was refused; retry once as plain text
 * - `target-invalid` — the chat or target is gone; the job needs a rebind
 * - `permanent` — do not retry (bad request, unknown outcome, unsupported)
 */
export const DELIVERY_CODES = Object.freeze(['transient', 'format', 'target-invalid', 'permanent'])

/**
 * Build one delivery outcome, falling back to `permanent` for a code a backend
 * should not have produced. Keeps every adapter's return shape identical.
 * @param {'sent'|'pending'|'failed'} status
 * @param {string} [code]
 * @param {string} [detail] - the backend's own code, kept for logs and `runs.jsonl`
 * @returns {DeliveryOutcome}
 */
export function deliveryOutcome(status, code, detail) {
  if (status === 'sent') return { status: 'sent' }
  const outcome = {
    status: status === 'pending' ? 'pending' : 'failed',
    code: DELIVERY_CODES.includes(code) ? code : 'permanent',
  }
  if (typeof detail === 'string' && detail !== '') outcome.detail = detail
  return outcome
}