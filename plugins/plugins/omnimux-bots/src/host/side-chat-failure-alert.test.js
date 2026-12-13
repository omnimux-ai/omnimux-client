import assert from 'node:assert/strict'
import test from 'node:test'
import { createSideChatFailureAlerter, pruneTimestampMap, sideChatFailureAlertId } from './side-chat-failure-alert.js'

test('sideChatFailureAlertId is deterministic and pruneTimestampMap bounds entries by newest timestamp', () => {
  const id1 = sideChatFailureAlertId('b1', 's1', 'turn_failed', 'turn:s1:1')
  const id2 = sideChatFailureAlertId('b1', 's1', 'turn_failed', 'turn:s1:1')
  const id3 = sideChatFailureAlertId('b1', 's1', 'turn_failed', 'turn:s1:2')
  assert.equal(id1, id2)
  assert.notEqual(id1, id3)
  assert.match(id1, /^sidechatfail_[a-f0-9]{24}$/)

  const pruned = pruneTimestampMap({ a: 10, b: 30, c: 20, bad: -1, nope: 'x' }, 2)
  assert.deepEqual(pruned, { c: 20, b: 30 })
})

test('createSideChatFailureAlerter delivers once, persists dedupe across simulated restart, and enforces freshness checks', async () => {
  let state = {
    bots: {
      'bot-1': {
        id: 'bot-1',
        name: 'Scout',
        sessionId: 'fg-1',
        tasks: [
          { id: 't-err', title: 'Audit logs', sessionId: 'side-1', status: 'failed' },
          { id: 't-done', title: 'Finished', sessionId: 'side-done', status: 'done' },
        ],
      },
    },
    sideChatAlerts: {},
  }
  const deliveries = []
  let runningSessions = new Set()
  let evidenceBySession = new Map()
  let failDelivery = false

  const makeAlerter = () => createSideChatFailureAlerter({}, {
    getState: () => state,
    commitState: async (next) => { state = next },
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: () => undefined,
    isSessionRunning: sid => runningSessions.has(sid),
    readSessionEvidence: async (_ctx, sid) => evidenceBySession.get(sid) ?? { status: 'ok', events: [] },
    deliverPrompt: async (_ctx, opts) => {
      if (failDelivery) throw new Error('transient failure')
      deliveries.push(opts)
      return { accepted: true }
    },
  })

  let alerter = makeAlerter()

  // 1. Pre-admission delivery error does NOT persist dedupe marker, allowing retry
  failDelivery = true
  const failedAttempt = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    taskTitle: 'Audit logs',
    failureKind: 'turn_failed',
    failureId: 'f1',
    reason: 'Rate limited',
    occurredAt: 1000,
  })
  assert.equal(failedAttempt.sent, false)
  assert.equal(failedAttempt.skipReason, 'delivery_failed')
  assert.equal(Object.keys(state.sideChatAlerts).length, 0)

  // 2. Successful alert sends once to Home Chat and persists marker
  failDelivery = false
  const first = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    taskTitle: 'Audit logs',
    workId: 'w_1',
    workRef: 'W1',
    failureKind: 'turn_failed',
    failureId: 'f1',
    reason: 'Rate limited',
    occurredAt: 1000,
  })
  assert.equal(first.sent, true)
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].sessionId, 'fg-1')
  assert.equal(deliveries[0].requestId, first.alertId)
  assert.match(deliveries[0].text, /Audit logs.*#W1.*turn_failed/)
  assert.match(deliveries[0].text, /Rate limited/)
  assert.equal(typeof state.sideChatAlerts[first.alertId], 'number')

  // 3. Same failure across retry & simulated restart is deduplicated
  const dup = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    failureKind: 'turn_failed',
    failureId: 'f1',
    reason: 'Rate limited',
    occurredAt: 1000,
  })
  assert.deepEqual(dup, { sent: false, skipReason: 'duplicate' })

  alerter = makeAlerter()
  const afterRestart = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    failureKind: 'turn_failed',
    failureId: 'f1',
    reason: 'Rate limited',
    occurredAt: 1000,
  })
  assert.deepEqual(afterRestart, { sent: false, skipReason: 'duplicate' })
  assert.equal(deliveries.length, 1)

  // 4. Never alerts Home Chat about Home Chat itself
  const selfHome = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'fg-1',
    failureKind: 'turn_failed',
    failureId: 'f-home',
  })
  assert.deepEqual(selfHome, { sent: false, skipReason: 'home_or_missing' })

  // 5. Skips cleanly settled tasks (`done`/`stopped`)
  const settledSkip = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-done',
    taskId: 't-done',
    failureKind: 'turn_failed',
    failureId: 'f-done',
  })
  assert.deepEqual(settledSkip, { sent: false, skipReason: 'settled_cleanly' })

  // 6. Skips running sessions
  runningSessions.add('side-1')
  const runningSkip = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    failureKind: 'turn_failed',
    failureId: 'f2',
  })
  assert.deepEqual(runningSkip, { sent: false, skipReason: 'session_running' })
  runningSessions.delete('side-1')

  // 7. Skips when a newer non-context user prompt arrived after occurredAt
  evidenceBySession.set('side-1', {
    status: 'ok',
    events: [
      { type: 'turn/end', data: { turn: 3, reason: { kind: 'error' } }, ts: 1000 },
      { type: 'user/message', data: { source: { kind: 'user' } }, ts: 2000 },
    ],
  })
  const newerPromptSkip = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    failureKind: 'turn_failed',
    failureId: 'f3',
    failureTurn: 3,
    occurredAt: 1000,
  })
  assert.deepEqual(newerPromptSkip, { sent: false, skipReason: 'newer_prompt' })
  assert.equal(deliveries.length, 1)

  // 8. Supports real DSH SessionEvent `time` timestamp even when failureTurn is absent
  evidenceBySession.set('side-1', {
    status: 'ok',
    events: [
      { seq: 1, type: 'turn/end', time: 1000, data: { turn: 4, reason: { kind: 'error' } } },
      { seq: 2, type: 'user/message', time: 2000, data: { source: { kind: 'user' } } },
    ],
  })
  const dshTimeSkip = await alerter.alertUnrecoveredFailure({
    botId: 'bot-1',
    sessionId: 'side-1',
    taskId: 't-err',
    workId: 'w-hold-1',
    failureKind: 'delegate_delivery_unknown',
    failureId: 'f4-no-turn',
    occurredAt: 1000,
  })
  assert.deepEqual(dshTimeSkip, { sent: false, skipReason: 'newer_prompt' })
  assert.equal(deliveries.length, 1)
})
