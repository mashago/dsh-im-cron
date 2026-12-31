/**
 * Narrow the DSH session-event payloads used by this plugin to the fields its
 * runtime needs. Unknown events and malformed fields are ignored here so the
 * callers can depend on a small, stable vocabulary of their own.
 */

function turnOf(data) {
  return typeof data?.turn === 'number' ? data.turn : null
}

function reasonKind(reason) {
  return typeof reason === 'string' ? reason : reason?.kind ?? 'unknown'
}

function assistantText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim()
}

/**
 * Read one DSH `session/event` into a plugin-owned event.
 * @param {unknown} event - raw DSH session event
 * @returns {object | null} normalized event, or null when it is irrelevant or unusable
 */
export function readSessionEvent(event) {
  const type = event?.type
  const data = event?.data

  if (type === 'turn/start') {
    return { kind: 'turn-start', turn: turnOf(data) }
  }
  if (type === 'user/message') {
    const id = typeof data?.id === 'string' ? data.id : null
    return id === null ? null : { kind: 'user-message', id }
  }
  if (type === 'tool/call') {
    const turn = turnOf(data)
    return turn === null ? null : { kind: 'tool-call', turn }
  }
  if (type === 'assistant/message') {
    const turn = turnOf(data)
    if (turn === null) return null
    const message = data?.message
    const blocks = Array.isArray(message?.content) ? message.content : []
    return {
      kind: 'assistant-message',
      turn,
      interrupted: data?.interrupted === true,
      askedTool: blocks.some((block) => block?.type === 'tool-call'),
      text: assistantText(message),
    }
  }
  if (type === 'turn/end') {
    const turn = turnOf(data)
    return turn === null ? null : { kind: 'turn-end', turn, reason: reasonKind(data?.reason) }
  }
  return null
}
