import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as indexMod from './index.js'
import {
  createRuntimeActions,
  currentSession,
  findTask,
  hasV2CreateFields,
  mint,
  receipt,
  requireIdle,
} from './index-actions.js'
import { decodePathParam, createRuntimeHttpHandler } from './index-http.js'
import { createFormatWarn, validateMemoryPrefsPatch } from './index-m4-bridge.js'
import {
  TERMINAL_WORK_STATUSES,
  cleanPreviewText,
  createRuntimeSnapshot,
  eventTimeMs,
} from './index-snapshot.js'

const EXPECTED_RUNTIME_KEYS = [
  'approvals',
  'botTasks',
  'chatIndex',
  'close',
  'contextRuntime',
  'groupGoals',
  'groupTasks',
  'groups',
  'handleHttpRequest',
  'handoffs',
  'ledger',
  'localAgents',
  'memory',
  'parts',
  'privacy',
  'roomReports',
  'roomSessionForMemberSession',
  'run',
  'scheduler',
  'snapshot',
  'subscribe',
]

function createMinimalRuntimeCtx(homeDir) {
  let stored
  const logger = { warn() {}, info() {}, error() {}, debug() {} }
  const noopUnsub = () => () => {}
  const agentsMap = new Map()
  agentsMap.list = () => []
  return {
    logger,
    get(key) {
      if (key === 'dshHome') return homeDir
      return undefined
    },
    on: () => noopUnsub(),
    effect: () => {},
    storageDomain: {
      async open() {
        return {
          global: {
            get: () => stored,
            set: async (next) => { stored = next },
          },
          close: async () => {},
        }
      },
    },
    workspaceRegistry: { get: () => undefined, list: () => [] },
    sessions: new Map(),
    agents: agentsMap,
    sessionController: {},
    sessionQuery: {},
    systemPrompt: { register: () => noopUnsub() },
    tools: {
      register: () => noopUnsub(),
      include: () => noopUnsub(),
    },
    clientModules: { graph: () => ({ release: { version: '0.3.0-alpha.1', commit: '741a7ae' } }) },
  }
}

test('index.js preserves exact single export, 21-key runtime surface, and clean close()', async () => {
  assert.deepEqual(Object.keys(indexMod), ['createBotRuntime'])
  assert.equal(typeof indexMod.createBotRuntime, 'function')

  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-index-mod-'))
  try {
    const rt = await indexMod.createBotRuntime(createMinimalRuntimeCtx(tempHome), {
      memoryReview: false,
      memoryTidy: false,
      memoryPruneSnapshots: false,
    })
    assert.deepEqual(Object.keys(rt).sort(), EXPECTED_RUNTIME_KEYS)
    const snap = rt.snapshot()
    assert.equal(typeof snap.revision, 'number')
    assert.deepEqual(snap.bots, [])
    await rt.close()
  } finally {
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('index-snapshot aggregates event timestamps, clean previews, quarantined guard, and activity counts', () => {
  assert.deepEqual([...TERMINAL_WORK_STATUSES].sort(), ['done', 'failed', 'stopped'])
  assert.equal(eventTimeMs({ ts: 1234 }), 1234)
  assert.equal(eventTimeMs({ time: '2026-01-02T00:00:00.000Z' }), Date.parse('2026-01-02T00:00:00.000Z'))
  assert.equal(eventTimeMs({}), 0)

  assert.equal(cleanPreviewText('[PASS]'), '')
  assert.equal(cleanPreviewText('[Stopped]'), '')
  assert.equal(cleanPreviewText('[SILENT]'), '')
  assert.equal(cleanPreviewText('<b>hello</b>   world'), 'hello world')

  let quarantined = false
  const sessions = new Map([
    ['s-main', {
      updatedAt: 500,
      events: [{ type: 'assistant/message', ts: 900, data: { content: '<tag>Latest</tag> update' } }],
    }],
  ])
  const agents = new Map([['s-main', { status: 'running' }]])
  const owned = new Map([['s-main', { blocked: false }], ['s-old', { blocked: true }]])
  const state = {
    revision: 7,
    mainBotIds: ['b1'],
    bots: {
      b1: { id: 'b1', sessionId: 's-main', updatedAt: 100, tasks: [{ id: 't1', sessionId: 's-t1' }] },
    },
    sections: [],
    rooms: {},
    privateArchives: [],
    prefs: { theme: 'dark' },
  }
  const services = {
    botTasks: {
      tasksView: () => [{ id: 't1', botId: 'b1', sessionId: 's-t1', status: 'running' }],
      isStopPending: sid => sid === 's-t1',
    },
    handoffs: {
      worksView: () => [{ workId: 'w1', to: 'b1', status: 'queued' }, { workId: 'w2', to: 'b1', status: 'done' }],
      pausedWorksView: () => [{ workId: 'w3', from: 'b1', to: 'b2' }],
      waitingView: () => ({ b1: 1 }),
    },
    approvals: { approvalsView: () => [{ id: 'a1', botId: 'b1' }] },
    groups: { roomRowsView: () => [] },
    scheduler: { isReadOnly: () => false },
    localAgents: { snapshotView: () => ({ builtIn: [], custom: [], profiles: [], retiredProfiles: [], dirs: [], refreshedAt: null }) },
  }

  const snapApi = createRuntimeSnapshot({ sessions, agents }, {
    getState: () => state,
    getOwned: () => owned,
    isQuarantined: () => quarantined,
    getRoomRelay: () => ({ view: () => ({}) }),
    services,
  })
  const snap = snapApi.snapshot()
  assert.equal(snap.revision, 7)
  assert.deepEqual(snap.blockedSessionIds, ['s-old'])
  assert.deepEqual(snap.botActivity.b1, {
    lastMessagePreview: 'Latest update',
    lastActivityAt: 900,
    runningTaskCount: 2,
    pendingApprovalCount: 2,
    waitingWorkCount: 1,
  })

  quarantined = true
  assert.throws(() => snapApi.snapshot(), { code: 'unavailable' })
})

test('index-actions validates tasks, receipts, idle state, and action guards', async () => {
  const bot = { id: 'b1', sessionId: 's-main', tasks: [{ id: 't1', sessionId: 's-t1' }] }
  assert.equal(findTask(bot, 't1').id, 't1')
  assert.throws(() => findTask(bot, 'missing'), { code: 'not-found' })

  const state = { bots: { b1: bot } }
  assert.equal(currentSession(state, bot, 'foreground:b1', 's-main'), 's-main')
  assert.throws(() => currentSession(state, bot, 'foreground:b1', 's-other'), { code: 'stale' })

  assert.deepEqual(receipt({ action: 'createBot', botId: 'b1', sessionId: 's1' }), { botId: 'b1', sessionId: 's1' })
  assert.deepEqual(receipt({ action: 'createTask', botId: 'b1', taskId: 't1', sessionId: 's2' }), { botId: 'b1', taskId: 't1', sessionId: 's2' })
  assert.throws(() => receipt({ action: 'finishTask', outcome: 'failed', sessionId: 's2' }), { code: 'stale' })
  assert.equal(mint('bot').startsWith('bot-'), true)

  assert.equal(hasV2CreateFields({ action: 'createBot', name: 'A' }), false)
  assert.equal(hasV2CreateFields({ action: 'createBot', role: 'planner' }), true)
  assert.throws(() => requireIdle({ status: 'running', inbox: { nextTurn: [], nextStep: [] } }), { code: 'busy' })

  const actions = createRuntimeActions({ logger: { warn() {} }, agents: new Map(), sessions: new Map() }, {
    options: {},
    getState: () => ({ bots: {}, operations: {} }),
    getOwned: () => new Map(),
    isClosing: () => true,
    isQuarantined: () => false,
    getTeamDir: () => undefined,
    getDataRoots: () => [],
    save: async () => {},
    commitDirect: async () => {},
    serialize: work => work(),
    inputBlocked: () => false,
    services: {},
  })
  assert.equal(actions.isClosingPart('s-t1'), false)
  assert.equal(actions.closingPartAction('s-t1'), undefined)
  await assert.rejects(
    () => actions.run({ action: 'deleteBot', botId: 'b1', requestId: 'ui:1' }),
    { code: 'unavailable' },
  )
})

test('index-m4-bridge validation and index-http route dispatch behave deterministically', async () => {
  const warnings = []
  const formatWarn = createFormatWarn({ logger: { warn: (msg, extra) => warnings.push([msg, extra]) } })
  formatWarn('Bot %s count=%d', 'alpha', 3, 'tail')
  assert.deepEqual(warnings, [['Bot alpha count=3', 'tail']])

  assert.deepEqual(validateMemoryPrefsPatch({ autoRecall: false, limits: { topics: 12, entry: 500 } }), {
    autoRecall: false,
    nextLimits: { topics: 12, entry: 500 },
  })
  assert.throws(() => validateMemoryPrefsPatch({ limits: { badKey: 1 } }), { code: 'invalid' })
  assert.throws(() => validateMemoryPrefsPatch({ limits: { topics: 9999 } }), { code: 'invalid' })

  assert.equal(decodePathParam('room%20one'), 'room one')
  assert.throws(() => decodePathParam('%E0%A4%A'), { code: 'invalid' })

  const calls = []
  const { handleHttpRequest } = createRuntimeHttpHandler({
    snapshot: () => ({ revision: 9, rooms: [{ id: 'r1' }] }),
    run: async (payload) => {
      calls.push(payload)
      return { ok: true }
    },
    getRoomRelay: () => ({ retry: async (id, msgId) => ({ retried: [id, msgId] }) }),
    services: {
      groups: {
        roomRowsView: () => [{ id: 'row1' }],
        readRoomHistory: (id, q) => ({ id, q }),
      },
      memory: {
        memoryAsk: async body => ({ asked: body }),
      },
    },
  })

  assert.deepEqual(await handleHttpRequest({ method: 'GET', subpath: '/state/' }), { revision: 9, rooms: [{ id: 'r1' }] })
  assert.deepEqual(await handleHttpRequest({ method: 'POST', subpath: 'bots/b%201/stop', body: { reason: 'done', requestId: 'req-1' } }), { ok: true })
  assert.deepEqual(calls.at(0), { action: 'stopBot', botId: 'b 1', reason: 'done', requestId: 'req-1' })
  assert.deepEqual(await handleHttpRequest({ method: 'POST', subpath: 'memory/ask', body: { query: 'x' } }), { asked: { query: 'x' } })
  assert.equal(await handleHttpRequest({ method: 'GET', subpath: 'nonexistent/route' }), undefined)
})
