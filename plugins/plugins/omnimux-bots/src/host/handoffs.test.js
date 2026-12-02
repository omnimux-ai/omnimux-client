import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BOTS_SOURCE_KIND } from './delivery.js'
import { createHandoffsService } from './handoffs.js'
import { createScheduler } from './scheduler.js'

function createHandoffsFixture(root) {
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const handlers = new Map()
  const agents = new Map()
  const sessions = new Map()
  const tools = new Map()
  const prompts = []
  let stateChanges = 0

  const botMain = { id: 'bot-main', name: 'Main', role: 'Lead', workspaceId: 'ws', workDir: teamDir, sessionId: 'sess-main', main: true, tasks: [] }
  const botDev = { id: 'bot-dev', name: 'Dev', role: 'Engineer', workspaceId: 'ws', workDir: teamDir, sessionId: 'sess-dev', tasks: [] }
  const botQa = { id: 'bot-qa', name: 'QA', role: 'Reviewer', workspaceId: 'ws', workDir: teamDir, sessionId: 'sess-qa', tasks: [] }
  const botPriv = { id: 'bot-priv', name: 'Secret', role: 'Private', workDir: join(root, 'priv'), sessionId: 'sess-priv', private: true, tasks: [] }

  const state = {
    bots: {
      [botMain.id]: botMain,
      [botDev.id]: botDev,
      [botQa.id]: botQa,
      [botPriv.id]: botPriv,
    },
    rooms: {},
  }
  const owners = new Map([
    ['sess-main', { bot: botMain, foreground: true }],
    ['sess-dev', { bot: botDev, foreground: true }],
    ['sess-qa', { bot: botQa, foreground: true }],
    ['sess-priv', { bot: botPriv, foreground: true }],
  ])
  for (const bot of Object.values(state.bots)) {
    const sess = { id: bot.sessionId, header: { id: bot.sessionId, cwd: bot.workDir }, events: [] }
    sessions.set(bot.sessionId, sess)
    agents.set(bot.sessionId, { id: bot.sessionId, session: sess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
  }

  const ctx = {
    on(event, fn) {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async prompt(input) {
        prompts.push(input)
        const s = sessions.get(input.sessionId)
        s?.events.push({ seq: s.events.length, type: 'agent/inbox/inserted', data: { target: 'next-turn', inserted: [{ id: input.requestId, content: input.content, source: input.source }] } })
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const t = b.tasks.find(x => x.id === tid)
        if (t) return t.sessionId
      }
    }
    return undefined
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked: () => false,
  })

  const handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owners.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-main',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref) ?? (() => { throw Object.assign(new Error('not found'), { code: 'not-found' }) })(),
    },
    scheduler,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
    onStateChanged: () => { stateChanges += 1 },
  })

  return {
    dshHome,
    teamDir,
    state,
    owners,
    agents,
    sessions,
    tools,
    prompts,
    scheduler,
    handoffs,
    emitSessionEvent(session, event) {
      for (const fn of handlers.get('session/event') ?? []) fn(session, event)
      for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    },
    getStateChanges: () => stateChanges,
    cleanup() {
      handoffs.close()
      scheduler.close()
    },
  }
}

test('handoffs enforce request_id idempotency, conflict, echo follow_up_to guard, and private refusal', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-req-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())

  const delegate = h.tools.get('omnimux_bot_delegate').def
  const note = h.tools.get('omnimux_bot_note').def
  const mainExec = { agent: h.agents.get('sess-main'), callId: 'call-1' }

  // 1. Private Bot refusal
  await assert.rejects(
    delegate.execute({ to: 'bot-priv', goal: 'Inspect secret', request_id: 'req-priv' }, mainExec),
    { code: 'forbidden' },
  )
  await assert.rejects(
    note.execute({ to: 'bot-priv', note: 'Secret note' }, mainExec),
    { code: 'forbidden' },
  )

  // 2. Successful delegation + idempotent request_id replay + conflict on altered body
  const args = { to: 'Dev', goal: 'Implement X', request_id: 'req-dev-1' }
  const first = await delegate.execute(args, mainExec)
  assert.match(first, /Delegated work #W/)
  const replay = await delegate.execute(args, mainExec)
  assert.equal(replay, first)
  const devWorks = h.scheduler.coordDb.listWorks({ botId: 'bot-dev' }).filter(w => w.kind === 'task')
  assert.equal(devWorks.length, 1)

  await assert.rejects(
    delegate.execute({ ...args, goal: 'Different body' }, mainExec),
    { code: 'conflict' },
  )

  // 3. Echo guard when Main's turn was opened by a completed reply without follow_up_to
  const devWork = devWorks[0]
  h.emitSessionEvent(h.sessions.get('sess-main'), { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(h.sessions.get('sess-main'), {
    type: 'user/message',
    data: {
      source: { kind: BOTS_SOURCE_KIND, role: 'reply', resultRef: devWork.workRef },
    },
  })
  h.scheduler.noteTurnInfo('sess-main', { kind: BOTS_SOURCE_KIND, role: 'reply', resultRef: devWork.workRef })
  await assert.rejects(
    delegate.execute({ to: 'Dev', goal: 'Re-check step 1', request_id: 'req-echo-bad' }, mainExec),
    { code: 'conflict' },
  )
  const validFollowUp = await delegate.execute({
    to: 'Dev',
    goal: 'Now extend step 2',
    follow_up_to: devWork.workRef,
    request_id: 'req-echo-ok',
  }, mainExec)
  assert.match(validFollowUp, /Delegated work #W/)
})

test('handoffs enforce wait-graph cycles, concurrent barrier waking once, ask_back/answer_work, and spill prune', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-flow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())

  const db = h.scheduler.coordDb
  const delegate = h.tools.get('omnimux_bot_delegate').def
  const askBack = h.tools.get('omnimux_bot_ask_back').def
  const answerWork = h.tools.get('omnimux_bot_answer_work').def
  const cancelWork = h.tools.get('omnimux_bot_cancel_work').def

  // Parent work on Main delegates concurrently to Dev and QA (#W1 & #W2)
  db.createWork({
    workId: 'w-parent',
    botId: 'bot-main',
    kind: 'task',
    logicalAddress: 'task:parent',
    status: 'queued',
    sessionId: 'sess-main-task',
  })
  db.receiveMessage({ workId: 'w-parent', kind: 'request', bodyPreview: 'Parent', payload: { text: 'Parent' }, dshIdempotencyKey: 'k-parent', wake: true })
  const parentClaim = db.claimReady({ workId: 'w-parent', respectWorkspaceLock: false })
  const taskSess = { id: 'sess-main-task', header: { id: 'sess-main-task', cwd: h.teamDir }, events: [] }
  h.sessions.set('sess-main-task', taskSess)
  h.agents.set('sess-main-task', { id: 'sess-main-task', session: taskSess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
  h.owners.set('sess-main-task', { bot: { ...h.state.bots['bot-main'] }, task: { id: 'parent', sessionId: 'sess-main-task', workId: 'w-parent', status: 'running' } })

  const parentExec = { agent: h.agents.get('sess-main-task'), callId: 'c-parent' }
  const d1 = await delegate.execute({ to: 'Dev', goal: 'Build module', request_id: 'req-w1' }, parentExec)
  const d2 = await delegate.execute({ to: 'QA', goal: 'Write tests', request_id: 'req-w2' }, parentExec)
  assert.match(d1, /#W/)
  assert.match(d2, /#W/)

  const devW = db.listWorks({ botId: 'bot-dev' }).find(w => w.parentWorkId === 'w-parent')
  const qaW = db.listWorks({ botId: 'bot-qa' }).find(w => w.parentWorkId === 'w-parent')
  assert.equal(db.listWaits({ workId: 'w-parent', status: 'open' }).length, 2)

  // Cycle check: wait-graph refuses Dev delegating back upstream to Main's waiting parent
  assert.throws(() => db.createCall({
    callId: 'cycle-test',
    parentWorkId: devW.workId,
    childWorkId: 'w-parent',
    callerBotId: 'bot-dev',
    calleeBotId: 'bot-main',
    returnAddress: 'foreground:bot-dev',
  }), { name: 'CoordinationError', code: 'coordination/wait_cycle' })

  // ask_back yields tool turn and pauses work as waiting; answerWork resumes it
  const devSess = h.sessions.get('sess-dev')
  h.emitSessionEvent(devSess, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(devSess, {
    type: 'user/message',
    data: { source: { kind: BOTS_SOURCE_KIND, role: 'request', coordWorkId: devW.workId } },
  })
  h.scheduler.noteTurnInfo('sess-dev', { kind: BOTS_SOURCE_KIND, role: 'request', coordWorkId: devW.workId })
  let concluded = false
  const askRes = await askBack.execute({ question: 'Which API version?' }, {
    agent: h.agents.get('sess-dev'),
    callId: 'c-ask',
    concludeTurn() { concluded = true },
  })
  assert.equal(concluded, true)
  assert.match(askRes, /Sent blocking question/)
  h.emitSessionEvent(devSess, { type: 'turn/end', data: {} })
  assert.equal(db.getWork(devW.workId).status, 'waiting')

  const ansRes = await answerWork.execute({ work_id: devW.workRef, answer: 'Use v2' }, parentExec)
  assert.match(ansRes, /Answered Dev/)
  assert.notEqual(db.getWork(devW.workId).status, 'waiting')

  // Barrier: First child completes -> parent STILL has 1 open wait, NOT woken yet!
  const longText = 'RESULT-'.repeat(450)
  const spillName = h.handoffs.keepResultFile(devW.workId, longText)
  assert.ok(spillName)
  const spillPath = join(h.dshHome, 'omnimux', 'bots', 'handoff-results', spillName)
  assert.equal(statSync(spillPath).mode & 0o777, 0o600)

  const latestParent = db.getWork('w-parent')
  const maxSeq = Math.max(0, ...db.listInbox('w-parent').map(m => m.seq))
  db.yieldWork({
    workId: 'w-parent',
    claimToken: parentClaim.claimToken,
    nextStatus: 'waiting',
    expectedRevision: latestParent.revision,
    expectedInboxSeq: maxSeq,
    ackThroughSeq: maxSeq,
  })
  assert.equal(db.getWork('w-parent').status, 'waiting')
  db.settleWork({ workId: devW.workId, outcome: 'done', force: true, summary: 'Dev finished', resultRef: spillName })
  assert.equal(db.getWork('w-parent').status, 'waiting')
  assert.equal(db.listWaits({ workId: 'w-parent', status: 'open' }).length, 1)

  // Second child completes -> parent barrier clears and wakes ONCE!
  db.settleWork({ workId: qaW.workId, outcome: 'done', force: true, summary: 'QA passed' })
  assert.equal(db.listWaits({ workId: 'w-parent', status: 'open' }).length, 0)
  assert.equal(db.getWork('w-parent').status, 'queued')

  // Stagnation detection pauses stalled active work; resumePausedWork unpauses; cancel_work cancels silently
  db.createWork({ workId: 'w-stall', botId: 'bot-dev', kind: 'task', logicalAddress: 'task:stall', status: 'running', sessionId: 'sess-dev' })
  let paused = false
  for (let i = 0; i < 6; i++) {
    const prog = h.handoffs.recordWorkProgress({
      workId: 'w-stall',
      unresolvedKey: 'same-missing-file',
      outputDigest: 'stuck',
      errorSignature: 'ENOENT',
    })
    if (prog?.paused) paused = true
  }
  assert.equal(paused, true)
  assert.equal(db.getWork('w-stall').status, 'paused')
  h.handoffs.resumePausedWork('w-stall', { hint: 'Try another file' })
  assert.notEqual(db.getWork('w-stall').status, 'paused')

  const cancelOut = await cancelWork.execute({ target: 'w-stall', reason: 'Abort test' }, { agent: h.agents.get('sess-main'), callId: 'c-cancel' })
  assert.match(cancelOut, /Cancelled/)

  // Orphan spill prune keeps referenced files and removes unreferenced ones
  const orphanPath = join(h.dshHome, 'omnimux', 'bots', 'handoff-results', 'orphan_old.txt')
  writeFileSync(orphanPath, 'stale')
  await h.handoffs.pruneOrphanResultFiles({ graceMs: 0 })
  assert.equal(existsSync(orphanPath), false)
  assert.equal(existsSync(spillPath), true)
})
