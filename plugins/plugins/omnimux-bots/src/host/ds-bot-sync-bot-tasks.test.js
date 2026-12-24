import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApprovalsService } from './approvals.js'
import { createBotTasksService } from './bot-tasks.js'
import * as botTasksHelpers from './bot-tasks-helpers.js'
import { createBotTaskEvents } from './bot-tasks-events.js'
import { createHandoffsService } from './handoffs.js'
import { createScheduler } from './scheduler.js'
import { indexSessions } from './state.js'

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

test('deliverToTask skips cold sessionQuery observation on fresh sends via async send-admissions.jsonl and reissues burned requestId', async t => {
  const { readFile } = await import('node:fs/promises')
  const root = mkdtempSync(join(tmpdir(), 'omx-send-adm-live-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  let observeCount = 0
  let currentSession
  const handlers = new Map()
  const prompts = []
  const agents = new Map()
  const sessions = new Map()

  const state = {
    bots: {
      'bot-1': {
        id: 'bot-1',
        name: 'Alpha',
        sessionId: 'sess-fg',
        workDir: teamDir,
        tasks: [],
      },
    },
    operations: {},
  }
  const { createBotTasksService } = await import('./bot-tasks.js')
  let failNextPrompt = false
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: id => sessions.get(id), flush: async () => true }
      if (name === 'sessionQuery') return {
        async observeSession(id) {
          observeCount += 1
          const events = currentSession?.id === id ? currentSession.events : []
          return {
            header: { id, cwd: teamDir },
            source: 'prepared',
            inheritedEventCount: 0,
            persistedEventCount: events.length,
            events,
            [Symbol.dispose]() {},
          }
        },
      }
      if (name === 'sessionController') return {
        async create({ sessionId, cwd }) {
          const sid = sessionId ?? 'sess-task-new'
          const sess = { id: sid, header: { id: sid, cwd: cwd ?? teamDir }, events: [] }
          sessions.set(sid, sess)
          currentSession = sess
          return { sessionId: sid }
        },
        async resolveAgent(id) {
          if (!agents.has(id)) {
            const sess = sessions.get(id) ?? { id, header: { id, cwd: teamDir }, events: [] }
            sessions.set(id, sess)
            agents.set(id, { id, session: sess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
          }
          return { agent: agents.get(id) }
        },
        async prompt(input) {
          prompts.push(input)
          if (failNextPrompt) {
            failNextPrompt = false
            throw new Error('dropped before ack')
          }
          if (currentSession?.id === input.sessionId) {
            currentSession.events.push({
              type: 'user/message',
              data: { source: { kind: 'user', rpcId: input.requestId }, content: input.content },
            })
          }
          return { accepted: true }
        },
      }
      return undefined
    },
  }

  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => {
      for (const bot of Object.values(state.bots)) {
        for (const task of bot.tasks ?? []) {
          if (task.sessionId === sid) return { bot, task }
        }
      }
      return undefined
    },
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })
  t.after(() => svc.close())

  await ctx.get('sessionController').create({ sessionId: 'sess-t1', cwd: teamDir })
  state.bots['bot-1'].tasks.push({
    id: 't1',
    title: 'Task 1',
    sessionId: 'sess-t1',
    status: 'running',
    origin: 'task',
    segments: [],
  })

  // Unload live session: a fresh send records in send-admissions.jsonl; simulate dropped ack on attempt 1,
  // then a cold retry detects the burned prompt via cold observation and reissues a fresh requestId.
  sessions.delete('sess-t1')
  agents.delete('sess-t1')
  failNextPrompt = true
  await assert.rejects(
    () => svc.deliverToTask('t1', { text: 'fresh follow-up', requestId: 'req-fresh-1' }),
    err => err?.code === 'unknown-delivery',
  )
  assert.equal(prompts.length, 1)
  const firstRequestId = prompts[0].requestId
  assert.ok(firstRequestId.startsWith('task-follow-up:'))

  await svc.flushSettled()
  const admRaw = await readFile(join(dshHome, 'omnimux', 'bots', 'send-admissions.jsonl'), 'utf8')
  assert.match(admRaw, new RegExp(firstRequestId))

  const beforeRetryObserve = observeCount
  // Now simulate pre-step burned event for firstRequestId in cold session and verify retry reissues a fresh rpcId
  currentSession = {
    id: 'sess-t1',
    events: [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'm-1', source: { kind: 'user', rpcId: firstRequestId }, content: [{ type: 'text', text: 'fresh follow-up' }] }] } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Network burned' } } } },
    ],
  }
  sessions.delete('sess-t1')
  agents.delete('sess-t1')
  await svc.deliverToTask('t1', { text: 'fresh follow-up', requestId: 'req-fresh-1' })
  assert.ok(observeCount > beforeRetryObserve)
  assert.equal(prompts.length, 2)
  assert.notEqual(prompts[1].requestId, firstRequestId)
})

test('createBotTasksService exposes and runs lost pre-step user prompt recovery end-to-end across non-paused/paused turns and close()', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-lost-e2e-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const handlers = new Map()
  const followups = []
  let blocked = false
  const fgSession = { id: 'sess-fg', header: { id: 'sess-fg', cwd: teamDir }, events: [] }
  const fgAgent = {
    id: 'sess-fg',
    session: fgSession,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    cancel() {},
    async followup(msg) { followups.push(msg) },
  }
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Alpha', sessionId: 'sess-fg', workDir: teamDir, tasks: [] },
    },
    operations: {},
  }
  const emit = (ev, ...args) => {
    for (const fn of handlers.get(ev) ?? []) fn(...args)
  }

  const { createBotTasksService } = await import('./bot-tasks.js')
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => (id === 'sess-fg' ? fgAgent : undefined), list: () => [fgAgent] }
      if (name === 'sessions') return { get: id => (id === 'sess-fg' ? fgSession : undefined), flush: async () => true }
      return undefined
    },
  }
  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => (sid === 'sess-fg' ? { foreground: true, blocked, bot: state.bots['bot-1'] } : undefined),
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })

  // 1. Non-paused transient turn error captures lost user prompt and auto-recovers via microtask
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-1', source: { kind: 'user', rpcId: 'rpc-auto-1' }, content: [{ type: 'text', text: 'auto recover me' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'transient' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(followups.length, 1)
  assert.equal(followups[0].content[0].text, 'auto recover me')
  assert.notEqual(followups[0].source.rpcId, 'rpc-auto-1')
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // 2. Paused AUTH error holds lost prompt until explicit recoverLostPrompts() after unblocking
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-2', source: { kind: 'user', rpcId: 'rpc-auth-2' }, content: [{ type: 'text', text: 'paused prompt' }] },
  })
  blocked = true
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', message: '401' } } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  assert.equal(followups.length, 1)

  blocked = false
  assert.equal(await svc.recoverLostPrompts('sess-fg', { botId: 'bot-1' }), true)
  assert.equal(followups.length, 2)
  assert.equal(followups[1].content[0].text, 'paused prompt')
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // 3. clearLostUserPrompt & close() clear lost prompt state cleanly
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-3', source: { kind: 'user', rpcId: 'rpc-clear-3' }, content: [{ type: 'text', text: 'to clear' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 3, reason: { kind: 'blocked', error: { code: 'AUTH' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.clearLostUserPrompt('sess-fg', { unlessRpcId: 'rpc-clear-3' })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.clearLostUserPrompt('sess-fg', { unlessRpcId: 'rpc-other' })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-4', source: { kind: 'user', rpcId: 'rpc-close-4' }, content: [{ type: 'text', text: 'clear on close' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 4, reason: { kind: 'blocked', error: { code: 'AUTH' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.close()
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)
})

test('lost pre-step auto-recovery fires at most once on consecutive non-paused failures without looping', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-lost-bounded-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const handlers = new Map()
  const followups = []
  const fgSession = { id: 'sess-fg', header: { id: 'sess-fg', cwd: teamDir }, events: [] }
  const fgAgent = {
    id: 'sess-fg',
    session: fgSession,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    cancel() {},
    async followup(msg) { followups.push(msg) },
  }
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Alpha', sessionId: 'sess-fg', workDir: teamDir, tasks: [] },
    },
    operations: {},
  }
  const emit = (ev, ...args) => {
    for (const fn of handlers.get(ev) ?? []) fn(...args)
  }

  const { createBotTasksService } = await import('./bot-tasks.js')
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => (id === 'sess-fg' ? fgAgent : undefined), list: () => [fgAgent] }
      if (name === 'sessions') return { get: id => (id === 'sess-fg' ? fgSession : undefined), flush: async () => true }
      return undefined
    },
  }
  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => (sid === 'sess-fg' ? { foreground: true, blocked: false, bot: state.bots['bot-1'] } : undefined),
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })
  t.after(() => svc.close())

  // Failure 1 (non-paused SERVER error): auto-replays once
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-persist', source: { kind: 'user', rpcId: 'rpc-persist-1' }, content: [{ type: 'text', text: 'persistent failure prompt' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: '502' } } } })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(followups.length, 1)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // Failure 2 on the auto-replayed prompt (another non-paused SERVER error): must NOT auto-replay a 2nd time
  emit('agent/inbox/claimed', { agent: fgAgent, message: followups[0] })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'SERVER', message: '502' } } } })
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(followups.length, 1)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)

  // Manual explicit recovery still works afterwards
  assert.equal(await svc.recoverLostPrompts('sess-fg', { botId: 'bot-1' }), true)
  assert.equal(followups.length, 2)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)
})
