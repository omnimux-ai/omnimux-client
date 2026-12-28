import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { BOTS_SOURCE_KIND } from './delivery.js'
import { createHandoffsService, detectSupersededRevisionWarning } from './handoffs.js'
import { createScheduler } from './scheduler.js'

function createHandoffsFixture(root, { promptError, flush = async () => true, warn, getGroups } = {}) {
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
    sessions: { get: id => sessions.get(id), ...(flush ? { flush } : {}) },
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
        if (promptError?.(input)) throw Object.assign(new Error('Could not send'), { code: 'session/not-found' })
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
    answerText: (workId, reply, botName) => handoffs.answerText(workId, reply, botName),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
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
    getGroups,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
    onStateChanged: () => { stateChanges += 1 },
    warn,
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

test('resume a returned delegation once, preserving its native identity across chain and concurrent retries', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-returned-delegation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())
  const agent = h.agents.get('sess-dev')
  const db = h.scheduler.coordDb
  const work = db.createWork({ botId: 'bot-dev', kind: 'task', sessionId: agent.id }).work
  db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Check input', wake: true })
  const claim = db.claimReady({ workId: work.workId })
  const key = 'original-key'
  db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq, idempotencyKey: key })
  const source = { kind: BOTS_SOURCE_KIND, coordWorkId: work.workId, idempotencyKey: key, coordThroughSeq: claim.claimedInboxSeq }
  const original = { id: 'original', source, content: [{ type: 'text', text: 'Check input' }] }
  const queued = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [original] } }
  agent.session.events.push(queued, { type: 'turn/start', data: { turn: 1 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [], removedCount: 1 } },
    queued, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
  agent.inbox.nextTurn.push(original)
  const wakes = []
  agent.inbox.remove = id => agent.inbox.nextTurn[0]?.id === id && !!agent.inbox.nextTurn.shift()
  agent.followup = message => { wakes.push(message); agent.status = 'running' }
  await h.scheduler.adoptLiveWork()
  assert.equal(db.getWork(work.workId).status, 'needs_verification')
  agent.session.snapshotEvents = () => { throw new Error('Temporary session read failure') }
  await h.scheduler.adoptLiveWork()
  delete agent.session.snapshotEvents
  assert.equal(db.getWork(work.workId).pauseReason, 'native_claim_returned')
  const sibling = db.createWork({ botId: 'bot-qa', kind: 'task', parentWorkId: work.workId }).work
  db.pauseWork(sibling.workId, { pauseChain: true, reason: 'idle_loop' })
  assert.equal(db.getWork(work.workId).pauseReason, 'native_claim_returned')
  assert.deepEqual(db.resumeWork(sibling.workId).resumedWorkIds, [sibling.workId])
  assert.equal(db.getWork(work.workId).activeDeliveryKey, key)
  assert.equal(db.resumeWork(work.workId).resumed, false)
  assert.equal(db.resumeWork(work.workId, { resumeChain: false }).resumed, false)
  const other = { id: 'other' }
  agent.inbox.nextTurn.push(other)
  await assert.rejects(h.handoffs.resumePausedWork(work.workId), { code: 'unknown-delivery' })
  assert.deepEqual(agent.inbox.nextTurn, [original, other])
  assert.equal(db.getWork(work.workId).status, 'needs_verification')
  agent.inbox.nextTurn.pop()
  const results = await Promise.allSettled([h.handoffs.resumePausedWork(work.workId), h.handoffs.resumePausedWork(work.workId)])
  assert.equal(results.filter(r => r.value?.resumed).length, 1)
  assert.equal(wakes.length, 1)
  assert.equal(wakes[0], original)
  assert.equal(db.getWork(work.workId).activeDeliveryKey, key)
  h.emitSessionEvent(agent.session, { type: 'turn/start', data: { turn: 2 } })
  h.emitSessionEvent(agent.session, { type: 'user/message', data: { source } })
  h.emitSessionEvent(agent.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Confirmed' }] } } })
  h.emitSessionEvent(agent.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.equal(db.getWork(work.workId).status, 'done')
  assert.equal(db.getWork(work.workId).resultSummary, 'Confirmed')
  assert.equal(db.listInbox(work.workId, { unreadOnly: true }).length, 0)
  assert.equal(h.prompts.length, 0)
})

test('queued delegation preserves other inputs and can reconcile a later saved receipt without another wake', async t => {
  for (const restart of [false, true, 'temporary-read-error']) {
    const root = mkdtempSync(join(tmpdir(), 'omx-mixed-delegation-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const h = createHandoffsFixture(root)
    t.after(() => h.cleanup())
    const agent = h.agents.get('sess-dev')
    const db = h.scheduler.coordDb
    const work = db.createWork({ botId: 'bot-dev', kind: 'task', sessionId: agent.id }).work
    db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Check input', wake: true })
    const claim = db.claimReady({ workId: work.workId })
    const key = 'pending-key'
    db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim.claimToken, throughSeq: claim.claimedInboxSeq, idempotencyKey: key })
    const source = { kind: BOTS_SOURCE_KIND, coordWorkId: work.workId, idempotencyKey: key }
    const original = { id: 'pending', source, content: [{ type: 'text', text: 'Check input' }] }
    const other = { id: 'other' }
    agent.inbox.nextTurn.push(original, other)
    const actions = []
    agent.inbox.remove = id => { actions.push(id); return false }
    agent.followup = message => actions.push(message.id)
    await h.scheduler.adoptLiveWork()
    assert.deepEqual(actions, [])
    assert.deepEqual(agent.inbox.nextTurn, [original, other])
    assert.equal(db.getWork(work.workId).status, 'needs_verification')
    agent.inbox.nextTurn.length = 0
    agent.session.events.push(
      { type: 'turn/start', data: { turn: 2 } },
      { type: 'user/message', data: { source } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Saved result' }] } } },
      { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    if (restart) {
      if (restart === 'temporary-read-error') {
        agent.session.snapshotEvents = () => { throw new Error('Temporary session read failure') }
      }
      await h.scheduler.adoptLiveWork()
      delete agent.session.snapshotEvents
      assert.equal(db.getWork(work.workId).activeDeliveryKey, key)
      assert.equal(db.getWork(work.workId).pauseReason, 'native_claim_returned')
    }
    const result = await h.handoffs.resumePausedWork(work.workId)
    assert.equal(result.work.status, 'done')
    assert.equal(result.work.resultSummary, 'Saved result')
    assert.deepEqual(actions, [])
    assert.equal(h.prompts.length, 0)
  }
})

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
    delegate.execute({ to: 'bot-priv', goal: 'Inspect secret', deliver_to: 'me', request_id: 'req-priv' }, mainExec),
    { code: 'forbidden' },
  )
  await assert.rejects(
    note.execute({ to: 'bot-priv', note: 'Secret note' }, mainExec),
    { code: 'forbidden' },
  )

  // 2. Successful delegation + idempotent request_id replay + conflict on altered body
  const args = { to: 'Dev', goal: 'Implement X', deliver_to: 'me', request_id: 'req-dev-1' }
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
    delegate.execute({ to: 'Dev', goal: 'Re-check step 1', deliver_to: 'me', request_id: 'req-echo-bad' }, mainExec),
    { code: 'conflict' },
  )
  const validFollowUp = await delegate.execute({
    to: 'Dev',
    goal: 'Now extend step 2',
    deliver_to: 'me',
    follow_up_to: devWork.workRef,
    request_id: 'req-echo-ok',
  }, mainExec)
  assert.match(validFollowUp, /Queued work #W/)
  const followUp = h.scheduler.coordDb.listWorks({ botId: 'bot-dev', kind: 'task' }).find(w => w.workId !== devWork.workId)
  assert.equal(followUp.status, 'queued')
  assert.ok(validFollowUp.includes(followUp.workId))
  assert.equal(h.prompts.filter(input => input.sessionId === 'sess-dev').length, 1)
})

test('group delegation replays only an exact legacy receipt after reopening the coordination database', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-legacy-group-receipt-'))
  const original = createHandoffsFixture(root)
  let h
  t.after(() => {
    const active = h ?? original
    active.cleanup()
    rmSync(root, { recursive: true, force: true })
  })

  const caller = 'bot-main'
  const roomId = 'room-original'
  const context = `room:${roomId}`
  const args = { to: 'Dev', goal: 'Review the patch', follow_up_to: '#w1', request_id: 'legacy-group-review' }
  const oldFields = { to: 'bot-dev', goal: args.goal, deliver_to: 'me', when: 'now', followUp: 'W1' }
  const receipt = JSON.stringify({ accepted: true, roomId, callId: 'call-original', workId: 'work-original' })
  const requests = original.handoffs.requests
  const legacy = requests.requestIdentity({ caller, context, name: args.request_id, payload: oldFields })
  assert.deepEqual(await requests.admitRequest(legacy, async () => receipt), { status: 'sent', receipt })
  const queued = requests.requestIdentity({
    caller, context, name: 'legacy-queued', payload: { ...oldFields, when: 'queue' },
  })
  await requests.admitRequest(queued, async () => 'Legacy queued reply')
  const uncertain = requests.requestIdentity({ caller, context, name: 'legacy-uncertain', payload: oldFields })
  await assert.rejects(requests.admitRequest(uncertain, async () => { throw new Error('Delivery unsettled') }), /Delivery unsettled/)
  original.cleanup()

  const dispatched = []
  h = createHandoffsFixture(root, {
    getGroups: () => ({
      async callInGroup(call) {
        dispatched.push(call)
        return `New delegation ${dispatched.length}`
      },
    }),
  })
  const delegate = h.tools.get('omnimux_bot_delegate').def
  const main = { agent: h.agents.get('sess-main') }
  const qa = { agent: h.agents.get('sess-qa') }
  const mainOwner = h.owners.get('sess-main')
  mainOwner.room = { id: roomId }
  h.owners.get('sess-qa').room = { id: roomId }
  const db = h.scheduler.coordDb
  const rows = () => db.listInbox(`reqlog:${caller}`)
  const savedEvents = rows()

  assert.equal(await delegate.execute(args, main), receipt)
  assert.equal(await delegate.execute({ ...args, deliver_to: 'me', when: 'now' }, main), receipt)
  assert.equal(await delegate.execute({ ...args, request_id: 'legacy-queued', when: 'queue' }, main), 'Legacy queued reply')
  await assert.rejects(delegate.execute({ ...args, request_id: 'legacy-queued' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, request_id: 'legacy-uncertain' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, deliver_to: 'user' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, deliver_to: 'invalid' }, main), { code: 'INVALID_ARGS' })
  await assert.rejects(delegate.execute({ ...args, when: 'invalid' }, main), { code: 'INVALID_ARGS' })
  await assert.rejects(delegate.execute({ ...args, when: 'queue' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, to: 'QA' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, goal: 'Review other work' }, main), { code: 'conflict' })
  await assert.rejects(delegate.execute({ ...args, follow_up_to: 'W2' }, main), { code: 'conflict' })
  assert.deepEqual(rows(), savedEvents)
  assert.deepEqual(dispatched, [])
  assert.deepEqual(h.prompts, [])

  assert.equal(await delegate.execute(args, qa), 'New delegation 1')
  assert.equal(await delegate.execute({ ...args, request_id: 'new-group-review' }, main), 'New delegation 2')
  mainOwner.room = { id: 'room-other' }
  assert.equal(await delegate.execute(args, main), 'New delegation 3')
  assert.equal(await delegate.execute(args, main), 'New delegation 3')
  assert.deepEqual(dispatched.map(call => [call.callerBot.id, call.roomId]), [
    ['bot-qa', roomId],
    [caller, roomId],
    [caller, 'room-other'],
  ])
})

test('delegate reports actual delivery to the target and replays the original receipt', async t => {
  const unconfirmed = /^Work #W.* was accepted.*durability is unconfirmed/
  const scenarios = [
    { name: 'native acceptance', args: { deliver_to: 'user' }, receipt: /^Sent #W/, status: 'running', prompts: 1 },
    {
      name: 'busy target',
      args: { deliver_to: 'user' },
      setup(h) { h.agents.get('sess-dev').status = 'running' },
      receipt: /^Queued work #W/,
      status: 'queued',
      prompts: 0,
    },
    {
      name: 'existing workspace write claim',
      args: { when: 'queue' },
      setup(h) {
        const db = h.scheduler.coordDb
        const { work } = db.createWork({
          botId: 'bot-qa',
          kind: 'task',
          sessionId: 'sess-qa',
          workspaceDir: h.teamDir,
          workspaceMode: 'write',
        })
        db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'Writing code', wake: true })
        assert.ok(db.claimReady({ workId: work.workId }))
      },
      receipt: /^Queued work #W/,
      status: 'queued',
      prompts: 0,
    },
    {
      name: 'scheduler failed before picking up queued work',
      setup(h) {
        const db = h.scheduler.coordDb
        const reconcile = db.reconcileOrphanWaits
        db.reconcileOrphanWaits = () => {
          db.reconcileOrphanWaits = reconcile
          throw Object.assign(new Error('Temporary coordination lock'), { code: 'SQLITE_BUSY' })
        }
      },
      receipt: /^Queued work #W/,
      status: 'queued',
      prompts: 0,
    },
    {
      name: 'missing session before acceptance',
      fixture: { promptError: input => input.sessionId === 'sess-dev' },
      receipt: /^Work #W.* failed\. Could not send/,
      status: 'failed',
      prompts: 0,
    },
    {
      name: 'pre-acceptance error with unreadable evidence',
      replayAfterRestart: true,
      setup(h) {
        const agent = h.agents.get('sess-dev')
        agent.followup = () => { throw Object.assign(new Error('Prompt interrupted'), { code: 'EIO' }) }
        agent.session.snapshotEvents = () => { throw new Error('Session evidence unavailable') }
      },
      receipt: /^Work #W.* delivery needs verification/,
      status: 'needs_verification',
      prompts: 0,
    },
    {
      name: 'native execution started before the send returned an error',
      setup(h) {
        const agent = h.agents.get('sess-dev')
        agent.followup = input => {
          agent.status = 'running'
          for (const event of [
            { type: 'turn/start', data: { turn: 1 } },
            { type: 'user/message', data: { source: input.source } },
          ]) {
            agent.session.events.push(event)
            h.emitSessionEvent(agent.session, event)
          }
          throw new Error('Error after the driver consumed the input')
        }
      },
      receipt: /^Delegated work #W/,
      status: 'running',
      prompts: 0,
    },
    {
      name: 'failure to flush after native acceptance',
      replayAfterRestart: true,
      fixture: { async flush(session) {
        if (session.id === 'sess-dev') throw Object.assign(new Error('Could not flush'), { code: 'EIO' })
        return true
      } },
      receipt: unconfirmed,
      status: 'running',
      prompts: 1,
    },
    {
      name: 'no session durability listener participated',
      fixture: { async flush() { return false } },
      receipt: unconfirmed,
      status: 'running',
      prompts: 1,
    },
    {
      name: 'native flush service is absent',
      fixture: { flush: null },
      receipt: unconfirmed,
      status: 'running',
      prompts: 1,
    },
    {
      name: 'native session is unavailable for flush',
      setup(h) { h.sessions.delete('sess-dev') },
      receipt: unconfirmed,
      status: 'running',
      prompts: 1,
    },
    {
      name: 'flush rejected a non-error value',
      fixture: { async flush(session) {
        if (session.id === 'sess-dev') throw 'Could not flush'
        return true
      } },
      receipt: unconfirmed,
      status: 'running',
      prompts: 1,
    },
    {
      name: 'stopped during native submission',
      setup(h) {
        h.agents.get('sess-dev').followup = message => {
          h.scheduler.coordDb.stopWork(message.source.coordWorkId, { reason: 'Stopped by caller' })
        }
      },
      receipt: /^Work #W.* stopped\. Stopped by caller/,
      status: 'stopped',
      prompts: 0,
    },
    {
      name: 'already finished in the native submission',
      setup(h) {
        const agent = h.agents.get('sess-dev')
        agent.followup = message => {
          const session = agent.session
          h.emitSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
          h.emitSessionEvent(session, { type: 'user/message', data: { source: message.source } })
          h.emitSessionEvent(session, {
            type: 'assistant/message',
            data: { message: { content: [{ type: 'text', text: 'Fast result' }] } },
          })
          h.emitSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
        }
      },
      receipt: /^Work #W.* already completed/,
      status: 'done',
      prompts: 0,
    },
  ]

  for (const scenario of scenarios) {
    await t.test(scenario.name, async t => {
      const root = mkdtempSync(join(tmpdir(), 'omx-delegate-receipt-'))
      const h = createHandoffsFixture(root, scenario.fixture)
      let restarted
      t.after(() => {
        if (restarted) restarted.cleanup()
        else h.cleanup()
        rmSync(root, { recursive: true, force: true })
      })
      const db = h.scheduler.coordDb
      const delegate = h.tools.get('omnimux_bot_delegate').def
      const exec = { agent: h.agents.get('sess-main'), callId: 'delegate-receipt' }
      const args = { to: 'Dev', goal: 'Check the project', deliver_to: 'me', request_id: 'test-receipt', ...scenario.args }
      scenario.setup?.(h)

      const receipt = await delegate.execute(args, exec)
      assert.match(receipt, scenario.receipt)
      const devWork = () => db.listWorks({ botId: 'bot-dev' }).filter(w => w.kind === 'task')
      const [work] = devWork()
      assert.equal(work.status, scenario.status)
      assert.ok(receipt.includes(work.workId))
      const targetPrompts = () => h.prompts.filter(input => input.sessionId === 'sess-dev').length
      assert.equal(targetPrompts(), scenario.prompts)
      if (scenario.name === 'busy target') {
        h.agents.get('sess-dev').status = 'idle'
        await h.scheduler.kickScheduler({ workId: work.workId })
        assert.equal(db.getWork(work.workId).status, 'running')
      }

      assert.equal(await delegate.execute(args, exec), receipt)
      await assert.rejects(delegate.execute({ ...args, goal: 'Check different work' }, exec), { code: 'conflict' })
      assert.deepEqual(devWork().map(w => w.workId), [work.workId])
      assert.equal(targetPrompts(), scenario.name === 'busy target' ? 1 : scenario.prompts)
      if (scenario.replayAfterRestart) {
        h.cleanup()
        restarted = createHandoffsFixture(root)
        const replayTool = restarted.tools.get('omnimux_bot_delegate').def
        const replayExec = { agent: restarted.agents.get('sess-main'), callId: 'replay' }
        assert.equal(await replayTool.execute(args, replayExec), receipt)
        const reopened = restarted.scheduler.coordDb
        assert.equal(reopened.getWork(work.workId).status, scenario.status)
        await restarted.scheduler.adoptLiveWork()
        const held = reopened.getWork(work.workId)
        assert.equal(held.status, 'needs_verification')
        assert.equal(held.activeDeliveryKey, work.activeDeliveryKey)
        assert.equal(reopened.resumeWork(work.workId, { resumeChain: false }).resumed, false)
        await assert.rejects(restarted.handoffs.resumePausedWork(work.workId), { code: 'unknown-delivery' })
        assert.equal(restarted.prompts.length, 0)
      }
    })
  }
})

test('delegate holds an input inserted before a wake error and resumes only that native item', async t => {
  await verifyParkedInput(t, false)
})

test('delegate holds the original input when both native wake and subsequent observation fail', async t => {
  await verifyParkedInput(t, true)
})

async function verifyParkedInput(t, unreadable) {
  const root = mkdtempSync(join(tmpdir(), 'omx-delegate-wake-error-'))
  const h = createHandoffsFixture(root)
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const db = h.scheduler.coordDb
  const agent = h.agents.get('sess-dev')
  const delegate = h.tools.get('omnimux_bot_delegate').def
  const exec = { agent: h.agents.get('sess-main'), callId: 'delegate-wake-error' }
  const args = { to: 'Dev', goal: 'Check the project', deliver_to: 'me', request_id: 'test-wake-error' }
  const nextTurn = agent.inbox.nextTurn
  let original
  let attempted = 0

  agent.followup = input => {
    attempted++
    original = input
    nextTurn.push(input)
    agent.session.events.push({
      type: 'agent/inbox/spliced',
      data: { target: 'next-turn', start: 0, inserted: [input] },
    })
    if (unreadable) agent.session.snapshotEvents = () => { throw new Error('Cannot read native events') }
    throw new Error('Wake interrupted after queue insertion')
  }

  const receipt = await delegate.execute(args, exec)
  assert.match(receipt, /^Work #W.* delivery needs verification/)
  const [work] = db.listWorks({ botId: 'bot-dev', kind: 'task' })
  assert.equal(work.status, 'needs_verification')
  assert.equal(work.activeDeliveryKey, original.source.idempotencyKey)
  assert.deepEqual(nextTurn, [original])
  assert.equal(h.scheduler.isWorkActive(work.workId), false)
  assert.equal(db.resumeWork(work.workId, { resumeChain: false }).resumed, false)
  assert.equal(db.resumeWork(work.workId, { resumeChain: true }).resumed, false)

  const queued = await delegate.execute({
    ...args, goal: 'Wait for the original input', request_id: 'test-wake-sibling', when: 'queue',
  }, exec)
  assert.match(queued, /^Queued work #W/)
  assert.equal(await delegate.execute(args, exec), receipt)
  assert.deepEqual(nextTurn, [original])
  assert.equal(attempted, 1)

  delete agent.session.snapshotEvents
  const wakes = []
  agent.inbox.remove = id => nextTurn[0]?.id === id && !!nextTurn.shift()
  if (!unreadable) {
    await assert.rejects(h.handoffs.resumePausedWork(work.workId), { code: 'unknown-delivery' })
    assert.equal(db.getWork(work.workId).pauseReason, 'native_claim_returned')
    await h.scheduler.kickScheduler()
    assert.deepEqual(nextTurn, [original])
    assert.equal(attempted, 2)
  }
  agent.followup = input => {
    wakes.push(input)
    agent.status = 'running'
  }
  const other = { id: 'unrelated-native-input' }
  nextTurn.push(other)
  await assert.rejects(h.handoffs.resumePausedWork(work.workId), { code: 'unknown-delivery' })
  assert.deepEqual(nextTurn, [original, other])
  nextTurn.pop()
  const resumed = await Promise.allSettled([
    h.handoffs.resumePausedWork(work.workId), h.handoffs.resumePausedWork(work.workId),
  ])
  assert.equal(resumed.filter(result => result.value?.resumed).length, 1)
  assert.equal(wakes.length, 1)
  assert.equal(wakes[0], original)
  assert.equal(db.getWork(work.workId).activeDeliveryKey, work.activeDeliveryKey)
  assert.equal(h.prompts.length, 0)

  h.emitSessionEvent(agent.session, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(agent.session, { type: 'user/message', data: { source: original.source } })
  h.emitSessionEvent(agent.session, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: 'Checked once' }] } },
  })
  h.emitSessionEvent(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(db.getWork(work.workId).status, 'done')
  assert.equal(db.getWork(work.workId).resultSummary, 'Checked once')
  assert.equal(db.listInbox(work.workId, { unreadOnly: true }).length, 0)
}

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
  const d1 = await delegate.execute({ to: 'Dev', goal: 'Build module', deliver_to: 'me', request_id: 'req-w1' }, parentExec)
  const d2 = await delegate.execute({ to: 'QA', goal: 'Write tests', deliver_to: 'me', request_id: 'req-w2' }, parentExec)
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

async function completeNestedReport(h, id, text) {
  const db = h.scheduler.coordDb
  const parentId = `${id}-parent`
  const childId = `${id}-child`
  const callId = `${id}-call`
  h.agents.get('sess-main').status = 'running'
  db.createWork({ workId: parentId, kind: 'task', botId: 'bot-main', sessionId: 'sess-main', status: 'waiting' })
  db.createWork({ workId: childId, kind: 'task', originKind: 'bot', botId: 'bot-dev', sessionId: 'sess-dev', title: 'Nested review' })
  db.createCall({
    callId,
    parentWorkId: parentId,
    childWorkId: childId,
    callerBotId: 'bot-main',
    calleeBotId: 'bot-dev',
    initialMessage: { bodyPreview: 'Review the changes' },
  })
  await h.scheduler.kickScheduler({ workId: childId })
  const delivery = h.prompts.at(-1)
  assert.equal(delivery?.sessionId, 'sess-dev')
  assert.equal(delivery.requestId, db.getWork(childId).activeDeliveryKey)
  const session = h.sessions.get('sess-dev')
  const turn = h.prompts.length
  h.emitSessionEvent(session, { type: 'turn/start', data: { turn } })
  h.emitSessionEvent(session, { type: 'user/message', data: { source: { kind: 'user', rpcId: delivery.requestId } } })
  h.emitSessionEvent(session, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text }] } },
  })
  h.emitSessionEvent(session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  const child = db.getWork(childId)
  assert.equal(child.status, 'done')
  assert.equal(child.apiMeta.resultLength, text.length)
  const receipt = db.getInboxByDedupKey(parentId, `call:${callId}:result`)
  assert.ok(receipt.payload.renderedText.endsWith(`\n${text}`))
  return { parentId, child, receipt }
}

const nestedReportPrefix = '报告 📋\nReview notes. '.repeat(150)
const nestedAggregate = text => `Parent summary\n\n[Handed back to Main for this work]\n\nDev:\n${text}`
const truncatedNestedReport = text => nestedAggregate(`${text.slice(0, 2000)}\n[cut; ${text.length} characters in all, the rest was not kept]`)

test('nested report uses the full persisted result when the report directory cannot be created', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-unwritable-result-'))
  const warnings = []
  const h = createHandoffsFixture(root, { warn: (message, error) => warnings.push([message, error.code]) })
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const db = h.scheduler.coordDb
  const reportDir = join(h.dshHome, 'omnimux', 'bots', 'handoff-results')
  writeFileSync(reportDir, 'file blocks result directory creation')
  const text = `${nestedReportPrefix.slice(0, 1999)}📋${nestedReportPrefix.slice(2001)}Final result: approved.`
  const { parentId, child, receipt } = await completeNestedReport(h, 'unwritable', text)
  assert.equal(child.resultRef, null)
  assert.equal(receipt.bodyPreview, receipt.bodyPreview.toWellFormed())
  assert.ok(!receipt.bodyPreview.endsWith('\ufffd'))
  assert.deepEqual(warnings, [['omnimux-bots: result file write failed', 'EEXIST']])
  db.ackInboxSeq(parentId, receipt.seq)
  assert.notEqual(db.getInboxByDedupKey(parentId, receipt.dedupKey).readAt, null)
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), nestedAggregate(text))
})

test('nested report survives restart without its file and never replaces a removed receipt with a same-name result', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-result-restart-'))
  let h = createHandoffsFixture(root)
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const first = nestedReportPrefix + 'First tail'
  const other = nestedReportPrefix + 'Other tail'
  assert.equal(first.length, other.length)
  const { parentId, child, receipt } = await completeNestedReport(h, 'first', first)
  const sibling = await completeNestedReport(h, 'other', other)
  assert.equal(child.title, sibling.child.title)
  assert.equal(child.resultSummary, sibling.child.resultSummary)
  const reportDir = join(h.dshHome, 'omnimux', 'bots', 'handoff-results')
  const firstPath = join(reportDir, child.resultRef)
  assert.equal(h.handoffs.readResultFile(child.resultRef), first)
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), nestedAggregate(first))
  rmSync(firstPath)
  const dbPath = h.scheduler.coordDb.path
  h.cleanup()
  h = createHandoffsFixture(root)
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), nestedAggregate(first))
  assert.equal(h.handoffs.answerText(sibling.parentId, 'Parent summary', 'Main'), nestedAggregate(other))

  const sqlite = new DatabaseSync(dbPath)
  try {
    assert.equal(sqlite.prepare('DELETE FROM inbox WHERE work_id = ? AND dedup_key = ?').run(parentId, receipt.dedupKey).changes, 1)
  } finally {
    sqlite.close()
  }
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), truncatedNestedReport(first))
})

test('nested report rejects a mismatched persisted result and a wrong-length report file', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-result-mismatch-'))
  const h = createHandoffsFixture(root)
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const text = nestedReportPrefix + 'Final result: approved.'
  const { parentId, child, receipt } = await completeNestedReport(h, 'mismatch', text)
  const resultPath = join(h.dshHome, 'omnimux', 'bots', 'handoff-results', child.resultRef)
  writeFileSync(resultPath, 'x'.repeat(text.length))
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), nestedAggregate(text))
  writeFileSync(resultPath, 'incomplete result file')
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), nestedAggregate(text))
  h.scheduler.coordDb.updateApiMeta(child.workId, { resultLength: 1999 })
  assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'),
    nestedAggregate(`${text.slice(0, 2000)}\n[cut; the full result length could not be verified]`))
  h.scheduler.coordDb.updateApiMeta(child.workId, { resultLength: text.length })
  const sqlite = new DatabaseSync(h.scheduler.coordDb.path)
  try {
    const update = sqlite.prepare('UPDATE inbox SET kind = ?, call_id = ?, target_revision = ?, created_at = ?, payload_json = ? WHERE work_id = ? AND seq = ?')
    for (const mismatch of [
      { kind: 'note' },
      { callId: 'other-call' },
      { targetRevision: receipt.targetRevision + 1 },
      { createdAt: receipt.createdAt - 1 },
      { payload: { ...receipt.payload, outcome: 'failed' } },
      { payload: { ...receipt.payload, role: 'answer' } },
      { payload: { ...receipt.payload, replyTo: 'other-child' } },
      { payload: { ...receipt.payload, renderedText: receipt.payload.renderedText.slice(0, -1) } },
    ]) {
      const row = { ...receipt, ...mismatch }
      update.run(row.kind, row.callId, row.targetRevision, row.createdAt, JSON.stringify(row.payload), parentId, receipt.seq)
      assert.equal(h.handoffs.answerText(parentId, 'Parent summary', 'Main'), truncatedNestedReport(text), JSON.stringify(Object.keys(mismatch)))
    }
  } finally {
    sqlite.close()
  }
})

test('D1 silent note prepended before waking reply still enforces follow_up_to echo guard and returnAddress preserves task/room context', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-shadow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())

  const db = h.scheduler.coordDb
  const delegate = h.tools.get('omnimux_bot_delegate').def
  const mainSess = h.sessions.get('sess-main')
  const mainAgent = h.agents.get('sess-main')

  // Create a completed work W1 so Main receives a reply turn
  const { work: w1 } = db.createWork({
    workId: 'w-done-1',
    workRef: 'W1',
    botId: 'bot-dev',
    kind: 'task',
    logicalAddress: 'task:w-done-1',
    status: 'done',
    sessionId: 'sess-dev',
  })
  const fgMain = db.ensureForegroundWork({ botId: 'bot-main', sessionId: 'sess-main', workspaceDir: h.teamDir }).work
  h.scheduler.dispatchNote(fgMain.workId, 'Silent FYI note', { senderBotId: 'bot-qa' })
  db.receiveMessage({
    workId: fgMain.workId,
    kind: 'result',
    senderBotId: 'bot-dev',
    bodyPreview: 'W1 finished',
    payload: {
      role: 'reply',
      replyTo: w1.workId,
      workRef: 'W1',
      renderedText: '[Work #W1 completed]\nDone',
      source: { replyTo: w1.workId, workRef: 'W1', resultRef: 'W1' },
    },
    wake: true,
  })

  await h.scheduler.kickScheduler({ botId: 'bot-main' })
  const delivered = h.prompts.at(-1)
  assert.ok(delivered)
  const preStepHandlers = [...(h.scheduler ? [] : [])]
  void preStepHandlers

  // Emit turn/start, then note user/message FIRST, then waking reply user/message SECOND (real DSH order)
  h.emitSessionEvent(mainSess, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(mainSess, {
    type: 'user/message',
    data: { source: { kind: BOTS_SOURCE_KIND, form: 'relay', role: 'note', silent: true, coordWorkId: fgMain.workId, coordNoteSeq: 1 } },
  })
  h.emitSessionEvent(mainSess, {
    type: 'user/message',
    data: { source: { kind: 'user', rpcId: delivered.requestId } },
  })

  // Without follow_up_to, echo guard MUST reject with conflict
  await assert.rejects(
    delegate.execute({ to: 'Dev', goal: 'Echo work', deliver_to: 'me', request_id: 'req-shadow-echo' }, { agent: mainAgent, callId: 'c-echo' }),
    { code: 'conflict' },
  )

  // With follow_up_to: W1, succeeds
  const ok = await delegate.execute(
    { to: 'Dev', goal: 'Follow up', deliver_to: 'me', follow_up_to: 'W1', request_id: 'req-shadow-ok' },
    { agent: mainAgent, callId: 'c-ok' },
  )
  assert.match(ok, /Delegated work #W/)

  // Manual task session without coordDb work row preserves task:<id> returnAddress
  const manualTask = { id: 'manual-t-1', title: 'Manual', sessionId: 'sess-manual-t1', status: 'running', segments: [] }
  h.state.bots['bot-main'].tasks.push(manualTask)
  const manualSess = { id: 'sess-manual-t1', header: { id: 'sess-manual-t1', cwd: h.teamDir }, events: [] }
  h.sessions.set('sess-manual-t1', manualSess)
  const manualAgent = { id: 'sess-manual-t1', session: manualSess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} }
  h.agents.set('sess-manual-t1', manualAgent)
  h.owners.set('sess-manual-t1', { bot: h.state.bots['bot-main'], task: manualTask })

  await delegate.execute(
    { to: 'QA', goal: 'Check manual task artifact', deliver_to: 'me', request_id: 'req-manual-ret' },
    { agent: manualAgent, callId: 'c-manual-ret' },
  )
  const qaWork = db.listWorks({ botId: 'bot-qa' }).find(w => w.title === 'Check manual task artifact')
  const qaCall = db.listCalls({ childWorkId: qaWork.workId, limit: 1 })[0]
  assert.equal(qaCall.returnAddress, 'task:manual-t-1')
})


test('answer_work records the answer once and reports when scheduling cannot resume', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-ho-answer-failed-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root, { promptError: input => input.sessionId === 'sess-dev' })
  t.after(() => h.cleanup())
  const db = h.scheduler.coordDb
  const parent = db.ensureForegroundWork({ botId: 'bot-main', sessionId: 'sess-main' }).work
  const worker = db.createWork({ botId: 'bot-dev', sessionId: 'sess-dev', kind: 'task', status: 'waiting' }).work
  db.createCall({ parentWorkId: parent.workId, childWorkId: worker.workId, callerBotId: 'bot-main', calleeBotId: 'bot-dev' })
  db.askBack({ askerWorkId: worker.workId, targetWorkId: parent.workId, bodyPreview: 'What version?' })

  const answer = h.tools.get('omnimux_bot_answer_work').def
  const receipt = await answer.execute({ work_id: worker.workId, answer: 'Version 2' }, { agent: h.agents.get('sess-main') })
  assert.match(receipt, /answer (?:was )?saved/i)
  assert.match(receipt, /failed/i)
  assert.doesNotMatch(receipt, /will resume/i)
  assert.equal(db.getWork(worker.workId).status, 'failed')
  assert.equal(db.listInbox(worker.workId).filter(row => row.kind === 'answer').length, 1)
})

test('delegate recovers a held reply once and leaves the original request receipt intact', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-held-reply-'))
  const h = createHandoffsFixture(root)
  t.after(() => {
    h.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  const db = h.scheduler.coordDb
  const delegate = h.tools.get('omnimux_bot_delegate').def
  const args = { to: 'Dev', goal: 'Review this change', deliver_to: 'me', request_id: 'review-once' }
  const exec = { agent: h.agents.get('sess-main'), callId: 'delegate-review' }
  const receipt = await delegate.execute(args, exec)
  const [work] = db.listWorks({ botId: 'bot-dev', kind: 'task' })
  h.handoffs.holdWork(work.workId, 'Review complete')
  const session = h.sessions.get(work.sessionId)
  const key = work.activeDeliveryKey
  session.events.push(
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: { source: { idempotencyKey: key, coordWorkId: work.workId } } },
    { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  )
  const settle = db.reconcileDeliveryStatus
  db.reconcileDeliveryStatus = options => db.transaction(() => {
    settle(options)
    throw new Error('Rollback before commit')
  })
  await h.scheduler.kickScheduler()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.handoffs.hasHeldWork(work.workId), true)
  assert.equal(db.getWork(work.workId).status, 'running')
  db.reconcileDeliveryStatus = settle
  await h.scheduler.kickScheduler({ botId: work.botId })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(db.getWork(work.workId).resultSummary, 'Review complete')
  assert.equal(h.handoffs.hasHeldWork(work.workId), false)
  assert.equal(await delegate.execute(args, exec), receipt)
  assert.deepEqual(h.prompts.map(p => p.sessionId), ['sess-dev', 'sess-main'])
  assert.match(h.prompts[1].content[0].text, /Review complete/)
})

test('ask_back keeps the original delivery until tool effects are known, even with an early answer', async t => {
  for (const path of ['live', 'early', 'early-missed', 'fallback', 'missed', 'restart', 'clean', 'clean-missed']) {
    await t.test(path, async t => {
      const root = mkdtempSync(join(tmpdir(), 'omx-delegated-question-'))
      t.after(() => rmSync(root, { recursive: true, force: true }))
      let h = createHandoffsFixture(root)
      t.after(() => h.cleanup())
      const caller = { agent: h.agents.get('sess-main'), callId: 'delegate' }
      await h.tools.get('omnimux_bot_delegate').def.execute({ to: 'Dev', goal: 'Check once', deliver_to: 'me' }, caller)
      caller.agent.status = 'running'
      const { workId, workRef, parentWorkId, activeDeliveryKey } = h.scheduler.coordDb.listWorks({ botId: 'bot-dev' })[0]
      const agent = h.agents.get('sess-dev')
      agent.status = 'running'
      const record = (type, data, notify = true) => {
        const event = { seq: agent.session.events.length, type, data }
        agent.session.events.push(event)
        if (notify) h.emitSessionEvent(agent.session, event)
      }
      const clean = path.startsWith('clean')
      record('turn/start', { turn: 1 })
      record('user/message', { source: { kind: BOTS_SOURCE_KIND, coordWorkId: workId, idempotencyKey: activeDeliveryKey } })
      record('tool/call', { name: 'save', callId: 'save' })
      record('tool/result', { message: { source: { callId: 'save' } }, ...(!clean ? { error: { code: 'TOOL_OUTCOME_UNKNOWN' } } : {}) })
      record('tool/call', { name: 'omnimux_bot_ask_back', callId: 'ask' })
      const yieldMethod = path === 'fallback' ? { concludeTurn() {} } : { yieldTurn() {} }
      await h.tools.get('omnimux_bot_ask_back').def.execute({ question: 'Which version?' }, { agent, callId: 'ask', ...yieldMethod })
      record('tool/result', { message: { source: { callId: 'ask' } } })
      const answer = () => h.tools.get('omnimux_bot_answer_work').def.execute({ work_id: workRef, answer: 'Use v2' }, caller)
      if (path.startsWith('early')) await answer()
      const kind = path === 'fallback' ? 'completed' : 'yielded'
      record('turn/end', { turn: 1, reason: { kind } }, ['live', 'clean', 'early', 'fallback'].includes(path))
      agent.status = 'idle'
      if (path === 'restart') {
        h.cleanup()
        h = createHandoffsFixture(root)
        h.agents.get('sess-dev').session.events = agent.session.events
        h.agents.get('sess-main').status = 'running'
        await h.scheduler.adoptLiveWork()
      }
      await h.scheduler.kickScheduler()
      await new Promise(resolve => setImmediate(resolve))
      const db = h.scheduler.coordDb
      const work = db.getWork(workId)
      const sent = () => h.prompts.filter(p => p.sessionId === agent.id)
      if (clean) {
        assert.equal(work.status, 'waiting')
        await answer()
        assert.equal(sent().length, 2)
        assert.match(sent()[1].content[0].text, /Use v2/)
        return
      }
      assert.equal(work.status, 'needs_verification')
      assert.equal(work.pauseReason, 'interrupted_tools')
      assert.equal(db.listInbox(parentWorkId).filter(item => item.payload?.renderedText?.includes('needs verification')).length, 1)
      assert.equal(db.listCalls({ childWorkId: workId })[0].status, 'open')
      if (path.startsWith('early')) assert.equal(db.listInbox(workId, { unreadOnly: true }).find(item => item.kind === 'answer').bodyPreview, 'Use v2')
      assert.equal(sent().length, path === 'restart' ? 0 : 1)
    })
  }
})

test('answerWork and detectSupersededRevisionWarning flag revisions from other actors and skip self/unrelated work', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-superseded-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())

  const caller = { agent: h.agents.get('sess-main'), callId: 'delegate-sup' }
  await h.tools.get('omnimux_bot_delegate').def.execute({ to: 'Dev', goal: 'Initial task', deliver_to: 'me' }, caller)
  const work = h.scheduler.coordDb.listWorks({ botId: 'bot-dev' })[0]

  // Ask back at revision 1
  const workerAgent = h.agents.get('sess-dev')
  await h.tools.get('omnimux_bot_ask_back').def.execute({ question: 'Proceed?' }, { agent: workerAgent, callId: 'ask-sup', yieldTurn() {} })

  // A self-sent revision from caller does NOT warn caller
  h.scheduler.coordDb.receiveMessage({
    workId: work.workId,
    kind: 'revise',
    senderBotId: 'bot-main',
    bodyPreview: 'Self revision',
    wake: false,
  })
  const dbWorkAfterSelf = h.scheduler.coordDb.getWork(work.workId)
  const selfWarn = detectSupersededRevisionWarning({
    work: dbWorkAfterSelf,
    answeredRevision: 1,
    inboxMessages: h.scheduler.coordDb.listInbox(work.workId, { limit: 50 }),
    senderBotId: 'bot-main',
  })
  assert.equal(selfWarn, undefined)

  // A revision from a different actor (e.g. user / another Bot) DOES trigger the superseded warning
  h.scheduler.coordDb.receiveMessage({
    workId: work.workId,
    kind: 'revise',
    senderBotId: 'user-override',
    bodyPreview: 'External scope update',
    wake: false,
  })
  const reply = await h.tools.get('omnimux_bot_answer_work').def.execute({
    work_id: work.workRef,
    answer: 'Continue on v1',
  }, caller)
  assert.match(reply, /Warning: revision #3 arrived on work #/)
  const answerMsg = h.scheduler.coordDb.listInbox(work.workId, { limit: 50 }).find(m => m.kind === 'answer')
  assert.match(answerMsg.payload.renderedText, /Warning: revision #3 arrived on work #/)
})

test('deferred revision arriving after answerWork still triggers superseded warning in scheduler formatInboxBatch via real coordination-db', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-deferred-sup-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createHandoffsFixture(root)
  t.after(() => h.cleanup())

  const caller = { agent: h.agents.get('sess-main'), callId: 'delegate-def' }
  await h.tools.get('omnimux_bot_delegate').def.execute({ to: 'Dev', goal: 'Initial task', deliver_to: 'me' }, caller)
  const db = h.scheduler.coordDb
  const work = db.listWorks({ botId: 'bot-dev' })[0]
  const workerAgent = h.agents.get('sess-dev')
  const record = (type, data) => {
    const event = { seq: workerAgent.session.events.length, type, data }
    workerAgent.session.events.push(event)
    h.emitSessionEvent(workerAgent.session, event)
  }
  record('turn/start', { turn: 1 })
  record('user/message', { source: { kind: BOTS_SOURCE_KIND, coordWorkId: work.workId, idempotencyKey: work.activeDeliveryKey } })
  record('tool/call', { name: 'omnimux_bot_ask_back', callId: 'ask-def' })
  await h.tools.get('omnimux_bot_ask_back').def.execute({ question: 'Confirm scope?' }, {
    agent: workerAgent,
    callId: 'ask-def',
    yieldTurn() {},
  })
  record('tool/result', { message: { source: { callId: 'ask-def' } } })
  record('turn/end', { turn: 1, reason: { kind: 'yielded' } })
  workerAgent.status = 'idle'
  await h.scheduler.kickScheduler({ workId: work.workId })
  await new Promise(resolve => setImmediate(resolve))

  // Pause while ask is open so answerWork saves answer into inbox without immediate wake
  db.pauseWork(work.workId, { status: 'paused', reason: 'test-hold' })
  const res = h.handoffs.answerWork(work.workRef, 'Proceed on v1', { senderBotId: 'bot-main', senderAddress: 'fg:bot-main' })
  assert.equal(res.status, 'answered')
  assert.equal(res.supersededWarning, undefined)
  const savedAnswer = db.listInbox(work.workId, { limit: 50 }).find(m => m.kind === 'answer')
  assert.equal(savedAnswer.payload.askedRevision, 1)

  // Now another actor revises AFTER answerWork while the answer is still unread
  db.receiveMessage({
    workId: work.workId,
    kind: 'revise',
    senderBotId: 'user-override',
    bodyPreview: 'Newer v2 scope',
    wake: false,
  })
  db.resumeWork(work.workId, { wakeQueuedInput: true })
  await h.scheduler.kickScheduler({ workId: work.workId })
  await new Promise(resolve => setImmediate(resolve))
  const devPrompts = h.prompts.filter(p => p.sessionId === 'sess-dev')
  const latestPrompt = devPrompts.at(-1)?.content?.[0]?.text ?? ''
  assert.match(latestPrompt, /Warning: revision #2 arrived on work #/)
})
