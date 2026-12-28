import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { BOTS_SOURCE_KIND, createBotUserMessage, queryDeliveryStatus } from './delivery.js'
import { acquireHostLock, canonicalDir, createScheduler } from './scheduler.js'

function createSchedulerHarness(root, { bots = {}, beforeObserve, ...options } = {}) {
  const dshHome = join(root, 'dsh')
  mkdirSync(dshHome, { recursive: true })
  const handlers = new Map()
  const agents = new Map()
  const sessions = new Map()
  const persisted = new Map()
  const prompts = []
  const blocked = new Set()

  const emitSessionEvent = (session, event) => {
    for (const fn of handlers.get('session/event') ?? []) {
      fn(session, event)
    }
    for (const fn of handlers.get('internal/dispatch') ?? []) {
      fn('emit', 'session/event', [session, event])
    }
  }
  const runPreStep = async (agent, step = 1, messages = []) => {
    const chain = [...(handlers.get('agent/pre-step') ?? [])]
    const enter = () => Promise.resolve({ kind: 'enter', messages })
    return chain.reduceRight((next, fn) => () => fn({ agent, step, messages }, next), enter)()
  }

  const ctx = {
    on(event, listener) {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(listener)
      return () => set.delete(listener)
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: {
      get: id => sessions.get(id),
      async flush() { return true },
    },
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id) ?? persisted.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        const copy = structuredClone(s)
        await beforeObserve?.(id)
        return {
          ...copy,
          source: sessions.has(id) ? 'live' : 'prepared',
          inheritedEventCount: 0,
          [Symbol.dispose]() {},
        }
      },
    },
    sessionController: {
      async resolveAgent(id) {
        if (!agents.has(id)) {
          const sess = sessions.get(id) ?? persisted.get(id) ?? { id, header: { id, cwd: root }, events: [] }
          sessions.set(id, sess)
          agents.set(id, { id, session: sess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
        }
        return { agent: agents.get(id) }
      },
      async prompt(input) {
        prompts.push(input)
        const s = sessions.get(input.sessionId) ?? { id: input.sessionId, header: { id: input.sessionId, cwd: root }, events: [] }
        sessions.set(input.sessionId, s)
        const msg = createBotUserMessage(input.content, input.source)
        s.events.push({ seq: s.events.length, type: 'agent/inbox/inserted', data: { target: 'next-turn', inserted: [msg] } })
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => ({ bots }),
    botOf: id => bots[id],
    chatOf: id => bots[id]?.sessionId,
    teamDirOf: () => root,
    resolveLogicalSession: addr => {
      if (addr?.startsWith('foreground:')) return bots[addr.slice('foreground:'.length)]?.sessionId
      return undefined
    },
    inputBlocked: sid => blocked.has(sid),
    ...options,
  })

  return {
    dshHome,
    ctx,
    scheduler,
    agents,
    sessions,
    persisted,
    prompts,
    handlers,
    setBlocked(sid, flag = true) {
      if (flag) blocked.add(sid)
      else blocked.delete(sid)
    },
    emitSessionEvent,
    runPreStep,
    cleanup() {
      scheduler.close()
    },
  }
}

test('scheduler enforces 0o600 SQLite permissions and readonly fallback on secondary window', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-lock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const primary = createSchedulerHarness(join(root, 'shared'))
  t.after(() => primary.cleanup())

  assert.equal(primary.scheduler.isReadOnly(), false)
  const dirMode = statSync(join(primary.dshHome, 'omnimux', 'bots')).mode & 0o777
  const dbMode = statSync(primary.scheduler.dbPath).mode & 0o777
  assert.equal(dirMode, 0o700)
  assert.equal(dbMode, 0o600)

  // Simulate another live window (foreign pid = process.ppid) owning host.lock for the same dshHome
  rmSync(primary.scheduler.lockPath, { force: true })
  const foreignLock = acquireHostLock(primary.scheduler.lockPath, { pid: process.ppid, staleMs: 60_000 })
  foreignLock.claim()
  t.after(() => foreignLock.release())

  const secondCtx = {
    on: () => () => {},
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: () => undefined },
    sessionQuery: { observeSession: async () => { throw new Error('unused') } },
    sessionController: {},
    logger: { warn() {} },
  }
  const secondary = createScheduler(secondCtx, { dshHome: primary.dshHome })
  t.after(() => secondary.close())
  assert.equal(secondary.isReadOnly(), true)
  assert.equal(secondary.coordDb.readonly, true)
  await assert.doesNotReject(() => secondary.kickScheduler())
})

test('D1 zero-wake notes stay queued without waking, attach only on step=1 after block check, and ack on user/message', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d1-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const sessA = { id: 'sess-a', header: { id: 'sess-a', cwd: root }, events: [] }
  h.sessions.set('sess-a', sessA)
  const agentA = { id: 'sess-a', session: sessA, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
  h.agents.set('sess-a', agentA)

  // Dispatch zero-wake note targeting botA's foreground work
  const noteRes = h.scheduler.dispatchNote('fg:botA', 'Remember to check edge case', { senderBotId: 'botB' })
  assert.equal(noteRes.queuedInDb, true)
  assert.equal(noteRes.delivered, false)
  assert.equal(h.prompts.length, 0) // Zero scheduler wake!
  assert.equal(h.scheduler.coordDb.listInbox(noteRes.workId, { unreadOnly: true }).length, 1)

  // Non-waking step (no waking messages) must NOT attach notes
  const idleStep = await h.runPreStep(agentA, 1, [])
  assert.deepEqual(idleStep, { kind: 'enter', messages: [] })

  // Real waking turn starts on step 1 -> note is prepended before waking message
  const wakeMsg = createBotUserMessage('Start review', { kind: BOTS_SOURCE_KIND, form: 'relay', role: 'request' })
  const step1 = await h.runPreStep(agentA, 1, [wakeMsg])
  assert.equal(step1.kind, 'enter')
  assert.equal(step1.messages.length, 2)
  const noteMsg = step1.messages[0]
  assert.equal(noteMsg.source.kind, BOTS_SOURCE_KIND)
  assert.ok(Object.isFrozen(noteMsg))
  assert.match(noteMsg.content[0].text, /Remember to check edge case/)

  // Step > 1 must NOT attach the unread note again before ack
  const step2 = await h.runPreStep(agentA, 2, [wakeMsg])
  assert.equal(step2.messages.length, 1)

  // Still unread in SQLite until session/event persists user/message!
  assert.equal(h.scheduler.coordDb.listInbox(noteRes.workId, { unreadOnly: true }).length, 1)

  // Simulate session/event persisting user/message with matching source
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: noteMsg.source } })
  assert.equal(h.scheduler.coordDb.listInbox(noteRes.workId, { unreadOnly: true }).length, 0)
})

test('D2 cold recovery transitions interrupted tool turns to needs_verification and requeues unqueued works', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d2-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-fg', workDir: root },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const db = h.scheduler.coordDb
  // Interrupted mid-tool work
  db.createWork({
    workId: 'w-tool',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'task:t1',
    status: 'running',
    sessionId: 'sess-tool',
  })
  h.scheduler.recordDirectDeliveryAttempt({ workId: 'w-tool', idempotencyKey: 'req-tool-1', sessionId: 'sess-tool' })
  db.addWait({ waitId: 'wt-orphan-appr', workId: 'w-tool', kind: 'approval', targetId: 'approval:dead', required: true })
  h.persisted.set('sess-tool', {
    id: 'sess-tool',
    header: { id: 'sess-tool', cwd: root },
    events: [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, idempotencyKey: 'req-tool-1' }, content: [{ type: 'text', text: 'Edit file' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'tc-1', name: 'edit_file' } },
    ],
  })

  // Unqueued work (message received in inbox, no user/message persisted)
  db.createWork({
    workId: 'w-unqueued',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'foreground:botA',
    status: 'running',
    sessionId: 'sess-unq',
  })
  db.receiveMessage({
    workId: 'w-unqueued',
    kind: 'request',
    bodyPreview: 'Retry me',
    payload: { text: 'Retry me' },
    dshIdempotencyKey: 'k-unq-1',
    wake: false,
  })
  h.persisted.set('sess-unq', {
    id: 'sess-unq',
    header: { id: 'sess-unq', cwd: root },
    events: [],
  })

  // Fail-closed unreadable log check when session file exists on disk but observeSession throws not-found
  const sessDir = join(h.dshHome, 'sessions')
  mkdirSync(sessDir, { recursive: true })
  writeFileSync(join(sessDir, 'sess-corrupt.jsonl'), '{"broken": ', 'utf8')
  await assert.rejects(
    queryDeliveryStatus({
      agents: { get: () => undefined },
      sessionQuery: {
        async observeSession() {
          throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        },
      },
      get: () => undefined,
    }, 'sess-corrupt', { idempotencyKey: 'req-1' }, { dshHome: h.dshHome }),
    { code: 'session/log_unreadable' },
  )

  await h.scheduler.adoptLiveWork({ reconcileTasks: async () => {} })

  const toolWork = db.getWork('w-tool')
  assert.equal(toolWork.status, 'needs_verification')
  assert.equal(db.listWaits({ workId: 'w-tool', status: 'open' }).length, 0)

  const unqWork = db.getWork('w-unqueued')
  assert.ok(['queued', 'running'].includes(unqWork.status))
})

test('D3 scheduler enforces 1:1 session mutex and canonical symlink same-workdir write lock while keeping foreground free', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d3-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const realWorkDir = join(root, 'repo')
  const symlinkWorkDir = join(root, 'repo-link')
  mkdirSync(realWorkDir, { recursive: true })
  symlinkSync(realWorkDir, symlinkWorkDir)
  assert.equal(canonicalDir(symlinkWorkDir), canonicalDir(realWorkDir))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'fg-a', workDir: realWorkDir },
    botB: { id: 'botB', name: 'Beta', sessionId: 'fg-b', workDir: symlinkWorkDir },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb

  db.createWork({
    workId: 'w-a',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'task:ta',
    status: 'queued',
    priority: 'interactive',
    sessionId: 'sess-ta',
    workspaceDir: realWorkDir,
  })
  db.receiveMessage({ workId: 'w-a', kind: 'request', bodyPreview: 'A', payload: { text: 'A' }, dshIdempotencyKey: 'da', wake: true })

  db.createWork({
    workId: 'w-b',
    botId: 'botB',
    kind: 'task',
    logicalAddress: 'task:tb',
    status: 'queued',
    priority: 'interactive',
    sessionId: 'sess-tb',
    workspaceDir: symlinkWorkDir,
  })
  db.receiveMessage({ workId: 'w-b', kind: 'request', bodyPreview: 'B', payload: { text: 'B' }, dshIdempotencyKey: 'db', wake: true })

  db.createWork({
    workId: 'w-fg',
    botId: 'botA',
    kind: 'foreground',
    logicalAddress: 'foreground:botA',
    status: 'queued',
    priority: 'foreground',
    sessionId: 'fg-a',
    workspaceDir: realWorkDir,
  })
  db.receiveMessage({ workId: 'w-fg', kind: 'request', bodyPreview: 'FG', payload: { text: 'FG' }, dshIdempotencyKey: 'dfg', wake: true })

  await Promise.all([h.scheduler.kickScheduler(), h.scheduler.kickScheduler()])

  const statuses = [db.getWork('w-a').status, db.getWork('w-b').status]
  assert.equal(statuses.filter(s => s === 'running').length, 1)
  assert.equal(statuses.filter(s => s === 'queued').length, 1)
  assert.equal(db.getWork('w-fg').status, 'running')
})

test('D4 yieldToolTurn concludes tool turn and yields work cleanly to waiting on turn/end', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d4-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bots = { botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root } }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb

  db.createWork({
    workId: 'w-ask',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'foreground:botA',
    status: 'queued',
    sessionId: 'sess-a',
  })
  db.receiveMessage({ workId: 'w-ask', kind: 'request', bodyPreview: 'Go', payload: { text: 'Go' }, dshIdempotencyKey: 'k-go', wake: true })
  await h.scheduler.kickScheduler()

  let concluded = false
  const agent = h.agents.get('sess-a')
  h.scheduler.yieldToolTurn({ agent, concludeTurn() { concluded = true } }, 'waiting_ask_back')
  assert.equal(concluded, true)

  const nextStep = await h.runPreStep(agent, 2, [createBotUserMessage('Go')])
  assert.deepEqual(nextStep, { kind: 'enter', messages: [] })

  h.emitSessionEvent(agent.session, { type: 'turn/end', data: {} })
  assert.equal(db.getWork('w-ask').status, 'waiting')
})

test('D1 silent note prepended before waking reply preserves reply turnEntry.info and BOTS_SOURCE_KIND', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d1-shadow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const sessA = { id: 'sess-a', header: { id: 'sess-a', cwd: root }, events: [] }
  h.sessions.set('sess-a', sessA)
  const agentA = { id: 'sess-a', session: sessA, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
  h.agents.set('sess-a', agentA)

  const db = h.scheduler.coordDb
  const fg = db.ensureForegroundWork({ botId: 'botA', sessionId: 'sess-a', workspaceDir: root }).work
  const noteRes = h.scheduler.dispatchNote(fg.workId, 'Silent FYI before reply', { senderBotId: 'botB' })
  db.receiveMessage({
    workId: fg.workId,
    kind: 'result',
    senderBotId: 'botB',
    bodyPreview: 'Completed W1',
    payload: {
      role: 'reply',
      replyTo: 'w-1',
      workRef: 'W1',
      renderedText: '[Work #W1 completed]\nDone',
      source: { replyTo: 'w-1', workRef: 'W1', resultRef: 'W1' },
    },
    wake: true,
  })

  await h.scheduler.kickScheduler({ botId: 'botA' })
  const delivered = h.prompts.at(-1)
  assert.ok(delivered)
  const wakeMsg = createBotUserMessage(delivered.content, { kind: BOTS_SOURCE_KIND, rpcId: delivered.requestId })
  const step1 = await h.runPreStep(agentA, 1, [wakeMsg])
  assert.equal(step1.messages.length, 2)
  assert.equal(step1.messages[0].source.role, 'note')

  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 1 } })
  // DSH emits prepended note first, then waking message second (with rawSrc.kind === 'user' from sessionController.prompt)
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: step1.messages[0].source } })
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: { kind: 'user', rpcId: delivered.requestId } } })

  const info = h.scheduler.liveTurnInfo('sess-a')
  assert.equal(info.kind, BOTS_SOURCE_KIND)
  assert.equal(info.role, 'reply')
  assert.equal(info.resultRef, 'W1')
  assert.equal(db.listInbox(noteRes.workId, { unreadOnly: true, includeNotes: true }).length, 0)
})

test('waking user/message ack and turn/end never swallow un-bundled silent notes (trailing or interleaved)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-d1-noswallow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const sessA = { id: 'sess-a', header: { id: 'sess-a', cwd: root }, events: [] }
  h.sessions.set('sess-a', sessA)
  h.agents.set('sess-a', { id: 'sess-a', session: sessA, status: 'idle', inbox: { nextTurn: [], nextStep: [] } })

  const db = h.scheduler.coordDb
  const fg = db.ensureForegroundWork({ botId: 'botA', sessionId: 'sess-a', workspaceDir: root }).work

  // Case 1: request at seq=1, silent note at seq=2; waking user/message fires without pre-step note attachment
  db.receiveMessage({ workId: fg.workId, kind: 'request', bodyPreview: 'Req 1', payload: { text: 'Req 1' }, wake: true })
  const trailingNote = h.scheduler.dispatchNote(fg.workId, 'Trailing silent note', { senderBotId: 'botB' })
  assert.equal(trailingNote.seq, 2)

  await h.scheduler.kickScheduler({ botId: 'botA' })
  const p1 = h.prompts.at(-1)
  assert.ok(p1)
  assert.equal(db.getWork(fg.workId).lastDeliveredSeq, 1)
  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: { kind: 'user', rpcId: p1.requestId } } })
  const afterAck1 = db.listInbox(fg.workId, { unreadOnly: true, includeNotes: true })
  assert.deepEqual(afterAck1.map(m => m.seq), [2])

  h.emitSessionEvent(sessA, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  const afterEnd1 = db.listInbox(fg.workId, { unreadOnly: true, includeNotes: true })
  assert.deepEqual(afterEnd1.map(m => m.seq), [2])

  // Case 2: interleaved silent note at seq=2 (still unread) + new request at seq=3
  db.receiveMessage({ workId: fg.workId, kind: 'request', bodyPreview: 'Req 2', payload: { text: 'Req 2' }, wake: true })
  await h.scheduler.kickScheduler({ botId: 'botA' })
  const p2 = h.prompts.at(-1)
  assert.ok(p2)
  assert.equal(db.getWork(fg.workId).lastDeliveredSeq, 3)
  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 2 } })
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: { kind: 'user', rpcId: p2.requestId } } })
  h.emitSessionEvent(sessA, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  const afterEnd2 = db.listInbox(fg.workId, { unreadOnly: true, includeNotes: true })
  assert.deepEqual(afterEnd2.map(m => m.seq), [2])
})

test('scheduler preserves activeClaims on stripped empty step=1 turn/end while still settling genuine empty replies', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-empty-turn-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const sessA = { id: 'sess-a', header: { id: 'sess-a', cwd: root }, events: [] }
  h.sessions.set('sess-a', sessA)
  const agentA = { id: 'sess-a', session: sessA, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
  h.agents.set('sess-a', agentA)

  const db = h.scheduler.coordDb
  // 1. Stripped empty step=1 turn/end while w-queued is still pending in agent.inbox must NOT settle w-queued
  db.createWork({
    workId: 'w-queued',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'task:w-queued',
    status: 'queued',
    sessionId: 'sess-a',
  })
  db.receiveMessage({ workId: 'w-queued', kind: 'request', bodyPreview: 'Real work', payload: { text: 'Real work' }, dshIdempotencyKey: 'k-wq', wake: true })
  await h.scheduler.kickScheduler({ workId: 'w-queued' })
  const delivered = h.prompts.at(-1)
  assert.ok(delivered)
  agentA.inbox.nextTurn.push(createBotUserMessage(delivered.content, delivered.source))

  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 1 } })
  h.scheduler.markStrippedEmptyTurn('sess-a', 1)
  h.emitSessionEvent(sessA, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  assert.equal(db.getWork('w-queued').status, 'running')
  assert.equal(h.scheduler.activeClaims.has('sess-a'), true)

  // Turn 2 executes w-queued and settles with its real reply
  const claimedMsg = agentA.inbox.nextTurn.shift()
  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 2 } })
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: claimedMsg.source } })
  h.emitSessionEvent(sessA, { type: 'step/start', data: { turn: 2, step: 1 } })
  h.emitSessionEvent(sessA, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Real answer' }] } } })
  h.emitSessionEvent(sessA, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.equal(db.getWork('w-queued').status, 'done')
  assert.equal(db.getWork('w-queued').resultSummary, 'Real answer')

  // 2. Genuine empty reply (user/message + step/start ran with 0 assistant text) still settles as done
  db.createWork({
    workId: 'w-empty-ok',
    botId: 'botA',
    kind: 'task',
    logicalAddress: 'task:w-empty-ok',
    status: 'queued',
    sessionId: 'sess-a',
  })
  db.receiveMessage({ workId: 'w-empty-ok', kind: 'request', bodyPreview: 'Silent', payload: { text: 'Silent' }, dshIdempotencyKey: 'k-we', wake: true })
  await h.scheduler.kickScheduler({ workId: 'w-empty-ok' })
  const deliveredEmpty = h.prompts.at(-1)
  h.emitSessionEvent(sessA, { type: 'turn/start', data: { turn: 3 } })
  h.emitSessionEvent(sessA, { type: 'user/message', data: { source: { kind: 'user', rpcId: deliveredEmpty.requestId } } })
  h.emitSessionEvent(sessA, { type: 'step/start', data: { turn: 3, step: 1 } })
  h.emitSessionEvent(sessA, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  assert.equal(db.getWork('w-empty-ok').status, 'done')
  assert.equal(db.getWork('w-empty-ok').resultSummary, '')
})

test('dispatchClaimedWork never delivers to an inputBlocked session: rebinds peer work to live fg or fails dedicated task', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-blocked-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = {
    botA: {
      id: 'botA',
      name: 'Alpha',
      sessionId: 'sess-live-fg',
      workDir: root,
      tasks: [{ id: 'task-ded', workId: 'task:task-ded', sessionId: 'sess-blocked-task', status: 'done' }],
    },
  }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())
  h.setBlocked('sess-old-fg', true)
  h.setBlocked('sess-blocked-task', true)

  for (const sid of ['sess-old-fg', 'sess-live-fg', 'sess-blocked-task']) {
    const sess = { id: sid, header: { id: sid, cwd: root }, events: [] }
    h.sessions.set(sid, sess)
    h.agents.set(sid, { id: sid, session: sess, status: 'idle', inbox: { nextTurn: [], nextStep: [] } })
  }

  const db = h.scheduler.coordDb
  // 1. Queued peer work still pointing at blocked sess-old-fg rebinds onto sess-live-fg
  db.createWork({
    workId: 'w-peer-stale',
    botId: 'botA',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:w-peer-stale',
    status: 'queued',
    sessionId: 'sess-old-fg',
  })
  db.receiveMessage({ workId: 'w-peer-stale', kind: 'request', bodyPreview: 'Peer work', payload: { text: 'Peer work' }, dshIdempotencyKey: 'k-ps', wake: true })
  await h.scheduler.kickScheduler({ workId: 'w-peer-stale' })

  assert.equal(h.prompts.some(p => p.sessionId === 'sess-old-fg'), false)
  assert.equal(h.prompts.some(p => p.sessionId === 'sess-live-fg' && p.content[0].text === 'Peer work'), true)
  assert.equal(db.getWork('w-peer-stale').sessionId, 'sess-live-fg')
  assert.equal(db.getWork('w-peer-stale').status, 'running')

  // 2. Dedicated originKind='task' whose session is blocked NEVER falls back to foreground and fails cleanly
  const promptsBefore = h.prompts.length
  db.createWork({
    workId: 'task:task-ded',
    botId: 'botA',
    kind: 'task',
    originKind: 'task',
    logicalAddress: 'task:task-ded',
    status: 'queued',
    sessionId: 'sess-blocked-task',
  })
  db.receiveMessage({ workId: 'task:task-ded', kind: 'request', bodyPreview: 'Ded work', payload: { text: 'Ded work' }, dshIdempotencyKey: 'k-ded', wake: true })
  await h.scheduler.kickScheduler({ workId: 'task:task-ded' })

  assert.equal(h.prompts.length, promptsBefore)
  assert.equal(db.getWork('task:task-ded').status, 'failed')
})

test('agent/status idle transition dispatches queued ready work deferred during turn/end while agent was still running', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-agent-idle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const bots = { botA: { id: 'botA', name: 'Alpha', sessionId: 'sess-a', workDir: root } }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())

  const sessA = { id: 'sess-a', header: { id: 'sess-a', cwd: root }, events: [] }
  const agentA = { id: 'sess-a', session: sessA, status: 'running', inbox: { nextTurn: [], nextStep: [] } }
  h.sessions.set('sess-a', sessA)
  h.agents.set('sess-a', agentA)

  const db = h.scheduler.coordDb
  db.ensureForegroundWork({
    botId: 'botA',
    workId: 'fg:botA',
    logicalAddress: 'foreground:botA',
    sessionId: 'sess-a',
    workspaceDir: root,
  })
  db.receiveMessage({
    workId: 'fg:botA',
    kind: 'ask',
    bodyPreview: 'Need decision',
    payload: { role: 'ask_back', text: 'Need decision' },
    dshIdempotencyKey: 'k-idle-race',
    wake: true,
  })

  // Deferred while agentA is running; turn/end fires BEFORE agentA.status transitions to idle (DSH agent-loop order).
  await h.scheduler.kickScheduler({ botId: 'botA', workId: 'fg:botA' })
  assert.equal(h.prompts.length, 0)

  h.emitSessionEvent(sessA, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(h.prompts.length, 0)

  // Now agentA transitions to idle and emits agent/status; scheduler must immediately drain ready queue.
  agentA.status = 'idle'
  for (const fn of h.handlers.get('agent/status') ?? []) {
    fn({ agent: agentA, status: 'idle' })
  }
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(h.prompts.length, 1)
  assert.equal(h.prompts[0].sessionId, 'sess-a')
  assert.match(h.prompts[0].content[0].text, /Need decision/u)
})


test('a new turn ignores the previous turn’s fallback yield marker', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-yield-recovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root)
  t.after(() => h.cleanup())
  const session = { id: 'task-session' }
  const agent = { id: session.id, session }
  const messages = [{ id: 'answer', source: { kind: 'user' }, content: [{ type: 'text', text: 'Version 2' }] }]

  h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  h.scheduler.yieldToolTurn({ agent, concludeTurn() {} }, 'waiting_ask_back')
  assert.deepEqual(await h.runPreStep(agent, 2, messages), { kind: 'enter', messages: [] })
  h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual(await h.runPreStep(agent, 2, messages), { kind: 'enter', messages })
})

test('scheduler releases orphan waits only when the target is gone or conclusively terminal', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-orphan-wait-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root)
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const parent = db.createWork({ botId: 'parent', kind: 'task', sessionId: 'parent-session' }).work
  const child = db.createWork({ botId: 'child', kind: 'task' }).work
  const activeQuestion = db.createWork({ botId: 'reviewer', kind: 'task' }).work
  const callId = 'completed-review'
  db.createCall({ callId, parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: 'parent', calleeBotId: 'child' })
  const ask = db.addWait({ workId: parent.workId, kind: 'ask', targetId: 'pending-review', targetWorkId: activeQuestion.workId })
  db.receiveMessage({ workId: parent.workId, kind: 'request', bodyPreview: 'Begin review' })
  const claim = db.claimReady({ workId: parent.workId })
  db.yieldWork({ workId: parent.workId, claimToken: claim.claimToken, ackThroughSeq: claim.claimedInboxSeq })

  // Persist a terminal call with the original result recorded but with a stale wait.
  // Leave its child work active, which the existing waiting view otherwise counts as live.
  const raw = new DatabaseSync(db.path)
  try {
    raw.prepare("UPDATE calls SET status = 'done', delivery_status = 'delivered', result_summary = 'Review passed' WHERE call_id = ?").run(callId)
  } finally {
    raw.close()
  }
  db.receiveMessage({ workId: parent.workId, callId, kind: 'result', dedupKey: `call:${callId}:result`, bodyPreview: 'Review passed', wake: false })

  await h.scheduler.adoptLiveWork()
  assert.deepEqual(db.listWaits({ workId: parent.workId, status: 'open' }).map(w => w.waitId), [ask.wait.waitId])
  assert.equal(h.prompts.length, 0)
  db.resolveWait({
    waitId: ask.wait.waitId,
    inboxMessage: { kind: 'answer', bodyPreview: 'Continue' },
  })
  await h.scheduler.kickScheduler()
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].content[0].text, /Review passed/)
  assert.match(h.prompts[0].content[0].text, /Continue/)
  await h.scheduler.kickScheduler()
  assert.equal(h.prompts.length, 1)
})

test('runtime reconciliation checks the original delivery before resuming unread answers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-detached-delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bots = { botA: { id: 'botA', sessionId: 'new-session' } }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const worker = db.createWork({ botId: 'botA', kind: 'task', logicalAddress: 'foreground:botA', sessionId: 'old-session' }).work
  db.receiveMessage({ workId: worker.workId, kind: 'note', bodyPreview: 'Unrelated silent note' })
  db.receiveMessage({ workId: worker.workId, kind: 'request', bodyPreview: 'Original request' })
  const claim = db.claimReady({ workId: worker.workId })
  const { deliveryKey } = db.beginDeliveryAttempt({ workId: worker.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
  db.receiveMessage({ workId: worker.workId, kind: 'answer', bodyPreview: 'New answer', wake: false })
  const message = { id: 'original-message', content: [{ type: 'text', text: 'Original request' }], source: { idempotencyKey: deliveryKey } }
  const events = [{ seq: 1, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [message] } }]
  h.persisted.set('old-session', { id: 'old-session', header: { id: 'old-session' }, events })

  // Hold while the old session still owns the accepted message.
  await h.scheduler.kickScheduler({ workId: worker.workId })
  assert.equal(h.prompts.length, 0)
  assert.equal(db.getWork(worker.workId).activeDeliveryKey, deliveryKey)

  events.push(
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    { seq: 3, type: 'user/message', data: message },
    { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'yielded' } } },
  )
  await h.scheduler.kickScheduler({ workId: worker.workId })
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].content[0].text, /New answer/)
  assert.doesNotMatch(h.prompts[0].content[0].text, /Original request/)
  assert.deepEqual(db.listInbox(worker.workId, { unreadOnly: true }).map(m => m.bodyPreview), ['Unrelated silent note', 'New answer'])
})

test('runtime resumes a detached answer only after live inbox activity has drained', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-detached-answer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root)
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const caller = db.createWork({ botId: 'caller', kind: 'task' }).work
  const worker = db.createWork({ botId: 'worker', kind: 'task', status: 'running', sessionId: 'worker-session' }).work
  const { wait } = db.askBack({ askerWorkId: worker.workId, targetWorkId: caller.workId, bodyPreview: 'Which version?' })
  db.resolveWait({ waitId: wait.waitId, inboxMessage: { kind: 'answer', bodyPreview: 'Use Version 2' } })
  const session = { id: worker.sessionId, events: [] }
  const inbox = { nextTurn: [{ id: 'existing-message' }], nextStep: [] }
  h.agents.set(worker.sessionId, { id: worker.sessionId, session, status: 'idle', inbox })

  await h.scheduler.kickScheduler({ workId: worker.workId })
  assert.equal(db.getWork(worker.workId).status, 'running')
  assert.equal(h.prompts.length, 0)
  inbox.nextTurn.length = 0
  await h.scheduler.kickScheduler({ workId: worker.workId })
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].content[0].text, /Use Version 2/)
  await h.scheduler.kickScheduler({ workId: worker.workId })
  assert.equal(h.prompts.length, 1)
})

test('startup holds a delivery whose original session has disappeared even if the logical address is open', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-missing-delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bots = { botA: { id: 'botA', sessionId: 'current-session' } }
  const h = createSchedulerHarness(root, { bots })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const worker = db.createWork({ botId: 'botA', kind: 'task', logicalAddress: 'foreground:botA', sessionId: 'removed-session' }).work
  db.receiveMessage({ workId: worker.workId, kind: 'request', bodyPreview: 'Previously submitted work' })
  const claim = db.claimReady({ workId: worker.workId })
  const { deliveryKey } = db.beginDeliveryAttempt({ workId: worker.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
  h.persisted.set('current-session', { id: 'current-session', events: [] })

  await h.scheduler.adoptLiveWork()
  assert.equal(h.prompts.length, 0)
  const held = db.getWork(worker.workId)
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.activeDeliveryKey, deliveryKey)
  assert.equal(held.sessionId, 'removed-session')
})

test('live delegation does not settle returned input as failed or stopped before execution', async t => {
  for (const reason of [{ kind: 'error' }, { kind: 'aborted', reason: { kind: 'user' } }]) {
    const root = mkdtempSync(join(tmpdir(), 'omx-live-return-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const h = createSchedulerHarness(root)
    t.after(() => h.cleanup())
    const db = h.scheduler.coordDb
    const session = { id: 'worker-session', header: { id: 'worker-session', cwd: root }, events: [] }
    const inbox = { nextTurn: [], nextStep: [] }
    const agent = { id: session.id, session, status: 'idle', inbox, followup(msg) { inbox.nextTurn.push(msg) } }
    h.sessions.set(session.id, session)
    h.agents.set(session.id, agent)
    const work = db.createWork({ botId: 'worker', kind: 'task', sessionId: session.id }).work
    const request = db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Pending request', wake: true }).message
    await h.scheduler.kickScheduler({ workId: work.workId })
    const original = inbox.nextTurn.shift()
    assert.equal(original.source.coordWorkId, work.workId)
    h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
    inbox.nextTurn.unshift(original)
    h.emitSessionEvent(session, { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } })
    h.emitSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason } })
    const paused = db.getWork(work.workId)
    assert.equal(paused.status, 'needs_verification')
    assert.equal(paused.activeDeliveryKey, original.source.idempotencyKey)
    assert.equal(h.scheduler.activeClaims.has(session.id), false)
    assert.equal(db.listInbox(work.workId, { unreadOnly: true })[0].seq, request.seq)
    assert.deepEqual(inbox.nextTurn, [original])
  }
})

test('returned native claims do not rearm or acknowledge a kept input on startup or a new answer', async t => {
  for (const startup of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'omx-kept-input-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const h = createSchedulerHarness(root)
    t.after(() => h.cleanup())
    const db = h.scheduler.coordDb
    const work = db.createWork({ botId: 'worker', kind: 'task', sessionId: 'kept-session' }).work
    const key = 'kept-delivery'
    const input = db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Kept input' }).message
    const claim = db.claimReady({ workId: work.workId })
    db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq, idempotencyKey: key })
    db.receiveMessage({ workId: work.workId, kind: 'answer', bodyPreview: 'New answer', wake: false })
    const item = { id: 'original', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: key } }
    const insert = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [item] } }
    h.persisted.set(work.sessionId, { id: work.sessionId, events: [
      insert, { type: 'turn/start', data: { turn: 1 } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [], removedCount: 1 } },
      insert, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
    ] })
    if (startup) await h.scheduler.adoptLiveWork()
    else await h.scheduler.kickScheduler({ workId: work.workId })
    assert.equal(db.getWork(work.workId).status, 'needs_verification')
    assert.equal(db.getWork(work.workId).activeDeliveryKey, key)
    assert.equal(h.prompts.length, 0)
    assert.equal(db.listInbox(work.workId, { unreadOnly: true })[0].seq, input.seq)
  }
})

test('interrupted tool recovery acknowledges the old input before manual continuation', async t => {
  for (const mode of ['startup', 'scheduler']) {
    for (const keyed of [false, true]) {
      await t.test(`${mode} with ${keyed ? 'exact keys' : 'a batch watermark'}`, async t => {
        const root = mkdtempSync(join(tmpdir(), 'omx-tool-recovery-'))
        t.after(() => rmSync(root, { recursive: true, force: true }))
        const h = createSchedulerHarness(root)
        t.after(() => h.cleanup())

        const db = h.scheduler.coordDb
        const work = db.createWork({ botId: 'worker', kind: 'task', sessionId: 'tool-session' }).work
        const key = 'interrupted-delivery'
        const note = db.receiveMessage({ workId: work.workId, kind: 'note', bodyPreview: 'Unread note',
          ...(keyed ? { dshIdempotencyKey: key } : {}) }).message
        const old = db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Already accepted',
          ...(keyed ? { dshIdempotencyKey: key } : {}) }).message
        const claim = db.claimReady({ workId: work.workId })
        db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq, idempotencyKey: key })
        const answer = db.receiveMessage({ workId: work.workId, kind: 'answer', bodyPreview: 'New answer', wake: false }).message

        h.persisted.set(work.sessionId, {
          id: work.sessionId,
          events: [
            { seq: 1, type: 'turn/start', data: { turn: 1 } },
            { seq: 2, type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, idempotencyKey: key } } },
            { seq: 3, type: 'tool/call', data: { callId: 'tool-1', name: 'write_file' } },
          ],
        })

        if (mode === 'startup') await h.scheduler.adoptLiveWork()
        else await h.scheduler.kickScheduler({ workId: work.workId })

        const paused = db.getWork(work.workId)
        assert.equal(paused.status, 'needs_verification')
        assert.deepEqual(paused.pauseDetail.interruptedTools, ['write_file'])
        assert.equal(h.prompts.length, 0)
        assert.deepEqual(db.listInbox(work.workId, { unreadOnly: true }).map(row => row.seq), [note.seq, answer.seq])
        assert.notEqual(db.listInbox(work.workId).find(row => row.seq === old.seq).readAt, null)

        assert.equal(db.resumeWork(work.workId, { resumeChain: false }).resumed, true)
        await h.scheduler.kickScheduler({ workId: work.workId })
        assert.equal(h.prompts.length, 1)
        assert.match(h.prompts[0].content[0].text, /New answer/)
        assert.doesNotMatch(h.prompts[0].content[0].text, /Already accepted|Unread note/)
        assert.equal(db.listInbox(work.workId, { unreadOnly: true })[0].seq, note.seq)
      })
    }
  }
})

test('a targeted reconciliation dispatches the waiting parent when the final sibling is held', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-held-sibling-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root)
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const parent = db.createWork({ botId: 'parent', kind: 'task', sessionId: 'parent-session' }).work
  const first = db.createWork({ botId: 'done-worker', kind: 'task' }).work
  const second = db.createWork({ botId: 'held-worker', kind: 'task', sessionId: 'missing-session' }).work
  db.receiveMessage({ workId: parent.workId, kind: 'request', bodyPreview: 'Combine outputs' })
  const initial = db.claimReady({ workId: parent.workId })
  for (const child of [first, second]) {
    db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: parent.botId, calleeBotId: child.botId })
  }
  db.yieldWork({ workId: parent.workId, claimToken: initial.claimToken, ackThroughSeq: initial.claimedInboxSeq })
  db.settleWork({ workId: first.workId, outcome: 'done', force: true, summary: 'First output' })
  assert.equal(db.getWork(parent.workId).status, 'waiting')

  db.receiveMessage({ workId: second.workId, kind: 'request', bodyPreview: 'Other request' })
  const claim = db.claimReady({ workId: second.workId })
  db.beginDeliveryAttempt({ workId: second.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
  db.receiveMessage({ workId: second.workId, kind: 'answer', bodyPreview: 'New answer', wake: false })
  await h.scheduler.kickScheduler({ workId: second.workId })

  assert.equal(db.getWork(second.workId).status, 'needs_verification')
  assert.equal(h.prompts.length, 1)
  assert.equal(h.prompts[0].sessionId, 'parent-session')
  assert.match(h.prompts[0].content[0].text, /First output/)
  assert.equal(db.listWaits({ workId: parent.workId, status: 'open' }).length, 1)
  await h.scheduler.kickScheduler({ workId: second.workId })
  assert.equal(h.prompts.length, 1)
})

test('startup ignores a stale receipt after the live scheduler dispatches a newer answer', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-stale-receipt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let reads = 0
  const h = createSchedulerHarness(root, {
    async beforeObserve() {
      if (++reads === 1) {
        entered.resolve()
        await release.promise
      }
    },
  })
  t.after(() => { release.resolve(); h.cleanup() })
  const db = h.scheduler.coordDb
  const work = db.createWork({ botId: 'worker', kind: 'task', sessionId: 'worker-session' }).work
  db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Old input' })
  const claim = db.claimReady({ workId: work.workId })
  const { deliveryKey } = db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
  const answer = db.receiveMessage({ workId: work.workId, kind: 'answer', bodyPreview: 'New answer', wake: false }).message
  h.persisted.set(work.sessionId, {
    id: work.sessionId,
    events: [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, idempotencyKey: deliveryKey } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'yielded' } } },
    ],
  })

  const startup = h.scheduler.adoptLiveWork()
  await entered.promise
  try {
    await h.scheduler.kickScheduler({ workId: work.workId })
    assert.equal(h.prompts.length, 1)
    const sent = db.getWork(work.workId)
    assert.notEqual(sent.activeDeliveryKey, deliveryKey)
    release.resolve()
    await startup
    assert.equal(db.getWork(work.workId).activeDeliveryKey, sent.activeDeliveryKey)
    assert.deepEqual(db.listInbox(work.workId, { unreadOnly: true }).map(row => row.seq), [answer.seq])
    assert.equal(h.prompts.length, 1)
  } finally {
    release.resolve()
    await startup
  }
})

test('scheduler can retry after the initial orphan wait scan throws a temporary SQLite error', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-scan-error-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root)
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const work = db.createWork({ botId: 'worker', kind: 'task', sessionId: 'worker-session' }).work
  db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'First request' })

  const scan = db.reconcileOrphanWaits
  db.reconcileOrphanWaits = () => { throw Object.assign(new Error('Test busy database'), { code: 'SQLITE_BUSY' }) }
  try {
    // Explicit throwOnError callers still observe the transient SQLITE_BUSY error
    await assert.rejects(h.scheduler.kickScheduler({ workId: work.workId, throwOnError: true }), { code: 'SQLITE_BUSY' })
    // Default callers isolate SQLITE_BUSY without rejecting and queue an automatic retry
    await assert.doesNotReject(() => h.scheduler.kickScheduler({ workId: work.workId }))
    assert.equal(h.prompts.length, 0)
  } finally {
    db.reconcileOrphanWaits = scan
  }

  // Wait for the scheduled busy backoff retry to deliver the queued work automatically
  const deadline = Date.now() + 2_000
  while (h.prompts.length === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].content[0].text, /First request/)
})

const drain = () => new Promise(resolve => setImmediate(resolve))
function coldHarness(t, beforeObserve) {
  const root = mkdtempSync(join(tmpdir(), 'omx-cold-'))
  const h = createSchedulerHarness(root, { beforeObserve, recoveryTimeoutMs: 30, recoveryRetryMs: 3 })
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const db = h.scheduler.coordDb
  function interrupted(workId, sessionId = workId, workspaceDir) {
    db.createWork({ workId, botId: workId, kind: 'task', status: 'running', sessionId, workspaceDir })
    const idempotencyKey = 'key-' + workId
    h.scheduler.recordDirectDeliveryAttempt({ workId, idempotencyKey, sessionId })
    h.persisted.set(sessionId, { id: sessionId, events: [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, idempotencyKey } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ] })
  }
  function ready(workId, sessionId = workId, workspaceDir) {
    db.createWork({ workId, botId: workId, sessionId, workspaceDir })
    db.receiveMessage({ workId, kind: 'request', bodyPreview: workId })
  }
  return { ...h, db, interrupted, ready }
}

function coldParkedDelegation(t, { resolveError, inputs, flush, startsTurn, status = 'idle' } = {}) {
  const h = coldHarness(t)
  const workId = 'parked'
  const sessionId = 'delegate-session'
  const key = 'original-delivery'
  h.db.createWork({ workId, botId: 'worker', sessionId, kind: 'task', status: 'running', originKind: 'bot' })
  h.scheduler.recordDirectDeliveryAttempt({ workId, idempotencyKey: key, sessionId })
  const original = createBotUserMessage({ text: 'Already queued', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: key, coordWorkId: workId } })
  const unrelated = createBotUserMessage({ text: 'Different input', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: 'different-delivery' } })
  const session = {
    header: { id: sessionId, cwd: h.dshHome },
    events: [{ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } }],
  }
  h.persisted.set(sessionId, session)
  h.ready('later', sessionId)
  const wakes = []
  const agent = {
    id: sessionId, session, status,
    inbox: {
      nextStep: [],
      nextTurn: inputs === 'missing' ? [unrelated] : inputs === 'multiple' ? [unrelated, original] : [original],
      remove(id) {
        const index = this.nextTurn.findIndex(item => item.id === id)
        if (index < 0) return false
        this.nextTurn.splice(index, 1)
        return true
      },
    },
    followup(message) {
      wakes.push(message)
      this.status = 'running'
      if (startsTurn) h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
    },
  }
  let resolutions = 0
  h.ctx.sessionController.resolveAgent = async id => {
    assert.equal(id, sessionId)
    resolutions += 1
    const code = await resolveError?.(resolutions)
    if (code) return { error: Object.assign(new Error('Unable to activate the original session'), { code }) }
    h.sessions.set(id, session)
    h.agents.set(id, agent)
    return { agent }
  }
  if (flush) h.ctx.sessions.flush = flush
  return { ...h, workId, sessionId, key, session, original, unrelated, agent, wakes, resolutions: () => resolutions }
}

test('cold parked delegation retries a transient activation error once and wakes only the original input', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldParkedDelegation(t, { resolveError: attempt => attempt === 1 ? 'gateway/internal' : undefined })
  await h.scheduler.adoptLiveWork()
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.equal(h.scheduler.isWorkActive(h.workId), false)
  assert.equal(h.resolutions(), 1)
  assert.deepEqual(h.wakes, [])
  t.mock.timers.tick(3)
  await drain()
  await h.scheduler.kickScheduler()
  assert.equal(h.resolutions(), 2)
  assert.equal(h.db.getWork(h.workId).status, 'running')
  assert.equal(h.db.getWork(h.workId).activeDeliveryKey, h.key)
  assert.equal(h.scheduler.isWorkActive(h.workId), true)
  assert.deepEqual(h.wakes, [h.original])
  assert.equal(h.db.getWork('later').status, 'queued')
  assert.deepEqual(h.prompts, [])

  h.emitSessionEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(h.session, { type: 'user/message', data: h.original })
  h.agent.status = 'idle'
  // The normal dispatch method must receive only the later work once the
  // original native input ends. Record it separately from the adopted wake.
  h.agent.followup = message => h.prompts.push(message)
  h.emitSessionEvent(h.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await h.scheduler.kickScheduler()
  assert.equal(h.db.getWork(h.workId).status, 'done')
  assert.deepEqual(h.wakes, [h.original])
  assert.equal(h.prompts.length, 1)
  assert.equal(h.prompts[0].source.coordWorkId, 'later')
})

async function checkHeldDelivery(t, options, attempts) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldParkedDelegation(t, options)
  const queue = h.agent.inbox.nextTurn.slice()
  await h.scheduler.adoptLiveWork()
  t.mock.timers.tick(3)
  await drain()
  await h.scheduler.adoptLiveWork()
  t.mock.timers.tick(100)
  await drain()
  await h.scheduler.kickScheduler()
  const held = h.db.getWork(h.workId)
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.activeDeliveryKey, h.key)
  assert.equal(h.scheduler.isWorkActive(h.workId), false)
  assert.equal(h.resolutions(), attempts)
  assert.deepEqual(h.wakes, options.flush ? [h.original] : [])
  assert.deepEqual(h.agent.inbox.nextTurn, options.flush ? [] : queue)
  assert.equal(h.db.getWork('later').status, 'queued')
  assert.deepEqual(h.prompts, [])
}

test('cold parked delegation holds the original delivery after persistent activation error', t =>
  checkHeldDelivery(t, { resolveError: () => 'session/writer-held' }, 2))
test('cold parked delegation holds the original delivery after missing original session', t =>
  checkHeldDelivery(t, { resolveError: () => 'session/not-found' }, 1))
test('cold parked delegation holds the original delivery after API-owned agent', t =>
  checkHeldDelivery(t, { resolveError: () => 'session/agent-busy' }, 1))
test('cold parked delegation holds the original delivery after stale queue receipt', t =>
  checkHeldDelivery(t, { inputs: 'missing' }, 1))
test('cold parked delegation holds the original delivery after unrelated running turn', t =>
  checkHeldDelivery(t, { inputs: 'missing', status: 'running' }, 1))
test('cold parked delegation holds the original delivery after queue order conflict', t =>
  checkHeldDelivery(t, { inputs: 'multiple' }, 1))
test('cold parked delegation holds the original delivery after flush not confirmed after wake', t =>
  checkHeldDelivery(t, { flush: async () => false }, 1))
test('cold parked delegation holds the original delivery after flush missing acknowledgement after wake', t =>
  checkHeldDelivery(t, { flush: async () => undefined }, 1))
test('cold parked delegation holds the original delivery after flush rejected after wake', t =>
  checkHeldDelivery(t, { flush: async () => { throw new Error('Writer error after wake') } }, 1))

test('cold parked delegation adopts a running driver with the original input queued without a wake', async t => {
  const h = coldParkedDelegation(t, { status: 'running', inputs: 'multiple' })
  await h.scheduler.adoptLiveWork()
  assert.equal(h.db.getWork(h.workId).status, 'running')
  assert.equal(h.scheduler.isWorkActive(h.workId), true)
  assert.equal(h.resolutions(), 1)
  assert.deepEqual(h.wakes, [])
  assert.deepEqual(h.agent.inbox.nextTurn, [h.unrelated, h.original])
  assert.equal(h.db.getWork('later').status, 'queued')
})

test('cold parked delegation does not restore a spent retry when reopening the database', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldParkedDelegation(t, { resolveError: () => 'session/writer-held' })
  await h.scheduler.adoptLiveWork()
  t.mock.timers.tick(3)
  await drain()
  assert.equal(h.resolutions(), 2)
  assert.equal(h.db.getWork(h.workId).apiMeta.lastRecheckedDelivery, h.key)
  h.cleanup()

  const restarted = createScheduler(h.ctx, { dshHome: h.dshHome, recoveryTimeoutMs: 30, recoveryRetryMs: 3 })
  try {
    await restarted.adoptLiveWork()
    t.mock.timers.tick(100)
    await drain()
    assert.equal(h.resolutions(), 2)
    assert.equal(restarted.coordDb.getWork(h.workId).status, 'needs_verification')
    assert.equal(restarted.coordDb.getWork(h.workId).activeDeliveryKey, h.key)
    assert.equal(restarted.coordDb.getWork('later').status, 'queued')
    assert.deepEqual(h.wakes, [])
    assert.deepEqual(h.prompts, [])
  } finally {
    restarted.close()
  }
})

async function checkManualWakeRetry(t, startsTurn) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldParkedDelegation(t, {
    resolveError: attempt => attempt === 1 ? 'gateway/internal' : undefined,
    flush: async () => false,
    startsTurn,
  })
  await h.scheduler.adoptLiveWork()
  await assert.rejects(h.scheduler.resumeReturnedWork(h.db.getWork(h.workId)), { code: 'unknown-delivery' })
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.deepEqual(h.wakes, [h.original])
  h.cleanup()

  // The old disk queue can still contain the input when the manual wake
  // and its turn start never reached stable storage.
  h.agents.delete(h.sessionId)
  h.sessions.delete(h.sessionId)
  h.agent.status = 'idle'
  h.agent.inbox.nextTurn.push(h.original)
  const restarted = createScheduler(h.ctx, { dshHome: h.dshHome, recoveryTimeoutMs: 30, recoveryRetryMs: 3 })
  try {
    await restarted.adoptLiveWork()
    t.mock.timers.tick(100)
    await drain()
    assert.equal(h.resolutions(), 2)
    assert.deepEqual(h.wakes, [h.original])
    assert.equal(restarted.coordDb.getWork(h.workId).status, 'needs_verification')
    assert.equal(restarted.coordDb.getWork(h.workId).activeDeliveryKey, h.key)
  } finally {
    restarted.close()
  }
}

test('cold parked delegation cancels the auto retry after an ambiguous manual wake', t => checkManualWakeRetry(t, false))
test('cold parked delegation cancels the auto retry after an ambiguous manual wake with a first turn', t =>
  checkManualWakeRetry(t, true))

async function checkReopenedWake(t, path, savedReceipt) {
  const enteredFlush = Promise.withResolvers()
  const releaseFlush = Promise.withResolvers()
  let firstHost = true
  const h = coldParkedDelegation(t, { flush: async () => {
    if (!firstHost) return true
    enteredFlush.resolve()
    return releaseFlush.promise
  } })
  if (path === 'manual') h.db.pauseWork(h.workId, { status: 'needs_verification', reason: 'native_claim_returned' })
  const operation = path === 'manual'
    ? h.scheduler.resumeReturnedWork(h.db.getWork(h.workId))
    : h.scheduler.adoptLiveWork()
  await enteredFlush.promise
  assert.deepEqual(h.wakes, [h.original])
  assert.equal(h.db.getWork(h.workId).status, 'running')
  h.cleanup()

  // Reopen the coordination file with the original persisted inbox, which
  // may still be present when the first Host exits before confirming flush.
  firstHost = false
  h.agents.delete(h.sessionId)
  h.sessions.delete(h.sessionId)
  h.agent.status = 'idle'
  if (savedReceipt) {
    h.session.events.push(
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: h.original },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Saved result' }] } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    )
  } else {
    h.agent.inbox.nextTurn.push(h.original)
  }
  const restarted = createScheduler(h.ctx, { dshHome: h.dshHome })
  try {
    await restarted.adoptLiveWork()
    const found = restarted.coordDb.getWork(h.workId)
    if (savedReceipt) {
      assert.equal(found.status, 'done')
      assert.equal(found.resultSummary, 'Saved result')
      assert.equal(h.wakes.filter(input => input.id === h.original.id).length, 1)
    } else {
      assert.equal(found.status, 'needs_verification')
      assert.equal(found.activeDeliveryKey, h.key)
      assert.deepEqual(h.wakes, [h.original])
      assert.equal(restarted.coordDb.getWork('later').status, 'queued')
      assert.equal((await restarted.resumeReturnedWork(found)).resumed, true)
      assert.deepEqual(h.wakes, [h.original, h.original])
    }
  } finally {
    restarted.close()
    releaseFlush.resolve(false)
    if (path === 'manual') {
      await assert.rejects(operation, error => ['coordination/closed', 'unknown-delivery'].includes(error.code))
    } else {
      await operation
    }
  }
}

test('cold parked delegation reopens SQLite after an unconfirmed automatic wake', t => checkReopenedWake(t, 'automatic', false))
test('cold parked delegation reopens SQLite after an unconfirmed manual wake', t => checkReopenedWake(t, 'manual', false))
test('cold parked delegation reopens SQLite after an unconfirmed automatic wake with a saved result', t =>
  checkReopenedWake(t, 'automatic', true))

async function interruptedNativeClaim(t, { issued, withEnd, newAnswer = false }) {
  const h = coldParkedDelegation(t)
  if (issued) h.db.updateApiMeta(h.workId, { issuedQueueWakeKey: h.key })
  const take = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } }
  const insert = h.session.events[0]
  if (issued) h.session.events.push(take, insert)
  h.session.events.push({ type: 'turn/start', data: { turn: 1 } }, take)
  const interrupted = { type: 'turn/end', data: { turn: 1, reason: { kind: 'interrupted' } } }
  if (withEnd) h.session.events.push(interrupted)
  const proof = await queryDeliveryStatus(h.ctx, h.sessionId, { idempotencyKey: h.key }, { dshHome: h.dshHome })
  assert.equal(proof.status, 'aborted')
  assert.equal(proof.consumed, false)
  assert.equal(proof.messageId, h.original.id)
  if (newAnswer) {
    h.db.receiveMessage({ workId: h.workId, kind: 'answer', bodyPreview: 'Follow-up', wake: false })
    await h.scheduler.kickScheduler({ workId: h.workId })
    await drain()
  } else {
    await h.scheduler.adoptLiveWork()
  }
  const held = h.db.getWork(h.workId)
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.pauseReason, 'native_claim_returned')
  assert.equal(held.activeDeliveryKey, h.key)
  assert.deepEqual(h.wakes, [])
  assert.deepEqual(h.prompts, [])
  assert.equal(h.db.getWork('later').status, 'queued')
  // On attach DSH restores unopened claims to the front of the inbox.
  if (!withEnd) h.session.events.push(interrupted)
  h.session.events.push(insert)
  assert.equal((await h.scheduler.resumeReturnedWork(held)).resumed, true)
  assert.deepEqual(h.wakes, [h.original])
}

test('cold parked delegation preserves an interrupted wake before the first message', t =>
  interruptedNativeClaim(t, { issued: true, withEnd: true }))
test('cold parked delegation preserves an open claim before a synthetic turn end', t =>
  interruptedNativeClaim(t, { issued: true, withEnd: false }))
test('cold parked delegation preserves an interrupted original claim before any wake', t =>
  interruptedNativeClaim(t, { issued: false, withEnd: true }))
test('cold parked delegation preserves an interrupted wake when an answer arrives', t =>
  interruptedNativeClaim(t, { issued: true, withEnd: false, newAnswer: true }))

async function checkRejectedWakeRecord(t, path) {
  const h = coldParkedDelegation(t)
  const db = new DatabaseSync(h.scheduler.dbPath)
  try {
    db.exec(`CREATE TRIGGER test_reject_wake_record BEFORE UPDATE OF api_meta_json ON works
      WHEN NEW.work_id = 'parked' AND json_extract(NEW.api_meta_json, '$.issuedQueueWakeKey') IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'wake record rejected'); END`)
  } finally {
    db.close()
  }
  if (path === 'manual') {
    h.db.pauseWork(h.workId, { status: 'needs_verification', reason: 'native_claim_returned' })
    await assert.rejects(h.scheduler.resumeReturnedWork(h.db.getWork(h.workId)), /wake record rejected/)
  } else {
    let reconciled = false
    const result = await h.scheduler.adoptLiveWork({ reconcileTasks: () => { reconciled = true } })
    assert.equal(result.skipped, false)
    assert.equal(reconciled, true)
    assert.equal(h.db.getWork(h.workId).pauseDetail.code, 'ERR_SQLITE_ERROR')
    assert.equal(h.db.getWork('later').status, 'queued')
  }
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.equal(h.db.getWork(h.workId).pauseReason, 'native_claim_returned')
  assert.equal(h.db.getWork(h.workId).apiMeta?.issuedQueueWakeKey, undefined)
  assert.equal(h.scheduler.isWorkActive(h.workId), false)
  assert.equal(h.db.getWork(h.workId).activeDeliveryKey, h.key)
  assert.deepEqual(h.wakes, [])
  assert.deepEqual(h.agent.inbox.nextTurn, [h.original])
}

test('cold parked delegation cannot wake if SQLite rejects the automatic wake record', t => checkRejectedWakeRecord(t, 'automatic'))
test('cold parked delegation cannot wake if SQLite rejects the manual wake record', t => checkRejectedWakeRecord(t, 'manual'))

test('cold parked delegation wakes a new key even when the work has an older wake record', async t => {
  const h = coldParkedDelegation(t)
  h.db.updateApiMeta(h.workId, { issuedQueueWakeKey: 'older-delivery' })
  await h.scheduler.adoptLiveWork()
  assert.deepEqual(h.wakes, [h.original])
  assert.equal(h.db.getWork(h.workId).status, 'running')
  assert.equal(h.db.getWork(h.workId).apiMeta.issuedQueueWakeKey, h.key)
})

async function checkRevisedWake(t, path) {
  const entered = Promise.withResolvers()
  const flush = Promise.withResolvers()
  const h = coldParkedDelegation(t, { flush: async () => {
    entered.resolve()
    return flush.promise
  } })
  if (path === 'manual') h.db.pauseWork(h.workId, { status: 'needs_verification', reason: 'native_claim_returned' })
  const operation = path === 'manual'
    ? h.scheduler.resumeReturnedWork(h.db.getWork(h.workId))
    : h.scheduler.adoptLiveWork()
  await entered.promise
  const revised = h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'Keep this revision' })
  flush.resolve(false)
  if (path === 'manual') await assert.rejects(operation, { code: 'unknown-delivery' })
  else await operation
  const held = h.db.getWork(h.workId)
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.activeDeliveryKey, h.key)
  assert.equal(held.revision, revised.work.revision)
  assert.equal(h.scheduler.isWorkActive(h.workId), false)
  assert.deepEqual(h.db.listInbox(h.workId, { unreadOnly: true }).map(row => row.seq), [revised.message.seq])
  assert.deepEqual(h.wakes, [h.original])
  assert.deepEqual(h.prompts, [])
}

test('cold parked delegation holds an unconfirmed automatic wake with a newer revision', t => checkRevisedWake(t, 'automatic'))
test('cold parked delegation holds an unconfirmed manual wake with a newer revision', t => checkRevisedWake(t, 'manual'))

async function checkRevisedActivation(t, stage) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const wait = async () => { entered.resolve(); await release.promise }
  const h = coldParkedDelegation(t, { resolveError: stage === 'attachment' ? wait : undefined })
  if (stage === 'cold probe') {
    const observe = h.ctx.sessionQuery.observeSession
    h.ctx.sessionQuery.observeSession = async (sessionId, options) => {
      const cut = await observe(sessionId, options)
      await wait()
      return cut
    }
  }
  const startup = h.scheduler.adoptLiveWork()
  await entered.promise
  const revised = h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'Keep this revision' })
  release.resolve()
  await startup
  assert.equal(h.db.getWork(h.workId).activeDeliveryKey, h.key)
  assert.equal(h.db.getWork(h.workId).revision, revised.work.revision)
  assert.equal(h.scheduler.isWorkActive(h.workId), true)
  assert.deepEqual(h.db.listInbox(h.workId, { unreadOnly: true }).map(row => row.seq), [revised.message.seq])
  assert.deepEqual(h.wakes, [h.original])
  assert.deepEqual(h.prompts, [])
}

test('cold parked delegation keeps the original input and the newer revision during cold probe', t =>
  checkRevisedActivation(t, 'cold probe'))
test('cold parked delegation keeps the original input and the newer revision during attachment', t =>
  checkRevisedActivation(t, 'attachment'))

test('cold parked delegation rechecks the message identity before a retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldParkedDelegation(t, { resolveError: attempt => attempt === 1 ? 'gateway/internal' : undefined })
  await h.scheduler.adoptLiveWork()
  const replacement = { ...h.original, id: h.original.id + '-different' }
  h.session.events[0].data.inserted = [replacement]
  h.agent.inbox.nextTurn[0] = replacement
  t.mock.timers.tick(3)
  await drain()
  assert.equal(h.resolutions(), 1)
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.deepEqual(h.wakes, [])
  assert.deepEqual(h.prompts, [])
})

test('cold parked delegation never wakes after stop during a retry activation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers()
  const h = coldParkedDelegation(t, { resolveError: attempt => attempt === 1 ? 'gateway/internal' : gate.promise })
  t.after(() => gate.resolve())
  await h.scheduler.adoptLiveWork()
  t.mock.timers.tick(3)
  await drain()
  assert.equal(h.resolutions(), 2)
  h.db.stopWork(h.workId)
  gate.resolve()
  await drain()
  assert.equal(h.db.getWork(h.workId).status, 'stopped')
  assert.equal(h.scheduler.isWorkActive(h.workId), false)
  assert.deepEqual(h.wakes, [])
  assert.deepEqual(h.agent.inbox.nextTurn, [h.original])
  assert.deepEqual(h.prompts, [])
})

test('cold startup isolates an unresponsive session, keeps locks and rechecks the original delivery once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = Promise.withResolvers()
  let reads = 0
  const h = coldHarness(t, async id => {
    if (id === 'slow' && ++reads === 1) await stalled.promise
  })
  const settled = []
  h.scheduler.addWorkSettledListener(event => settled.push(event.workId))
  h.interrupted('slow', 'slow', h.dshHome)
  h.interrupted('fast')
  h.ready('free')
  h.ready('locked', 'locked', h.dshHome)
  h.ready('same', 'slow')
  const adoption = h.scheduler.adoptLiveWork()
  await drain()
  assert.equal(h.db.getWork('fast').status, 'done')
  assert.deepEqual(h.prompts.map(p => p.sessionId), ['free'])
  t.mock.timers.tick(30)
  await adoption
  const waiting = h.db.getWork('slow')
  assert.equal(waiting.status, 'needs_verification')
  assert.equal(waiting.activeDeliveryKey, 'key-slow')
  assert.equal(h.db.resumeWork('slow', { resumeChain: false }).resumed, false)
  assert.deepEqual(h.prompts.map(p => p.sessionId), ['free'])
  t.mock.timers.tick(3)
  await drain()
  assert.equal(reads, 2)
  assert.equal(h.db.getWork('slow').status, 'done')
  assert.deepEqual(h.prompts.map(p => p.sessionId).sort(), ['free', 'locked', 'slow'])
  stalled.resolve()
  await drain()
  assert.deepEqual(settled.sort(), ['fast', 'slow'])
  assert.equal(h.prompts.length, 3)
})

test('a second unreadable probe holds the identity across restart and ignores late receipts and chain resume', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = Promise.withResolvers()
  let reads = 0
  const h = coldHarness(t, async () => { ++reads; await stalled.promise })
  h.interrupted('slow')
  h.db.createWork({ workId: 'sibling', botId: 'other', rootWorkId: 'slow', status: 'paused' })
  const adoption = h.scheduler.adoptLiveWork()
  await drain()
  t.mock.timers.tick(30)
  await adoption
  t.mock.timers.tick(3)
  await drain()
  t.mock.timers.tick(30)
  await drain()
  h.db.pauseWork('sibling', { pauseChain: true })
  assert.deepEqual(h.db.resumeWork('sibling').resumedWorkIds, ['sibling'])
  stalled.resolve()
  await drain()
  await h.scheduler.adoptLiveWork()
  t.mock.timers.tick(100)
  await drain()
  assert.equal(reads, 2)
  assert.equal(h.db.getWork('slow').activeDeliveryKey, 'key-slow')
  assert.equal(h.db.getWork('slow').status, 'needs_verification')
  assert.ok(!h.prompts.some(p => p.sessionId === 'slow'))
  await h.scheduler.resumeReturnedWork(h.db.getWork('slow'))
  assert.equal(h.db.getWork('slow').status, 'done')
  assert.ok(!h.prompts.some(p => p.sessionId === 'slow'))
})

test('cold startup caps concurrent reads and early activations and ignores delayed activation after stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers()
  const reads = []
  const activations = []
  const h = coldHarness(t, async id => { reads.push(id); await gate.promise })
  const resolveAgent = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    activations.push(id)
    await gate.promise
    return resolveAgent(id)
  }
  for (let i = 1; i <= 5; i++) {
    h.interrupted('interrupted-' + i)
    h.ready('ready-' + i)
  }
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  assert.equal(reads.length, 3)
  assert.equal(activations.length, 2)
  h.db.stopWork(activations[0])
  t.mock.timers.tick(30)
  await drain()
  gate.resolve()
  await startup
  assert.equal(h.db.getWork(activations[0]).status, 'stopped')
  assert.equal(h.db.getWork(activations[1]).status, 'needs_verification')
  assert.deepEqual(h.prompts.map(p => p.sessionId).sort(), activations.slice(2).sort())
  assert.equal(h.prompts.length, 3)
})

test('an independent ready writer starts as soon as its own lock clears during startup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = Promise.withResolvers()
  const h = coldHarness(t, id => id === 'slow' && slow.promise)
  h.interrupted('slow')
  h.interrupted('fast-writer', 'fast-writer', h.dshHome)
  h.ready('next-writer', 'next-writer', h.dshHome)
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  assert.equal(h.db.getWork('fast-writer').status, 'done')
  assert.deepEqual(h.prompts.map(p => p.sessionId), ['next-writer'])
  slow.resolve()
  await startup
  assert.equal(h.prompts.length, 1)
})

test('idle events and delayed retry probes share the same startup concurrency bounds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers()
  const probes = []
  const h = coldHarness(t, async id => { probes.push(id); await gate.promise })
  const waking = []
  const original = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    waking.push(id)
    await gate.promise
    return original(id)
  }
  for (let i = 1; i <= 6; i++) {
    h.interrupted('probe-' + i)
    h.ready('ready-' + i)
  }
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  for (const listener of h.handlers.get('agent/status')) listener({ agent: { id: 'other' }, status: 'idle' })
  await drain()
  assert.equal(waking.length, 2)
  t.mock.timers.tick(30)
  await drain()
  assert.equal(probes.length, 6)
  t.mock.timers.tick(3)
  await drain()
  assert.equal(probes.length, 6)
  gate.resolve()
  await startup
  await drain()
  assert.equal(h.prompts.length, 4)
  for (let i = 1; i <= 6; i++) assert.equal(h.db.getWork('probe-' + i).status, 'done')
})

test('parked deliveries share startup activation slots without holding cold read slots', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldHarness(t)
  const readyGate = Promise.withResolvers()
  const parkedGate = Promise.withResolvers()
  const parkedInputs = new Map()
  const woke = []
  const activated = []
  const resolveAgent = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async sessionId => {
    activated.push(sessionId)
    const original = parkedInputs.get(sessionId)
    if (original === undefined) {
      await readyGate.promise
      return resolveAgent(sessionId)
    }
    await parkedGate.promise
    const session = h.persisted.get(sessionId)
    const inbox = {
      nextTurn: [original],
      nextStep: [],
      remove(id) {
        if (id !== original.id || this.nextTurn.length !== 1) return false
        this.nextTurn.shift()
        return true
      },
    }
    const agent = {
      id: sessionId, session, status: 'idle', inbox,
      followup(input) {
        agent.status = 'running'
        woke.push(input)
      },
    }
    h.agents.set(sessionId, agent)
    return { agent }
  }
  for (const workId of ['parked-one', 'parked-two', 'parked-three']) {
    h.interrupted(workId)
    const original = { id: workId + '-original', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: 'key-' + workId } }
    const session = h.persisted.get(workId)
    session.header = { id: workId }
    session.events = [{ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } }]
    parkedInputs.set(workId, original)
  }
  h.interrupted('completed')
  h.ready('ready-one')
  h.ready('ready-two')
  h.ready('same-session', 'parked-one')

  const startup = h.scheduler.adoptLiveWork()
  await drain()
  assert.equal(activated.length, 2)
  assert.equal(h.db.getWork('completed').status, 'done')
  assert.equal(h.db.getWork('same-session').status, 'queued')

  t.mock.timers.tick(30)
  await drain()
  assert.equal(activated.length, 4)
  assert.equal(h.db.getWork('ready-one').status, 'needs_verification')
  assert.equal(h.db.getWork('ready-two').status, 'needs_verification')
  for (const workId of parkedInputs.keys()) assert.equal(h.db.getWork(workId).status, 'running')
  t.mock.timers.tick(10)
  parkedGate.resolve()
  await startup

  assert.deepEqual(woke, [...parkedInputs.values()])
  assert.equal(activated.length, 5)
  assert.equal(h.db.getWork('same-session').status, 'queued')
  readyGate.resolve()
  await drain()
  assert.equal(h.prompts.length, 0)
})

test('timed out native queue resolution cannot wake input late or rearm an ambiguous delivery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const suspended = Promise.withResolvers()
  const h = coldHarness(t)
  h.interrupted('parked')
  const original = { id: 'retained', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: 'key-parked' } }
  const session = h.persisted.get('parked')
  session.header = { id: 'parked' }
  session.events = [{ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } }]
  const wakes = []
  h.ctx.sessionController.resolveAgent = async id => {
    await suspended.promise
    const agent = {
      id, session, status: 'idle', followup: message => wakes.push(message),
      inbox: { nextStep: [], nextTurn: [original], remove() { this.nextTurn.shift(); return true } },
    }
    h.agents.set(id, agent)
    return { agent }
  }
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  t.mock.timers.tick(30)
  await startup
  suspended.resolve()
  await drain()
  t.mock.timers.tick(3)
  await drain()
  const held = h.db.getWork('parked')
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.activeDeliveryKey, 'key-parked')
  assert.equal(h.scheduler.isWorkActive('parked'), false)
  assert.equal(wakes.length, 0)
  await h.scheduler.resumeReturnedWork(held)
  assert.deepEqual(wakes, [original])
  assert.equal(h.prompts.length, 0)
})

test('closing the scheduler fences late cold reads and releases observers without scheduling another probe', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const suspended = Promise.withResolvers()
  const h = coldHarness(t)
  let disposed = 0
  let reads = 0
  h.interrupted('late')
  h.ctx.sessionQuery.observeSession = async () => {
    reads++
    await suspended.promise
    const observed = new DisposableStack()
    observed.defer(() => { disposed++ })
    return Object.assign(observed, { events: [] })
  }
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  h.cleanup()
  assert.equal((await startup).skipped, true)
  suspended.resolve()
  await drain()
  t.mock.timers.tick(100)
  assert.equal(disposed, 1)
  assert.equal(reads, 1)
  assert.equal(h.prompts.length, 0)
})

test('foreground results wait while a failed startup send checks its native queue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const blocked = Promise.withResolvers()
  const h = coldHarness(t, () => blocked.promise)
  const sessionId = 'same-session'
  const session = { id: sessionId, header: { id: sessionId } }
  const events = []
  const nextTurn = []
  const wakes = []
  h.persisted.set(sessionId, { ...session, events })
  h.agents.set(sessionId, {
    id: sessionId, status: 'idle', session, inbox: { nextStep: [], nextTurn },
    followup(message) {
      nextTurn.push(message)
      events.push({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [message] } })
      if (events.length === 1) throw new Error('Native queue notification failed')
      wakes.push(nextTurn.shift())
    },
  })
  const parent = h.db.ensureForegroundWork({ botId: 'member', sessionId }).work
  const work = h.db.createWork({ botId: 'member', kind: 'task', originKind: 'bot', sessionId }).work
  h.db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Original input' })
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  assert.equal(events.length, 1)
  h.db.receiveMessage({ workId: parent.workId, kind: 'result', bodyPreview: 'Other result', wake: true })
  const idle = h.scheduler.kickScheduler()
  try {
    await drain()
    assert.equal(wakes.length, 0)
    assert.equal(h.db.getWork(parent.workId).status, 'queued')
  } finally {
    blocked.resolve()
    await Promise.all([startup, idle])
  }
  assert.equal(h.db.getWork(work.workId).status, 'needs_verification')
  assert.equal(h.db.getWork(parent.workId).status, 'queued')
  assert.equal(events.length, 1)
  assert.equal(nextTurn.length, 1)
})

test('startup bounds a stuck flush even after the same native attempt starts its first turn', t =>
  verifyFirstTurnDuringTimeout(t, 'before-timeout'))

test('startup rechecks a delivery whose first turn starts after timeout', t =>
  verifyFirstTurnDuringTimeout(t, 'before-recheck'))

test('startup retains the original proof when the first turn arrives during recheck', t =>
  verifyFirstTurnDuringTimeout(t, 'during-recheck'))

async function verifyFirstTurnDuringTimeout(t, startAt) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = coldHarness(t)
  const flush = Promise.withResolvers()
  const sessionId = 'turn-before-flush'
  const session = { id: sessionId, header: { id: sessionId }, events: [] }
  const emit = event => {
    session.events.push(event)
    h.emitSessionEvent(session, event)
  }
  const beginTurn = () => {
    emit({ type: 'turn/start', data: { turn: 1 } })
    emit({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [], removedCount: 1 } })
  }
  const sends = []
  const agent = {
    id: sessionId, session, status: 'idle', inbox: { nextStep: [], nextTurn: [] },
    followup(input) {
      sends.push(input)
      agent.status = 'running'
      emit({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [input] } })
      if (startAt === 'before-timeout') beginTurn()
    },
  }
  h.agents.set(sessionId, agent)
  h.ctx.sessions.flush = () => flush.promise
  h.ready('worker', sessionId)
  const startup = h.scheduler.adoptLiveWork()
  await drain()
  const initialTurn = startAt === 'before-timeout' ? 1 : null
  assert.equal(h.db.getWork('worker').activeTurn, initialTurn)
  t.mock.timers.tick(30)
  await startup
  const held = h.db.getWork('worker')
  assert.equal(held.status, 'needs_verification')
  assert.equal(held.pauseReason, 'delivery_probe_timeout')
  assert.equal(held.activeDeliveryKey, sends[0].source.idempotencyKey)
  assert.equal(held.activeTurn, initialTurn)
  assert.equal(h.scheduler.isWorkActive('worker'), false)
  const consume = () => {
    if (startAt !== 'before-timeout') beginTurn()
    emit({ type: 'user/message', data: { source: sends[0].source } })
  }
  let reads = 0
  session.snapshotEvents = () => {
    reads++
    if (startAt === 'during-recheck' && reads === 1) consume()
    return session.events
  }
  if (startAt !== 'during-recheck') consume()
  flush.resolve(true)
  await drain()
  assert.equal(h.db.getWork('worker').status, 'needs_verification')
  t.mock.timers.tick(3)
  await drain()
  assert.equal(reads, 1)
  assert.equal(h.db.getWork('worker').activeTurn, 1)
  assert.equal(h.scheduler.activeClaims.get(sessionId)?.workId, 'worker')
  assert.equal(h.db.getWork('worker').apiMeta.lastRecheckedDelivery, held.activeDeliveryKey)
  emit({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(h.db.getWork('worker').status, 'done')
  assert.equal(sends.length, 1)
}

test('continuing a returned native input respects the other writer retained by a startup timeout', async t => {
  const h = coldHarness(t)
  const original = { id: 'original', source: { kind: BOTS_SOURCE_KIND, idempotencyKey: 'key-parked' } }
  h.interrupted('parked', 'parked', h.dshHome)
  const session = h.persisted.get('parked')
  session.header = { id: 'parked' }
  session.events = [{ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } }]
  const wakes = []
  h.agents.set('parked', {
    id: 'parked', session, status: 'idle', followup: input => wakes.push(input),
    inbox: { nextStep: [], nextTurn: [original], remove() { this.nextTurn.shift(); return true } },
  })
  const parked = h.db.pauseWork('parked', {
    status: 'needs_verification', reason: 'native_claim_returned', detail: { sessionId: 'parked' },
  }).work
  h.interrupted('writer', 'writer', h.dshHome)
  h.db.pauseWork('writer', { status: 'needs_verification', reason: 'delivery_probe_timeout' })
  h.ready('queued', 'other', h.dshHome)
  assert.equal(h.db.claimReady({ workId: 'queued', respectWorkspaceLock: true }), undefined)
  await assert.rejects(h.scheduler.resumeReturnedWork(parked), { code: 'unknown-delivery' })
  assert.equal(wakes.length, 0)
  assert.equal(h.db.getWork('parked').status, 'needs_verification')
  h.db.stopWork('writer')
  await h.scheduler.resumeReturnedWork(parked)
  assert.deepEqual(wakes, [original])
})

async function missedReceipt(t, { live = false, kind = 'completed', text = 'Verified output', ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omx-missed-receipt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const settled = []
  const h = createSchedulerHarness(root, { onWorkSettled: event => settled.push(event.workId), ...options })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const parent = db.createWork({ botId: 'lead', kind: 'task', sessionId: 'lead-session' }).work
  const child = db.createWork({ botId: 'worker', kind: 'task', originKind: 'bot', sessionId: 'worker-session',
    parentWorkId: parent.workId }).work
  db.receiveMessage({ workId: parent.workId, kind: 'request', bodyPreview: 'Collect outputs' })
  const initial = db.claimReady({ workId: parent.workId })
  db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: parent.botId, calleeBotId: child.botId })
  db.yieldWork({ workId: parent.workId, claimToken: initial.claimToken, ackThroughSeq: initial.claimedInboxSeq })
  const { workId, sessionId } = child
  db.receiveMessage({ workId, kind: 'request', bodyPreview: 'Do this once' })
  if (live) {
    await h.scheduler.kickScheduler({ workId })
    assert.equal(h.prompts.length, 1)
  } else {
    const claim = db.claimReady({ workId })
    db.beginDeliveryAttempt({ workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
  }
  const key = db.getWork(workId).activeDeliveryKey
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 4 } },
    { seq: 2, type: 'user/message', data: { source: { idempotencyKey: key, coordWorkId: workId, coordThroughSeq: 1 } } },
    { seq: 3, type: 'assistant/message', data: { message: { content: text } } },
    { seq: 4, type: 'turn/end', data: { turn: 4, reason: { kind } } },
  ]
  if (live) {
    const session = h.sessions.get(sessionId)
    session.events = events
    for (const event of events.slice(0, -1)) h.emitSessionEvent(session, event)
  } else h.persisted.set(sessionId, { id: sessionId, events })
  return { ...h, db, parent, workId, sessionId, events, key, settled }
}

test('idle after a missed delegation end delivers one result, clears the stale claim and never resends the request', async t => {
  for (const kind of ['completed', 'error']) {
    const h = await missedReceipt(t, { live: true, kind })
    const agent = h.agents.get(h.sessionId)
    for (const handler of h.handlers.get('agent/status')) handler({ agent, status: 'idle' })
    await drain()
    await h.scheduler.kickScheduler()
    assert.equal(h.db.getWork(h.workId).status, kind === 'completed' ? 'done' : 'failed')
    assert.deepEqual(h.settled, [h.workId])
    assert.equal(h.scheduler.isWorkActive(h.workId), false)
    assert.equal(h.scheduler.isLiveTurn(h.sessionId), false)
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.parent.sessionId])
    const reply = h.prompts[1].content[0].text
    assert.match(reply, kind === 'completed' ? /Verified output/ : /failed/i)
    assert.equal(h.db.listWaits({ workId: h.parent.workId, status: 'open' }).length, 0)
    h.emitSessionEvent(agent.session, h.events.at(-1))
    await h.scheduler.kickScheduler()
    assert.deepEqual(h.settled, [h.workId])
    assert.equal(h.prompts.length, 2)
  }
})

test('a missed end does not block a nested verification notice behind its still-open call', async t => {
  for (const kind of ['error', 'completed']) {
    const h = await missedReceipt(t, { live: true, kind })
    const sub = h.db.createWork({ botId: 'sub', kind: 'task', originKind: 'bot',
      parentWorkId: h.workId, sessionId: 'sub-session' }).work
    const workId = sub.workId
    h.db.createCall({ parentWorkId: h.workId, childWorkId: workId, callerBotId: 'worker', calleeBotId: sub.botId })
    h.db.receiveMessage({ workId, kind: 'request', bodyPreview: 'Save once' })
    const claim = h.db.claimReady({ workId })
    const { deliveryKey } = h.db.beginDeliveryAttempt({ workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq })
    await h.scheduler.kickScheduler()
    await drain()
    assert.equal(h.prompts.length, 1)
    assert.equal(h.scheduler.isWorkActive(h.workId), true)
    h.db.reconcileDeliveryStatus({ workId, deliveryStatus: { status: 'failed', consumed: true,
      toolCalls: 1, interruptedTools: ['save'], idempotencyKey: deliveryKey }, autoSettle: true, resumePending: true })
    await h.scheduler.kickScheduler()
    await drain()
    await h.scheduler.kickScheduler()
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.sessionId])
    assert.match(h.prompts[1].content[0].text, /verify/i)
    assert.doesNotMatch(h.prompts[1].content[0].text, /Do this once/)
    assert.equal(h.db.listWaits({ workId: h.workId, status: 'open' }).length, 1)
    assert.equal(h.db.getWork(workId).status, 'needs_verification')
    assert.deepEqual(h.settled, [])
  }
})

test('a missed nested result uses the live answer formatter and retains the full report on restart or runtime recovery', async t => {
  for (const restart of [true, false]) {
    const full = 'details '.repeat(400) + 'end of report'
    const saved = []
    const h = await missedReceipt(t, { text: '', answerText: (_id, text) => text || full,
      keepResultFile: (id, text) => { saved.push([id, text]); return 'report.txt' } })
    if (restart) await h.scheduler.adoptLiveWork()
    else await h.scheduler.kickScheduler()
    await drain()
    const work = h.db.getWork(h.workId)
    assert.equal(work.status, 'done')
    assert.deepEqual(saved, [[h.workId, full]])
    assert.equal(work.resultRef, 'report.txt')
    assert.equal(work.apiMeta.resultLength, full.length)
    assert.equal(work.resultSummary, full.slice(0, 2000))
    assert.equal(h.db.listCalls({ childWorkId: h.workId })[0].resultRef, 'report.txt')
    assert.match(h.prompts[0].content[0].text, /end of report/)
  }
})

test('receipt checks require a consumed terminal turn for this key and an idle owner with no remaining activity', async t => {
  let waiting = true
  const h = await missedReceipt(t, { live: true, waitsForApproval: () => waiting })
  const agent = h.agents.get(h.sessionId)
  const checkRunning = async () => {
    await h.scheduler.kickScheduler()
    await drain()
    assert.equal(h.db.getWork(h.workId).status, 'running')
    assert.equal(h.prompts.length, 1)
    assert.equal(h.scheduler.isWorkActive(h.workId), true)
  }
  await checkRunning()
  waiting = false
  agent.status = 'running'
  await checkRunning()
  agent.status = 'idle'
  agent.inbox.nextStep.push({ id: 'other' })
  await checkRunning()
  agent.inbox.nextStep.length = 0
  h.setBlocked(h.sessionId)
  await checkRunning()
  h.setBlocked(h.sessionId, false)
  h.events[1].data.source.idempotencyKey = 'unrelated'
  await checkRunning()
  h.events[1].data.source.idempotencyKey = h.key
  const end = h.events.pop()
  await checkRunning()
  h.events.push(end)
  await h.scheduler.kickScheduler()
  await drain()
  assert.deepEqual(h.settled, [h.workId])
})

test('a missed terminal receipt from live memory needs a confirmed session flush before settlement', async t => {
  for (const source of ['events', 'snapshot', 'observation']) {
    const h = await missedReceipt(t, { live: true, kind: source === 'observation' ? 'error' : 'completed' })
    const session = h.sessions.get(h.sessionId)
    if (source === 'snapshot') session.snapshotEvents = () => h.events
    if (source === 'observation') h.agents.delete(h.sessionId)
    let durable = false
    let checks = 0
    h.ctx.sessions.flush = async current => {
      if (current !== session) return true
      ++checks
      if (!durable && source === 'snapshot') throw new Error('Could not persist the terminal event')
      return durable
    }
    await h.scheduler.kickScheduler()
    await drain()
    assert.equal(h.db.getWork(h.workId).status, 'running')
    assert.deepEqual(h.settled, [])
    assert.equal(h.prompts.length, 1)
    assert.equal(checks, 1)
    durable = true
    await h.scheduler.kickScheduler()
    await drain()
    assert.deepEqual(h.settled, [h.workId])
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.parent.sessionId])
  }
})

test('an idle replacement during a slow missed receipt read gets one fresh check without unrelated input', async t => {
  const gate = Promise.withResolvers()
  const h = await missedReceipt(t, { beforeObserve: () => gate.promise, text: 'Stale report' })
  t.after(() => gate.resolve())
  await h.scheduler.kickScheduler()
  await drain()
  const { agent } = await h.ctx.sessionController.resolveAgent(h.sessionId)
  agent.session.events[2].data.message.content = 'Current report'
  for (const handler of h.handlers.get('agent/status')) handler({ agent, status: 'idle' })
  await drain()
  assert.deepEqual(h.settled, [])
  gate.resolve()
  await drain()
  assert.deepEqual(h.settled, [h.workId])
  assert.deepEqual(h.prompts.map(p => p.sessionId), [h.parent.sessionId])
  assert.match(h.prompts[0].content[0].text, /Current report/)
  assert.doesNotMatch(h.prompts[0].content[0].text, /Stale report/)
})

test('a timed-out missed terminal receipt gets one delayed recheck without a second kick', async t => {
  for (const live of [true, false]) {
    await t.test(live ? 'live flush' : 'cold read', async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const first = Promise.withResolvers()
      let reads = 0
      const check = async () => {
        if (++reads === 1) await first.promise
        return true
      }
      const h = await missedReceipt(t, {
        live, recoveryTimeoutMs: 30, recoveryRetryMs: 3, beforeObserve: live ? undefined : check,
      })
      t.after(() => first.resolve())
      if (live) {
        h.ctx.sessions.flush = session => (session.id === h.sessionId ? check() : Promise.resolve(true))
        const agent = h.agents.get(h.sessionId)
        for (const handler of h.handlers.get('agent/status')) handler({ agent, status: 'idle' })
      } else {
        await h.scheduler.kickScheduler()
      }
      await drain()
      assert.equal(reads, 1)
      t.mock.timers.tick(30)
      await drain()
      assert.equal(h.db.getWork(h.workId).status, 'running')
      assert.equal(h.db.getWork(h.workId).activeDeliveryKey, h.key)
      first.resolve()
      await drain()
      assert.deepEqual(h.settled, [])

      t.mock.timers.tick(3)
      await drain()
      assert.equal(reads, 2)
      assert.deepEqual(h.settled, [h.workId])
      assert.equal(h.scheduler.isWorkActive(h.workId), false)
      assert.deepEqual(h.prompts.map(p => p.sessionId), live ? [h.sessionId, h.parent.sessionId] : [h.parent.sessionId])
    })
  }
})

test('a missed terminal receipt retry stops after its deadline or if its original driver is replaced or closed', async t => {
  for (const scenario of ['second timeout', 'replacement', 'closed']) {
    await t.test(scenario, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const gate = Promise.withResolvers()
      const h = await missedReceipt(t, { live: true, recoveryTimeoutMs: 30, recoveryRetryMs: 3 })
      t.after(() => gate.resolve(true))
      let flushes = 0
      h.ctx.sessions.flush = () => {
        ++flushes
        return gate.promise
      }
      const agent = h.agents.get(h.sessionId)
      for (const handler of h.handlers.get('agent/status')) handler({ agent, status: 'idle' })
      await drain()
      assert.equal(flushes, 1)

      t.mock.timers.tick(30)
      await drain()
      if (scenario === 'replacement') {
        const session = { ...agent.session, events: structuredClone(h.events) }
        h.sessions.set(h.sessionId, session)
        h.agents.set(h.sessionId, { ...agent, session })
      }
      if (scenario === 'closed') h.scheduler.close()
      t.mock.timers.tick(3)
      await drain()
      assert.equal(flushes, scenario === 'second timeout' ? 2 : 1)
      t.mock.timers.tick(30)
      await drain()
      t.mock.timers.tick(300)
      gate.resolve(true)
      await drain()

      assert.equal(flushes, scenario === 'second timeout' ? 2 : 1)
      assert.deepEqual(h.settled, [])
      assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId])
      if (scenario !== 'closed') {
        assert.equal(h.db.getWork(h.workId).status, 'running')
        assert.equal(h.db.getWork(h.workId).activeDeliveryKey, h.key)
      }
    })
  }
})

test('a slow missed-end read does not block independent dispatch or overwrite cancellation', async t => {
  const gate = Promise.withResolvers()
  let reads = 0
  const h = await missedReceipt(t, { beforeObserve: async () => { ++reads; await gate.promise } })
  t.after(() => gate.resolve())
  const peer = h.db.createWork({ botId: 'other', kind: 'task', sessionId: 'other-session' }).work
  h.db.receiveMessage({ workId: peer.workId, kind: 'request', bodyPreview: 'Independent' })
  const pending = h.scheduler.kickScheduler()
  await drain()
  assert.equal(reads, 1)
  assert.deepEqual(h.prompts.map(p => p.sessionId), [peer.sessionId])
  const second = h.scheduler.kickScheduler()
  await drain()
  assert.equal(reads, 1)
  h.db.settleWork({ workId: h.workId, outcome: 'stopped', force: true })
  gate.resolve()
  await Promise.all([pending, second])
  await drain()
  assert.equal(h.db.getWork(h.workId).status, 'stopped')
  assert.deepEqual(h.settled, [])
})

test('slow detached delegation receipts with saved answers or results do not stall other sessions or start duplicate reads', async t => {
  for (const kind of ['result', 'answer']) {
    for (const duringRead of [false, true]) {
      const gate = Promise.withResolvers()
      let reads = 0
      const h = await missedReceipt(t, { beforeObserve: async () => { ++reads; await gate.promise } })
      t.after(() => gate.resolve())
      const reply = () => h.db.receiveMessage({ workId: h.workId, kind, bodyPreview: 'Saved input', wake: false })
      if (!duringRead) reply()
      const peer = h.db.createWork({ botId: 'other', kind: 'task', sessionId: 'other-session' }).work
      h.db.receiveMessage({ workId: peer.workId, kind: 'request', bodyPreview: 'Independent' })
      const pending = h.scheduler.kickScheduler()
      await drain()
      assert.equal(reads, 1)
      assert.deepEqual(h.prompts.map(p => p.sessionId), [peer.sessionId])
      if (duringRead) reply()
      const second = h.scheduler.kickScheduler({ workId: h.workId })
      await drain()
      assert.equal(reads, 1)
      gate.resolve()
      await Promise.all([pending, second])
      await drain()
      assert.deepEqual(h.prompts.map(p => p.sessionId), [peer.sessionId, h.sessionId])
      assert.match(h.prompts[1].content[0].text, /Saved input/)
      assert.doesNotMatch(h.prompts[1].content[0].text, /Do this once/)
      assert.deepEqual(h.settled, [])
    }
  }
})

test('a timed-out detached answer keeps the key and ignores a late receipt until the bounded recheck', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const gate = Promise.withResolvers()
  let reads = 0
  const h = await missedReceipt(t, { recoveryTimeoutMs: 30, recoveryRetryMs: 3,
    beforeObserve: async () => { if (++reads === 1) await gate.promise } })
  t.after(() => gate.resolve())
  h.db.receiveMessage({ workId: h.workId, kind: 'answer', bodyPreview: 'Saved answer', wake: false })
  await h.scheduler.kickScheduler()
  await drain()
  t.mock.timers.tick(30)
  await drain()
  const work = h.db.getWork(h.workId)
  assert.equal(work.pauseReason, 'delivery_probe_timeout')
  assert.equal(work.activeDeliveryKey, h.key)
  gate.resolve()
  await drain()
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.equal(h.prompts.length, 0)
  t.mock.timers.tick(3)
  await drain()
  assert.equal(reads, 2)
  assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId])
  assert.match(h.prompts[0].content[0].text, /Saved answer/)
  assert.doesNotMatch(h.prompts[0].content[0].text, /Do this once/)
})

test('live and recovered tool failures hold the delegation and notify its caller once, even with a pending revision', async t => {
  for (const liveEnd of [true, false]) {
    for (const interrupted of [true, false]) {
      const h = await missedReceipt(t, { live: true, kind: 'error' })
      const session = h.sessions.get(h.sessionId)
      const end = h.events.pop()
      end.data.reason.error = { code: interrupted ? 'turn/failed' : 'TIMEOUT', message: 'internal diagnostic' }
      const tool = { type: 'tool/call', data: { callId: 'one', name: 'save' } }
      h.events.push(tool)
      h.emitSessionEvent(session, tool)
      if (!interrupted) {
        const result = { type: 'tool/result', data: { message: { source: { callId: 'one' } } } }
        h.events.push(result)
        h.emitSessionEvent(session, result)
      }
      h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'Latest change', wake: false })
      h.events.push(end)
      if (liveEnd) h.emitSessionEvent(session, end)
      await h.scheduler.kickScheduler()
      await drain()
      await h.scheduler.kickScheduler()
      assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
      assert.equal(h.db.listCalls({ childWorkId: h.workId })[0].status, 'open')
      assert.equal(h.scheduler.isWorkActive(h.workId), false)
      assert.deepEqual(h.db.listInbox(h.workId, { unreadOnly: true }).map(row => row.bodyPreview), ['Latest change'])
      assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.parent.sessionId])
      assert.doesNotMatch(h.prompts.at(-1).content[0].text, /internal diagnostic/)
      assert.deepEqual(h.settled, [])
    }
  }
})

test('stale turn evidence cannot consume a revision, interfere with a new driver, or settle during a part switch', async t => {
  for (const race of ['revision', 'driver', 'switch', 'wait', 'shutdown']) {
    const gate = Promise.withResolvers()
    const h = await missedReceipt(t, { beforeObserve: () => gate.promise })
    t.after(() => gate.resolve())
    await h.scheduler.kickScheduler()
    await drain()
    if (race === 'revision') {
      h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'Revised scope' })
      await h.scheduler.kickScheduler({ workId: h.workId })
    } else if (race === 'driver') {
      h.agents.set(h.sessionId, { id: h.sessionId, status: 'running' })
    } else if (race === 'switch') {
      h.setBlocked(h.sessionId)
    } else if (race === 'wait') {
      h.db.addWait({ workId: h.workId, kind: 'approval', targetId: 'approve', required: true })
    } else h.cleanup()
    gate.resolve()
    await drain()
    assert.deepEqual(h.settled, [])
    if (race === 'revision') {
      assert.equal(h.prompts.length, 1)
      assert.equal(h.prompts[0].content[0].text, '[Revision #2]\nRevised scope')
    } else {
      assert.equal(h.prompts.length, 0)
      if (race !== 'shutdown') assert.equal(h.db.getWork(h.workId).status, 'running')
    }
  }
})

test('a completed delegation with an unknown nested tool outcome cannot report success', async t => {
  const h = await missedReceipt(t, { live: true })
  const session = h.sessions.get(h.sessionId)
  for (const event of [
    { type: 'tool/ptc-dispatch-start', data: { parentCallId: 'p', subCallId: 'sub', name: 'save' } },
    { type: 'tool/ptc-dispatch', data: { parentCallId: 'p', subCallId: 'sub', error: { code: 'TOOL_OUTCOME_UNKNOWN' } } },
    h.events.at(-1),
  ]) h.emitSessionEvent(session, event)
  await h.scheduler.kickScheduler()
  assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
  assert.deepEqual(h.settled, [])
  assert.equal(h.db.getWork(h.workId).pauseDetail.interruptedTools[0], 'save')
  assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.parent.sessionId])
  assert.doesNotMatch(h.prompts[1].content[0].text, /Verified output/)
})

test('an unknown tool result holds a delegation before native or fallback yield can dispatch a revision', async t => {
  for (const path of ['yielded', 'fallback', 'missed', 'missed-ask', 'restart']) {
    const live = path !== 'restart'
    const h = await missedReceipt(t, { live, kind: path === 'fallback' ? 'completed' : 'yielded' })
    const session = h.sessions.get(h.sessionId)
    const end = h.events.pop()
    for (const event of [
      { type: 'tool/call', data: { callId: 'first', name: 'save' } },
      { type: 'tool/result', data: { message: { source: { callId: 'first' } }, error: { code: 'TOOL_OUTCOME_UNKNOWN' } } },
    ]) {
      h.events.push(event)
      if (live) h.emitSessionEvent(session, event)
    }
    h.events.push(end)
    if (path !== 'missed') {
      h.db.addWait({ workId: h.workId, kind: 'ask', targetId: 'question', targetWorkId: h.parent.workId })
    }
    h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'Latest change', wake: false })
    if (path === 'fallback') h.scheduler.yieldToolTurn({ agent: h.agents.get(h.sessionId), concludeTurn() {} })
    if (path === 'yielded' || path === 'fallback') h.emitSessionEvent(session, end)
    if (path === 'restart') await h.scheduler.adoptLiveWork()
    await h.scheduler.kickScheduler()
    await drain()
    await h.scheduler.kickScheduler()
    assert.equal(h.db.getWork(h.workId).pauseReason, 'interrupted_tools', path)
    assert.equal(h.db.getWork(h.workId).status, 'needs_verification')
    assert.equal(h.db.listCalls({ childWorkId: h.workId })[0].status, 'open')
    assert.deepEqual(h.db.listInbox(h.workId, { unreadOnly: true }).map(row => row.bodyPreview), ['Latest change'])
    assert.deepEqual(h.prompts.map(p => p.sessionId), live ? [h.sessionId, h.parent.sessionId] : [h.parent.sessionId])
    assert.match(h.prompts.at(-1).content[0].text, /needs verification/)
    assert.deepEqual(h.settled, [])
  }
})

test('a missed transient failure after a successful tool still needs verification behind a running child', async t => {
  const h = await missedReceipt(t, { live: true, kind: 'error' })
  const child = h.db.createWork({ botId: 'other', kind: 'task', parentWorkId: h.workId, status: 'running' }).work
  h.db.createCall({ parentWorkId: h.workId, childWorkId: child.workId, callerBotId: 'worker', calleeBotId: 'other' })
  h.events.at(-1).data.reason.error = { code: 'TIMEOUT' }
  h.events.splice(-1, 0,
    { type: 'tool/call', data: { callId: 'first', name: 'save' } },
    { type: 'tool/result', data: { message: { source: { callId: 'first' } } } },
  )
  await h.scheduler.kickScheduler()
  await drain()
  const held = h.db.getWork(h.workId)
  assert.equal(held.pauseReason, 'interrupted_tools')
  assert.equal(held.pauseDetail.toolCalls, 1)
  assert.equal(h.db.getWork(child.workId).status, 'running')
  assert.equal(h.db.listCalls({ childWorkId: child.workId })[0].status, 'open')
  assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.parent.sessionId])
  assert.match(h.prompts[1].content[0].text, /needs verification/)
  assert.deepEqual(h.settled, [])
})

test('a late recovered turn end cannot close the next revision or erase its live turn', async t => {
  for (const when of ['started', 'queued', 'replaced']) {
    const h = await missedReceipt(t, { live: true })
    const session = h.sessions.get(h.sessionId)
    const oldEnd = h.events.at(-1)
    h.db.receiveMessage({ workId: h.workId, kind: 'revise', bodyPreview: 'New scope' })
    await h.scheduler.kickScheduler()
    await drain()
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.sessionId])
    const key = h.db.getWork(h.workId).activeDeliveryKey
    assert.notEqual(key, h.key)
    const start = () => {
      h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 5 } })
      h.emitSessionEvent(session, { type: 'user/message', data: { source: {
        idempotencyKey: key, coordWorkId: h.workId, coordThroughSeq: 2,
      } } })
      h.emitSessionEvent(session, { type: 'assistant/message', data: { message: { content: 'Latest output' } } })
    }
    if (when !== 'queued') start()
    const end = { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } }
    if (when === 'replaced') h.emitSessionEvent({ ...session }, end)
    else h.emitSessionEvent(session, oldEnd)
    assert.equal(h.db.getWork(h.workId).activeDeliveryKey, key, when)
    assert.equal(h.scheduler.isLiveTurn(h.sessionId), when !== 'queued')
    assert.deepEqual(h.settled, [])
    if (when === 'queued') start()
    h.emitSessionEvent(session, end)
    await h.scheduler.kickScheduler()
    assert.deepEqual(h.settled, [h.workId])
    assert.equal(h.db.getWork(h.workId).resultSummary, 'Latest output')
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.sessionId, h.sessionId, h.parent.sessionId])
  }
})

test('manual and timed-out receipt checks preserve a consumed tool interruption without reporting a resume', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const path of ['manual', 'timeout']) {
    const h = await missedReceipt(t, { kind: 'error', recoveryRetryMs: 3 })
    h.events.splice(-1, 0, { type: 'tool/call', data: { callId: 'one', name: 'save' } })
    const manual = path === 'manual'
    const held = h.db.pauseWork(h.workId, {
      status: 'needs_verification', reason: manual ? 'native_claim_returned' : 'delivery_probe_timeout',
      detail: { sessionId: h.sessionId, recheckPending: !manual },
    }).work
    if (manual) {
      const res = await h.scheduler.resumeReturnedWork(held)
      assert.equal(res.resumed, false)
      assert.deepEqual(res.resumedWorkIds, [])
    } else {
      await h.scheduler.adoptLiveWork()
      t.mock.timers.tick(3)
    }
    await drain()
    const work = h.db.getWork(h.workId)
    assert.equal(work.pauseReason, 'interrupted_tools')
    assert.equal(work.status, 'needs_verification')
    assert.deepEqual(h.prompts.map(p => p.sessionId), [h.parent.sessionId])
    assert.deepEqual(h.settled, [])
  }
})

test('sweepSilentWorks sends one bounded check-in after threshold without mutating work and skips approvals/active jobs/local CLI', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-silent-sweep-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const stallNotified = new Map()
  const alerts = []
  let activeJobs = new Set()
  let localActivity = new Map()
  let approvalWaitSessions = new Set()

  const h = createSchedulerHarness(root, {
    bots: {
      'bot-a': { id: 'bot-a', name: 'Alpha', sessionId: 'fg-a', tasks: [] },
    },
    silentCheckMs: 1_000,
    silentSweepMs: 0,
    waitsForApproval: sid => approvalWaitSessions.has(sid),
    runningJobsOfSession: sid => (activeJobs.has(sid) ? 1 : 0),
    hasActiveLocalCliActivity: sid => localActivity.get(sid),
    getStallNotified: () => Object.fromEntries(stallNotified),
    markStallNotified: (key, ts) => { stallNotified.set(key, ts) },
    onSilentWorkStalled: async (info) => { alerts.push(info) },
  })
  t.after(() => h.scheduler.close())

  const db = h.scheduler.coordDb
  const t0 = Date.now()
  // Create a running delegation work that has gone quiet
  db.createWork({
    workId: 'w_silent',
    workRef: 'W1',
    botId: 'bot-a',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:t_silent',
    sessionId: 'sess-silent',
    status: 'running',
    title: 'Long compile',
  })
  // Foreground work must never trigger silent check-in
  db.createWork({
    workId: 'fg:bot-a',
    botId: 'bot-a',
    kind: 'foreground',
    logicalAddress: 'foreground:bot-a',
    sessionId: 'fg-a',
    status: 'running',
    title: 'Home',
  })

  // Before threshold: nothing sent
  assert.equal((await h.scheduler.sweepSilentWorks(t0 + 500)).length, 0)

  // Skip when approval is waiting
  approvalWaitSessions.add('sess-silent')
  assert.equal((await h.scheduler.sweepSilentWorks(t0 + 5_000)).length, 0)
  approvalWaitSessions.delete('sess-silent')

  // Skip when shell job is running
  activeJobs.add('sess-silent')
  assert.equal((await h.scheduler.sweepSilentWorks(t0 + 5_000)).length, 0)
  activeJobs.delete('sess-silent')

  // Skip when local CLI had recent streaming activity
  localActivity.set('sess-silent', { active: true, lastActivityAt: t0 + 4_500 })
  assert.equal((await h.scheduler.sweepSilentWorks(t0 + 5_000)).length, 0)
  localActivity.clear()

  // Eligible after threshold: notifies once, does NOT cancel/mutate work status
  const firstRun = await h.scheduler.sweepSilentWorks(t0 + 5_000)
  assert.equal(firstRun.length, 1)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].work.workId, 'w_silent')
  assert.equal(db.getWork('w_silent').status, 'running')
  assert.ok(stallNotified.get(firstRun[0].stallKey) > 0)

  // Subsequent sweep is deduplicated via persisted stallNotified
  assert.equal((await h.scheduler.sweepSilentWorks(t0 + 20_000)).length, 0)
  assert.equal(alerts.length, 1)
})

test('formatInboxBatch prepends superseded revision warning when dispatching stale-targeted unread message alongside newer revision from other actor', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-superseded-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root, {
    bots: {
      'bot-a': { id: 'bot-a', name: 'Alpha', sessionId: 'fg-a', tasks: [] },
      'bot-b': { id: 'bot-b', name: 'Beta', sessionId: 'fg-b', tasks: [] },
    },
  })
  t.after(() => h.scheduler.close())
  const db = h.scheduler.coordDb
  db.createWork({
    workId: 'w_sup',
    workRef: 'W9',
    botId: 'bot-b',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'foreground:bot-b',
    sessionId: 'fg-b',
    status: 'idle',
    title: 'Review',
  })
  db.receiveMessage({
    workId: 'w_sup',
    kind: 'request',
    senderBotId: 'bot-a',
    targetRevision: 1,
    bodyPreview: 'Old instruction',
    wake: false,
  })
  db.receiveMessage({
    workId: 'w_sup',
    kind: 'revise',
    senderBotId: 'user-override',
    bodyPreview: 'Newer instruction',
    wake: true,
  })
  await h.scheduler.kickScheduler({ workId: 'w_sup' })
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].content[0].text, /Warning: revision #2 arrived on work #W9/)
})

test('sweepSilentWorks hashes overly long stallKey so stallNotified passes state schema length limit', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-silent-longkey-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const stallNotified = new Map()
  const t0 = Date.now()
  const h = createSchedulerHarness(root, {
    bots: {
      'bot-a': { id: 'bot-a', name: 'Alpha', sessionId: 'fg-a', tasks: [] },
    },
    silentCheckMs: 1_000,
    silentSweepMs: 0,
    getStallNotified: () => Object.fromEntries(stallNotified),
    markStallNotified: (key, ts) => { stallNotified.set(key, ts) },
    onSilentWorkStalled: () => {},
  })
  t.after(() => h.scheduler.close())

  const longWorkId = `w_${'x'.repeat(210)}`
  h.scheduler.coordDb.createWork({
    workId: longWorkId,
    workRef: 'W2',
    botId: 'bot-a',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:t_long',
    sessionId: 'sess-long',
    status: 'running',
    title: 'Long ID task',
  })
  const res = await h.scheduler.sweepSilentWorks(t0 + 5_000)
  assert.equal(res.length, 1)
  assert.ok(res[0].stallKey.startsWith('stall_'))
  assert.ok(res[0].stallKey.length <= 240)
  assert.equal(typeof stallNotified.get(res[0].stallKey), 'number')
})

test('scheduler dispatches card-receipt answer rows with exactSeq separately without swallowing adjacent inbox messages', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-sched-exactseq-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createSchedulerHarness(root, {
    bots: {
      'bot-a': { id: 'bot-a', name: 'Alpha', sessionId: 'fg-a', tasks: [] },
    },
  })
  t.after(() => h.scheduler.close())
  const db = h.scheduler.coordDb
  const work = db.createWork({
    workId: 'w_exact',
    workRef: 'W10',
    botId: 'bot-a',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'foreground:bot-a',
    sessionId: 'fg-a',
    status: 'idle',
    title: 'ExactSeq',
  }).work
  const reqMsg = db.receiveMessage({
    workId: work.workId,
    kind: 'request',
    senderBotId: 'user',
    bodyPreview: 'first request',
    wake: true,
  }).message
  const receiptMsg = db.receiveMessage({
    workId: work.workId,
    kind: 'answer',
    senderBotId: 'system',
    bodyPreview: 'secret approved',
    payload: { role: 'secret', callId: 'call-secret-1' },
    wake: true,
  }).message
  await h.scheduler.kickScheduler({ workId: work.workId })
  // Card receipt dispatches separately with exactSeq so the earlier non-receipt message stays unread for the next turn.
  assert.equal(h.prompts.length, 1)
  assert.equal(db.getWork(work.workId).meta?.activeDelivery?.exactSeq, receiptMsg.seq)
  assert.equal(h.scheduler.activeClaims.get('fg-a')?.exactSeq, receiptMsg.seq)
  assert.match(h.prompts[0].content[0].text, /secret approved/)
  assert.doesNotMatch(h.prompts[0].content[0].text, /first request/)
  assert.equal(db.listInbox(work.workId, { unreadOnly: true }).some(row => row.seq === reqMsg.seq), true)
})
