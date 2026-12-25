import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { mentionSpans } from '../vendor/mentions.js'
import { looksLikeKey, readdMatch } from '../vendor/memory-entries.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { headOf, sliceSafe, sliceTailSafe } from './delivery.js'
import { cleanPreviewText } from './index-snapshot.js'
import { boundRoomPageRows, createGroupLedger } from './groups-ledger.js'
import { createHandoffsReceipts } from './handoffs-receipts.js'
import { inspectActiveWorkSignals } from './parts-helpers.js'
import { createBotTaskTools } from './bot-tasks-tools.js'
import { createBotTaskLifecycle } from './bot-tasks-lifecycle.js'
import { createSchedulerEvents } from './scheduler-events.js'
import { createHandoffsWork } from './handoffs-work.js'
import { mountBotTeamTools } from './tools.js'

const BOTS = [
  { id: 'alice', name: 'Alice' },
  { id: 'bob', name: 'Bob' },
]

function namesOf(text) {
  return mentionSpans(text, BOTS).map(s => (s.all ? '@all' : `@${s.bot.name}`))
}

test('W4-1: mentionSpans ignores mentions inside longer fences, double-backtick spans, indented code, and URLs while preserving inline tildes and CJK adjacency', () => {
  // 4-backtick fence wrapping inner 3-backtick block
  assert.deepEqual(
    namesOf('````\nrun this:\n```\n@everyone hi\n````\n@Alice check'),
    ['@Alice'],
  )
  // Tilde fence at line start
  assert.deepEqual(
    namesOf('~~~\n@everyone inside\n~~~\n@Bob check'),
    ['@Bob'],
  )
  // Inline ~~~ must NOT start a code fence
  assert.deepEqual(
    namesOf('thanks~~~ @Bob please check'),
    ['@Bob'],
  )
  // Double-backtick inline code span
  assert.deepEqual(
    namesOf('see ``@everyone hi`` and @Bob confirm'),
    ['@Bob'],
  )
  // Unclosed backtick must not swallow later mention
  assert.deepEqual(
    namesOf('broken `tick @Alice'),
    ['@Alice'],
  )
  // Indented code block after blank line (4 spaces & tab)
  assert.deepEqual(
    namesOf('Example:\n\n    @everyone do not ping\n\t@Bob also code\n\n@Alice take over'),
    ['@Alice'],
  )
  // First non-blank indented line or continuation after non-blank prose is NOT indented code
  assert.deepEqual(
    namesOf('    @Alice first line'),
    ['@Alice'],
  )
  assert.deepEqual(
    namesOf('Intro line\n    @Bob continuation'),
    ['@Bob'],
  )
  // Bare URLs with @handles (including CJK full-width comma right after URL)
  assert.deepEqual(
    namesOf('see https://example.org/@Alice and https://example.org/?to=@everyone，@Bob follow up'),
    ['@Bob'],
  )
  assert.deepEqual(
    namesOf('ref https://example.org#@everyone done'),
    [],
  )
  // CJK glued mention
  assert.deepEqual(
    namesOf('请问@Bob帮忙看看'),
    ['@Bob'],
  )
  // Bare URL on the same starting line as a multi-line inline code span
  assert.deepEqual(
    namesOf('https://example.org/@Alice `foo\n@everyone\nbar` @Bob'),
    ['@Bob'],
  )
  // Inline code spans around link delimiters must not falsely mask mentions between them
  assert.deepEqual(
    namesOf('`[a` @Alice `](https://example.org)`'),
    ['@Alice'],
  )
  // Valid Markdown link whose label contains an inline code span still suppresses both label and href
  assert.deepEqual(
    namesOf('[click @Alice `code`](https://example.org/@Bob)'),
    [],
  )
  // Plain fenced code block must not close prematurely on list/blockquote-prefixed fences
  assert.deepEqual(
    namesOf('```markdown\n- ```\n@everyone\n```'),
    [],
  )
  assert.deepEqual(
    namesOf('```markdown\n> ```\n@everyone\n```'),
    [],
  )
  // Inline backtick scan stops at an intermediate fenced code block
  assert.deepEqual(
    namesOf('text `\n```\n@everyone\n```\n@Alice `'),
    ['@Alice'],
  )
  // Bare URL stops at em-dash and curly quotes
  assert.deepEqual(
    namesOf('https://example.org/foo—@Bob'),
    ['@Bob'],
  )
  assert.deepEqual(
    namesOf('“https://example.org/foo”@Alice'),
    ['@Alice'],
  )
})

test('W4-2: sliceSafe, sliceTailSafe, headOf, and cleanPreviewText preserve UTF-16 surrogate pairs', () => {
  const withEmoji = 'ab😀cd'
  // index 0='a', 1='b', 2=high surrogate, 3=low surrogate, 4='c', 5='d'
  assert.equal(sliceSafe(withEmoji, 3), 'ab')
  assert.equal(sliceSafe(withEmoji, 3).toWellFormed(), sliceSafe(withEmoji, 3))
  assert.equal(sliceSafe(withEmoji, 4), 'ab😀')
  assert.equal(headOf(withEmoji, 3), 'ab')

  // Tail slice landing on low surrogate skips to next code unit
  assert.equal(sliceTailSafe(withEmoji, 3), 'cd')
  assert.equal(sliceTailSafe(withEmoji, 3).toWellFormed(), sliceTailSafe(withEmoji, 3))
  assert.equal(sliceTailSafe(withEmoji, 4), '😀cd')

  // cleanPreviewText at boundary 77 with emoji straddling 76..77
  const longText = `${'x'.repeat(76)}😀end`
  const preview = cleanPreviewText(longText)
  assert.equal(preview.toWellFormed(), preview)
  assert.equal(preview, `${'x'.repeat(76)}...`)
})

test('W4-2: boundRoomPageRows and readRoomHistory enforce byte budget while always keeping at least one row', () => {
  const bigRows = Array.from({ length: 5 }, (_, idx) => ({
    seq: idx + 1,
    text: 'a'.repeat(400),
  }))
  const bounded = boundRoomPageRows(bigRows, { fromEnd: true, maxBytes: 900 })
  assert.equal(bounded.trimmed, true)
  assert.equal(bounded.rows.length, 2)
  assert.deepEqual(bounded.rows.map(r => r.seq), [4, 5])

  // Single row larger than maxBytes is still preserved
  const single = boundRoomPageRows([{ seq: 1, text: 'z'.repeat(2000) }], { fromEnd: true, maxBytes: 100 })
  assert.equal(single.rows.length, 1)
  assert.equal(single.trimmed, false)

  const ledger = createGroupLedger({
    ctx: {},
    getState: () => ({ rooms: { r1: { id: 'r1', name: 'Room 1', seq: 5, log: bigRows } } }),
    scheduler: {},
    extraFolders: {},
    runtimeConfig: {},
    ledger: null,
    getTeamDir: () => '/tmp',
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    onRoomRowsChanged: () => {},
    graceMs: 100,
    warn: () => {},
    runtime: {},
    memberStops: new Set(),
    roomSessionInflight: new Map(),
    runLocked: fn => fn(),
    roomReports: () => null,
    findRoom: (st, id) => st.rooms?.[id],
    coordDb: () => null,
    writableCoordDb: () => false,
    mutateRoom: () => {},
    watchMemberRead: () => () => {},
    resolveRoomTargetLocation: () => ({}),
    restoreOpeningPost: () => {},
  })
  const page = ledger.readRoomHistory('r1', { limit: 40, maxBytes: 900 })
  assert.equal(page.hasMore, true)
  assert.deepEqual(page.rows.map(r => r.seq), [4, 5])

  const forwardPage = ledger.readRoomHistory('r1', { afterSeq: 0, limit: 40, maxBytes: 900 })
  assert.equal(forwardPage.hasMore, true)
  assert.deepEqual(forwardPage.rows.map(r => r.seq), [1, 2])

  // Jumping to seq 2 must always preserve seq 2 even when trailing rows exceed maxBytes
  const anchorPage = ledger.readRoomHistory('r1', { seq: 2, limit: 5, maxBytes: 500 })
  assert.equal(anchorPage.hasMore, true)
  assert.deepEqual(anchorPage.rows.map(r => r.seq), [2])
})

test('W4-2: readResultReceipt stays compatible with both surrogate-safe and legacy toWellFormed summaries', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-w4-rcpt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'coord.sqlite')
  const db = openCoordinationDb({ path: dbPath, home: dir })
  t.after(() => db.close())

  const body = `${'a'.repeat(1999)}😀${'b'.repeat(20)}`
  const legacySummary = body.slice(0, 2000).toWellFormed()
  const safeSummary = headOf(body, 2000)
  assert.notEqual(legacySummary, safeSummary)

  const parent = { workId: 'fg:alice', status: 'idle' }
  const child = { workId: 'w1', botId: 'bob', status: 'done', revision: 1 }
  const settledAt = Date.now()
  const call = {
    callId: 'c1',
    parentWorkId: parent.workId,
    childWorkId: child.workId,
    calleeBotId: child.botId,
    status: 'done',
    deliveryStatus: 'delivered',
    targetRevision: 1,
    settledAt,
    resultSummary: legacySummary,
  }
  const makeStubDb = (summary) => ({
    getInboxByDedupKey: () => ({
      kind: 'result',
      workId: parent.workId,
      callId: call.callId,
      senderBotId: child.botId,
      targetRevision: 1,
      createdAt: settledAt,
      bodyPreview: summary,
      payload: {
        outcome: 'done',
        role: 'reply',
        replyTo: child.workId,
        source: { replyTo: child.workId },
        renderedText: `[Work #W1 completed]\n${body}`,
      },
    }),
  })
  const receipts = createHandoffsReceipts({
    ctx: {},
    resultsDir: dir,
    coordDb: () => db,
    hasCoordDb: () => true,
    writes: () => true,
    isDisposed: () => false,
    warn: () => {},
  })
  assert.equal(receipts.readResultReceipt(makeStubDb(legacySummary), parent, call, child, body.length), body)
  assert.equal(
    receipts.readResultReceipt(makeStubDb(safeSummary), parent, { ...call, resultSummary: safeSummary }, child, body.length),
    body,
  )
})

test('W4-3: readdMatch allows conflicting numeric values while still blocking single-sided number edits; looksLikeKey matches common secrets', () => {
  const retryOld = 'Checkout service retry limit for failed card payments in production is 3 attempts'
  const retryNew = 'Checkout service retry limit for failed card payments in production is 5 attempts'
  assert.equal(readdMatch(retryNew, retryOld), false)
  assert.equal(readdMatch('API server listens on port 8080 in staging environment', 'API server listens on port 3000 in staging environment'), false)
  // Swapped equal-length numeric values must not be blocked as identical
  assert.equal(readdMatch('Service version is 2.1 in production', 'Service version is 1.2 in production'), false)

  // Single-sided added/dropped detail number still counts as a re-add
  assert.equal(readdMatch('Checkout service retry limit for failed card payments in production is 3 attempts', 'Checkout service retry limit for failed card payments in production is 3 attempts (PR #420)'), true)
  // Exact match still blocked
  assert.equal(readdMatch(retryOld, retryOld), true)

  // Secret parity with secret-mask.js (constructed dynamically to avoid static scanner false positives)
  assert.equal(looksLikeKey(`glpat${'-'}${'1234567890abcdefghij'}`), true)
  assert.equal(looksLikeKey(`npm${'_'}${'1234567890abcdefghijklmnopqrstuvwxyz'}`), true)
  assert.equal(looksLikeKey(`whsec${'_'}${'1234567890abcdefghijklmnop'}`), true)
  assert.equal(looksLikeKey(`AS${'IA'}${'1234567890ABCDEF'}`), true)
  assert.equal(looksLikeKey(`LT${'AI'}${'1234567890123456'}`), true)
  assert.equal(looksLikeKey(`AK${'ID'}${'1234567890123456789012345678'}`), true)
  assert.equal(looksLikeKey(`postgres://${'admin'}:${'s3cr3tpass'}@db.example.com/app`), true)
  assert.equal(looksLikeKey(`redis://:${'s3cr3tpass'}@127.0.0.1:6379`), true)
  assert.equal(looksLikeKey('https://example.com/docs/guide'), false)
})

test('W4-4: orchestration warnings, pending questions listing, user-stop wording, model provenance, and >50 active works inspection', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-w4-orch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openCoordinationDb({ path: join(dir, 'coord.sqlite'), home: dir })
  t.after(() => db.close())

  // 1. Over 50 active works: ensure inspectActiveWorkSignals still detects work #55 on session 's-55'
  for (let i = 1; i <= 55; i += 1) {
    db.createWork({
      workId: `w_bulk_${i}`,
      botId: 'alice',
      kind: 'task',
      logicalAddress: `task:bulk_${i}`,
      status: 'waiting',
      sessionId: `s-${i}`,
    })
  }
  db.addWait({
    waitId: 'wt_bulk_55',
    workId: 'w_bulk_55',
    kind: 'call',
    targetId: 'call_bulk_55',
    required: true,
  })
  const signals = inspectActiveWorkSignals({
    agent: { id: 's-55' },
    baseSignals: { reasons: [], liveActivity: false },
    coordDb: {
      isClosed: () => false,
      getForegroundWork: () => undefined,
      getWorkBySessionId: () => undefined,
      listWorks: opts => db.listWorks(opts),
      listWaits: opts => db.listWaits(opts),
      listInbox: opts => db.listInbox(opts),
    },
    locateSessionOwner: () => ({ botId: 'alice' }),
  })
  assert.equal(signals.hasDelegatedWorkWait, true)
  assert.equal(signals.liveActivity, true)

  // 2. Tools: duplicate active title warning, open-ask send warning, pending questions listing
  const botAlice = {
    id: 'alice',
    name: 'Alice',
    sessionId: 's-alice',
    model: 'deepseek/deepseek-reasoner',
    effort: 'high',
    tasks: [{ id: 't1', title: 'Audit', status: 'running', sessionId: 's-t1', workId: 'w_open_ask', startedAt: Date.now() }],
  }
  const botBob = { id: 'bob', name: 'Bob', sessionId: 's-bob', model: 'anthropic/claude-sonnet-4', effort: 'medium', tasks: [] }
  const stateObj = { bots: { alice: botAlice, bob: botBob }, mainBotIds: ['alice'], sections: [], rooms: {} }

  db.createWork({
    workId: 'w_open_ask',
    workRef: 'W99',
    botId: 'alice',
    kind: 'task',
    logicalAddress: 'task:t1',
    status: 'waiting',
    sessionId: 's-t1',
    title: 'Audit',
  })
  db.addWait({
    waitId: 'wt_ask_99',
    workId: 'w_open_ask',
    kind: 'ask',
    targetId: 'ask:99',
    required: true,
    meta: { question: 'Should we keep legacy summaries?' },
  })
  const pendingAskItems = [{
    id: 'w_open_ask',
    work: { id: 'w_open_ask', ref: 'W99', to: 'bob', question: 'Should we keep legacy summaries?' },
    wait: { meta: { question: 'Should we keep legacy summaries?' } },
  }]

  const registered = new Map()
  const aliceAgent = { id: 's-alice' }
  const mockCtx = {
    agents: { get: id => (id === 's-alice' ? aliceAgent : undefined) },
    tools: {
      register(def) {
        registered.set(def.name, def)
        return () => registered.delete(def.name)
      },
    },
  }
  createBotTaskTools({
    ctx: mockCtx,
    botOf: id => stateObj.bots[id],
    startCallMemo: new Map(),
    followUpToolRequests: new WeakMap(),
    coordDb: () => db,
    hasCoordDb: () => true,
    needInputWorksFor: id => (id === 'alice' ? pendingAskItems : []),
    findTaskScoped: (bot, ref) => bot.tasks.find(x => x.id === ref || x.title === ref),
    taskWorkIdOf: task => task.workId ?? `task:${task.id}`,
    isTaskCaller: () => false,
    callerScopeOf: () => ({ bot: botAlice, roomId: undefined, sessionId: 's-alice' }),
    startTask: async (_sid, args) => ({ id: 't2', title: args.title, forked: false }),
    isOrdinaryDelegation: () => false,
    deliverToTask: async () => ({}),
    pendingNativeStop: () => false,
    stopTask: async () => ({ stopped: true }),
    readTaskReportContent: async () => ({ taskId: 't1', title: 'Audit', status: 'running', content: 'ok', offset: 0, totalLength: 2, hasMore: false }),
  })
  const teamTools = mountBotTeamTools(mockCtx, {
    getState: () => stateObj,
    ownerOf: () => ({ bot: botAlice, foreground: true }),
    roster: { isMain: () => true, resolveBotRef: ref => stateObj.bots[ref] },
    needInputWorksFor: id => (id === 'alice' ? pendingAskItems : []),
  })
  t.after(() => teamTools.close())

  const exec = { agent: aliceAgent }
  const startOut = await registered.get('omnimux_bot_start_task').execute({ title: 'audit', brief: 'dup check' }, exec)
  assert.match(startOut, /Warning: Active task "Audit" \(t1\) already uses this title/)

  const sendOut = await registered.get('omnimux_bot_task_send').execute({ task: 't1', text: 'FYI update' }, exec)
  assert.match(sendOut, /Warning: #W99 has 1 open blocking question\(s\) still awaiting omnimux_bot_answer_work/)

  const listTasksOut = await registered.get('omnimux_bot_task_list').execute({}, exec)
  assert.match(listTasksOut, /Pending questions awaiting your answer:/)
  assert.match(listTasksOut, /#W99 \(from Bob\): Should we keep legacy summaries\?/)

  const listBotsOut = await registered.get('omnimux_bot_list').execute({}, exec)
  assert.match(listBotsOut, /Pending questions awaiting your answer:/)
  assert.match(listBotsOut, /#W99 \(from Bob\): Should we keep legacy summaries\?/)

  // Cross-room and private-Bot ask_back isolation in both omnimux_bot_task_list and omnimux_bot_list
  const scopedAsks = [
    {
      id: 'w_priv',
      work: { id: 'w_priv', ref: 'W42', to: 'bob', privacyScoped: true, visibility: 'private', roomId: null, question: 'PRIVATE_SECRET_QUESTION' },
      wait: { meta: { question: 'PRIVATE_SECRET_QUESTION' } },
    },
    {
      id: 'w_roomA',
      work: { id: 'w_roomA', ref: 'W43', to: 'bob', privacyScoped: false, roomId: 'rA', question: 'ROOM_A_QUESTION' },
      wait: { meta: { question: 'ROOM_A_QUESTION' } },
    },
    {
      id: 'w_roomB',
      work: { id: 'w_roomB', ref: 'W44', to: 'bob', privacyScoped: false, roomId: 'rB', question: 'ROOM_B_QUESTION' },
      wait: { meta: { question: 'ROOM_B_QUESTION' } },
    },
  ]
  const isoRegistered = new Map()
  const isoCtx = {
    agents: { get: () => aliceAgent },
    tools: {
      register(def) {
        isoRegistered.set(def.name, def)
        return () => isoRegistered.delete(def.name)
      },
    },
  }
  let callerRoom = 'rB'
  let callerTask = undefined
  createBotTaskTools({
    ctx: isoCtx,
    botOf: id => stateObj.bots[id],
    startCallMemo: new Map(),
    followUpToolRequests: new WeakMap(),
    coordDb: () => db,
    hasCoordDb: () => true,
    needInputWorksFor: () => scopedAsks,
    findTaskScoped: () => undefined,
    taskWorkIdOf: tk => `task:${tk.id}`,
    isTaskCaller: () => Boolean(callerTask),
    callerScopeOf: () => ({ bot: botAlice, roomId: callerRoom, sessionId: 's-roomB' }),
    startTask: async () => ({ id: 'tx', title: 'tx', forked: false }),
    isOrdinaryDelegation: () => false,
    deliverToTask: async () => ({}),
    pendingNativeStop: () => false,
    stopTask: async () => ({ stopped: true }),
    readTaskReportContent: async () => ({ taskId: 't1', title: 'Audit', status: 'done', content: '', offset: 0, totalLength: 0, hasMore: false }),
  })
  const isoTeamTools = mountBotTeamTools(isoCtx, {
    getState: () => stateObj,
    ownerOf: () => ({ bot: botAlice, foreground: !callerTask && !callerRoom, room: callerRoom ? { id: callerRoom } : undefined, task: callerTask }),
    roster: { isMain: () => true, resolveBotRef: ref => stateObj.bots[ref] },
    needInputWorksFor: () => scopedAsks,
  })
  t.after(() => isoTeamTools.close())

  const roomBTasks = await isoRegistered.get('omnimux_bot_task_list').execute({}, exec)
  assert.doesNotMatch(roomBTasks, /PRIVATE_SECRET_QUESTION/)
  assert.doesNotMatch(roomBTasks, /ROOM_A_QUESTION/)
  assert.match(roomBTasks, /ROOM_B_QUESTION/)

  const roomBBots = await isoRegistered.get('omnimux_bot_list').execute({}, exec)
  assert.doesNotMatch(roomBBots, /PRIVATE_SECRET_QUESTION/)
  assert.doesNotMatch(roomBBots, /ROOM_A_QUESTION/)
  assert.match(roomBBots, /ROOM_B_QUESTION/)

  callerRoom = undefined
  callerTask = { id: 't1' }
  const taskBots = await isoRegistered.get('omnimux_bot_list').execute({}, exec)
  assert.doesNotMatch(taskBots, /Pending questions awaiting your answer:/)

  // 3. Model provenance & user-stopped wording in scheduler-events buildResultMeta
  let capturedResultMeta
  const ev = createSchedulerEvents({
    ctx: { on: () => () => {} },
    getState: () => stateObj,
    botOf: id => stateObj.bots[id],
    inputBlocked: () => false,
    isTaskFinishing: () => false,
    waitsForApproval: () => false,
    answerText: (_w, text) => text,
    coordDb: {
      getWork: () => undefined,
      listCalls: () => [],
      updateApiMeta: () => {},
      reconcileDeliveryStatus: ({ prepareResult }) => {
        capturedResultMeta = prepareResult(
          { workId: 'w1', workRef: 'W1', botId: 'bob', kind: 'task', originKind: 'bot', apiMeta: { cancelCause: 'user' } },
          'Done!',
          'done',
        )
        return { action: 'none' }
      },
    },
    activeClaims: new Map(),
    activeWorkClaims: new Map(),
    liveTurns: new Map(),
    fallbackYieldedSessions: new Map(),
    strippedEmptyTurns: new Map(),
    pendingFallbackNoteAcks: new Map(),
    pendingDeliveryMeta: new Map(),
    isStopped: () => false,
    emitWorkSettled: () => {},
    applyDeliveryEffects: () => {},
    kickScheduler: async () => {},
    runningJobsCount: () => 0,
  })
  ev.reconcileReceipt({})
  assert.match(capturedResultMeta.resultMeta.renderedText, /model: anthropic\/claude-sonnet-4, effort: medium/)

  // User-stopped via handoffs-work cancelWork
  db.createWork({
    workId: 'w_user_stop',
    workRef: 'W77',
    botId: 'bob',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:u77',
    status: 'running',
    sessionId: 's-bob-77',
  })
  let stoppedMeta
  const origStop = db.stopWork.bind(db)
  db.stopWork = (id, opts) => {
    stoppedMeta = opts?.resultMeta
    return origStop(id, opts)
  }
  const hw = createHandoffsWork({
    ctx: {},
    ownerOf: () => undefined,
    botOf: id => stateObj.bots[id],
    roomOf: () => undefined,
    scheduler: { isReadOnly: () => false, activeToolOfSession: sid => (sid === 's-t1' ? { name: 'read_file', since: 1 } : undefined) },
    onStateChanged: () => {},
    coordDb: () => db,
    hasCoordDb: () => true,
    writableCoordDb: () => true,
    requests: { forgetBotRequests: () => {} },
    nameOf: id => stateObj.bots[id]?.name,
    resultName: x => x,
    keptName: x => x,
    readResultFile: () => undefined,
    readResultReceipt: () => undefined,
  })
  hw.cancelWork('w_user_stop', { reason: 'Stopped by user', by: 'user', cancelCause: 'user' })
  assert.match(stoppedMeta.renderedText, /stopped by user/)
  assert.match(stoppedMeta.renderedText, /Do not restart or re-delegate this work unless the user asks\./)

  // worksView includes model, effort, and liveTool for running work
  db.createWork({
    workId: 'w_live_tool',
    workRef: 'W88',
    botId: 'alice',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:t1-live',
    status: 'running',
    sessionId: 's-t1',
  })
  const liveView = hw.worksView().find(w => w.workId === 'w_live_tool')
  assert.equal(liveView.model, 'deepseek/deepseek-reasoner')
  assert.equal(liveView.effort, 'high')
  assert.deepEqual(liveView.liveTool, { name: 'read_file', since: 1 })

  // deliverTaskResultToParent includes model tag on done and user-stop guidance on stopped
  const delivered = []
  const lc = createBotTaskLifecycle({
    ctx: {
      agents: { get: () => ({ id: 's-alice', status: 'idle', followup: m => delivered.push(m) }) },
      sessions: { get: () => ({ id: 's-alice', events: [] }) },
    },
    getState: () => stateObj,
    commitState: async (next) => { Object.assign(stateObj, next) },
    isUnavailable: () => false,
    ownerOf: sid => (sid === 's-alice' ? { bot: botAlice, foreground: true } : undefined),
    botOf: id => stateObj.bots[id],
    roomOf: () => undefined,
    scheduler: { isReadOnly: () => false },
    runWithStateLock: fn => fn(),
    coordDb: () => db,
    hasCoordDb: () => true,
    writableCoordDb: () => true,
    writeReportFile: () => undefined,
    dropReportFile: () => {},
    buildTaskOwnersMap: () => new Map(),
    findTaskGlobal: () => undefined,
    findTaskScoped: () => undefined,
    taskBySession: () => undefined,
    taskWorkIdOf: tk => `task:${tk.id}`,
    isLocalCliBot: () => false,
    runningJobs: () => [],
    callerScopeOf: () => undefined,
    shouldForkTask: async () => ({ fork: false, events: [] }),
    onStateChanged: () => {},
    warn: () => {},
    runtime: { disposed: false },
    settling: new Set(),
    stopPendingSessions: new Set(),
    delivering: new Set(),
  })
  const doneTask = { id: 't-done', title: 'Finished', status: 'running', sessionId: 's-tdone' }
  stateObj.bots.alice = { ...stateObj.bots.alice, tasks: [...stateObj.bots.alice.tasks, doneTask] }
  await lc.settleTask(stateObj.bots.alice, doneTask, 'done', { text: 'All green', settleWork: false, notifyForeground: true })
  const doneMsg = delivered.at(-1)?.content?.[0]?.text ?? ''
  assert.match(doneMsg, /model: deepseek\/deepseek-reasoner, effort: high/)

  const stopTaskEntry = { id: 't-ustop', title: 'Cancelled', status: 'running', sessionId: 's-tustop' }
  stateObj.bots.alice = { ...stateObj.bots.alice, tasks: [...stateObj.bots.alice.tasks, stopTaskEntry] }
  await lc.settleTask(stateObj.bots.alice, stopTaskEntry, 'stopped', { error: 'User stopped', cancelCause: 'user', settleWork: false, notifyForeground: true })
  const stopMsg = delivered.at(-1)?.content?.[0]?.text ?? ''
  assert.match(stopMsg, /stopped by user/)
  assert.match(stopMsg, /Do not restart unless the user asks\./)

  // turn/end clears live tool and notifies onToolActivityChanged for tracked task/claim sessions
  const notifiedSessions = []
  const toolLiveTurns = new Map([['s-tool-clear', {
    turn: 1,
    since: 1,
    texts: [],
    steps: 1,
    tools: {
      count: 1,
      activeTool: () => ({ name: 'read_file', since: 1 }),
      observe: () => {},
      interrupted: () => [],
    },
    info: { taskId: 't-clear' },
  }]])
  const toolEv = createSchedulerEvents({
    ctx: { on: () => () => {} },
    getState: () => stateObj,
    botOf: id => stateObj.bots[id],
    inputBlocked: () => false,
    isTaskFinishing: () => false,
    waitsForApproval: () => false,
    answerText: (_w, text) => text,
    coordDb: { getWork: () => undefined, listCalls: () => [], updateApiMeta: () => {} },
    activeClaims: new Map(),
    activeWorkClaims: new Map(),
    liveTurns: toolLiveTurns,
    fallbackYieldedSessions: new Map(),
    strippedEmptyTurns: new Map(),
    pendingFallbackNoteAcks: new Map(),
    pendingDeliveryMeta: new Map(),
    isStopped: () => false,
    emitWorkSettled: () => {},
    applyDeliveryEffects: () => {},
    kickScheduler: async () => {},
    runningJobsCount: () => 0,
    onToolActivityChanged: sid => notifiedSessions.push(sid),
  })
  toolEv.handleSessionEvent({ id: 's-tool-clear' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(toolLiveTurns.has('s-tool-clear'), false)
  assert.deepEqual(notifiedSessions, ['s-tool-clear'])
})
