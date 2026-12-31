import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSessionEvent } from '../core/session-events.js'

test('session events: turn boundaries keep their turn and reason', () => {
  assert.deepEqual(readSessionEvent({ type: 'turn/start', data: { turn: 2 } }),
    { kind: 'turn-start', turn: 2 })
  assert.deepEqual(readSessionEvent({ type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } }),
    { kind: 'turn-end', turn: 2, reason: 'completed' })
  assert.deepEqual(readSessionEvent({ type: 'turn/end', data: { turn: 2, reason: 'max-tokens' } }),
    { kind: 'turn-end', turn: 2, reason: 'max-tokens' })
  assert.deepEqual(readSessionEvent({ type: 'turn/end', data: { turn: 2 } }),
    { kind: 'turn-end', turn: 2, reason: 'unknown' })
})

test('session events: a user message exposes only its id', () => {
  assert.deepEqual(readSessionEvent({
    type: 'user/message',
    data: { id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] },
  }), { kind: 'user-message', id: 'message-1' })
})

test('session events: tool calls retain only the turn they invalidate', () => {
  assert.deepEqual(readSessionEvent({
    type: 'tool/call',
    data: { turn: 2, step: 1, callId: 'call-1', name: 'bash', arguments: '{}' },
  }), { kind: 'tool-call', turn: 2 })
})

test('session events: assistant messages expose text and interruption flags', () => {
  const message = {
    type: 'assistant/message',
    data: {
      turn: 2,
      step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'not the answer' },
          { type: 'text', text: 'answer ' },
          { type: 'text', text: 'ok' },
        ],
      },
    },
  }
  assert.deepEqual(readSessionEvent(message), {
    kind: 'assistant-message',
    turn: 2,
    interrupted: false,
    askedTool: false,
    text: 'answer ok',
  })

  assert.deepEqual(readSessionEvent({
    ...message,
    data: {
      ...message.data,
      interrupted: true,
      message: { ...message.data.message, content: [{ type: 'tool-call' }, { type: 'text', text: 'working' }] },
    },
  }), {
    kind: 'assistant-message',
    turn: 2,
    interrupted: true,
    askedTool: true,
    text: 'working',
  })
})

test('session events: unrelated or incomplete events are ignored', () => {
  assert.equal(readSessionEvent(null), null)
  assert.equal(readSessionEvent({ type: 'agent/status', data: { status: 'idle' } }), null)
  assert.deepEqual(readSessionEvent({ type: 'turn/start', data: {} }), { kind: 'turn-start', turn: null })
  assert.equal(readSessionEvent({ type: 'user/message', data: {} }), null)
  assert.equal(readSessionEvent({ type: 'tool/call', data: {} }), null)
  assert.equal(readSessionEvent({ type: 'assistant/message', data: { turn: 'two' } }), null)
  assert.equal(readSessionEvent({ type: 'turn/end', data: {} }), null)
})
