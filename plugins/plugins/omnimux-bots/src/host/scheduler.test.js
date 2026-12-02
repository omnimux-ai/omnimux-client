import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BOTS_SOURCE_KIND, createBotUserMessage, queryDeliveryStatus } from './delivery.js'
import { acquireHostLock, canonicalDir, createScheduler } from './scheduler.js'

function createSchedulerHarness(root, { bots = {} } = {}) {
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
        return {
          ...structuredClone(s),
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
  })

  return {
    dshHome,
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
