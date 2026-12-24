import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOTS_SOURCE_KIND,
  CLOCK_SOURCE_KINDS,
  CONTEXT_ONLY_SOURCE_KINDS,
  FORWARDED_UNKNOWN_SOURCE_KIND,
  GROUP_MEMORY_SOURCE,
  HANDOFF_ACK,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_MEMORY_SOURCE,
  SOURCE_KIND,
  isClockSource,
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
  isSnapshotContextSource,
  isWakingMessage,
} from './delivery.js'

test('M4 delivery.js re-exports canonical context-messages classifiers and distinguishes waking vs non-waking sources', () => {
  assert.equal(BOTS_SOURCE_KIND, SOURCE_KIND)
  assert.equal(HANDOFF_ACK, 'Handed off cleanly; ready for the next step.')
  assert.ok(CONTEXT_ONLY_SOURCE_KINDS instanceof Set)
  assert.ok(CLOCK_SOURCE_KINDS instanceof Set)
  assert.equal(FORWARDED_UNKNOWN_SOURCE_KIND, 'omnimux-bots-forwarded')

  // Clock & snapshot memory sources are non-waking
  assert.equal(isClockSource({ kind: [...CLOCK_SOURCE_KINDS][0] }), true)
  assert.equal(isContextOnlySource({ kind: OWN_MEMORY_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: GROUP_MEMORY_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: MEMORY_UPDATE_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: MEMORY_RECALL_SOURCE }), true)
  assert.equal(isSnapshotContextSource({ kind: OWN_MEMORY_SOURCE, form: 'snapshot' }), true)
  assert.equal(isContextOnlyMessage({ role: 'user', source: { kind: OWN_MEMORY_SOURCE } }), true)

  // Bot-specific silent/non-waking roles are classified via canonical helper
  for (const role of ['note', 'cancelled', 'stopped', 'task-handoff']) {
    const src = { kind: BOTS_SOURCE_KIND, role }
    assert.equal(isSilentBotSource(src), true)
    assert.equal(isContextOnlySource(src), true)
    assert.equal(isWakingMessage({ role: 'user', source: src }), false)
  }

  // Explicit user prompt and waking Bot request wake the turn
  assert.equal(isWakingMessage({ role: 'user', source: { kind: 'user' } }), true)
  assert.equal(isWakingMessage({ role: 'user', source: { kind: BOTS_SOURCE_KIND, role: 'request' } }), true)
  assert.equal(isWakingMessage({ role: 'user', source: null }), true)
})
