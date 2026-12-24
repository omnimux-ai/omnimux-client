import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as botTasks from './bot-tasks.js'
import * as botTasksHelpers from './bot-tasks-helpers.js'
import { createBotTaskLifecycle } from './bot-tasks-lifecycle.js'
import { createBotTaskHandoff } from './bot-tasks-handoff.js'
import { createBotTaskEvents } from './bot-tasks-events.js'
import { createBotTaskTools } from './bot-tasks-tools.js'

const EXPECTED_BOT_TASKS_EXPORTS = [
  'createBotTasksService',
  'extractContextOccupancy',
  'extractLastReply',
  'summarizeRecentSessionContext',
]

const EXPECTED_SERVICE_KEYS = [
  'clearLostUserPrompt',
  'close',
  'definitions',
  'deliverToTask',
  'flushSettled',
  'forgetBotTasks',
  'hasLostUserPrompts',
  'isPendingSessionBind',
  'isStopPending',
  'isTaskSession',
  'moveForegroundToBackground',
  'mustIsolateHiddenWork',
  'reconcileTasksAfterRestart',
  'recoverLostPrompts',
  'recoverPendingSessionBind',
  'reserveHandoffTask',
  'runningJobs',
  'shouldSpawnPeerTask',
  'spawnBotHandoffTask',
  'startTask',
  'stopAllTasksOfBot',
  'stopTask',
  'taskBySession',
  'tasksView',
  'readTaskReportContent',
].sort()

test('bot-tasks.js preserves exact 4-export surface, helper identity, and 25-key service API', () => {
  assert.deepEqual(Object.keys(botTasks).sort(), EXPECTED_BOT_TASKS_EXPORTS)
  assert.strictEqual(botTasks.summarizeRecentSessionContext, botTasksHelpers.summarizeRecentSessionContext)
  assert.strictEqual(botTasks.extractLastReply, botTasksHelpers.extractLastReply)
  assert.strictEqual(botTasks.extractContextOccupancy, botTasksHelpers.extractContextOccupancy)

  const root = mkdtempSync(join(tmpdir(), 'bot-tasks-mod-'))
  try {
    const svc = botTasks.createBotTasksService({}, {
      dshHome: root,
      getState: () => ({ bots: {}, sessions: {} }),
    })
    assert.deepEqual(Object.keys(svc).sort(), EXPECTED_SERVICE_KEYS)
    assert.equal(svc.definitions.length, 5)
    assert.equal(svc.isStopPending('missing'), false)
    assert.equal(svc.isTaskSession('missing'), false)
    assert.doesNotThrow(() => svc.close())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('bot-tasks-helpers normalizes text, extracts last reply, summarizes context, and computes occupancy', () => {
  assert.equal(botTasksHelpers.oneLine('  alpha \n  beta  ', 20), 'alpha beta')
  assert.equal(botTasksHelpers.extractLastReply([
    { type: 'assistant/message', data: { message: { content: 'stale' } } },
    { type: 'turn/start' },
    { type: 'assistant/message', data: { message: { content: 'part 1' } } },
    { type: 'assistant/message', data: { message: { content: 'part 2' } } },
  ]), 'part 1\n\npart 2')

  const occupancy = botTasksHelpers.extractContextOccupancy([
    { type: 'user/message', data: { message: { content: 'hi' } } },
    { type: 'assistant/message', data: { usage: { inputTokens: 200, cacheReadInputTokens: 50 } } },
    { type: 'turn/end' },
  ], 1000)
  assert.equal(occupancy.hasCompletedTurn, true)
  assert.equal(occupancy.ownEvents, 3)
  assert.equal(occupancy.ratio, 0.25)

  const summary = botTasksHelpers.summarizeRecentSessionContext([
    { type: 'user/message', data: { message: { content: 'Build the module' } } },
  ])
  assert.equal(summary.length > 0, true)
})

test('bot-tasks-tools registers all 5 omnimux_bot_* task tools via registerBotTool with callerScope gating', async () => {
  const registered = []
  const disposals = []
  let memoHitCount = 0
  const startCallMemo = new Map()
  const runtime = { disposed: false }

  const tools = createBotTaskTools({
    ctx: {
      tools: {
        register: (def, opts) => {
          registered.push({ name: def.name, when: opts?.when })
          return () => { disposals.push(def.name) }
        },
      },
    },
    botOf: () => undefined,
    startCallMemo,
    followUpToolRequests: new WeakMap(),
    coordDb: () => undefined,
    hasCoordDb: () => false,
    findTaskScoped: () => undefined,
    taskWorkIdOf: (task) => `task:${task.id}`,
    isTaskCaller: () => false,
    callerScopeOf: (agent) => (agent?.id === 'ok' ? { sessionId: 'sess-1', bot: { id: 'main', tasks: [] } } : undefined),
    startTask: async () => {
      memoHitCount += 1
      return { id: 't-1', title: 'Audit', forked: true }
    },
    isOrdinaryDelegation: () => false,
    deliverToTask: async () => {},
    pendingNativeStop: () => false,
    stopTask: async () => ({ stopped: true }),
    readTaskReportContent: async () => ({ taskId: 't-1', title: 'Audit', status: 'done', content: 'ok', totalLength: 2, offset: 0, hasMore: false }),
  })

  assert.equal(tools.definitions.length, 5)
  assert.deepEqual(registered.map(r => r.name), [
    'omnimux_bot_start_task',
    'omnimux_bot_task_send',
    'omnimux_bot_task_stop',
    'omnimux_bot_task_list',
    'omnimux_bot_task_read',
  ])
  assert.equal(registered.at(0)?.when({ agent: { id: 'ok' } }), true)
  assert.equal(registered.at(0)?.when({ agent: { id: 'no' } }), false)

  const startDef = tools.definitions.at(0)
  const firstOut = await startDef.execute({ title: 'Audit', brief: 'Do it' }, { agent: { id: 'ok' }, callId: 'c-1' })
  const cachedOut = await startDef.execute({ title: 'Audit', brief: 'Do it' }, { agent: { id: 'ok' }, callId: 'c-1' })
  assert.equal(firstOut, cachedOut)
  assert.equal(memoHitCount, 1)
  assert.equal(runtime.disposed, false)
  for (const off of tools.disposers) off()
  assert.equal(disposals.length, 5)
})

test('bot-tasks lifecycle, handoff, and events honor runtime.disposed and register cleanup listeners cleanly', async () => {
  const listeners = new Map()
  const runtime = { disposed: true }
  const settling = new Set()

  const lifecycle = createBotTaskLifecycle({
    ctx: { agents: new Map() },
    getState: () => ({ bots: {}, sessions: {} }),
    commitState: async () => {},
    deliveryTimeoutMs: 1000,
    isUnavailable: () => false,
    ownerOf: () => undefined,
    botOf: () => undefined,
    roomOf: () => undefined,
    runtimeConfig: undefined,
    extraFolders: undefined,
    scheduler: undefined,
    handoffs: undefined,
    approvals: undefined,
    getTeamDir: () => '/tmp/team',
    getDataRoots: () => [],
    mintId: () => 'id-1',
    onStateChanged: () => {},
    warn: () => {},
    runtime,
    settling,
    stopPendingSessions: new Set(),
    delivering: new Set(),
    pendingAutoHandoffMsgs: new Map(),
    claimedAutoHandoffMsgs: new Map(),
    pendingStripAutoHandoffMsgs: new Map(),
    strippedEmptyTurnSessions: new Map(),
    runWithStateLock: async (fn) => fn(),
    coordDb: () => undefined,
    hasCoordDb: () => false,
    writableCoordDb: () => false,
    writeReportFile: () => undefined,
    dropReportFile: () => {},
    buildTaskOwnersMap: () => new Map(),
    findTaskGlobal: () => undefined,
    findTaskScoped: () => undefined,
    taskBySession: () => undefined,
    taskWorkIdOf: (t) => `task:${t.id}`,
    isLocalCliBot: () => false,
    runningJobs: () => [],
    callerScopeOf: () => undefined,
    shouldForkTask: async () => ({ fork: false, events: [] }),
    currentSessionBind: () => undefined,
    reconcileSettledWork: async () => {},
  })

  await assert.rejects(() => lifecycle.settleTask('t-missing', { status: 'done' }), { code: 'unavailable' })

  const handoff = createBotTaskHandoff({
    ctx: { agents: new Map() },
    getState: () => ({ bots: {} }),
    commitState: async () => {},
    isUnavailable: () => false,
    ownerOf: () => undefined,
    botOf: () => undefined,
    runtimeConfig: undefined,
    extraFolders: undefined,
    scheduler: undefined,
    approvals: undefined,
    getTeamDir: () => '/tmp/team',
    mintId: () => 'h-1',
    onStateChanged: () => {},
    warn: () => {},
    runtime,
    handoffing: new Map(),
    strippedEmptyTurnSessions: new Map(),
    runWithStateLock: async (fn) => fn(),
    coordDb: () => undefined,
    hasCoordDb: () => false,
    writableCoordDb: () => false,
    taskWorkIdOf: (t) => `task:${t.id}`,
    runningJobs: () => [],
    openTaskSession: lifecycle.openTaskSession,
    applyTaskConfig: lifecycle.applyTaskConfig,
  })
  assert.equal(handoff.shouldSpawnPeerTask('missing-bot'), false)

  const events = createBotTaskEvents({
    ctx: {
      on: (eventName, fn) => {
        listeners.set(eventName, fn)
        return () => { listeners.delete(eventName) }
      },
      agents: new Map(),
    },
    getState: () => ({ bots: {} }),
    commitState: async () => {},
    isUnavailable: () => false,
    ownerOf: () => undefined,
    botOf: () => undefined,
    scheduler: undefined,
    approvals: undefined,
    onSideChatFailureAlert: () => {},
    warn: () => {},
    runtime,
    settling,
    delivering: new Set(),
    handoffing: new Map(),
    pendingAutoHandoffMsgs: new Map(),
    claimedAutoHandoffMsgs: new Map(),
    pendingStripAutoHandoffMsgs: new Map(),
    strippedEmptyTurnSessions: new Map(),
    turnEndDepth: new Map(),
    activeTurnEndPromises: new Set(),
    deferredSettledBySession: new Map(),
    pendingReconciles: new Set(),
    replacedIds: new Set(),
    skipInterceptIds: new Set(),
    addSessionMsgId: () => {},
    deleteSessionMsgId: () => {},
    runWithStateLock: async (fn) => fn(),
    coordDb: () => undefined,
    hasCoordDb: () => false,
    writableCoordDb: () => false,
    readReportFile: () => undefined,
    findTaskGlobal: () => undefined,
    findTaskScoped: () => undefined,
    taskBySession: () => undefined,
    taskWorkIdOf: (t) => `task:${t.id}`,
    runningJobs: () => [],
    settleTask: lifecycle.settleTask,
    findPeerWorkOnSession: () => undefined,
    markStrippedEmptySession: handoff.markStrippedEmptySession,
    moveForegroundToBackground: handoff.moveForegroundToBackground,
    mustIsolateHiddenWork: handoff.mustIsolateHiddenWork,
  })

  assert.equal(listeners.size, 5)
  assert.deepEqual(events.tasksView(), [])
  events.offInboxInserted()
  events.offInboxClaimed()
  events.offAutoHandoffPreStep()
  events.offTaskTurnEnd()
  assert.equal(listeners.size, 0)
})

test('send-admissions async index persists reissued aliases, detects corrupt lines, and event helper recovers lost pre-step user prompts', async (t) => {
  const { writeFile, readFile } = await import('node:fs/promises')
  const dir = mkdtempSync(join(tmpdir(), 'omx-send-adm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const indexPath = join(dir, 'omnimux', 'bots', 'send-admissions.jsonl')

  const warnings = []
  const idx = botTasksHelpers.createSendAdmissionsIndex({ path: indexPath, warn: (...args) => warnings.push(args) })
  assert.equal(await idx.ensureLoaded(), true)
  assert.equal(idx.isHealthy(), true)
  assert.equal(idx.hasRecorded('bot-1', 'req-1'), false)

  assert.equal(await idx.recordSendAttempt({
    ownerKey: 'bot-1',
    sessionId: 'sess-1',
    requestId: 'req-1',
    promptRequestId: 'req-2',
  }), true)
  await idx.recordSendAttempt({
    ownerKey: 'bot-1',
    sessionId: 'sess-1',
    requestId: 'req-2',
    promptRequestId: 'req-3',
  })
  await idx.flush()
  const raw = await readFile(indexPath, 'utf8')
  assert.match(raw, /"r":"req-1","s":"sess-1","a":"req-2"/)

  // Reload from disk and verify reissued chain + cycle safety
  const idx2 = botTasksHelpers.createSendAdmissionsIndex({ path: indexPath, warn: (...args) => warnings.push(args) })
  assert.equal(await idx2.ensureLoaded(), true)
  assert.equal(idx2.hasRecorded('bot-1', 'req-1'), true)
  assert.equal(idx2.resolveReissuedRpcId('bot-1', 'req-1'), 'req-3')
  assert.deepEqual([...idx2.collectReissuedSourceIds('bot-1', 'req-3')], ['req-3', 'req-2', 'req-1'])
  idx2.dispose()
  idx.dispose()

  // Corrupt line falls back to unhealthy so cold dedupe scan stays enabled
  const badPath = join(dir, 'bad-admissions.jsonl')
  await writeFile(badPath, '{"o":"bot-1","r":"ok","s":"s1"}\nNOT_JSON\n', 'utf8')
  const badIdx = botTasksHelpers.createSendAdmissionsIndex({ path: badPath, warn: (...args) => warnings.push(args) })
  assert.equal(await badIdx.ensureLoaded(), false)
  assert.equal(badIdx.isHealthy(), false)
  assert.equal(badIdx.hasRecorded('bot-1', 'ok'), true)
  badIdx.dispose()

  // Burned prompt event classifier (spliced in, claimed pre-step, turn errored before user/message)
  assert.equal(botTasksHelpers.promptBurnedInEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'm-burn', source: { kind: 'user', rpcId: 'rpc-burn' } }] } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Request failed' } } } },
  ], 'rpc-burn').burned, true)

  // Lost pre-step user prompt recovery via bot-tasks-events
  const listeners = new Map()
  const reissued = []
  const followups = []
  const fakeAgent = {
    id: 'sess-fg',
    session: { id: 'sess-fg', header: { id: 'sess-fg', cwd: dir }, events: [] },
    followup: async (msg) => { followups.push(msg) },
  }
  const eventCtx = {
    on(ev, fn) {
      const set = listeners.get(ev) ?? new Set()
      listeners.set(ev, set)
      set.add(fn)
      return () => {
        set.delete(fn)
        if (set.size === 0) listeners.delete(ev)
      }
    },
    get(name) {
      if (name === 'agents') return { get: id => (id === 'sess-fg' ? fakeAgent : undefined) }
      if (name === 'sessions') return { get: () => undefined }
      return undefined
    },
  }
  const evService = createBotTaskEvents({
    ctx: eventCtx,
    runtime: { disposed: false },
    isUnavailable: () => false,
    getState: () => ({ bots: { b1: { id: 'b1', sessionId: 'sess-fg', tasks: [] } } }),
    runWithStateLock: fn => fn(),
    commitState: async () => {},
    botOf: id => (id === 'b1' ? { id: 'b1', sessionId: 'sess-fg', tasks: [] } : undefined),
    ownerOf: sid => (sid === 'sess-fg' ? { foreground: true, bot: { id: 'b1', sessionId: 'sess-fg' } } : undefined),
    taskBySession: () => undefined,
    findPeerWorkOnSession: () => undefined,
    coordDb: () => null,
    hasCoordDb: () => false,
    approvals: {},
    scheduler: null,
    mustIsolateHiddenWork: () => false,
    moveForegroundToBackground: async () => ({}),
    settleTask: async () => {},
    handleTaskTurnEnd: async () => {},
    delivering: new Set(),
    settling: new Set(),
    pendingAutoHandoffMsgs: new Map(),
    claimedAutoHandoffMsgs: new Map(),
    pendingStripAutoHandoffMsgs: new Map(),
    strippedEmptyTurnSessions: new Map(),
    turnEndDepth: new Map(),
    activeTurnEndPromises: new Set(),
    deferredSettledBySession: new Map(),
    pendingReconciles: new Set(),
    replacedIds: new Set(),
    skipInterceptIds: new Set(),
    handoffing: new Map(),
    steeringInterrupts: new Map(),
    stopPendingSessions: new Set(),
    warn: () => {},
    noteReissuedPrompt: (botId, sid, orig, fresh) => reissued.push({ botId, sid, orig, fresh }),
  })

  const claimedFns = [...(listeners.get('agent/inbox/claimed') ?? [])]
  const sessionEventFns = [...(listeners.get('session/event') ?? [])]
  const msg = { id: 'm1', source: { kind: 'user', rpcId: 'rpc-lost-1' }, content: [{ type: 'text', text: 'lost prompt' }] }
  for (const fn of claimedFns) {
    fn({ agent: fakeAgent, message: msg })
  }
  for (const fn of sessionEventFns) {
    fn(fakeAgent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } })
  }
  assert.equal(evService.hasLostUserPrompts('sess-fg'), true)
  assert.equal(await evService.recoverLostPrompts('sess-fg', { botId: 'b1' }), true)
  assert.equal(followups.length, 1)
  assert.equal(reissued.length, 1)
  assert.equal(reissued[0].orig, 'rpc-lost-1')
  assert.notEqual(reissued[0].fresh, 'rpc-lost-1')
  assert.equal(evService.hasLostUserPrompts('sess-fg'), false)
  evService.offInboxInserted()
  evService.offInboxClaimed()
  evService.offAutoHandoffPreStep()
  evService.offTaskTurnEnd()
  assert.equal(listeners.size, 0)
})

test('createSendAdmissionsIndex retains live recordSendAttempt written before startup ensureLoaded settles past 6144 disk entries', async (t) => {
  const { writeFile, readFile } = await import('node:fs/promises')
  const dir = mkdtempSync(join(tmpdir(), 'omx-send-adm-race-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const indexPath = join(dir, 'send-admissions.jsonl')

  // Seed exactly SEND_ADMISSIONS_COMPACT_THRESHOLD (6144) older entries on disk.
  const lines = []
  for (let i = 0; i < 6144; i += 1) {
    lines.push(JSON.stringify({ o: 'bot-old', r: `old-${i}`, s: `sess-old-${i % 10}`, t: 1000 + i }))
  }
  await writeFile(indexPath, `${lines.join('\n')}\n`, 'utf8')

  const warnings = []
  const idx = botTasksHelpers.createSendAdmissionsIndex({ path: indexPath, warn: (...args) => warnings.push(args) })
  // Record a brand-new attempt immediately BEFORE ensureLoaded() finishes.
  const writeP = idx.recordSendAttempt({
    ownerKey: 'bot-race',
    sessionId: 'sess-race',
    requestId: 'newest-entry',
  })
  assert.equal(idx.hasRecorded('bot-race', 'newest-entry'), true)
  await Promise.all([idx.ensureLoaded(), writeP])
  await idx.flush()

  assert.equal(warnings.length, 0)
  assert.equal(idx.hasRecorded('bot-race', 'newest-entry'), true)
  const compacted = await readFile(indexPath, 'utf8')
  assert.match(compacted, /"r":"newest-entry"/)
  // Reload from compacted file to confirm durability on disk
  const idx2 = botTasksHelpers.createSendAdmissionsIndex({ path: indexPath, warn: (...args) => warnings.push(args) })
  assert.equal(await idx2.ensureLoaded(), true)
  assert.equal(idx2.hasRecorded('bot-race', 'newest-entry'), true)
  idx2.dispose()
  idx.dispose()
})
