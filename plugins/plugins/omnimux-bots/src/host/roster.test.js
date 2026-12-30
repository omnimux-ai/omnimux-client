import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { avatarFromSeed, encodeAvatarShape, parseAvatarShape } from '../avatar.js'
import { cleanAvatarInput, createRosterService } from './roster.js'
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

test('first non-private Bot becomes Main Bot automatically, private Bots cannot be Main Bot, and Main Bot invariants hold', async t => {
  const f = makeRosterFixture(t)
  const privDir = join(f.root, 'priv')
  mkdirSync(privDir, { recursive: true })

  // Private Bot cannot be created as Main Bot and does not take Main Bot slot
  await assert.rejects(() => f.roster.createBot({ name: 'PrivMain', workDir: privDir, private: true, main: true }), { code: 'forbidden' })
  const privBot = await f.roster.createBot({ name: 'Vault', workDir: privDir, private: true })
  assert.deepEqual(f.getState().mainBotIds, [])

  // First non-private Bot auto-promotes to Main Bot
  const mainBot = await f.roster.createBot({ name: 'Chief', workspaceId: 'ws-team', brief: 'Coordinate team' })
  assert.deepEqual(f.getState().mainBotIds, [mainBot.id])
  assert.equal(f.delivered.length, 1)
  assert.match(f.delivered[0].text, /Coordinate team/)

  const workerBot = await f.roster.createBot({ name: 'Writer', workspaceId: 'ws-team' })
  assert.deepEqual(f.getState().mainBotIds, [mainBot.id])

  // Cannot demote sole Main Bot or delete Main Bot while other non-private Bots exist
  await assert.rejects(() => f.roster.setMain(mainBot.id, false), { code: 'conflict' })
  await assert.rejects(() => f.roster.deleteBot(mainBot.id), { code: 'conflict' })

  // Cannot promote private Bot to Main Bot
  await assert.rejects(() => f.roster.setMain(privBot.id, true), { code: 'forbidden' })

  // Replace Main Bot, then delete old Main Bot cleanly
  await f.roster.setMain(workerBot.id, true, { replace: mainBot.id })
  assert.deepEqual(f.getState().mainBotIds, [workerBot.id])
  await f.roster.deleteBot(mainBot.id)
  assert.equal(f.getState().bots[mainBot.id], undefined)

  // Deleting private Bot records workDir + sessionIds in privateArchives
  await f.roster.deleteBot(privBot.id)
  assert.equal(f.getState().privateArchives.length, 1)
  assert.equal(f.getState().privateArchives[0].workDir, await import('./folders.js').then(m => m.realBeyond(privDir)))
  assert.ok(f.getState().privateArchives[0].sessionIds.includes(privBot.sessionId))
})

test('holdName prevents concurrent duplicate Bot creation', async t => {
  const f = makeRosterFixture(t)
  let releaseProvision
  const provisionStarted = new Promise(resolve => {
    const slowRoster = createRosterService(f.ctx, {
      getState: f.getState,
      commitState: async () => {},
      runtimeConfig: createRuntimeConfig(f.ctx, { getState: f.getState }),
      getTeamDir: () => f.teamDir,
      getDataRoots: () => [f.dshHome],
      provisionSession: () => new Promise(done => {
        releaseProvision = () => done(() => undefined)
        resolve()
      }),
      mintId: p => `${p}-1`,
    })
    f.slowRoster = slowRoster
  })

  const first = f.slowRoster.createBot({ name: 'Analyst', workspaceId: 'ws-team' })
  await provisionStarted
  await assert.rejects(() => f.slowRoster.createBot({ name: '  analyst ', workspaceId: 'ws-team' }), { code: 'conflict' })
  releaseProvision()
  await first
})

test('sections CRUD and stopBot via agent.cancel work cleanly', async t => {
  const f = makeRosterFixture(t)
  const mainBot = await f.roster.createBot({ name: 'Chief', workspaceId: 'ws-team' })
  const worker = await f.roster.createBot({ name: 'Editor', workspaceId: 'ws-team' })

  const secA = await f.roster.saveSection({ name: 'Content', color: 'blue', items: [worker.id] })
  const secB = await f.roster.saveSection({ name: 'Ops', color: 'green' })
  assert.equal(f.getState().bots[worker.id].sectionId, secA.id)

  const reordered = await f.roster.reorderSections([secB.id, secA.id])
  assert.deepEqual(reordered.map(s => s.id), [secB.id, secA.id])

  await f.roster.deleteSection(secA.id)
  assert.equal(f.getState().bots[worker.id].sectionId, undefined)

  const stopRes = await f.roster.stopBot(worker.id, { reason: 'User cancelled', actorId: mainBot.id })
  assert.deepEqual(stopRes.stoppedSessionIds, [worker.sessionId])
  assert.ok(f.calls.some(([kind, sid, opts]) => kind === 'agentCancel' && sid === worker.sessionId && opts.reason === 'omnimux-bots/stopped'))
})

test('roster.updateBot truncates >40-char name before holdName so concurrent createBot collides cleanly', async t => {
  const f = makeRosterFixture(t)
  const bot1 = await f.roster.createBot({ name: 'Alpha', workspaceId: 'ws-team' })
  let releaseCreate
  const createEntered = new Promise(resolve => {
    const slowRoster = createRosterService(f.ctx, {
      getState: f.getState,
      commitState: async (next) => {
        // emulate commitState inside f
        await f.roster.setMain(bot1.id, true).catch(() => {})
      },
      runtimeConfig: createRuntimeConfig(f.ctx, { getState: f.getState }),
      getTeamDir: () => f.teamDir,
      getDataRoots: () => [f.dshHome],
      provisionSession: () => new Promise(done => {
        releaseCreate = () => done(() => undefined)
        resolve()
      }),
      mintId: p => `${p}-slow`,
    })
    f.slowRoster = slowRoster
  })

  const longA = `${'a'.repeat(40)}1`
  const longB = `${'a'.repeat(40)}2`
  const creating = f.slowRoster.createBot({ name: longA, workspaceId: 'ws-team' })
  await createEntered
  await assert.rejects(
    () => f.slowRoster.updateBot({ botId: bot1.id, name: longB }),
    { code: 'conflict' },
  )
  releaseCreate()
  await creating.catch(() => {})
})

test('roster persists appliedModel/appliedEffort/sessionModelSelections and clears them when model is cleared', async t => {
  const f = makeRosterFixture(t)
  const created = await f.roster.createBot({
    name: 'ModelBot',
    workspaceId: 'ws-team',
    model: 'deepseek/deepseek-chat',
    effort: 'high',
  })
  assert.equal(f.getState().bots[created.id].appliedModel, 'deepseek/deepseek-chat')
  assert.equal(f.getState().bots[created.id].appliedEffort, 'high')
  assert.equal(f.getState().sessionModelSelections[created.sessionId]?.resolved?.provider, 'deepseek')
  assert.equal(f.getState().sessionModelSelections[created.sessionId]?.resolved?.model, 'deepseek-chat')
  assert.equal(f.getState().sessionModelSelections[created.sessionId]?.resolved?.reasoningEffort, 'high')

  await f.roster.updateBot({ botId: created.id, model: null })
  assert.equal(f.getState().bots[created.id].model, undefined)
  assert.equal(f.getState().bots[created.id].appliedModel, undefined)
  assert.equal(f.getState().bots[created.id].appliedEffort, undefined)
})

test('roster rejects private Bot overlapping existing workspaceId-only Bot', async t => {
  const f = makeRosterFixture(t)
  await f.roster.createBot({ name: 'WsBot', workspaceId: 'ws-team' })
  const privSub = join(f.teamDir, 'priv-sub')
  mkdirSync(privSub, { recursive: true })
  await assert.rejects(
    () => f.roster.createBot({ name: 'PrivInWs', workDir: privSub, private: true }),
    { code: 'conflict' },
  )
})

test('deleteBot does not invoke onBotDeleted if commitState throws', async t => {
  const f = makeRosterFixture(t)
  const mainBot = await f.roster.createBot({ name: 'Chief', workspaceId: 'ws-team' })
  const worker = await f.roster.createBot({ name: 'Helper', workspaceId: 'ws-team' })
  assert.ok(mainBot.id)

  const deletedCallbacks = []
  const failingRoster = createRosterService(f.ctx, {
    getState: f.getState,
    commitState: async () => { throw new Error('disk write failed') },
    runtimeConfig: createRuntimeConfig(f.ctx, { getState: f.getState }),
    getTeamDir: () => f.teamDir,
    getDataRoots: () => [f.dshHome],
    provisionSession: async () => () => undefined,
    onBotDeleted: id => { deletedCallbacks.push(id) },
    mintId: p => `${p}-fail`,
  })

  await assert.rejects(() => failingRoster.deleteBot(worker.id), { message: 'disk write failed' })
  assert.deepEqual(deletedCallbacks, [])
})

test('updateBot clears unsupported effort when switching models without explicit effort', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-roster-effort-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const dshHome = join(root, 'dsh')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(dshHome, { recursive: true })

  let state = structuredClone(INITIAL_STATE)
  let seq = 0
  const selectCalls = []
  const models = [
    {
      ref: 'deepseek/deepseek-chat',
      id: 'deepseek-chat',
      provider: 'deepseek',
      name: 'DeepSeek Chat',
      selectable: true,
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] },
    },
    {
      ref: 'openai/gpt-5',
      id: 'gpt-5',
      provider: 'openai',
      name: 'GPT-5',
      selectable: true,
      reasoning: { efforts: [{ id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] },
    },
    {
      ref: 'anthropic/claude-opus',
      id: 'claude-opus',
      provider: 'anthropic',
      name: 'Claude Opus',
      selectable: true,
      reasoning: { efforts: [{ id: 'high', name: 'High' }] },
    },
  ]

  const ctx = {
    logger: { warn() {} },
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: id => ({ id }) },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team': teamDir }),
    sessionController: {
      selectModel: async (sel) => {
        selectCalls.push(sel)
        return { selected: sel }
      },
    },
    get(name) {
      if (name === 'omnimuxBotLlmBridge') {
        return {
          listSelectableModels: async () => models,
          resolveModelInfo: async (provider, model) => models.find(m => m.provider === provider && m.id === model),
        }
      }
      return undefined
    },
  }

  const runtimeConfig = createRuntimeConfig(ctx, { getState: () => state })
  const roster = createRosterService(ctx, {
    getState: () => state,
    commitState: async (next) => { state = structuredClone(next) },
    runtimeConfig,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
    provisionSession: async () => () => undefined,
    mintId: prefix => `${prefix}-${++seq}`,
  })

  const bot = await roster.createBot({
    name: 'Reasoner',
    workspaceId: 'ws-team',
    model: 'deepseek/deepseek-chat',
    effort: 'medium',
  })
  assert.equal(bot.effort, 'medium')

  // Switching to openai/gpt-5 (supports medium) retains effort
  const retained = await roster.updateBot({ botId: bot.id, model: 'openai/gpt-5' })
  assert.equal(retained.effort, 'medium')
  assert.equal(retained.appliedEffort, 'medium')

  // Switching to anthropic/claude-opus (only supports high) clears stale medium effort
  selectCalls.length = 0
  const cleared = await roster.updateBot({ botId: bot.id, model: 'anthropic/claude-opus' })
  assert.equal(cleared.model, 'anthropic/claude-opus')
  assert.equal(cleared.effort, undefined)
  assert.equal(cleared.appliedEffort, undefined)
  assert.equal(state.bots[bot.id].effort, undefined)
  assert.equal(state.bots[bot.id].appliedEffort, undefined)
  assert.deepEqual(selectCalls, [{ sessionId: bot.sessionId, provider: 'anthropic', model: 'claude-opus' }])
})

test('updateBot accepts permission: null, deletes bot.permission, and reapplies default permission preset', async t => {
  const { parseInput } = await import('./state.js')
  const parsed = parseInput({ action: 'updateBot', requestId: 'req-perm-null', botId: 'bot-1', permission: null })
  assert.equal(parsed.permission, null)

  const root = mkdtempSync(join(tmpdir(), 'omx-roster-perm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const dshHome = join(root, 'dsh')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(dshHome, { recursive: true })

  let state = structuredClone(INITIAL_STATE)
  let seq = 0
  const permCalls = []
  const sessionsById = new Map()
  const agentsById = new Map()

  const ctx = {
    logger: { warn() {} },
    agents: { get: id => agentsById.get(id), list: () => [...agentsById.values()] },
    sessions: { get: id => sessionsById.get(id) },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team': teamDir }),
    get(name) {
      if (name === 'permissionPresets') {
        return {
          names: ['read-only', 'ask', 'danger-full-access'],
          defaultPreset: 'read-only',
          resolve: (preset) => preset,
          set(session, preset) {
            permCalls.push([session.id, preset])
          },
        }
      }
      return undefined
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
      const session = { id: req.sessionId }
      sessionsById.set(req.sessionId, session)
      agentsById.set(req.sessionId, { id: req.sessionId, session })
      return () => undefined
    },
    mintId: prefix => `${prefix}-${++seq}`,
  })

  const bot = await roster.createBot({
    name: 'PermBot',
    workspaceId: 'ws-team',
    permission: 'ask',
  })
  assert.equal(bot.permission, 'ask')
  assert.deepEqual(permCalls, [[bot.sessionId, 'ask']])

  permCalls.length = 0
  await assert.rejects(
    () => roster.updateBot({ botId: bot.id, permission: null }, { actor: 'bot-1' }),
    { code: 'forbidden' },
  )
  const cleared = await roster.updateBot({ botId: bot.id, permission: null })
  assert.equal(cleared.permission, undefined)
  assert.equal(state.bots[bot.id].permission, undefined)
  assert.deepEqual(permCalls, [[bot.sessionId, 'read-only']])
})

test('every new Bot gets a persisted silhouette avatar, explicit codes win, and invalid codes are rejected', async t => {
  const f = makeRosterFixture(t)
  const stored = id => Object.values(f.getState().bots).find(bot => bot.id === id)

  const auto = await f.roster.createBot({ name: 'Auto', workspaceId: 'ws-team' })
  assert.equal(auto.avatar.shape, encodeAvatarShape(avatarFromSeed(auto.id)), 'default avatar derives from the Bot id')
  assert.ok(parseAvatarShape(stored(auto.id).avatar.shape), 'default avatar is persisted in state')

  const picked = await f.roster.createBot({
    name: 'Picked',
    workspaceId: 'ws-team',
    avatar: { shape: 'g1:cat.halo.scarf.happy' },
  })
  assert.equal(picked.avatar.shape, 'g1:cat.halo.scarf.happy')

  const fromTool = await f.roster.createBot({ name: 'ToolMade', workspaceId: 'ws-team', avatar: 'g1:octo.crown.none.focus' })
  assert.equal(fromTool.avatar.shape, 'g1:octo.crown.none.focus')

  const provisionedBefore = f.calls.filter(call => call[0] === 'provision').length
  for (const bad of ['g1:ghost.none.none.pill', 'classic', { shape: 'g1:cat.halo' }, { image: 'data:image/png;base64,AAAA' }]) {
    await assert.rejects(
      () => f.roster.createBot({ name: `Bad-${Math.random()}`, workspaceId: 'ws-team', avatar: bad }),
      { code: 'invalid' },
      JSON.stringify(bad),
    )
  }
  assert.equal(
    f.calls.filter(call => call[0] === 'provision').length,
    provisionedBefore,
    'a rejected avatar must not provision a native session',
  )
  assert.equal(Object.values(f.getState().bots).length, 3, 'rejected creations leave no Bot behind')
})

test('updateBot changes or resets the avatar and rejects malformed codes without side effects', async t => {
  const f = makeRosterFixture(t)
  const bot = await f.roster.createBot({ name: 'Shifty', workspaceId: 'ws-team' })
  const stored = () => Object.values(f.getState().bots).find(item => item.id === bot.id)

  const changed = await f.roster.updateBot({ botId: bot.id, avatar: { shape: 'g1:horn.antenna.stripe.sparkle' } })
  assert.equal(changed.avatar.shape, 'g1:horn.antenna.stripe.sparkle')

  await assert.rejects(() => f.roster.updateBot({ botId: bot.id, avatar: { shape: 'g1:horn.none' } }), { code: 'invalid' })
  assert.equal(stored().avatar.shape, 'g1:horn.antenna.stripe.sparkle')

  const reset = await f.roster.updateBot({ botId: bot.id, avatar: null })
  assert.equal(reset.avatar, undefined)
  assert.equal(stored().avatar, undefined)
})

test('cleanAvatarInput normalizes strings and objects and drops legacy image payloads', () => {
  assert.deepEqual(cleanAvatarInput('  g1:cloud.none.cape.wink '), { shape: 'g1:cloud.none.cape.wink' })
  assert.deepEqual(cleanAvatarInput({ shape: 'g1:cloud.none.cape.wink', image: 'data:image/png;base64,AAAA' }), { shape: 'g1:cloud.none.cape.wink' })
  assert.throws(() => cleanAvatarInput(undefined), { code: 'invalid' })
})

test('standalone createBot(workDir: null) uses teamDir, fails explicitly without teamDir, and preserves private Bot guards', async t => {
  const f = makeRosterFixture(t)
  const standalone = await f.roster.createBot({ name: 'Solo', workDir: null })
  assert.equal(standalone.workspaceId, undefined)
  assert.equal(standalone.workDir, undefined)
  const stored = Object.values(f.getState().bots).find(item => item.id === standalone.id)
  assert.equal(stored.workspaceId, undefined)
  assert.equal(stored.workDir, undefined)

  // Private Bot still forbids workDir: null and danger-full-access
  await assert.rejects(
    () => f.roster.createBot({ name: 'PrivNoDir', workDir: null, private: true }),
    { code: 'forbidden' },
  )
  const privDir = join(f.root, 'priv-solo')
  mkdirSync(privDir, { recursive: true })
  await assert.rejects(
    () => f.roster.createBot({ name: 'PrivDanger', workDir: privDir, private: true, permission: 'danger-full-access' }),
    { code: 'forbidden' },
  )

  // Missing both workspaceId and teamDir throws workspace-not-found before provisioning
  const noDirRoster = createRosterService(f.ctx, {
    getState: f.getState,
    commitState: async () => {},
    runtimeConfig: createRuntimeConfig(f.ctx, { getState: f.getState }),
    getTeamDir: () => undefined,
    getDataRoots: () => [f.dshHome],
    provisionSession: async () => { throw new Error('must not provision without teamDir or workspaceId') },
    deliverMessage: async () => {},
    mintId: prefix => `${prefix}-nodir`,
  })
  await assert.rejects(
    () => noDirRoster.createBot({ name: 'Orphan', workDir: null }),
    { code: 'workspace-not-found' },
  )
})
