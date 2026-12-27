import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import * as partsHelpers from './parts-helpers.js'
import { createPartsSwitch } from './parts-switch.js'
import { createRosterService } from './roster.js'
import { createRuntimeConfig } from './runtime-config.js'
import { INITIAL_STATE } from './state.js'

function makeRosterFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'omx-roster-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const dshHome = join(root, 'dsh')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(dshHome, { recursive: true })

  let state = structuredClone(INITIAL_STATE)
  let seq = 0
  const calls = []
  const agents = new Map()
  const delivered = []

  const ctx = {
    logger: { warn() {} },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => ({ id }) },
    workspaceRegistry: {
      ...workspaceRegistryFixture({ 'ws-team': teamDir }),
      archiveSession: async (id) => { calls.push(['archiveSession', id]) },
    },
    sessionController: {
      rename: async ({ sessionId, title }) => { calls.push(['rename', sessionId, title]) },
      cancel: async ({ sessionId }) => { calls.push(['controllerCancel', sessionId]) },
      selectModel: async (sel) => ({ selected: sel }),
    },
  }

  const runtimeConfig = createRuntimeConfig(ctx, { getState: () => state })
  const roster = createRosterService(ctx, {
    getState: () => state,
    commitState: async (next) => { state = structuredClone(next) },
    runtimeConfig,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
    provisionSession: async (_ctx, req) => {
      calls.push(['provision', req.sessionId, req.title])
      agents.set(req.sessionId, {
        id: req.sessionId,
        cancel(opts) { calls.push(['agentCancel', req.sessionId, opts]) },
        whenIdle: async () => {},
      })
      return () => undefined
    },
    deliverMessage: async (msg) => { delivered.push(msg) },
    mintId: prefix => `${prefix}-${++seq}`,
  })

  return { root, teamDir, dshHome, ctx, roster, agents, calls, delivered, getState: () => state }
}

test('parts-helpers and parts-switch guard DM delegated waits, ignore wedged room works, and expire stalled switching locks', async () => {
  // Wedged room_work without waits/unread does not block; DM task with open call wait sets hasDelegatedWorkWait
  const fakeCoordDb = {
    listWorks: () => [
      { workId: 'w_room', kind: 'room_work', sessionId: 'sess-wedged', status: 'waiting', hasUnread: false },
      { workId: 'fg:b1', kind: 'foreground', sessionId: 'sess-dm', status: 'waiting', hasUnread: false },
    ],
    listWaits: ({ workId } = {}) => (workId === 'fg:b1' ? [{ waitId: 'wait-1', kind: 'call', status: 'open' }] : []),
    listInbox: () => [],
  }
  assert.deepEqual(partsHelpers.inspectActiveWorkSignals({ coordDb: fakeCoordDb, agent: { id: 'sess-wedged' } }), {
    reasons: [],
    liveActivity: false,
    hasLiveActivity: false,
    hasDelegatedWorkWait: false,
  })
  assert.deepEqual(partsHelpers.inspectActiveWorkSignals({
    coordDb: fakeCoordDb,
    agent: { id: 'sess-dm' },
    locateSessionOwner: () => ({ botId: 'b1' }),
  }), {
    reasons: ['waiting-work'],
    liveActivity: true,
    hasLiveActivity: true,
    hasDelegatedWorkWait: true,
  })
  assert.equal(partsHelpers.isCleanupOnlySwitching({ archiveOnly: true }), true)
  assert.equal(partsHelpers.isCleanupOnlySwitching({}), false)
  assert.equal(partsHelpers.isSwitchingStalled({ stalled: true }), true)
  assert.equal(partsHelpers.isSwitchingStalled({}), false)

  // Manual /new-part switch throws specific delegated-work message when DM call wait is active
  const state = {
    bots: { b1: { id: 'b1', sessionId: 'sess-dm', currentPart: { index: 1, sessionId: 'sess-dm' }, parts: [] } },
    switching: { 'stale-sess': { sessionId: 'stale-sess', cleanupOnly: true } },
  }
  const switcher = createPartsSwitch({
    rt: {
      state,
      warn: () => {},
      setState: next => Object.assign(state, next),
      botOf: id => state.bots[id],
      existingCoordDb: () => fakeCoordDb,
    },
    ctx: { get: name => (name === 'agents' ? { get: () => ({ id: 'sess-dm', status: 'idle' }) } : undefined) },
    isReadOnly: () => false,
    RECENT_TOKENS_CAP: 16384,
    NOTE_RETRY_TOKENS: 16384,
    NOTE_TIMEOUT_MS: 600000,
    writeSegmentNote: async () => true,
    measureSessionTokens: () => ({ totalTokens: 100 }),
    tokensOf: () => 100,
    isLocalSession: () => false,
    workingSizeOf: () => 0,
    locateSessionOwner: sid => (sid === 'sess-dm' ? { botId: 'b1' } : undefined),
    partsOf: () => [],
    partsOfThread: () => [],
    resolveRawNote: () => undefined,
    handoffPackage: () => '',
    handoffLines: async () => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }),
    resolveAuxPlan: async () => ({ effort: 'off', limit: 16384 }),
    invokeBridgeAux: async () => ({ text: '', finish: 'stop' }),
    resolveLinesForSession: async () => undefined,
    detectActiveWork: () => ({ reasons: [], liveActivity: false }),
    decide: async () => 'switch',
    condense: async () => false,
    clearMidTurnCondensed: () => {},
  })

  await assert.rejects(
    () => switcher.startSwitch({ id: 'sess-dm', header: { id: 'sess-dm' } }, { manual: true }),
    err => err?.code === 'busy'
      && err?.details?.reason === 'delegated-work-wait'
      && err?.message === 'Wait for the delegated work to finish before starting a new part',
  )
  // Pass `{ keys: ['sess-other'] }` (not bare string): cleans up `archiveOnly` / `orphanOnly` even with `next` present
  state.switching['sess-kept'] = { next: 'keep-next' }
  state.switching['sess-other'] = { next: 'new-other', archiveOnly: true }
  state.switching['sess-orphan'] = { next: 'new-orphan', orphanOnly: true }
  const archivedIds = []
  const selectiveSwitcher = createPartsSwitch({
    rt: {
      state,
      warn: () => {},
      setState: next => Object.assign(state, next),
      moveSilentNotes: async (from) => {
        if (from === 'sess-fail' || from === 'sess-aged') throw new Error('disk busy')
      },
      moveSchedules: async () => {},
    },
    ctx: {
      get: name => (name === 'workspaceRegistry'
        ? { archiveSession: async sid => archivedIds.push(sid) }
        : undefined),
    },
    isReadOnly: () => false,
    RECENT_TOKENS_CAP: 16384,
    NOTE_RETRY_TOKENS: 16384,
    NOTE_TIMEOUT_MS: 600000,
    writeSegmentNote: async () => true,
    measureSessionTokens: () => ({ totalTokens: 100 }),
    tokensOf: () => 100,
    isLocalSession: () => false,
    workingSizeOf: () => 0,
    locateSessionOwner: () => undefined,
    partsOf: () => [],
    partsOfThread: () => [],
    resolveRawNote: () => undefined,
    handoffPackage: () => '',
    handoffLines: async () => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }),
    resolveAuxPlan: async () => ({ effort: 'off', limit: 16384 }),
    invokeBridgeAux: async () => ({ text: '', finish: 'stop' }),
    resolveLinesForSession: async () => undefined,
    detectActiveWork: () => ({ reasons: [], liveActivity: false }),
    decide: async () => 'switch',
    condense: async () => false,
    clearMidTurnCondensed: () => {},
  })
  await selectiveSwitcher.heldBack({ keys: ['sess-other', 'sess-orphan'] })
  assert.equal(state.switching['sess-other'], undefined)
  assert.equal(state.switching['sess-orphan'], undefined)
  assert.deepEqual(archivedIds, ['sess-other'])
  assert.equal(state.switching['sess-kept']?.next, 'keep-next')

  // Bounded HELD_RETRY_MAX_ATTEMPTS expiry marks persistently failing entry as stalled
  state.switching['sess-fail'] = { next: 'new-fail' }
  for (let i = 0; i < partsHelpers.HELD_RETRY_MAX_ATTEMPTS; i += 1) {
    await selectiveSwitcher.heldBack({ keys: ['sess-fail'] })
  }
  assert.equal(state.switching['sess-fail']?.stalled, true)

  // Bounded HELD_RETRY_MAX_AGE_MS expiry marks aged failing entry as stalled cleanly
  let fakeNow = 1_000_000
  const origDateNow = Date.now
  Date.now = () => fakeNow
  try {
    state.switching['sess-aged'] = { next: 'new-aged' }
    await selectiveSwitcher.heldBack({ keys: ['sess-aged'] })
    assert.equal(state.switching['sess-aged']?.stalled, undefined)
    fakeNow += partsHelpers.HELD_RETRY_MAX_AGE_MS + 1
    await selectiveSwitcher.heldBack({ keys: ['sess-aged'] })
    assert.equal(state.switching['sess-aged']?.stalled, true)
  } finally {
    Date.now = origDateNow
  }
})

test('sectionEntryCounts, deleteEmptySection, UI deleteSection compatibility, and onBotUpdate hooks work cleanly', async t => {
  const f = makeRosterFixture(t)
  const updates = []
  const off = f.roster.onBotUpdate((next, prev) => updates.push({ id: next.id, role: next.role, prevRole: prev?.role }))

  const main = await f.roster.createBot({ name: 'Chief', workspaceId: 'ws-team', main: true, role: 'Lead' })
  const helper = await f.roster.createBot({ name: 'Helper', workspaceId: 'ws-team', role: 'Dev' })

  const secOccupied = await f.roster.saveSection({ name: 'Core', items: [helper.id] })
  const secEmpty = await f.roster.saveSection({ name: 'Scratch' })

  const counts = f.roster.sectionEntryCounts()
  assert.equal(counts.get(secOccupied.id), 1)
  assert.equal(counts.get(secEmpty.id), undefined)

  await assert.rejects(
    () => f.roster.deleteEmptySection(secEmpty.id, { actorId: helper.id }),
    { code: 'SECTION_FORBIDDEN' },
  )
  await assert.rejects(
    () => f.roster.deleteEmptySection(secOccupied.id, { actorId: main.id }),
    { code: 'SECTION_NOT_EMPTY', count: 1 },
  )
  await assert.rejects(
    () => f.roster.deleteEmptySection('sec-missing', { actorId: main.id }),
    { code: 'SECTION_UNKNOWN' },
  )

  const deleted = await f.roster.deleteEmptySection(secEmpty.id, { actorId: main.id })
  assert.equal(deleted.id, secEmpty.id)
  assert.equal(deleted.name, 'Scratch')

  // UI deleteSection still works on non-empty sections and unassigns members
  await f.roster.deleteSection(secOccupied.id)
  assert.equal(f.getState().bots[helper.id].sectionId, undefined)

  await f.roster.updateBot({ botId: helper.id, role: 'QA' })
  assert.deepEqual(updates, [{ id: helper.id, role: 'QA', prevRole: 'Dev' }])
  off()
})
