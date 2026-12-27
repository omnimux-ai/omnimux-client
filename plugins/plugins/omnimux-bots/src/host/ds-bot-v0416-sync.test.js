import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import fc from 'fast-check'
import { linesFor } from '../vendor/steward.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import {
  httpStatusOfError,
  isCombinedOverflowMessage,
  isContextOverflowMessage,
  isOutputConfigLimitMessage,
  isTokenContextOverflow,
  parseCombinedOutputReserve,
  parseContextWindowLimit,
} from './overload.js'
import { isOverflowFailure } from './parts-helpers.js'
import { createContextRuntime } from './context-runtime.js'
import { createPartsCompaction } from './parts-compaction.js'
import { createPartsSwitch } from './parts-switch.js'
import { install as installParts } from './parts.js'
import { createGroupCrudActions } from './groups-crud.js'
import { createGroupRecovery } from './groups-recovery.js'
import { createGroupTurns } from './groups-turns.js'
import { createHandoffsWork } from './handoffs-work.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK } from './delivery.js'

test('PR #4656 property: linesFor subtracts full reserve when >= 1024 remains and clamps by inputCeiling', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 4_096, max: 1_000_000 }),
      fc.integer({ min: 0, max: 999_000 }),
      fc.option(fc.integer({ min: 1_024, max: 1_000_000 }), { nil: undefined }),
      (window, reserve, inputCeiling) => {
        const lines = linesFor({ window, reserve, inputCeiling })
        const remaining = window - reserve
        const baseExpected = reserve === 0 || remaining >= 1_024 ? remaining : Math.floor(window / 2)
        const expected = inputCeiling !== undefined && inputCeiling >= 1_024 && inputCeiling < baseExpected
          ? inputCeiling
          : baseExpected
        assert.equal(lines.usable, expected)
        assert.ok(lines.hard <= lines.usable)
        assert.ok(lines.check <= lines.hard)
      },
    ),
    { numRuns: 100 },
  )

  // Concrete reserve > window / 2 case that previously deadlocked
  const deadzone = linesFor({ window: 131_072, reserve: 128_000 })
  assert.equal(deadzone.usable, 3_072)
  assert.ok(deadzone.hard < 3_072)
})

test('PR #4656: overload parsing classifies combined input+output 400s and excludes 429/quota and standalone max_tokens', () => {
  const anthropic = 'input length and max_tokens exceed context limit: 140000 + 65536 > 200000'
  assert.equal(parseContextWindowLimit(anthropic), 200_000)
  assert.equal(parseCombinedOutputReserve(anthropic), 65_536)
  assert.equal(isCombinedOverflowMessage(anthropic), true)
  assert.equal(isOutputConfigLimitMessage(anthropic), false)
  assert.equal(isContextOverflowMessage(anthropic), true)
  assert.equal(isOverflowFailure({ status: 400, message: anthropic }), true)

  const vertex = 'This model accepts at most 1048576 combined input and output tokens'
  assert.equal(parseContextWindowLimit(vertex), 1_048_576)
  assert.equal(isCombinedOverflowMessage(vertex), true)
  assert.equal(isOverflowFailure({ status: 400, message: vertex }), true)

  // Unrecoverable output reserve exhausting window is rejected
  const impossible = 'input length and max_tokens exceed context limit: 1000 + 199500 > 200000'
  assert.equal(isOutputConfigLimitMessage(impossible), true)
  assert.equal(isOverflowFailure({ status: 400, message: impossible }), false)

  // Rate limit, periodic quota, HTTP 429, and standalone max_tokens errors are excluded
  assert.equal(httpStatusOfError({ message: 'HTTP 429 Too Many Requests' }), 429)
  assert.equal(isOverflowFailure({ status: 429, message: 'input length and max_tokens exceed context limit: 140000 + 65536 > 200000' }), false)
  assert.equal(isOverflowFailure({ status: 400, message: 'Rate limit exceeded: 200000 tokens per minute' }), false)
  assert.equal(isOverflowFailure({ status: 400, message: 'max_tokens must be at most 8192' }), false)
  assert.equal(isTokenContextOverflow({ code: 'RATE_LIMIT', message: 'context length exceeded' }), false)
})

test('PR #4656: contextRuntime keeps default vs explicit maxTokens combined ceilings orthogonal', async () => {
  const warnings = []
  const ctx = {
    get: name => (name === 'omnimuxBotLlmBridge'
      ? { resolveModelInfo: async () => ({ context: { contextWindow: 200_000 }, defaultMaxTokens: 32_000 }) }
      : undefined),
  }
  const rt = createContextRuntime(ctx, { warn: msg => warnings.push(msg) })
  const routeDefault = { provider: 'acme', model: 'm1' }
  const routeExplicit = { provider: 'acme', model: 'm1', maxTokens: 8_192 }

  // Learn combined default ceiling 200000 - 65536 = 134464
  rt.learnWindowCeiling(routeDefault, {
    status: 400,
    message: 'input length and max_tokens exceed context limit: 140000 + 65536 > 200000',
    lastInputTokens: 140_000,
    currentHard: 180_000,
    currentWindowSource: 'model-declared',
  })

  const winDefault = await rt.resolveWindow({ route: routeDefault })
  assert.equal(winDefault.source, 'learned')
  assert.equal(winDefault.reserve, 65_536)
  // Since window (200_000) - reserve (65_536) already equals 134_464, no extra inputCeiling clamp is needed
  assert.equal(winDefault.inputCeiling, undefined)

  // Explicit maxTokens session must NOT inherit default reserve pollution
  const winExplicit = await rt.resolveWindow({ route: routeExplicit })
  assert.equal(winExplicit.reserve, 8_192)
  assert.equal(winExplicit.inputCeiling, undefined)

  const linesDefault = await rt.linesForSession({ route: routeDefault })
  assert.equal(linesDefault.usable, 134_464)

  // Combined overflow without explicit output reserve learns an inputCeiling strictly below baseUsable
  rt.learnWindowCeiling(routeExplicit, {
    status: 400,
    message: 'combined input and output tokens exceed context limit',
    lastInputTokens: 100_000,
    currentHard: 180_000,
    currentWindowSource: 'model-declared',
  })
  const winExplicitLearned = await rt.resolveWindow({ route: routeExplicit })
  assert.equal(winExplicitLearned.inputCeiling, 90_000)
  const linesExplicit = await rt.linesForSession({ route: routeExplicit })
  assert.equal(linesExplicit.usable, 90_000)

  rt.clearWindowCache()
  const resetWin = await rt.resolveWindow({ route: routeDefault })
  assert.equal(resetWin.source, 'model-declared')
  assert.equal(resetWin.reserve, 32_000)
})

test('PR #4638: fresh handoff part skips idle re-switch loop and consumes without double-counting', async () => {
  const partBaseWrites = []
  const warnings = []
  const switchesCalled = []
  const contextRuntime = {
    partBaseOf: () => undefined,
    setPartBase: (id, val) => partBaseWrites.push([id, val]),
    checkPrefixShare: () => {},
  }
  const unworkedSession = {
    id: 'sess-fresh',
    deriveMessages: () => [
      {
        role: 'user',
        content: [{ type: 'text', text: '[Handoff]' }],
        source: { kind: BOTS_SOURCE_KIND, handoff: true },
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: HANDOFF_ACK }],
      },
    ],
  }
  const switcher = createPartsSwitch({
    rt: {
      state: { bots: { b1: { id: 'b1', name: 'A' } }, rooms: {}, switching: {} },
      warn: (...args) => warnings.push(args.join(' ')),
      createSession: async () => {
        switchesCalled.push('switched')
        return 'sess-next'
      },
    },
    ctx: { get: () => undefined },
    contextRuntime,
    isReadOnly: () => false,
    RECENT_TOKENS_CAP: 16_384,
    NOTE_RETRY_TOKENS: 16_384,
    NOTE_TIMEOUT_MS: 10_000,
    writeSegmentNote: async () => true,
    measureSessionTokens: () => ({ totalTokens: 90_000, nodes: [{ seq: 0, tokens: 10_000 }] }),
    tokensOf: () => 90_000,
    isLocalSession: () => false,
    workingSizeOf: () => 90_000,
    locateSessionOwner: () => ({ botId: 'b1' }),
    partsOf: () => [],
    partsOfThread: () => [],
    resolveRawNote: () => undefined,
    handoffPackage: () => '[Handoff]',
    handoffLines: async () => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }),
    resolveAuxPlan: async () => ({ effort: 'off', limit: 8_192 }),
    invokeBridgeAux: async () => ({ text: '', finish: 'stop' }),
    resolveLinesForSession: async () => ({ window: 100_000, usable: 80_000, check: 64_000, hard: 76_000 }),
    detectActiveWork: () => ({ reasons: [], liveActivity: false }),
    decide: async () => 'switch',
    condense: async () => false,
    clearMidTurnCondensed: () => {},
  })

  await switcher.checkContext({ id: 'sess-fresh', status: 'idle', session: unworkedSession })
  assert.equal(switchesCalled.length, 0, 'unworked handoff part must never trigger another idle switch')
  assert.ok(partBaseWrites.some(([id, val]) => id === 'sess-fresh' && val === 90_000))
  assert.ok(warnings.some(msg => msg.includes('skipping automatic handoff')))

  // consumeFreshPart on already committed handoff must NOT double-count + freshEstimate
  const home = mkdtempSync(join(tmpdir(), 'omx-parts-fresh-'))
  try {
    const listeners = new Map()
    const baseWrites = []
    let cancelSignalAborted = false
    const rt = {
      home,
      config: { timeZone: 'UTC' },
      state: { bots: { b1: { id: 'b1', name: 'Alpha', sessionId: 'sess-1' } }, rooms: { r1: { id: 'r1', members: ['b1'], sessions: { b1: 'sess-r1' } } } },
      ctx: {
        get: () => undefined,
        on: (ev, fn) => {
          listeners.set(ev, fn)
          return () => listeners.delete(ev)
        },
      },
      contextRuntime: {
        partBaseOf: () => undefined,
        setPartBase: (id, val) => baseWrites.push([id, val]),
        setCliCompactions: () => {},
        epochOf: () => 0,
        bumpEpoch: () => 1,
        checkPrefixShare: () => {},
      },
      isBotSession: sid => sid === 'sess-1' || sid === 'sess-r1',
      roomOf: sid => (sid === 'sess-r1' ? rt.state.rooms.r1 : undefined),
      warn: () => {},
    }
    const parts = installParts(rt)
    // Verify idle compaction abort hook cancels only on fresh user/group relays (#4579)
    const comp = createPartsCompaction({
      rt,
      ctx: rt.ctx,
      config: {},
      contextRuntime: rt.contextRuntime,
      clock: parts.clock,
      RECENT_TOKENS_CAP: 1024,
      RECENT_LINE_CAP: 1024,
      TRAIL_TOKENS_CAP: 512,
      NOTE_RETRY_TOKENS: 1024,
      NOTE_TIMEOUT_MS: 5_000,
      STEWARD_TOKENS_CAP: 1024,
      STEWARD_TIMEOUT_MS: 5_000,
      STEWARD_LINES_CAP: 10,
      measureSessionTokens: () => ({ totalTokens: 100 }),
      tokensOf: () => 100,
      isLocalSession: () => true,
      workingSizeOf: () => 100,
      locateSessionOwner: () => ({ botId: 'b1', roomId: 'r1' }),
      partsOf: () => [],
      partsOfThread: () => [],
      partLines: () => ({ lines: [] }),
      recentToolActivity: async () => [],
    })
    rt.localAgentCompact = async (_id, sig) => new Promise((_res, rej) => {
      sig.addEventListener('abort', () => {
        cancelSignalAborted = true
        rej(Object.assign(new Error('aborted'), { code: 'cancelled' }))
      }, { once: true })
    })
    const condenseP = comp.condense({ id: 'sess-r1', session: { id: 'sess-r1' } }, { check: 50, hard: 80 }, { inTurn: false })
    assert.equal(comp.cancelIdleCompaction('sess-r1'), true)
    assert.equal(await condenseP, undefined)
    assert.equal(cancelSignalAborted, true)
    assert.ok(listeners.has('agent/pre-step'))
    assert.ok(listeners.has('agent/inbox/inserted'))
    parts.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('PR #4517, #4579 & c0bf8bdcb: group cross-turn caller isolation, one-shot claim touch, and dropped segment approval cancellation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-group-batch1-'))
  try {
    const db = openCoordinationDb({ path: join(dir, 'coordination.sqlite') })
    const oldInvite = db.createWork({
      workId: 'rw-invite-old',
      botId: 'a',
      kind: 'room_work',
      originKind: 'group',
      roomId: 'r1',
      logicalAddress: 'room:r1:a',
      sessionId: 'sess-a',
      status: 'waiting',
      meta: { routeKind: 'invite', callerExchangeId: 'ex-old' },
    }).work
    const newInvite = db.createWork({
      workId: 'rw-invite-new',
      botId: 'a',
      kind: 'room_work',
      originKind: 'group',
      roomId: 'r1',
      logicalAddress: 'room:r1:a',
      sessionId: 'sess-a',
      status: 'running',
      meta: { routeKind: 'invite', callerExchangeId: 'ex-new' },
    }).work
    const nestedCall = db.createWork({
      workId: 'rw-call-nested',
      botId: 'a',
      kind: 'room_work',
      originKind: 'group',
      roomId: 'r1',
      logicalAddress: 'room:r1:a',
      sessionId: 'sess-a',
      parentWorkId: oldInvite.workId,
      status: 'running',
      meta: { routeKind: 'call', exchangeId: 'ex-call' },
    }).work

    // #4517: resolveWorkForSession strictly isolates by liveInfo.exchangeId
    let liveInfo = { role: 'room', exchangeId: 'ex-new' }
    const hw = createHandoffsWork({
      ctx: {},
      ownerOf: () => ({ room: { id: 'r1' }, bot: { id: 'a' } }),
      botOf: id => ({ id, name: id }),
      roomOf: () => ({ id: 'r1' }),
      scheduler: { coordDb: db, liveTurnInfo: () => liveInfo, isReadOnly: () => false },
      getBotTasks: () => undefined,
      teamDirOf: () => dir,
      onStateChanged: () => {},
      coordDb: () => db,
      hasCoordDb: () => true,
      writableCoordDb: () => true,
      requests: { forgetBotRequests: () => {} },
      nameOf: id => id,
      resultName: () => 'r.txt',
      keptName: () => undefined,
      readResultFile: () => undefined,
      readResultReceipt: () => undefined,
    })
    assert.equal(hw.resolveWorkForSession('sess-a')?.workId, newInvite.workId)
    liveInfo = { role: 'room', exchangeId: 'ex-missing' }
    assert.equal(hw.resolveWorkForSession('sess-a'), undefined)

    // #4517: callInGroup drops stale invite parent from earlier exchange while keeping nested call parent
    let capturedRunInput
    const state = {
      bots: { a: { id: 'a', name: 'Alpha' }, b: { id: 'b', name: 'Beta' } },
      rooms: {
        r1: {
          id: 'r1',
          name: 'Room',
          members: ['a', 'b'],
          sessionId: 'relay-1',
          sessions: { a: 'sess-a', b: 'sess-b' },
          segments: { a: [{ sessionId: 'sess-a-old', endedAt: 1 }], b: [{ sessionId: 'sess-b-old', endedAt: 2 }] },
          seq: 0,
        },
      },
    }
    const cancelledApprovals = []
    const clearedRoots = []
    const crud = createGroupCrudActions({
      ctx: {},
      getState: () => state,
      scheduler: { coordDb: db, isReadOnly: () => false },
      approvals: { cancelApprovalsForSession: sid => cancelledApprovals.push(sid) },
      extraFolders: { clearWritableRoots: sid => clearedRoots.push(sid), syncWritableRoots: async () => {} },
      roomReports: () => undefined,
      findRoom: (s, id) => s.rooms[id],
      coordDb: () => db,
      writableCoordDb: () => true,
      mutateState: async fn => fn(state),
      mutateRoom: async (id, fn) => fn(state.rooms[id]),
      memberStopGuard: () => () => true,
      withStoppingMembers: async (_r, _ids, fn) => fn(),
      isMemberStopping: () => false,
      validateMembers: ids => ids,
      validatePermission: p => p ?? 'default',
      resolveRoomWorkDirs: async () => ({ workDir: undefined, extraDirs: [] }),
      appendRoomRow: async (target, row) => ({ ...row, seq: ++target.seq }),
      ensureMemberSession: async (_r, bot) => state.rooms.r1.sessions[bot.id],
      runMemberTurn: async (input) => { capturedRunInput = input; return { status: 'done', text: 'ok' } },
      stopMembers: async () => [],
      assertStopped: () => {},
      stopRoomWork: async () => {},
      onStateChanged: () => {},
      emitRoomEvent: () => {},
      warn: () => {},
    })

    await crud.callInGroup({
      roomId: 'r1',
      callerBot: state.bots.a,
      targetBot: state.bots.b,
      text: 'Fresh exchange call',
      parentWorkId: oldInvite.workId,
      callerExchangeId: 'ex-new',
    })
    assert.equal(capturedRunInput.parentWorkId, newInvite.workId, 'must drop stale ex-old invite parent and bind ex-new')

    await crud.callInGroup({
      roomId: 'r1',
      callerBot: state.bots.a,
      targetBot: state.bots.b,
      text: 'Nested call keeps parent',
      parentWorkId: nestedCall.workId,
      callerExchangeId: 'ex-new',
    })
    assert.equal(capturedRunInput.parentWorkId, nestedCall.workId, 'nested routeKind=call parent must stay intact across exchanges')

    // #4579: offClaim invokes touchOnClaim only once for fresh non-silent room relay claims
    const listeners = new Map()
    const sessionWaiters = new Map()
    let touchCalls = 0
    const waiter = {
      key: 'ex-claim',
      recheck: undefined,
      touchOnClaim: () => { touchCalls += 1; return true },
    }
    sessionWaiters.set('sess-b', waiter)
    const turns = createGroupTurns({
      ctx: { on: (ev, fn) => { listeners.set(ev, fn); return () => listeners.delete(ev) } },
      getState: () => state,
      botOf: id => state.bots[id],
      scheduler: { coordDb: db, isReadOnly: () => false },
      emitRoomEvent: () => {},
      graceMs: 1_000,
      jobNoticeMs: 1_000,
      jobTimeoutMs: 5_000,
      warn: () => {},
      runtime: { disposed: false },
      activeSpeakers: new Map(),
      roomQueues: new Map(),
      sessionWaiters,
      wakingParents: new Set(),
      roomProbes: (_id, fn) => fn(),
      startupWakes: new Set(),
      findRoom: (s, id) => s.rooms[id],
      coordDb: () => db,
      writableCoordDb: () => true,
      mutateRoom: async (id, fn) => fn(state.rooms[id]),
      isSpeakingInRoom: () => false,
      memberStopGuard: () => () => true,
      awaitRecovery: async (_k, fn) => fn(),
      readTurn: async () => undefined,
      isMemberStopping: () => false,
      discardStoppedMemberInput: () => {},
      buildMemberPrompt: () => ({ text: 'hi', latestSeq: 1 }),
      reconcileLedger: async () => {},
      appendRoomRow: async (t, r) => r,
      ensureMemberSession: async () => 'sess-b',
      stopGroupWorks: () => {},
      canDispatch: () => true,
      suspendDelivery: () => {},
      queueInvitation: async () => {},
    })
    const onClaim = listeners.get('agent/inbox/claimed')
    onClaim({ agent: { id: 'sess-b' }, turn: 1, message: { id: 'm1', source: { idempotencyKey: 'ex-claim', form: 'relay', role: 'room', silent: true } } })
    assert.equal(touchCalls, 0, 'silent relay must not trigger touchOnClaim')
    onClaim({ agent: { id: 'sess-b' }, turn: 1, message: { id: 'm2', source: { idempotencyKey: 'ex-claim', form: 'relay', role: 'room' } } })
    assert.equal(touchCalls, 1)
    turns.offTurnEvents()
    turns.offClaim?.()
    turns.offIdle?.()
    turns.offDiscarded?.()

    // c0bf8bdcb: deleteGroup & onBotDeleted cancel dropped historical room-segment approvals
    await crud.deleteGroup('r1')
    assert.ok(cancelledApprovals.includes('sess-a'))
    assert.ok(cancelledApprovals.includes('sess-a-old'))
    assert.ok(cancelledApprovals.includes('sess-b-old'))
    assert.ok(clearedRoots.includes('sess-a-old'))

    const delApprovals = []
    state.rooms.r2 = { id: 'r2', name: 'R2', members: ['a'], sessions: { a: 'sess-a2' }, segments: { a: [{ sessionId: 'sess-a2-seg' }] } }
    const rec = createGroupRecovery({
      ctx: {},
      getState: () => state,
      botOf: id => state.bots[id],
      scheduler: { coordDb: db, isReadOnly: () => false },
      approvals: { cancelApprovalsForSession: sid => delApprovals.push(sid) },
      groupGoals: () => undefined,
      groupTasks: () => undefined,
      roomReports: () => undefined,
      emitRoomEvent: () => {},
      onStateChanged: () => {},
      recoveryTimeoutMs: 500,
      warn: () => {},
      runtime: { disposed: false },
      activeSpeakers: new Map(),
      sessionWaiters: new Map(),
      roomProbes: (_id, fn) => fn(),
      startupWakes: new Set(),
      findRoom: (s, id) => s.rooms[id],
      coordDb: () => db,
      hasCoordDb: () => true,
      writableCoordDb: () => true,
      mutateRoom: async () => {},
      isSpeakingInRoom: () => false,
      memberStopGuard: () => () => true,
      awaitRecovery: async () => {},
      readTurn: async () => {},
      withStoppingMembers: async (_r, _ids, fn) => fn(),
      isMemberStopping: () => false,
      listActiveRoomSpeakers: () => [],
      reconcileLedger: async () => {},
      appendRoomRow: async () => {},
      runMemberTurn: async () => {},
      failUnsentCall: () => false,
      scheduleGroupParentWake: () => {},
      enqueueRoomWork: () => {},
    })
    await rec.onBotDeleted('a', ['r2'])
    assert.ok(delApprovals.includes('sess-a2'))
    assert.ok(delApprovals.includes('sess-a2-seg'))

    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function requestFinishProbe(t, contextWindow) {
  const listeners = new Map()
  const ctx = {
    get: name => name === 'omnimuxBotLlmBridge'
      ? { resolveModelInfo: async () => ({ context: { contextWindow }, defaultMaxTokens: 32_000 }) }
      : undefined,
    on(event, listen) {
      listeners.set(event, listen)
      return () => listeners.delete(event)
    },
  }
  const contextRuntime = createContextRuntime(ctx)
  const home = mkdtempSync(join(tmpdir(), 'omx-attempt-'))
  const parts = installParts({ ctx, contextRuntime, home, isBotSession: id => id === 'bots-session' })
  t.after(async () => {
    await parts.close()
    rmSync(home, { recursive: true, force: true })
  })

  const onFinish = listeners.get('agent/request-finish')
  assert.equal(typeof onFinish, 'function')
  return { contextRuntime, onFinish }
}

test('request finish learns an overflow for the attempted model and its explicit output reserve', async t => {
  const { contextRuntime, onFinish } = requestFinishProbe(t, 256_000)
  const oldRoute = { provider: 'prior-provider', model: 'prior-model' }
  const config = { provider: 'attempt-provider', model: 'attempt-model', maxTokens: 16_384 }
  const agent = {
    id: 'bots-session',
    session: { id: 'bots-session', requestHeader: () => ({ config: oldRoute }) },
  }
  const nextDecision = { kind: 'retry' }
  const finish = reason => onFinish({ agent, config, reason, signal: new AbortController().signal }, async () => nextDecision)
  assert.equal(await finish({ kind: 'stop' }), nextDecision)
  assert.equal(await finish({
    kind: 'aborted',
    failure: { code: 'REQUEST_ABORTED', message: 'request aborted' },
  }), nextDecision)
  assert.equal((await contextRuntime.resolveWindow(agent.session, { route: config })).source, 'model-declared')

  assert.equal(await finish({
    kind: 'error',
    failure: {
      code: 'CONTEXT_WINDOW_EXCEEDED',
      status: 400,
      message: 'input length and max_tokens exceed context limit: 140000 + 65536 > 200000',
    },
  }), nextDecision)

  const learned = await contextRuntime.resolveWindow(agent.session, { route: config })
  assert.equal(learned.source, 'learned')
  assert.equal(learned.window, 200_000)
  assert.equal(learned.reserve, 16_384)
  assert.equal(learned.inputCeiling, 134_464)
  const defaultRoute = { provider: config.provider, model: config.model }
  assert.equal((await contextRuntime.resolveWindow(agent.session, { route: defaultRoute })).reserve, 32_000)
  assert.equal((await contextRuntime.resolveWindow(agent.session)).source, 'model-declared')

  const interrupted = { ...config, model: 'interrupted-model' }
  assert.equal(await onFinish({
    agent,
    config: interrupted,
    signal: new AbortController().signal,
    reason: {
      kind: 'aborted',
      failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'maximum context length is 128000 tokens' },
    },
  }, async () => nextDecision), nextDecision)
  assert.equal((await contextRuntime.resolveWindow(agent.session, { route: interrupted })).window, 128_000)
})

test('a DSH adapter default and the same explicit maxTokens keep separate input limits', async t => {
  const { contextRuntime, onFinish } = requestFinishProbe(t, 200_000)
  const route = { provider: 'acme', model: 'm1' }
  const config = Object.freeze({ ...route, maxTokens: 32_000 })
  const header = { config: { ...config }, adapterDefaults: { maxTokens: true } }
  const session = { id: 'bots-session', requestHeader: () => header }
  const agent = { id: session.id, session }
  const failure = {
    code: 'CONTEXT_WINDOW_EXCEEDED',
    status: 400,
    message: 'input length and max_tokens exceed context limit: 140000 + 65536 > 200000',
  }
  const report = attempted => onFinish({ agent, config: attempted, reason: { kind: 'error', failure } }, async () => undefined)
  const usable = async attempted => (await contextRuntime.linesForSession(session, { route: attempted })).usable

  await report(config)
  assert.equal(await usable(route), 134_464)
  assert.equal(await usable(), 134_464)
  assert.equal(await usable(config), 168_000)
  assert.equal(header.config.maxTokens, 32_000)

  contextRuntime.clearWindowCache()
  const otherModel = { ...config, model: 'm2' }
  await report(otherModel)
  assert.equal(await usable(otherModel), 134_464)
  assert.equal(await usable({ ...route, model: 'm2' }), 168_000)
  const otherReserve = { ...config, maxTokens: 16_384 }
  await report(otherReserve)
  assert.equal(await usable(otherReserve), 134_464)
  assert.equal(await usable(), 168_000)
})
