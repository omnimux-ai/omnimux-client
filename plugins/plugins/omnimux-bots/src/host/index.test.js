import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import fc from 'fast-check'
import { createBotRuntime } from './index.js'
import { deliver, provisionSession } from './sessions.js'
import { hash, parseInput } from './state.js'
import { apply } from '../index.js'

function fixture() {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-bots-idx-'))
  const state = {
    dshHome,
    saved: undefined, controllers: new Map(), live: new Map(), persisted: new Map(),
    calls: [], handlers: new Map(), rootTools: new Map(), leases: 0, opens: 0, closes: 0,
  }
  const directory = realpathSync(mkdirSync(join(dshHome, 'project'), { recursive: true }))
  const workspaceRegistry = workspaceRegistryFixture({ 'workspace-fixture': directory })
  const workspace = workspaceRegistry.get('workspace-fixture')
  state.directory = directory
  const emit = (event, agent) => {
    for (const listener of state.handlers.get(event) ?? []) listener({ agent })
  }
  class NativeSession {
    append(type, data, opts) {
      state.onAppend?.(this, type, data, opts)
      if (state.failedEcho === this) throw new Error('simulated native echo failure')
      append(this, type, data)
    }
  }
  const resume = session => {
    if (state.controllers.has(session.header.id)) return state.controllers.get(session.header.id)
    const id = session.header.id
    session = Object.assign(new NativeSession(), session, { id })
    const prompts = new Set()
    const tools = new Map()
    const agent = {
      id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, prompts, tools,
      ctx: {
        systemPrompt: { section(section) { prompts.add(section); return () => prompts.delete(section) } },
        tools: {
          register(definition, options) {
            assert.ok(!tools.has(definition.name))
            tools.set(definition.name, { definition, options })
            return () => tools.delete(definition.name)
          },
        },
      },
    }
    state.controllers.set(id, agent)
    state.live.set(id, session)
    emit('agent/created', agent)
    return agent
  }
  function append(session, type, data) {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const listener of state.handlers.get('internal/dispatch') ?? []) {
      listener('emit', 'session/event', [session, event])
    }
    session.events.push(event)
  }
  const ctx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      return undefined
    },
    logger: { warn(message) { assert.fail(message) } },
    tools: {
      register(definition, options) {
        assert.ok(!state.rootTools.has(definition.name), `Duplicate root tool: ${definition.name}`)
        state.rootTools.set(definition.name, { definition, options })
        return () => state.rootTools.delete(definition.name)
      },
    },
    on(event, listener) {
      const listeners = state.handlers.get(event) ?? new Set()
      state.handlers.set(event, listeners)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    agents: { get: id => state.controllers.get(id), list: () => [...state.controllers.values()] },
    storageDomain: {
      async open(spec) {
        state.opens++
        assert.equal(spec.name, 'omnimux_bots')
        state.spec = spec
        return {
          global: {
            get: () => spec.global.schema.parse(state.saved ?? spec.global.initial),
            async set(snapshot) {
              const next = spec.global.schema.parse(structuredClone(snapshot))
              await state.beforeSave?.(next)
              state.saved = next
            },
          },
          async close() { state.closes++ },
        }
      },
    },
    workspaceRegistry,
    sessions: {
      get: id => state.live.get(id),
      async flush(session) {
        await state.beforeFlush?.(session)
        if (state.flushFailure) return false
        state.persisted.set(session.header.id, structuredClone(session))
        return true
      },
    },
    sessionQuery: {
      async observeSession(id, options) {
        assert.ok(options.projectionMode === 'none' || options.projectionMode === 'all')
        options.signal?.throwIfAborted()
        const live = state.live.get(id)
        const session = live ?? state.persisted.get(id)
        if (!session) throw Object.assign(new Error('Session not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        const cut = structuredClone(session)
        const inbox = options.projectionMode === 'all'
          ? state.projectInbox?.(cut) ?? { 'next-turn': [], 'next-step': [] }
          : undefined
        await state.afterObservation?.(id, options.projectionMode)
        state.leases++
        return {
          ...cut, header: live ? live.header : cut.header, source: live ? 'live' : 'prepared', inheritedEventCount: 0,
          ...(live ? {} : { persistedEventCount: cut.events.length }),
          ...(inbox === undefined ? {} : { projections: { values: { inbox } } }),
          [Symbol.dispose]() { state.leases-- },
        }
      },
    },
    sessionController: {
      async create(input) {
        const { sessionId, cwd } = input
        assert.equal(input.workspaceId, undefined)
        if (state.expectedNativeDirectory === undefined) assert.equal(cwd, directory)
        else assert.equal(cwd, state.expectedNativeDirectory)
        if (!state.allowDirectProvision) {
          assert.ok(Object.values(state.saved.operations).some(op => op.sessionId === sessionId && op.stage === 'provisioning'))
        }
        assert.ok(!state.persisted.has(sessionId))
        state.calls.push(['create', sessionId])
        if (state.replaceIdentity) return { sessionId: 'other-native-session' }
        const session = { header: { id: sessionId, cwd, isSeeded: false }, events: [] }
        state.persisted.set(sessionId, structuredClone(session))
        resume(session)
        await state.afterCreate?.(sessionId)
        if (state.createFailure) throw new Error('Native response lost after create')
        return { sessionId }
      },
      async resolveAgent(id) {
        return { agent: resume(structuredClone(state.persisted.get(id))) }
      },
      async rename({ sessionId, title }) {
        state.calls.push(['rename', sessionId, title])
        append(state.live.get(sessionId), 'session/title', { title, source: { kind: 'user' } })
      },
      async prompt(input, signal) {
        signal?.throwIfAborted()
        if (input.requestId.startsWith('omnimux-bot:')) {
          assert.equal(input.mode, 'queue')
          assert.ok(Object.values(state.saved.operations).some(op => op.sessionId === input.sessionId && op.stage === 'dispatching'))
        }
        state.calls.push(['prompt', structuredClone(input)])
        if (state.beforePrompt) await state.beforePrompt(input)
        const session = state.live.get(input.sessionId) ?? resume(structuredClone(state.persisted.get(input.sessionId))).session
        const content = state.forcePromptContent ?? input.content
        const message = { id: input.requestId, content, source: { kind: 'user', rpcId: input.requestId } }
        append(session, 'agent/inbox/spliced', {
          target: input.mode === 'steer' ? 'next-step' : 'next-turn',
          start: 0,
          inserted: [message],
        })
        if (state.afterPrompt) await state.afterPrompt(input)
        if (state.promptFailure) throw new Error('Native response lost after enqueue')
        return { accepted: true }
      },
    },
  }
  return {
    state, ctx, workspace, append,
    evict() {
      for (const agent of state.controllers.values()) emit('agent/disposed', agent)
      state.controllers.clear()
      state.live.clear()
    },
    async proposeStep(agent) {
      const chain = [...state.handlers.get('agent/pre-step')]
      const enter = () => Promise.resolve({ kind: 'enter', messages: [] })
      return chain.reduceRight((next, step) => () => step({ agent }, next), enter)()
    },
  }
}

const newBot = { action: 'createBot', requestId: 'create-bot', name: '内容运营', workspaceId: 'workspace-fixture' }
const newTask = (botId, extra) => ({ action: 'createTask', requestId: 'create-task', botId, title: '开场评审', ...extra })
const taskAction = (action, { botId, taskId, sessionId }) => ({ action, requestId: action, botId, taskId, expectedSessionId: sessionId })
const message = (target, requestId) => ({
  action: 'send', requestId, botId: target.botId, logicalAddress: `task:${target.taskId}`,
  expectedSessionId: target.sessionId, text: '请比较两版开场。',
})
const followUp = (runtime, task, body) => runtime.handleHttpRequest({
  method: 'POST', subpath: `tasks/${task.taskId}/send`, body,
})
const stop = (runtime, task) => runtime.handleHttpRequest({ method: 'POST', subpath: `tasks/${task.taskId}/stop` })

function persistedTask(state, botId, taskId) {
  return Object.values(state.bots).find(bot => bot.id === botId)?.tasks.find(task => task.id === taskId)
}

async function makeRuntime(t, model = fixture(), options) {
  t.after(() => rmSync(model.state.dshHome, { recursive: true, force: true }))
  const runtime = await createBotRuntime(model.ctx, options)
  t.after(() => runtime.close())
  return { ...model, runtime }
}

async function mountWorkspaceRegistry(cordis, model) {
  await cordis.plugin(Storage)
  await cordis.plugin(StorageJson, { root: join(model.state.dshHome, 'workspace-storage') })
  await cordis.plugin(StorageDomain, { backend: 'json' })
  cordis.provide('sessionPersistence', { async list() { return [] } })
  await cordis.plugin(WorkspaceRegistry)
  const registry = cordis.workspaceRegistry
  model.ctx.workspaceRegistry = registry
  return registry
}

test('the Host entry rejects a same-version DSH build with a different Session append implementation', async t => {
  const { ctx, state } = fixture()
  t.after(() => rmSync(state.dshHome, { recursive: true, force: true }))
  ctx.clientModules = { graph: () => ({ release: { version: '0.4.0-rc.1', commit: 'ffe65ce' } }) }
  await assert.rejects(apply(ctx, { releaseChannel: 'development' }), /requires DSH 0\.4\.0-rc\.1 \(a27af8b\)/u)
  assert.equal(state.opens, 0)
  assert.equal(state.handlers.has('internal/dispatch'), false)
})

test('the Host entry mounts runtime and domain service in production release channel', async t => {
  const { ctx, state } = fixture()
  const cleanups = []
  const provided = new Map()
  t.after(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup?.()
    rmSync(state.dshHome, { recursive: true, force: true })
  })
  ctx.clientModules = { graph: () => ({ release: { version: '0.4.0-rc.1', commit: 'a27af8b' } }) }
  ctx.tools.include = () => () => {}
  ctx.systemPrompt = { section: () => () => {} }
  ctx.effect = fn => { cleanups.push(fn?.()) }
  ctx.reflect = {
    provide(name, service) {
      provided.set(name, service)
      return () => provided.delete(name)
    },
  }
  const result = await apply(ctx, { releaseChannel: 'production' })
  assert.equal(result, undefined)
  assert.equal(state.opens, 1)
  assert.equal(provided.has('omnimuxBots'), true)
  assert.equal(state.handlers.has('internal/dispatch'), true)
})

test('Bot creation reserves a separate native ID and validates the registered workspace', async t => {
  const { ctx, state, workspace, runtime } = await makeRuntime(t)
  async function create(request) { return runtime.run(request) }
  await assert.rejects(create({ ...newBot, workspaceId: 'unknown' }), { code: 'workspace-not-found' })
  await assert.rejects(create({ ...newBot, cwd: '/arbitrary' }), { code: 'invalid' })
  ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, join(state.dshHome, 'missing'))
  await assert.rejects(create(newBot), { code: 'workspace-not-found' })
  assert.deepEqual(state.calls, [])
  ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, state.directory)
  const snapshots = []
  const stop = runtime.subscribe(snapshot => snapshots.push(snapshot))
  const [first, second] = await Promise.all([create(newBot), create(newBot)])
  assert.deepEqual(second, first)
  assert.notEqual(first.botId, first.sessionId)
  assert.deepEqual(state.calls, [['create', first.sessionId], ['rename', first.sessionId, newBot.name]])
  assert.deepEqual(snapshots[0].ownedSessionIds, [first.sessionId])
  assert.deepEqual(snapshots[0].blockedSessionIds, [first.sessionId])
  assert.deepEqual(snapshots[0].bots, [])
  assert.deepEqual(snapshots[1].bots[0], {
    id: first.botId, name: newBot.name, workspaceId: newBot.workspaceId, sessionId: first.sessionId, tasks: [], segments: [],
  })
  snapshots[1].bots[0].name = 'mutated response'
  assert.equal(runtime.snapshot().bots[0].name, newBot.name)
  await assert.rejects(create({ ...newBot, name: 'Other Bot' }), { code: 'conflict' })
  stop()
})

test('Bot creation uses the real workspace environment and rejects a directory changed during provisioning', async t => {
  const model = fixture()
  const { ctx, state } = model
  const cordis = new Context()
  let runtime
  t.after(async () => {
    await runtime?.close()
    await cordis.fiber.dispose()
    rmSync(state.dshHome, { recursive: true, force: true })
  })

  const registry = await mountWorkspaceRegistry(cordis, model)
  const workspace = await registry.create(state.directory)
  const second = realpathSync(mkdirSync(join(state.dshHome, 'second'), { recursive: true }))
  await registry.environments.setResources(workspace.defaultEnvironmentId, [
    { kind: 'dir', path: state.directory },
    { kind: 'dir', path: second },
  ])
  assert.equal(workspace.path, undefined)
  assert.equal(workspace.status, undefined)
  runtime = await createBotRuntime(ctx)
  const create = { ...newBot, workspaceId: workspace.id }
  const observe = ctx.sessionQuery.observeSession
  ctx.sessionQuery.observeSession = async (id, options) => {
    await registry.environments.setResources(workspace.defaultEnvironmentId, [{ kind: 'dir', path: second }])
    return observe(id, options)
  }
  await assert.rejects(runtime.run(create), { code: 'workspace-not-found' })
  assert.deepEqual(state.calls, [])
  assert.deepEqual(workspace.sessionIds, [])

  ctx.sessionQuery.observeSession = observe
  await registry.environments.setResources(workspace.defaultEnvironmentId, [
    { kind: 'dir', path: state.directory },
    { kind: 'dir', path: second },
  ])
  await assert.rejects(runtime.run(create), { code: 'conflict' })
  assert.deepEqual(state.calls, [])
  const bot = await runtime.run({ ...create, requestId: 'create-after-reselect' })
  assert.equal(state.live.get(bot.sessionId).header.cwd, state.directory)
  assert.deepEqual(workspace.sessionIds, [])

  // The full roster path has no operation reservation before native creation.
  cordis.provide('sessions', { get: ctx.sessions.get, list: () => [...state.live.values()] })
  ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })
  const cancelled = []
  ctx.sessionController.cancel = ({ sessionId }) => cancelled.push(sessionId)
  state.allowDirectProvision = true
  state.afterCreate = () => registry.environments.setResources(
    workspace.defaultEnvironmentId, [{ kind: 'dir', path: second }],
  )
  await assert.rejects(runtime.run({ ...create, requestId: 'create-full-roster', name: 'Second Bot', role: 'Support' }), {
    code: 'workspace-not-found',
  })
  const [abandoned] = cancelled
  assert.ok(abandoned)
  assert.notEqual(abandoned, bot.sessionId)
  assert.deepEqual(registry.archivedSessionIds, [abandoned])
  assert.deepEqual(workspace.sessionIds, [])
  assert.deepEqual(runtime.snapshot().bots.map(entry => entry.sessionId), [bot.sessionId])

  state.afterCreate = undefined
  await registry.environments.setResources(workspace.defaultEnvironmentId, [{ kind: 'dir', path: state.directory }])
  const selected = []
  ctx.sessionController.selectModel = async ({ sessionId, provider, model }) => {
    selected.push(sessionId)
    await registry.environments.setResources(workspace.defaultEnvironmentId, [{ kind: 'dir', path: second }])
    return { selected: { provider, model } }
  }
  await assert.rejects(runtime.run({
    ...create, requestId: 'model-directory-change', name: 'Third Bot', model: 'fixture/test-model',
  }), { code: 'workspace-not-found' })
  assert.equal(selected.length, 1)
  const [modelSession] = selected
  assert.deepEqual(cancelled, [abandoned, modelSession])
  assert.deepEqual(registry.archivedSessionIds, [abandoned, modelSession])
  assert.deepEqual(workspace.sessionIds, [])
  assert.deepEqual(runtime.snapshot().bots.map(entry => entry.sessionId), [bot.sessionId])

  await registry.environments.setResources(workspace.defaultEnvironmentId, [{ kind: 'dir', path: state.directory }])
  const stable = await runtime.run({ ...create, requestId: 'after-model-directory-change', name: 'Fourth Bot' })
  assert.equal(Object.values(state.saved.bots).find(entry => entry.id === stable.botId)?.sessionId, stable.sessionId)
  assert.equal(Object.hasOwn(state.saved.sessionModelSelections ?? {}, modelSession), false)
})

async function workspaceDirectoryFixture(t) {
  const model = fixture()
  const { ctx, state } = model
  const cordis = new Context()
  const root = mkdtempSync(join(tmpdir(), 'omx-bot-workspace-dirs-'))
  const [original, dedicated, moved] = ['original', 'dedicated', 'moved'].map(name =>
    realpathSync(mkdirSync(join(root, name), { recursive: true })),
  )
  const runtimes = []
  t.after(async () => {
    for (const runtime of runtimes.reverse()) await runtime.close()
    await cordis.fiber.dispose()
    rmSync(root, { recursive: true, force: true })
    rmSync(state.dshHome, { recursive: true, force: true })
  })
  const registry = await mountWorkspaceRegistry(cordis, model)
  const workspace = await registry.create(original)
  const persistedLookups = []
  ctx.sessionPersistence = {
    async stat(id) {
      persistedLookups.push(id)
      if (state.unavailableSessionHeaders?.has(id)) return undefined
      const header = state.persisted.get(id)?.header
      return header && { header: structuredClone(header) }
    },
  }
  ctx.sessionQuery.filterSessions = async ([filter], signal) => {
    assert.equal(filter.kind, 'id')
    const records = await Promise.all(filter.values.map(id => ctx.sessionPersistence.stat(id)))
    signal?.throwIfAborted()
    return records.filter(Boolean)
  }
  const start = async () => {
    const runtime = await createBotRuntime(ctx)
    runtimes.push(runtime)
    return runtime
  }
  const runtime = await start()
  state.expectedNativeDirectory = original
  const bot = await runtime.run({ ...newBot, workspaceId: workspace.id })
  const setDirectory = path => registry.environments.setResources(workspace.defaultEnvironmentId, [{ kind: 'dir', path }])
  const directoryOf = id => state.persisted.get(id)?.header.cwd
  const restart = async () => {
    await runtime.close()
    model.evict()
    return start()
  }
  return { original, dedicated, moved, state, runtime, bot, setDirectory, directoryOf, restart, persistedLookups }
}

test('ordinary tasks and continuations require a directory clear of private Bot bindings', async t => {
  const f = await workspaceDirectoryFixture(t)
  const { bot, runtime, state } = f
  const initialTask = await runtime.run(newTask(bot.botId))
  const originalTask = structuredClone(state.persisted.get(initialTask.sessionId))
  state.expectedNativeDirectory = f.dedicated
  state.allowDirectProvision = true
  const privateBot = await runtime.run({
    action: 'createBot', requestId: 'private-dedicated', name: 'Private', private: true, workDir: f.dedicated,
  })
  await f.setDirectory(f.dedicated)
  state.expectedNativeDirectory = f.original
  const before = [...state.persisted.keys()]
  const beforeCalls = state.calls.length
  await assert.rejects(runtime.run(newTask(bot.botId, { requestId: 'ordinary-task-conflict' })), { code: 'conflict' })
  await assert.rejects(runtime.run(taskAction('nextPart', initialTask)), { code: 'conflict' })
  assert.deepEqual([...state.persisted.keys()], before)
  assert.equal(state.calls.length, beforeCalls)

  await f.setDirectory(f.moved)
  state.expectedNativeDirectory = f.moved
  const safe = await runtime.run(newTask(bot.botId, { requestId: 'ordinary-task-after-move' }))
  const continued = await runtime.run({ ...taskAction('nextPart', initialTask), requestId: 'continue-task-after-move' })
  assert.equal(f.directoryOf(safe.sessionId), f.moved)
  assert.equal(f.directoryOf(continued.sessionId), f.moved)
  assert.deepEqual(state.persisted.get(initialTask.sessionId), originalTask)
  assert.equal(f.directoryOf(bot.sessionId), f.original)
  assert.equal(f.directoryOf(privateBot.sessionId), f.dedicated)
})

test('a project move preserves ordinary native directory reservations across restart', async t => {
  const f = await workspaceDirectoryFixture(t)
  const { bot, state } = f
  await f.setDirectory(f.moved)
  const restarted = await f.restart()
  const before = [...state.persisted.keys()]
  const beforeCalls = state.calls.length
  assert.equal(state.live.has(bot.sessionId), false)
  state.expectedNativeDirectory = f.dedicated
  state.allowDirectProvision = true
  const request = { action: 'createBot', name: 'Separate', private: true }
  await assert.rejects(restarted.run({ ...request, requestId: 'private-original', workDir: f.original }), { code: 'conflict' })
  assert.ok(f.persistedLookups.includes(bot.sessionId))
  state.unavailableSessionHeaders = new Set([bot.sessionId])
  await assert.rejects(restarted.run({ ...request, requestId: 'private-unverified', workDir: f.dedicated }), { code: 'unavailable' })
  assert.deepEqual([...state.persisted.keys()], before)
  assert.equal(state.calls.length, beforeCalls)
  assert.equal(state.live.has(bot.sessionId), false)

  state.unavailableSessionHeaders.clear()
  const privateBot = await restarted.run({ ...request, requestId: 'private-safe', workDir: f.dedicated })
  assert.equal(f.directoryOf(privateBot.sessionId), f.dedicated)
  assert.equal(f.directoryOf(bot.sessionId), f.original)
})

test('a directory change during reservation invalidates the operation before any native creation', async t => {
  const { ctx, state, workspace, runtime } = await makeRuntime(t)
  const replacement = realpathSync(mkdirSync(join(state.dshHome, 'replacement'), { recursive: true }))
  state.beforeSave = () => {
    state.beforeSave = undefined
    ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, replacement)
  }
  await assert.rejects(runtime.run(newBot), { code: 'workspace-not-found' })
  state.expectedNativeDirectory = replacement
  await assert.rejects(runtime.run(newBot), { code: 'conflict' })
  assert.deepEqual(state.calls, [])
  const fresh = await runtime.run({ ...newBot, requestId: 'fresh-directory' })
  assert.equal(state.live.get(fresh.sessionId).header.cwd, replacement)
})

test('only an unregistered empty candidate from this allocation can be abandoned', async t => {
  const { ctx, state } = await makeRuntime(t)
  const owners = { bots: {}, rooms: {}, operations: {} }
  const cancelled = []
  const archived = []
  state.allowDirectProvision = true
  ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })
  ctx.workspaceRegistry.archiveSession = async id => archived.push(id)
  const claim = id => { owners.rooms = Object.fromEntries([[id, { id, sessionId: id }]]) }
  ctx.sessionController.cancel = ({ sessionId }) => {
    cancelled.push(sessionId)
    if (sessionId === 'during-cancel') claim(sessionId)
  }
  const prepare = async sessionId => {
    let abandon
    await provisionSession(ctx, {
      sessionId, cwd: state.directory, title: 'Candidate', getState: () => owners,
      onNewSession: cleanup => { abandon = cleanup },
    })
    return abandon
  }
  for (const id of ['claimed', 'during-cancel', 'unclaimed']) {
    const abandon = await prepare(id)
    if (id === 'claimed') claim(id)
    await abandon?.()
    await abandon?.()
  }
  assert.equal(await prepare('claimed'), undefined)
  assert.deepEqual(cancelled, ['during-cancel', 'unclaimed'])
  assert.deepEqual(archived, ['unclaimed'])
})

test('workspace changes during native creation or flush leave no usable Bot binding', async t => {
  const { ctx, state, workspace, runtime } = await makeRuntime(t)
  const second = realpathSync(mkdirSync(join(state.dshHome, 'second'), { recursive: true }))
  const cancelled = []
  const archived = []
  ctx.sessionController.cancel = ({ sessionId }) => cancelled.push(sessionId)
  ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })
  ctx.workspaceRegistry.archiveSession = async sessionId => archived.push(sessionId)
  const select = directory => ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, directory)
  const shiftWorkspace = () => select(second)

  state.afterCreate = shiftWorkspace
  await assert.rejects(runtime.run(newBot), { code: 'workspace-not-found' })
  const [created] = runtime.snapshot().blockedSessionIds
  assert.ok(created)
  assert.deepEqual(state.calls, [['create', created]])
  assert.deepEqual(cancelled, [created])
  assert.deepEqual(archived, [created])
  assert.deepEqual(runtime.snapshot().bots, [])

  state.afterCreate = undefined
  select(state.directory)
  await assert.rejects(runtime.run(newBot), { code: 'conflict' })
  assert.deepEqual(state.calls, [['create', created]])

  const duringFlush = { ...newBot, requestId: 'create-bot-flush' }
  state.beforeFlush = shiftWorkspace
  await assert.rejects(runtime.run(duringFlush), { code: 'workspace-not-found' })
  const [first, secondCancelled] = cancelled
  assert.equal(first, created)
  assert.ok(secondCancelled)
  assert.notEqual(secondCancelled, created)
  assert.deepEqual(runtime.snapshot().blockedSessionIds, [created, secondCancelled])
  assert.deepEqual(runtime.snapshot().bots, [])

  state.beforeFlush = undefined
  select(state.directory)
  await assert.rejects(runtime.run(duringFlush), { code: 'conflict' })
  const fresh = await runtime.run({ ...newBot, requestId: 'create-bot-fresh' })
  assert.deepEqual(archived, cancelled)
  assert.ok(!cancelled.includes(fresh.sessionId))
  assert.deepEqual(runtime.snapshot().bots.map(bot => bot.sessionId), [fresh.sessionId])
})

test('workspace changes do not cancel a native session already in use', async t => {
  const { ctx, state, workspace, runtime } = await makeRuntime(t)
  const second = realpathSync(mkdirSync(join(state.dshHome, 'second'), { recursive: true }))
  const cancelled = []
  const archived = []
  ctx.sessionController.cancel = ({ sessionId }) => cancelled.push(sessionId)
  ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })
  ctx.workspaceRegistry.archiveSession = async sessionId => archived.push(sessionId)
  state.afterCreate = sessionId => {
    workspace.sessionIds = [sessionId]
    ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, second)
  }

  await assert.rejects(runtime.run(newBot), { code: 'workspace-not-found' })
  assert.deepEqual(runtime.snapshot().bots, [])
  assert.deepEqual(cancelled, [])
  assert.deepEqual(archived, [])
  assert.equal(workspace.sessionIds.length, 1)
})

test('workspace changes while recovering a reserved session leave existing native work alone', async t => {
  const { ctx, state, workspace, runtime } = await makeRuntime(t)
  const second = realpathSync(mkdirSync(join(state.dshHome, 'second'), { recursive: true }))
  const cancelled = []
  const archived = []
  ctx.sessionController.cancel = ({ sessionId }) => cancelled.push(sessionId)
  ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })
  ctx.workspaceRegistry.archiveSession = async sessionId => archived.push(sessionId)
  state.createFailure = true
  await assert.rejects(runtime.run(newBot), { code: 'unavailable' })
  const [reserved] = runtime.snapshot().blockedSessionIds
  assert.ok(reserved)

  state.createFailure = false
  const resolveAgent = ctx.sessionController.resolveAgent
  ctx.sessionController.resolveAgent = async sessionId => {
    ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, second)
    return resolveAgent(sessionId)
  }
  await assert.rejects(runtime.run(newBot), { code: 'workspace-not-found' })
  assert.deepEqual(state.calls, [['create', reserved]])
  assert.deepEqual(runtime.snapshot().bots, [])
  assert.deepEqual(cancelled, [])
  assert.deepEqual(archived, [])
})

async function checkColdReservation(t, scenario) {
  const model = fixture()
  const { runtime, ctx, state, workspace } = await makeRuntime(t, model)
  let request = newBot
  if (scenario === 'createTask' || scenario === 'nextPart') {
    const bot = await runtime.run(newBot)
    request = newTask(bot.botId)
    if (scenario === 'nextPart') request = taskAction('nextPart', await runtime.run(request))
  }
  const create = ctx.sessionController.create
  ctx.sessionController.create = async () => { throw new Error('Interrupted before native creation') }
  await assert.rejects(runtime.run(request), { code: 'unavailable' })
  const [reserved] = runtime.snapshot().blockedSessionIds
  assert.ok(reserved && !state.persisted.has(reserved))
  await runtime.close()
  model.evict()
  if (scenario === 'legacy') {
    const pending = Object.values(state.saved.operations).find(op => op.sessionId === reserved)
    delete pending.directoryFingerprint
  } else if (scenario !== 'unchanged') {
    const moved = realpathSync(mkdirSync(join(state.dshHome, 'next-folder'), { recursive: true }))
    ctx.workspaceRegistry.environments.setMainDirectory(workspace.defaultEnvironmentId, moved)
    state.expectedNativeDirectory = moved
  }
  ctx.sessionController.create = create
  const { runtime: restarted } = await makeRuntime(t, model)
  if (scenario === 'unchanged') {
    assert.equal((await restarted.run(request)).sessionId, reserved)
    return
  }
  const before = state.calls.length
  await assert.rejects(restarted.run(request), { code: 'workspace-not-found' })
  assert.equal(state.calls.length, before)
  assert.equal(state.persisted.has(reserved), false)
  await assert.rejects(restarted.run(request), { code: 'conflict' })
  const fresh = await restarted.run({ ...request, requestId: 'after-reselection' })
  assert.equal(state.live.get(fresh.sessionId).header.cwd, state.expectedNativeDirectory ?? state.directory)
}

test('a cold reservation rejects a moved project for a new Bot', async t => {
  await checkColdReservation(t, 'createBot')
})

test('a cold reservation rejects a moved project for a new task', async t => {
  await checkColdReservation(t, 'createTask')
})

test('a cold reservation rejects a moved project for a task continuation', async t => {
  await checkColdReservation(t, 'nextPart')
})

test('a cold reservation resumes with the original directory', async t => {
  await checkColdReservation(t, 'unchanged')
})

test('a cold reservation rejects an unverifiable legacy directory', async t => {
  await checkColdReservation(t, 'legacy')
})

test('a partial native create resumes the reserved ID across a cold restart', async t => {
  const model = fixture()
  const { runtime } = await makeRuntime(t, model)
  model.state.createFailure = true
  await assert.rejects(runtime.run(newBot), { code: 'unavailable' })
  const [reserved] = runtime.snapshot().ownedSessionIds
  assert.deepEqual(runtime.snapshot().bots, [])
  assert.equal((await model.proposeStep(model.state.controllers.get(reserved))).kind, 'reject')
  await runtime.close()
  model.evict()
  const restarted = await makeRuntime(t, model)
  const bot = await restarted.runtime.run(newBot)
  assert.equal(bot.sessionId, reserved)
  assert.deepEqual(model.state.calls, [['create', reserved], ['rename', reserved, newBot.name]])
  assert.equal(model.state.leases, 0)
})

test('a partial native create with a legacy reservation resumes from a verified session header', async t => {
  const model = fixture()
  const { runtime, state } = await makeRuntime(t, model)
  state.createFailure = true
  await assert.rejects(runtime.run(newBot), { code: 'unavailable' })
  const [reserved] = runtime.snapshot().ownedSessionIds
  await runtime.close()
  model.evict()
  const pending = Object.values(state.saved.operations).find(op => op.sessionId === reserved)
  delete pending.directoryFingerprint
  const restarted = await makeRuntime(t, model)
  assert.equal((await restarted.runtime.run(newBot)).sessionId, reserved)
  assert.deepEqual(state.calls, [['create', reserved], ['rename', reserved, newBot.name]])
  assert.equal(state.leases, 0)
})

test('an unexpected native create identity is never adopted or renamed', async t => {
  const { state, runtime } = await makeRuntime(t)
  state.replaceIdentity = true
  await assert.rejects(runtime.run(newBot), { code: 'conflict' })
  await assert.rejects(runtime.run(newBot), { code: 'conflict' })
  assert.equal(runtime.snapshot().bots.length, 0)
  assert.ok(!runtime.snapshot().ownedSessionIds.includes('other-native-session'))
  assert.deepEqual(state.calls.map(([kind]) => kind), ['create'])
})

test('task rollovers preserve the old log, fence in-flight work and refuse stale delivery', async t => {
  const { state, runtime, proposeStep } = await makeRuntime(t)
  const foreground = await runtime.run(newBot)
  const task = await runtime.run(newTask(foreground.botId, { brief: '试两版开场。' }))
  await runtime.run(message(task, 'supplement'))
  const original = structuredClone(state.persisted.get(task.sessionId))
  const oldAgent = state.controllers.get(task.sessionId)
  oldAgent.status = 'running'
  const rotate = taskAction('nextPart', task)
  await assert.rejects(runtime.run(rotate), { code: 'busy' })
  assert.deepEqual(runtime.snapshot().ownedSessionIds, [foreground.sessionId, task.sessionId])
  oldAgent.status = 'idle'
  let entered
  state.beforeSave = async next => {
    if (next.bots[task.botId]?.tasks[0].segments.length === 1) entered = await proposeStep(oldAgent)
  }
  const { sessionId } = await runtime.run(rotate)
  assert.deepEqual(entered, { kind: 'reject' })
  assert.equal((await proposeStep(oldAgent)).kind, 'reject')
  assert.equal((await proposeStep(state.controllers.get(foreground.sessionId))).kind, 'enter')
  assert.deepEqual(state.persisted.get(task.sessionId), original)
  const before = runtime.snapshot().bots[0]
  assert.equal(before.sessionId, foreground.sessionId)
  assert.equal(before.tasks[0].sessionId, sessionId)
  assert.equal(before.tasks[0].segments[0].sessionId, task.sessionId)
  await assert.rejects(runtime.run(message(task, 'stale-send')), { code: 'stale' })
  assert.deepEqual(await runtime.run(message(task, 'supplement')), { sessionId: task.sessionId })
  await runtime.run(taskAction('finishTask', { ...task, sessionId }))
  assert.deepEqual(new Set(runtime.snapshot().blockedSessionIds), new Set([task.sessionId, sessionId]))
  assert.equal(runtime.snapshot().bots[0].tasks[0].status, 'done')
  await assert.rejects(runtime.run(message({ ...task, sessionId }, 'closed-send')), { code: 'stale' })
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'prompt').map(([, input]) => input.sessionId), [task.sessionId, task.sessionId])
})

test('a task can start running during successor provisioning and the same retry completes the rollover', async t => {
  const { state, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const agent = state.controllers.get(task.sessionId)
  state.afterCreate = () => { agent.status = 'running' }
  const rotate = taskAction('nextPart', task)
  await assert.rejects(runtime.run(rotate), { code: 'busy' })
  const [reserved] = runtime.snapshot().blockedSessionIds
  assert.equal(runtime.snapshot().bots[0].tasks[0].sessionId, task.sessionId)
  agent.status = 'idle'
  assert.deepEqual(await runtime.run(rotate), { sessionId: reserved })
  assert.equal(state.calls.filter(([kind]) => kind === 'create').length, 3)
  assert.equal(state.calls.filter(([kind, id]) => kind === 'rename' && id === reserved).length, 1)
})

test('a persisted native inbox keeps the current task open on a cold restart', async t => {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const requestId = 'queued-before-native-stop'
  const content = [{ type: 'text', text: 'Pending native input' }]
  await ctx.sessionController.prompt({ sessionId: task.sessionId, requestId, mode: 'queue', content })
  const old = ctx.sessions.get(task.sessionId)
  await ctx.sessions.flush(old)
  const durable = structuredClone(state.persisted.get(task.sessionId))
  const splice = durable.events.at(-1)
  assert.equal(splice.type, 'agent/inbox/spliced')
  assert.equal(splice.data.target, 'next-turn')
  const agent = ctx.agents.get(task.sessionId)
  agent.inbox.nextTurn = splice.data.inserted
  await assert.rejects(runtime.run(taskAction('finishTask', task)), { code: 'busy' })
  await assert.rejects(runtime.run(taskAction('nextPart', task)), { code: 'busy' })
  await runtime.close()
  model.evict()

  state.projectInbox = observed => {
    assert.deepEqual(observed, durable)
    return { 'next-turn': observed.events.at(-1).data.inserted, 'next-step': [] }
  }
  const { runtime: restarted } = await makeRuntime(t, model)
  await assert.rejects(restarted.run(taskAction('finishTask', task)), { code: 'busy' })
  await assert.rejects(restarted.run(taskAction('nextPart', task)), { code: 'busy' })
  assert.equal(restarted.snapshot().bots[0].tasks[0].status, 'waiting_work')
  assert.deepEqual(restarted.snapshot().ownedSessionIds, [bot.sessionId, task.sessionId])
  assert.deepEqual(restarted.snapshot().blockedSessionIds, [])
  assert.deepEqual(state.persisted.get(task.sessionId), durable)
  assert.equal(ctx.agents.get(task.sessionId), undefined)
  assert.equal(state.leases, 0)
})

test('cold task actions reject while any persisted native inbox is pending', async t => {
  // For each supported inbox lane and nonempty persisted queue, neither closing nor rotating the current task may discard queued work.
  const lane = fc.constantFrom('next-turn', 'next-step')
  const size = fc.integer({ min: 1, max: 4 })
  await fc.assert(fc.asyncProperty(lane, size, async (target, length) => {
    const model = fixture()
    const { state, ctx, append } = model
    const { runtime } = await makeRuntime(t, model)
    const bot = await runtime.run(newBot)
    const task = await runtime.run(newTask(bot.botId))
    const session = ctx.sessions.get(task.sessionId)
    const pending = Array.from({ length }, (_, index) => ({
      id: `native-${index}`, source: { kind: 'user' },
      content: [{ type: 'text', text: `Pending native input ${index}` }],
    }))
    append(session, 'agent/inbox/spliced', { target, start: 0, removedCount: 0, inserted: pending })
    await ctx.sessions.flush(session)
    const durable = structuredClone(state.persisted.get(task.sessionId))
    await runtime.close()
    model.evict()

    state.projectInbox = observed => {
      assert.deepEqual(observed, durable)
      const inserted = observed.events.at(-1).data.inserted
      return target === 'next-turn'
        ? { 'next-turn': inserted, 'next-step': [] }
        : { 'next-turn': [], 'next-step': inserted }
    }
    const { runtime: restarted } = await makeRuntime(t, model)
    try {
      await assert.rejects(restarted.run(taskAction('finishTask', task)), { code: 'busy' })
      await assert.rejects(restarted.run(taskAction('nextPart', task)), { code: 'busy' })
      const current = restarted.snapshot().bots[0].tasks[0]
      assert.equal(current.status, 'waiting_work')
      assert.equal(current.sessionId, task.sessionId)
      assert.deepEqual(state.persisted.get(task.sessionId), durable)
      assert.equal(ctx.agents.get(task.sessionId), undefined)
      assert.equal(state.leases, 0)
    } finally {
      await restarted.close()
    }
  }), { seed: 523, numRuns: 9, examples: [['next-turn', 1]] })
})

test('a cold close fences native admission, respects a newly attached agent, and releases its fence on rejection', async t => {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model)

  state.afterObservation = async (id, mode) => {
    assert.equal(id, task.sessionId)
    assert.equal(mode, 'all')
    const { agent } = await ctx.sessionController.resolveAgent(id)
    await assert.rejects(ctx.sessionController.prompt({ sessionId: id, requestId: 'racing-native-prompt', mode: 'queue', content: [{ type: 'text', text: 'Still a draft' }] }), { code: 'stale' })
    agent.status = 'running'
  }
  const finish = taskAction('finishTask', task)
  await assert.rejects(restarted.run(finish), { code: 'busy' })
  assert.deepEqual(restarted.snapshot().blockedSessionIds, [])
  assert.equal(state.leases, 0)
  state.afterObservation = undefined
  ctx.agents.get(task.sessionId).status = 'idle'
  assert.deepEqual(await ctx.sessionController.prompt({
    sessionId: task.sessionId, requestId: 'prompt-after-rejected-close', mode: 'queue',
    content: [{ type: 'text', text: 'New input after recovery' }],
  }), { accepted: true })
  assert.deepEqual(await restarted.run(finish), { sessionId: task.sessionId })
})

test('the pinned SessionStore rejects a closed Bot input before appending it', async t => {
  const native = new Context()
  t.after(() => native.fiber.dispose())
  await native.plugin(PersistedSessionDataService)
  await native.plugin(SessionStore)

  const model = fixture()
  const fixtureOn = model.ctx.on
  model.ctx.on = (name, listener, options) => name === 'internal/dispatch'
    ? native.on(name, listener, options)
    : fixtureOn(name, listener, options)
  const { runtime, ctx } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  await runtime.run(taskAction('finishTask', task))

  const data = await native.sessionData.create(task.sessionId, {
    cwd: ctx.sessions.get(task.sessionId).header.cwd,
  })
  const session = native.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  const leave = native.sessions.enter(session)
  t.after(async () => { leave(); await data.close() })
  native.sessions.announce(session)

  const fixtureGetSession = ctx.sessions.get
  ctx.sessions.get = id => native.sessions.get(id) ?? fixtureGetSession(id)

  const before = session.seq
  const input = {
    target: 'next-turn',
    start: 0,
    removedCount: 0,
    inserted: [{ id: 'native-closed-prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the draft' }] }],
  }
  assert.throws(() => session.append('agent/inbox/spliced', input), error =>
    error instanceof AggregateError && error.errors.some(cause => cause.code === 'stale'))
  assert.equal(session.seq, before)

  await runtime.close()
  const event = session.append('agent/inbox/spliced', input)
  assert.equal(event.seq, before)
  assert.equal(session.seq, before + 1)
})

test('ending or continuing flushes the old native inbox before committing the task change', async t => {
  for (const action of ['finishTask', 'nextPart']) await t.test(action, async t => {
    const model = fixture()
    const { ctx, state, append } = model
    const { runtime } = await makeRuntime(t, model)
    const bot = await runtime.run(newBot)
    const task = await runtime.run(newTask(bot.botId))
    const session = ctx.sessions.get(task.sessionId)
    const queued = { id: 'previous-native-input', source: { kind: 'user' }, content: [{ type: 'text', text: 'Queued input' }] }
    append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
    await ctx.sessions.flush(session)
    // DSH updateQueue removes input from its live log before the writer drains.
    append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    const failure = new Error('Old native session writer unavailable')
    state.beforeFlush = async writer => { if (writer === session) throw failure }
    const command = taskAction(action, task)
    await assert.rejects(runtime.run(command), error => error.code === 'unavailable' && error.cause === failure)
    assert.equal(runtime.snapshot().bots[0].tasks[0].status, 'waiting_work')
    assert.equal(runtime.snapshot().bots[0].tasks[0].sessionId, task.sessionId)
    assert.ok(!runtime.snapshot().blockedSessionIds.includes(task.sessionId))
    assert.equal(state.persisted.get(task.sessionId).events.at(-1).data.inserted[0].id, queued.id)

    state.beforeFlush = undefined
    state.beforeSave = next => {
      const current = next.bots[bot.botId].tasks[0]
      if (current.status === 'waiting_work' && current.sessionId === task.sessionId) return
      const persisted = state.persisted.get(task.sessionId).events.at(-1)
      assert.equal(persisted.type, 'agent/inbox/spliced')
      assert.equal(persisted.data.removedCount, 1)
      assert.deepEqual(persisted.data.inserted, [])
    }
    const completed = await runtime.run(command)
    assert.deepEqual(await runtime.run(command), completed)
    assert.ok(runtime.snapshot().blockedSessionIds.includes(task.sessionId))
  })
})

test('task state advances only after the full native inbox drain is durable', async t => {
  // For every task close/rotation with a flushed queue and subsequent in-memory drain, a writer error preserves the task and disk log.
  const actions = fc.constantFrom('finishTask', 'nextPart')
  const size = fc.integer({ min: 1, max: 4 })
  await fc.assert(fc.asyncProperty(actions, size, async (action, length) => {
    const { ctx, state, append, runtime } = await makeRuntime(t)
    const bot = await runtime.run(newBot)
    const task = await runtime.run(newTask(bot.botId))
    const session = ctx.sessions.get(task.sessionId)
    const target = 'next-turn'
    const queued = Array.from({ length }, (_, index) => ({
      id: `queued-${index}`, source: { kind: 'user' }, content: [{ type: 'text', text: `Work ${index}` }],
    }))
    append(session, 'agent/inbox/spliced', { target, start: 0, removedCount: 0, inserted: queued })
    await ctx.sessions.flush(session)
    append(session, 'agent/inbox/spliced', { target, start: 0, removedCount: queued.length, inserted: [] })
    const failure = new Error('Native writer rejected the drain')
    state.beforeFlush = async writer => { if (writer === session) throw failure }

    const command = taskAction(action, task)
    try {
      await assert.rejects(runtime.run(command), error => error.code === 'unavailable' && error.cause === failure)
      const current = runtime.snapshot().bots[0].tasks[0]
      assert.equal(current.status, 'waiting_work')
      assert.equal(current.sessionId, task.sessionId)
      assert.deepEqual(state.persisted.get(task.sessionId).events.at(-1).data.inserted, queued)
      state.beforeFlush = undefined
      state.beforeSave = next => {
        const current = Object.values(next.bots).find(entry => entry.id === bot.botId).tasks[0]
        if (current.status === 'waiting_work' && current.sessionId === task.sessionId) return
        assert.equal(state.persisted.get(task.sessionId).events.at(-1).data.removedCount, queued.length)
      }
      const receipt = await runtime.run(command)
      assert.deepEqual(await runtime.run(command), receipt)
      assert.ok(runtime.snapshot().blockedSessionIds.includes(task.sessionId))
    } finally {
      await runtime.close()
    }
  }), { seed: 1523, numRuns: 9, examples: [['finishTask', 1], ['nextPart', 1]] })
})

test('a queued send behind a committing finish returns stale before native admission', async t => {
  const { state, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.beforeSave = async next => {
    if (next.bots[task.botId].tasks[0].status !== 'done') return
    entered.resolve()
    await release.promise
  }
  const finishing = runtime.run(taskAction('finishTask', task))
  await entered.promise
  const sending = assert.rejects(runtime.run(message(task, 'late')), { code: 'stale' })
  release.resolve()
  await finishing
  await sending
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 0)
})

test('finishing and stopping the same paused task keep the winning terminal state across restart', async t => {
  async function checkStopEntry(t, entry) {
    const model = fixture()
    const { state, runtime: initial } = await makeRuntime(t, model)
    const main = await initial.run(newBot)
    const bot = await initial.run({ ...newBot, requestId: 'create-target', name: 'Writer' })
    state.allowDirectProvision = true
    const start = state.rootTools.get('omnimux_bot_start_task').definition
    await start.execute({ title: 'Race', brief: 'Review the draft' }, { agent: state.controllers.get(bot.sessionId), callId: 'task-start' })
    const { id: taskId, sessionId } = initial.snapshot().tasks.find(task => task.title === 'Race')
    const task = { botId: bot.botId, taskId, sessionId }
    const workId = `task:${taskId}`
    initial.scheduler.coordDb.pauseWork(workId, { status: 'paused', reason: 'test-pause' })
    await initial.close()
    model.evict()
    const { runtime } = await makeRuntime(t, model)
    assert.equal(runtime.snapshot().tasks[0].status, 'waiting_work')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    state.beforeSave = async next => {
      if (persistedTask(next, bot.botId, taskId).status !== 'done') return
      entered.resolve()
      await release.promise
    }
    const input = taskAction('finishTask', task)
    const finishing = runtime.run(input)
    await entered.promise
    let cancels = 0
    const live = (await model.ctx.sessionController.resolveAgent(sessionId)).agent
    live.cancel = () => { cancels++ }
    let stopping
    if (entry === 'task route') stopping = stop(runtime, task)
    else if (entry === 'bot route') {
      stopping = runtime.handleHttpRequest({ method: 'POST', subpath: `bots/${bot.botId}/stop`, body: { taskId } })
    } else if (entry === 'bot tool') {
      const agent = (await model.ctx.sessionController.resolveAgent(main.sessionId)).agent
      const tool = state.rootTools.get('omnimux_bot_stop').definition
      stopping = assert.rejects(tool.execute({ bot_id: bot.botId, task_id: taskId }, { agent, callId: 'tool-stop' }), { code: 'conflict' })
    } else {
      const agent = (await model.ctx.sessionController.resolveAgent(bot.sessionId)).agent
      const tool = state.rootTools.get('omnimux_bot_task_stop').definition
      stopping = tool.execute({ task: taskId }, { agent, callId: 'task-tool-stop' })
    }
    release.resolve()
    assert.deepEqual(await finishing, { sessionId })
    const stopped = await stopping
    if (entry === 'task route') assert.deepEqual(stopped, { stopped: false, taskId, sessionId })
    else if (entry === 'bot route') assert.deepEqual(stopped.stoppedSessionIds, [])
    else if (entry === 'task tool') assert.match(stopped, /is already done/u)
    assert.equal(cancels, 0)
    await runtime.close()
    model.evict()
    state.beforeSave = undefined
    const { runtime: restarted } = await makeRuntime(t, model)
    assert.equal(restarted.snapshot().tasks[0].status, 'done')
    assert.equal(restarted.scheduler.coordDb.getWork(workId).status, 'done')
    assert.deepEqual(await restarted.run(input), { sessionId })
  }
  await t.test('task route', t => checkStopEntry(t, 'task route'))
  await t.test('bot route', t => checkStopEntry(t, 'bot route'))
  await t.test('bot tool', t => checkStopEntry(t, 'bot tool'))
  await t.test('task tool', t => checkStopEntry(t, 'task tool'))
})

test('task finish resumes its durable intent after interrupted coordination and after interrupted final save', async t => {
  async function checkInterruptedFinish(t, interruptedStep) {
    const model = fixture()
    const { state, runtime } = await makeRuntime(t, model)
    const bot = await runtime.run(newBot)
    state.allowDirectProvision = true
    const start = state.rootTools.get('omnimux_bot_start_task').definition
    await start.execute({ title: 'Finish', brief: 'Review the draft' }, { agent: state.controllers.get(bot.sessionId), callId: 'task-start' })
    const { id: taskId, sessionId } = runtime.snapshot().tasks[0]
    const input = taskAction('finishTask', { botId: bot.botId, taskId, sessionId })
    const workId = `task:${taskId}`
    const failWrite = () => { throw new Error('Interrupted terminal write') }
    if (interruptedStep === 'coordination') runtime.scheduler.coordDb.settleWork = failWrite
    else state.beforeSave = next => {
      if (persistedTask(next, bot.botId, taskId).status === 'done') failWrite()
    }

    await assert.rejects(runtime.run(input), { code: 'unavailable' })
    assert.ok(runtime.snapshot().blockedSessionIds.includes(sessionId))
    await runtime.close()
    model.evict()
    state.beforeSave = undefined
    const { runtime: restarted } = await makeRuntime(t, model)
    assert.equal(restarted.snapshot().tasks[0].status, 'done')
    assert.equal(restarted.scheduler.coordDb.getWork(workId).status, 'done')
    assert.deepEqual(await restarted.run(input), { sessionId })
  }
  await t.test('coordination', t => checkInterruptedFinish(t, 'coordination'))
  await t.test('task save', t => checkInterruptedFinish(t, 'task save'))
})

test('a scheduler claim defers while the same task is closing instead of failing the work', async t => {
  const { state, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const workId = `task:${task.taskId}`
  const db = runtime.scheduler.coordDb
  db.createWork({ workId, botId: bot.botId, kind: 'task', logicalAddress: workId, sessionId: task.sessionId, status: 'paused', originKind: 'task' })

  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.beforeFlush = async () => { entered.resolve(); await release.promise }
  const finishing = runtime.run(taskAction('finishTask', task))
  await entered.promise
  try {
    db.resumeWork(workId)
    await runtime.scheduler.kickScheduler({ workId })
    assert.equal(db.getWork(workId).status, 'queued')
    assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 0)
  } finally {
    release.resolve()
    await finishing
  }
  assert.equal(db.getWork(workId).status, 'done')
  assert.equal(runtime.snapshot().tasks[0].status, 'done')
})

test('cold startup repairs legacy finish receipts without changing unreceipted history', async t => {
  async function checkLegacyFinish(t, { storedStatus, workStatus, withReceipt, expected }) {
    const model = fixture()
    const { state, runtime } = await makeRuntime(t, model)
    const bot = await runtime.run(newBot)
    const task = await runtime.run(newTask(bot.botId))
    const input = taskAction('finishTask', task)
    const workId = `task:${task.taskId}`
    runtime.scheduler.coordDb.createWork({
      workId, botId: bot.botId, kind: 'task', logicalAddress: workId, sessionId: task.sessionId,
      status: workStatus, originKind: 'task',
    })
    await runtime.close()
    model.evict()
    const priorRevision = state.saved.revision
    persistedTask(state.saved, bot.botId, task.taskId).status = storedStatus
    if (withReceipt) {
      const receipt = {
        action: 'finishTask', stage: 'complete', fingerprint: hash(JSON.stringify(parseInput(input))),
        ...task, logicalAddress: workId,
      }
      state.saved.operations = Object.fromEntries([...Object.entries(state.saved.operations), [hash(input.requestId), receipt]])
    }

    const { runtime: restarted } = await makeRuntime(t, model)
    assert.equal(restarted.scheduler.coordDb.getWork(workId).status, expected)
    assert.equal(restarted.snapshot().tasks[0].status, withReceipt ? expected : storedStatus)
    if (withReceipt) {
      if (expected === 'done') assert.deepEqual(await restarted.run(input), { sessionId: task.sessionId })
      else await assert.rejects(restarted.run(input), { code: 'stale' })
    } else {
      assert.equal(restarted.snapshot().revision, priorRevision)
    }
  }
  await t.test('done task with paused work and a receipt', t => checkLegacyFinish(t, {
    storedStatus: 'done', workStatus: 'paused', withReceipt: true, expected: 'done',
  }))
  await t.test('stopped task with done work and a receipt', t => checkLegacyFinish(t, {
    storedStatus: 'stopped', workStatus: 'done', withReceipt: true, expected: 'done',
  }))
  await t.test('done task with failed work and a receipt', t => checkLegacyFinish(t, {
    storedStatus: 'done', workStatus: 'failed', withReceipt: true, expected: 'failed',
  }))
  await t.test('done task with paused work and no receipt', t => checkLegacyFinish(t, {
    storedStatus: 'done', workStatus: 'paused', withReceipt: false, expected: 'paused',
  }))
})

test('a SQLite stop immediately cancels the original execution even when the task save fails', async t => {
  const { state, runtime, ctx } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const workId = `task:${task.taskId}`
  runtime.scheduler.coordDb.createWork({
    workId, botId: bot.botId, kind: 'task', logicalAddress: workId, sessionId: task.sessionId,
    status: 'running', originKind: 'task',
  })
  const original = state.controllers.get(task.sessionId)
  original.status = 'running'
  let cancels = 0
  original.cancel = () => { cancels++; original.status = 'idle' }
  const jobs = [{ id: 'running-job', status: 'running' }]
  const killed = []
  const originalGet = ctx.get
  ctx.get = service => service === 'jobs' ? {
    list: id => id === task.sessionId ? jobs : [],
    kill: (jobId, sessionId) => { killed.push({ jobId, sessionId }); jobs.length = 0 },
  } : originalGet(service)
  state.beforeSave = () => { throw new Error('Task storage temporarily unavailable') }
  await assert.rejects(stop(runtime, task), { code: 'unavailable' })
  assert.equal(runtime.scheduler.coordDb.getWork(workId).status, 'stopped')
  assert.equal(original.status, 'idle')
  assert.equal(cancels, 1)
  assert.deepEqual(killed, [{ jobId: 'running-job', sessionId: task.sessionId }])
  assert.ok(runtime.snapshot().blockedSessionIds.includes(task.sessionId))
  await assert.rejects(runtime.run(taskAction('nextPart', task)), { code: 'busy' })

  state.beforeSave = undefined
  assert.deepEqual(await stop(runtime, task), { stopped: true, taskId: task.taskId, sessionId: task.sessionId })
  assert.equal(runtime.snapshot().tasks[0].status, 'stopped')
  assert.equal(original.status, 'idle')
  assert.equal(cancels, 1)
  assert.equal(killed.length, 1)
})

test('whole-Bot stop preserves a concurrent SQLite completion and still stops the active sibling', async t => {
  const model = fixture()
  const { state, runtime } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  state.allowDirectProvision = true
  const foreground = state.controllers.get(bot.sessionId)
  const start = state.rootTools.get('omnimux_bot_start_task').definition
  for (const title of ['Completed in SQLite', 'Still active']) {
    await start.execute({ title, brief: 'Review the draft' }, { agent: foreground, callId: title })
  }
  const [doneTask, liveTask] = runtime.snapshot().tasks
  const doneWork = `task:${doneTask.id}`
  const liveWork = `task:${liveTask.id}`
  const cancelled = []
  for (const sessionId of [bot.sessionId, doneTask.sessionId, liveTask.sessionId]) {
    const agent = state.controllers.get(sessionId)
    agent.cancel = () => { cancelled.push(sessionId); agent.status = 'idle' }
  }
  state.controllers.get(liveTask.sessionId).status = 'running'
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  foreground.whenIdle = () => { entered.resolve(); return release.promise }

  const stopping = runtime.handleHttpRequest({ method: 'POST', subpath: `bots/${bot.botId}/stop`, body: { reason: 'Stop the remaining work' } })
  await entered.promise
  const db = runtime.scheduler.coordDb
  try {
    const settled = db.settleWork({ workId: doneWork, outcome: 'done', force: true, summary: 'Finished before the stop' })
    runtime.scheduler.notifyWorkSettled({ outcome: 'done', ...settled })
    assert.equal(db.getWork(doneWork).status, 'done')
    assert.equal(runtime.snapshot().tasks[0].status, 'running')
  } finally {
    release.resolve()
  }

  const receipt = await stopping
  assert.deepEqual(receipt.stoppedSessionIds, [bot.sessionId, liveTask.sessionId])
  assert.deepEqual(cancelled, [bot.sessionId, liveTask.sessionId])
  assert.equal(db.getWork(liveWork).status, 'stopped')
  assert.deepEqual(runtime.snapshot().tasks.map(task => task.status), ['done', 'stopped'])

  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model)
  assert.deepEqual(restarted.snapshot().tasks.map(task => task.status), ['done', 'stopped'])
  assert.equal(restarted.snapshot().bots[0].tasks[0].summary, 'Finished before the stop')
  assert.deepEqual([doneWork, liveWork].map(id => restarted.scheduler.coordDb.getWork(id).status), ['done', 'stopped'])
})

test('whole-Bot stop clears the remaining task and runs final cleanup after a task save fails', async t => {
  async function checkStopFailures(t, cleanupFails) {
    const { state, runtime, ctx } = await makeRuntime(t)
    const bot = await runtime.run(newBot)
    state.allowDirectProvision = true
    const start = state.rootTools.get('omnimux_bot_start_task').definition
    for (const title of ['First task', 'Second task']) {
      await start.execute({ title, brief: 'Review the draft' }, { agent: state.controllers.get(bot.sessionId), callId: title })
    }
    const [first, second] = runtime.snapshot().tasks
    const db = runtime.scheduler.coordDb
    const cancelled = []
    for (const task of [first, second]) {
      const agent = state.controllers.get(task.sessionId)
      agent.status = 'running'
      agent.cancel = () => { cancelled.push(task.sessionId); agent.status = 'idle' }
    }
    const saveFailure = new Error('First task save temporarily unavailable')
    state.beforeSave = next => {
      if (persistedTask(next, bot.botId, first.id).status !== 'stopped') return
      assert.equal(db.getWork(`task:${first.id}`).status, 'stopped')
      state.beforeSave = undefined
      throw saveFailure
    }
    const cleanupFailure = new Error('Foreground job lookup temporarily unavailable')
    const originalGet = ctx.get
    let foregroundCleanupCalls = 0
    ctx.get = service => service === 'jobs' ? {
      list: sessionId => {
        if (sessionId === bot.sessionId && ++foregroundCleanupCalls === 1 && cleanupFails) throw cleanupFailure
        return []
      },
      kill() {},
    } : originalGet(service)
    const stopWhole = () => runtime.handleHttpRequest({
      method: 'POST', subpath: `bots/${bot.botId}/stop`, body: { requestId: 'stop-whole-once' },
    })

    const error = await stopWhole().then(() => undefined, cause => cause)
    assert.deepEqual(cancelled, [first.sessionId, second.sessionId])
    assert.equal(foregroundCleanupCalls, 1)
    assert.equal(error?.code, 'unavailable')
    if (cleanupFails) {
      assert.ok(error.cause instanceof AggregateError)
      assert.deepEqual(error.cause.errors.map(failure => failure.cause ?? failure), [saveFailure, cleanupFailure])
    } else {
      assert.equal(error.cause, saveFailure)
    }
    assert.deepEqual([first, second].map(task => db.getWork(`task:${task.id}`).status), ['stopped', 'stopped'])
    assert.deepEqual(runtime.snapshot().tasks.map(task => task.status), ['running', 'stopped'])
    assert.ok(runtime.snapshot().blockedSessionIds.includes(first.sessionId))

    const receipt = await stopWhole()
    assert.deepEqual(receipt.stoppedSessionIds, [bot.sessionId, first.sessionId])
    assert.deepEqual(runtime.snapshot().tasks.map(task => task.status), ['stopped', 'stopped'])
    assert.deepEqual(cancelled, [first.sessionId, second.sessionId])
    assert.equal(foregroundCleanupCalls, 2)
  }
  await t.test('task store failure', t => checkStopFailures(t, false))
  await t.test('task store and final cleanup failures', t => checkStopFailures(t, true))
})

test('native queue and steer refuse input during close and on cold historical sessions', async t => {
  const model = fixture()
  const { state, runtime, ctx } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const content = [{ type: 'text', text: 'A native composer draft' }]
  const prompt = (sessionId, requestId, mode = 'queue') => ctx.sessionController.prompt({ sessionId, requestId, mode, content })
  assert.deepEqual(await prompt(task.sessionId, 'native-before-close'), { accepted: true })
  await ctx.sessions.flush(ctx.sessions.get(task.sessionId))
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.beforeSave = async next => {
    if (next.bots[task.botId].tasks[0].segments.length === 0) return
    entered.resolve()
    await release.promise
  }
  const rollover = runtime.run(taskAction('nextPart', task))
  await entered.promise
  try {
    await assert.rejects(prompt(task.sessionId, 'native-during-rollover'), { code: 'stale' })
  } finally {
    release.resolve()
    await rollover
  }
  const successor = (await rollover).sessionId
  await assert.rejects(prompt(task.sessionId, 'native-after-rollover', 'steer'), { code: 'stale' })
  const splices = id => ctx.sessions.get(id).events.filter(event => event.type === 'agent/inbox/spliced')
  assert.equal(splices(task.sessionId).length, 1)
  assert.deepEqual(await prompt(successor, 'native-current'), { accepted: true })
  assert.deepEqual(await prompt(bot.sessionId, 'native-foreground'), { accepted: true })
  await runtime.close()
  model.evict()
  await makeRuntime(t, model)
  await assert.rejects(prompt(task.sessionId, 'native-cold-history'), { code: 'stale' })
  assert.deepEqual(splices(task.sessionId).map(event => event.data.inserted[0].source.rpcId), ['native-before-close'])
})

const EXPLICIT_SEND_TIMEOUT_MS = 85

async function withSendTestDeadline(promise) {
  let timeout
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Explicit send or independent Bot write remained blocked on native I/O')), 1800)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

function sendOperation(saved, requestId, panel = false) {
  const key = panel ? hash(JSON.stringify(['sendTask', undefined, requestId])) : hash(requestId)
  return Object.entries(saved.operations).find(([id]) => id === key)?.[1]
}

async function checkHeldWriter(t, mode) {
  const model = fixture()
  const options = { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS }
  const { state, runtime, append } = await makeRuntime(t, model, options)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const sessionId = mode === 'foreground' ? bot.sessionId : task.sessionId
  const agent = state.controllers.get(sessionId)
  const requestId = 'held-writer'
  const body = mode === 'panel' ? { requestId, text: 'Check the result.' } : {
    ...message(task, requestId),
    ...(mode === 'foreground' ? { expectedSessionId: sessionId, logicalAddress: 'foreground:' + bot.botId } : {}),
  }
  const send = (target, requestSignal) => target.handleHttpRequest({
    method: 'POST', subpath: mode === 'panel' ? 'tasks/' + task.taskId + '/send' : 'actions',
    body, signal: requestSignal,
  })
  let steers = 0
  if (mode === 'panel') {
    agent.steer = msg => {
      steers++
      append(agent.session, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [msg] })
    }
  }
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const drained = Promise.withResolvers()
  state.beforeFlush = async session => {
    if (session !== agent.session) return
    entered.resolve()
    await release.promise
    drained.resolve()
  }
  const client = new AbortController()
  const sending = send(runtime, client.signal).then(result => ({ result }), error => ({ error }))
  let independent, repeated
  try {
    await withSendTestDeadline(entered.promise)
    client.abort()
    independent = runtime.run({ ...newBot, requestId: 'independent-write', name: 'Independent' })
    repeated = send(runtime).then(result => ({ result }), error => ({ error }))
    assert.equal((await withSendTestDeadline(sending)).error?.code, 'unknown-delivery')
    assert.ok((await withSendTestDeadline(independent)).botId)
    assert.equal((await withSendTestDeadline(repeated)).error?.code, 'unknown-delivery')
    assert.equal(sendOperation(state.saved, requestId, mode === 'panel').stage, 'dispatching')
    assert.equal(state.leases, 0)
    assert.equal(state.persisted.get(sessionId).events.filter(event => event.type === 'agent/inbox/spliced').length, 0)
    assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length + steers, 1)
  } finally {
    release.resolve()
    await Promise.allSettled([sending, independent, repeated])
    state.beforeFlush = undefined
  }
  await drained.promise
  await new Promise(setImmediate)
  assert.equal(state.persisted.get(sessionId).events.filter(event => event.type === 'agent/inbox/spliced').length, 1)
  assert.equal(sendOperation(state.saved, requestId, mode === 'panel').stage, 'dispatching', 'a late flush cannot complete the timed-out request')
  const next = mode === 'foreground' ? undefined : await runtime.run(taskAction('nextPart', task))
  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model, options)
  const expected = mode === 'panel' ? task : { sessionId }
  assert.deepEqual(await send(restarted), expected)
  assert.deepEqual(await send(restarted), expected)
  assert.equal(sendOperation(state.saved, requestId, mode === 'panel').stage, 'complete')
  if (next) assert.equal(restarted.snapshot().bots.find(item => item.id === bot.botId).tasks[0].sessionId, next.sessionId)
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length + steers, 1)
  assert.equal(state.leases, 0)
}

test('explicit delivery deadline releases a held writer for foreground', { timeout: 6000 }, t => checkHeldWriter(t, 'foreground'))
test('explicit delivery deadline releases a held writer for task', { timeout: 6000 }, t => checkHeldWriter(t, 'task'))
test('explicit delivery deadline releases a held writer for panel', { timeout: 6000 }, t => checkHeldWriter(t, 'panel'))

async function checkTaskBrief(t, accepted) {
  const model = fixture()
  const options = { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS }
  const { state, runtime } = await makeRuntime(t, model, options)
  const bot = await runtime.run(newBot)
  const request = newTask(bot.botId, { brief: 'Review the draft.' })
  const release = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const hold = () => {
    entered.resolve()
    return release.promise
  }
  if (accepted) {
    state.beforeFlush = session => {
      if (session.events.some(event => event.type === 'agent/inbox/spliced')) return hold()
    }
  } else {
    state.beforePrompt = hold
  }
  const sending = runtime.run(request).catch(error => error)
  try {
    await withSendTestDeadline(entered.promise)
    assert.equal((await withSendTestDeadline(sending)).code, 'unknown-delivery')
    assert.equal(runtime.snapshot().bots[0].tasks.length, 1)
  } finally {
    state.beforeFlush = undefined
    state.beforePrompt = undefined
    release.resolve()
    await sending
  }
  await new Promise(setImmediate)
  const task = runtime.snapshot().bots[0].tasks[0]
  const events = state.live.get(task.sessionId).events
  assert.equal(events.filter(event => event.type === 'agent/inbox/spliced').length, accepted ? 1 : 0)
  const calls = state.calls.filter(([kind]) => kind === 'prompt').length
  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model, options)
  for (const attempt of [1, 2]) {
    if (accepted) {
      assert.deepEqual(await restarted.run(request), { botId: bot.botId, taskId: task.id, sessionId: task.sessionId })
    } else {
      await assert.rejects(restarted.run(request), { code: 'unknown-delivery' })
    }
    assert.equal(restarted.snapshot().bots[0].tasks.length, 1, 'single task on attempt ' + attempt)
    assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, calls)
  }
}

test('explicit delivery verifies the original task brief after restart', { timeout: 5000 }, t => checkTaskBrief(t, true))
test('explicit delivery never resends an unconfirmed task brief after restart', { timeout: 5000 }, t => checkTaskBrief(t, false))

async function checkLateResult(t, phase) {
  const { state, runtime } = await makeRuntime(t, fixture(), { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS })
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const request = message(task, 'stalled-' + phase)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const stall = async sid => {
    if (sid !== task.sessionId) return
    entered.resolve()
    await release.promise
  }
  if (phase === 'prompt') state.afterPrompt = input => stall(input.sessionId)
  else state.afterObservation = stall
  let originalFlushes = 0
  state.beforeFlush = session => {
    if (session.header.id === task.sessionId) originalFlushes++
  }
  const sending = runtime.run(request).then(result => ({ result }), error => ({ error }))
  try {
    await withSendTestDeadline(entered.promise)
    assert.equal((await withSendTestDeadline(sending)).error?.code, 'unknown-delivery')
    assert.equal(sendOperation(state.saved, request.requestId).stage, 'dispatching')
    // The original prompt was already admitted. Only its reply is late.
    assert.equal(state.live.get(task.sessionId).events.filter(event => event.type === 'agent/inbox/spliced').length, 1)
  } finally {
    release.resolve()
    await sending
    state.afterPrompt = undefined
    state.afterObservation = undefined
  }
  await new Promise(setImmediate)
  assert.equal(state.leases, 0)
  assert.equal(originalFlushes, 0, 'expired proof cannot start a new writer flush')
  assert.equal(sendOperation(state.saved, request.requestId).stage, 'dispatching')
  assert.deepEqual(await runtime.run(request), { sessionId: task.sessionId })
  assert.equal(originalFlushes, 1)
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
}

test('explicit delivery deadline ignores a late prompt result', { timeout: 5000 }, t => checkLateResult(t, 'prompt'))
test('explicit delivery deadline ignores a late observation result', { timeout: 5000 }, t => checkLateResult(t, 'observation'))

test('explicit delivery cannot start a late foreground prompt after stopping the Bot', { timeout: 5_000 }, async t => {
  const { runtime, state } = await makeRuntime(t, fixture(), { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS })
  const bot = await runtime.run(newBot)
  const agent = state.controllers.get(bot.sessionId)
  agent.cancel = t.mock.fn()
  const request = {
    action: 'send', requestId: 'late-foreground', botId: bot.botId, text: 'Check status.',
    logicalAddress: 'foreground:' + bot.botId, expectedSessionId: bot.sessionId,
  }
  const release = Promise.withResolvers()
  const entered = Promise.withResolvers()
  state.beforePrompt = () => {
    entered.resolve()
    return release.promise
  }
  const sending = runtime.run(request).catch(error => error)
  try {
    await withSendTestDeadline(entered.promise)
    assert.equal((await withSendTestDeadline(sending)).code, 'unknown-delivery')
    await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
    await runtime.handleHttpRequest({ method: 'POST', subpath: 'bots/' + bot.botId + '/stop', body: {} })
    assert.equal(agent.cancel.mock.callCount(), 1)
  } finally {
    state.beforePrompt = undefined
    release.resolve()
    await sending
  }
  await new Promise(setImmediate)
  const inserts = () => agent.session.events.filter(event => event.type === 'agent/inbox/spliced')
  assert.equal(inserts().length, 0)
  await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
  await runtime.run({ ...request, requestId: 'new-foreground' })
  assert.equal(inserts().length, 1)
})

test('explicit delivery still blocks late foreground inserts after runtime close', { timeout: 5000 }, async t => {
  const { runtime, state } = await makeRuntime(t, fixture(), { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS })
  const bot = await runtime.run(newBot)
  const session = state.live.get(bot.sessionId)
  const release = Promise.withResolvers()
  const entered = Promise.withResolvers()
  state.beforePrompt = () => {
    entered.resolve()
    return release.promise
  }
  const sending = runtime.run({
    action: 'send', requestId: 'closing-foreground', botId: bot.botId, text: 'Check status.',
    logicalAddress: 'foreground:' + bot.botId, expectedSessionId: bot.sessionId,
  }).catch(error => error)
  try {
    await withSendTestDeadline(entered.promise)
    assert.equal((await withSendTestDeadline(sending)).code, 'unknown-delivery')
    await withSendTestDeadline(runtime.close())
  } finally {
    release.resolve()
    await sending
  }
  await new Promise(setImmediate)
  assert.equal(session.events.filter(event => event.type === 'agent/inbox/spliced').length, 0)
  assert.equal(state.handlers.get('internal/dispatch').size, 0)
})

test('explicit delivery fences outstanding prompts across Cordis plugin disposal', { timeout: 5000 }, async t => {
  const host = new Context()
  t.after(() => host.fiber.dispose())
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const attempted = []
  const inserted = []
  const service = host.plugin({
    name: 'controller',
    apply(ctx) {
      ctx.provide('sessionController', {
        async prompt({ sessionId, requestId }) {
          attempted.push(requestId)
          await (requestId === 'first' ? first.promise : second.promise)
          const message = { source: { kind: 'user', rpcId: requestId } }
          host.emit('session/event', { id: sessionId }, { type: 'agent/inbox/spliced', data: { inserted: [message] } })
          inserted.push(requestId)
        },
      })
    },
  })
  await service
  let send
  const fiber = host.plugin({
    name: 'sender',
    inject: ['sessionController'],
    apply(ctx) {
      send = requestId => deliver(ctx, { sessionId: 'original', requestId, text: 'Status', timeoutMs: EXPLICIT_SEND_TIMEOUT_MS })
    },
  })
  await fiber
  try {
    await withSendTestDeadline(Promise.all(['first', 'second'].map(id => assert.rejects(send(id), { code: 'unknown-delivery' }))))
    assert.deepEqual(attempted, ['first', 'second'])
    await fiber.dispose()
  } finally {
    first.resolve()
    await new Promise(setImmediate)
    second.resolve()
    await new Promise(setImmediate)
  }
  assert.deepEqual(inserted, [])
})

test('explicit delivery deadline fences a task panel admission after a late attach', { timeout: 5_000 }, async t => {
  const model = fixture()
  const { ctx, state, runtime, evict } = await makeRuntime(t, model, { deliveryTimeoutMs: EXPLICIT_SEND_TIMEOUT_MS })
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  evict()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const resolve = ctx.sessionController.resolveAgent
  ctx.sessionController.resolveAgent = async id => {
    if (id === task.sessionId) {
      entered.resolve()
      await release.promise
    }
    return resolve(id)
  }
  const body = { requestId: 'late-attach', text: 'Review the latest draft.' }
  const sending = followUp(runtime, task, body).then(result => ({ result }), error => ({ error }))
  try {
    await withSendTestDeadline(entered.promise)
    assert.equal((await withSendTestDeadline(sending)).error?.code, 'unknown-delivery')
  } finally {
    release.resolve()
    await sending
    ctx.sessionController.resolveAgent = resolve
  }
  await new Promise(setImmediate)
  assert.equal(state.controllers.get(task.sessionId).session.events.filter(event => event.type === 'agent/inbox/spliced').length, 0)
  assert.equal((await followUp(runtime, task, body).catch(error => error)).code, 'unknown-delivery')
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 0)
})

test('Bot creation does not drop an untracked welcome brief at the explicit delivery deadline', { timeout: 5000 }, async t => {
  const { state, runtime, ctx } = await makeRuntime(t, fixture())
  state.allowDirectProvision = true
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const warnings = []
  ctx.logger.warn = message => warnings.push(message)
  state.beforePrompt = () => {
    entered.resolve()
    return release.promise
  }
  const request = { ...newBot, brief: 'Review the draft.' }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const creating = runtime.run(request)
  try {
    await Promise.race([entered.promise, creating.then(() => assert.fail('missing initial brief'))])
    t.mock.timers.tick(15_001)
    await new Promise(setImmediate)
  } finally {
    release.resolve()
  }
  const bot = await creating
  await new Promise(setImmediate)
  const events = state.live.get(bot.sessionId).events
  assert.equal(events.filter(event => event.type === 'agent/inbox/spliced').length, 1)
  assert.deepEqual(warnings, [])
  assert.deepEqual(await runtime.run(request), bot)
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
})

test('explicit delivery uses one deadline across prompt, observation and flush', { timeout: 3_000 }, async t => {
  const { state, runtime } = await makeRuntime(t, fixture(), { deliveryTimeoutMs: 100 })
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const phases = Array.from({ length: 3 }, () => ({ entered: Promise.withResolvers(), release: Promise.withResolvers() }))
  const waitForRelease = phase => {
    phase.entered.resolve()
    return phase.release.promise
  }
  state.beforePrompt = () => waitForRelease(phases[0])
  state.afterObservation = () => waitForRelease(phases[1])
  state.beforeFlush = () => waitForRelease(phases[2])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let outcome
  const request = message(task, 'combined-deadline')
  const sending = runtime.run(request).then(result => { outcome = { result } }, error => { outcome = { error } })
  try {
    for (const phase of phases.slice(0, 2)) {
      await phase.entered.promise
      t.mock.timers.tick(40)
      phase.release.resolve()
    }
    await phases[2].entered.promise
    t.mock.timers.tick(19)
    await new Promise(setImmediate)
    assert.equal(outcome, undefined)
    t.mock.timers.tick(1)
    await new Promise(setImmediate)
    assert.equal(outcome?.error?.code, 'unknown-delivery')
    assert.equal(outcome.error.cause?.name, 'TimeoutError')
    assert.equal(sendOperation(state.saved, request.requestId).stage, 'dispatching')
    assert.equal(state.leases, 0)
  } finally {
    for (const phase of phases) phase.release.resolve()
    await sending
  }
})

test('an unflushed delivery keeps its original route and returns a receipt from the cold log', async t => {
  const model = fixture()
  const { state, runtime, ctx } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const request = message(task, 'lost-flush')
  state.flushFailure = true
  await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
  state.flushFailure = false
  // Native background persistence lands after the caller's flush failed.
  await ctx.sessions.flush(ctx.sessions.get(task.sessionId))
  const next = await runtime.run(taskAction('nextPart', task))
  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model)
  assert.deepEqual(await restarted.run(request), { sessionId: task.sessionId })
  assert.equal(restarted.snapshot().bots[0].tasks[0].sessionId, next.sessionId)
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
  assert.equal(state.leases, 0)
})

test('a missing post-crash admission stays unknown and cannot reroute to a replacement', async t => {
  const model = fixture()
  const { state, runtime } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const request = message(task, 'uncertain')
  state.flushFailure = true
  await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
  await runtime.close()
  model.evict()
  state.flushFailure = false
  const { runtime: restarted } = await makeRuntime(t, model)
  await restarted.run(taskAction('nextPart', task))
  await assert.rejects(restarted.run(request), { code: 'unknown-delivery' })
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
  await assert.rejects(restarted.run({ ...request, text: 'changed' }), { code: 'conflict' })
})

test('HTTP task follow-up recovers its original native admission without queueing the draft twice', async t => {
  async function checkRetry(t, steer) {
    const model = fixture()
    const { state, runtime, ctx, append } = await makeRuntime(t, model)
    const bot = await runtime.run(newBot)
    const task = await runtime.run(newTask(bot.botId))
    const original = state.controllers.get(task.sessionId)
    let nativeCalls = 0
    const receive = msg => {
      nativeCalls++
      append(original.session, 'agent/inbox/spliced', { target: steer ? 'next-step' : 'next-turn', start: 0, inserted: [msg] })
    }
    if (steer) original.steer = receive
    else original.followup = receive
    const body = { text: 'Compare both drafts.', requestId: 'same-follow-up', steer }
    if (steer) state.flushFailure = true
    else state.beforeFlush = () => { throw new Error('Writer interrupted after admission') }
    await assert.rejects(followUp(runtime, task, body), { code: 'unknown-delivery' })
    assert.equal(state.persisted.get(task.sessionId).events.filter(e => e.type === 'agent/inbox/spliced').length, 0)
    await assert.rejects(followUp(runtime, task, body), { code: 'unknown-delivery' })
    assert.equal(nativeCalls, 1)
    await assert.rejects(followUp(runtime, task, { ...body, text: 'Wrong draft.' }), { code: 'conflict' })
    state.flushFailure = false
    state.beforeFlush = undefined
    await ctx.sessions.flush(original.session)
    const next = await runtime.run(taskAction('nextPart', task))
    await runtime.close()
    model.evict()
    const { runtime: restarted } = await makeRuntime(t, model)
    assert.deepEqual(await followUp(restarted, task, body), task)
    assert.equal(state.persisted.get(task.sessionId).events.filter(e => e.type === 'agent/inbox/spliced').length, 1)
    assert.deepEqual(await followUp(restarted, task, { ...body, requestId: 'new-follow-up' }), { ...task, sessionId: next.sessionId })
    assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
  }
  await t.test('steer', t => checkRetry(t, true))
  await t.test('queue', t => checkRetry(t, false))
})

test('cold coordination recovery does not enqueue a follow-up without the original native evidence', async t => {
  const model = fixture()
  const { state, runtime, append } = await makeRuntime(t, model)
  const bot = await runtime.run(newBot)
  state.allowDirectProvision = true
  const start = state.rootTools.get('omnimux_bot_start_task').definition
  await start.execute({ title: 'Follow up', brief: 'Review the draft' }, { agent: state.controllers.get(bot.sessionId), callId: 'task-start' })
  const { id: taskId, sessionId } = runtime.snapshot().tasks[0]
  const task = { botId: bot.botId, taskId, sessionId }
  const original = state.controllers.get(sessionId)
  original.steer = msg => append(original.session, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [msg] })
  const body = { text: 'Compare both drafts.', requestId: 'unknown-follow-up' }
  state.flushFailure = true
  await assert.rejects(followUp(runtime, task, body), { code: 'unknown-delivery' })
  const workId = `task:${taskId}`
  assert.match(runtime.scheduler.coordDb.getWork(workId).activeDeliveryKey, /^task-follow-up:/u)
  await runtime.close()
  model.evict()
  state.flushFailure = false

  const { runtime: restarted } = await makeRuntime(t, model)
  assert.equal(restarted.scheduler.coordDb.getWork(workId).status, 'needs_verification')
  await assert.rejects(followUp(restarted, task, body), { code: 'unknown-delivery' })
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1, 'only the original task brief reached the controller')
  assert.equal(restarted.scheduler.coordDb.listInbox(workId).filter(message => message.kind === 'revise').length, 1)
})

test('acceptance after a lost RPC response needs the matching native payload to be flushed', async t => {
  const { state, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  state.promptFailure = true
  assert.deepEqual(await runtime.run(message(task, 'lost-ack')), { sessionId: task.sessionId })
  state.promptFailure = false
  state.forcePromptContent = [{ type: 'text', text: 'An unrelated native prompt' }]
  const request = message(task, 'wrong-payload')
  await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
  await assert.rejects(runtime.run(request), { code: 'unknown-delivery' })
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 2)
})

test('an unknown durable write quarantines the runtime and its current Bot sessions', async t => {
  const { state, runtime, proposeStep } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  state.beforeSave = () => { throw Object.assign(new Error('Storage check failed'), { code: 'unknown-state' }) }
  await assert.rejects(runtime.run(taskAction('finishTask', task)), { code: 'unavailable' })
  assert.throws(runtime.snapshot, { code: 'unavailable' })
  await assert.rejects(runtime.run(message(task, 'after-storage-error')), { code: 'unavailable' })
  assert.deepEqual(await proposeStep(state.controllers.get(task.sessionId)), { kind: 'reject' })
})

test('a client disconnect after admission starts cannot cancel work or duplicate it', async t => {
  const { state, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const controller = new AbortController()
  const request = message(task, 'disconnect')
  state.beforePrompt = () => { controller.abort() }
  assert.deepEqual(await runtime.run(request, controller.signal), { sessionId: task.sessionId })
  assert.deepEqual(await runtime.run(request), { sessionId: task.sessionId })
  await assert.rejects(runtime.run(message(task, 'already-aborted'), controller.signal), { name: 'AbortError' })
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
})

test('a Bot start-task tool is scoped, authority-bound, idempotent, and disposed on close', async t => {
  const { state, runtime } = await makeRuntime(t)
  const foreground = await runtime.run(newBot)
  state.allowDirectProvision = true
  const agent = state.controllers.get(foreground.sessionId)
  const [prompt] = agent.prompts
  assert.match(prompt.text({ session: agent.session }), /内容运营/u)
  assert.equal(prompt.text({ session: { header: { id: agent.id } } }), '')
  const { definition, options } = state.rootTools.get('omnimux_bot_start_task')
  assert.equal(options.when({ agent }), true)
  assert.equal(options.when({ agent: { id: agent.id } }), false)
  assert.equal(options.when({ agent: { id: 'unrelated-session' } }), false)
  const args = { title: '镜头交接', brief: '汇总两版开场' }
  const exec = { agent, callId: 'first-tool-call', signal: new AbortController().signal }
  await assert.rejects(definition.execute(args, { ...exec, agent: undefined }), { code: 'stale' })
  const first = await definition.execute(args, exec)
  assert.equal(typeof first, 'string')
  assert.match(first, /镜头交接/u)
  assert.deepEqual(await definition.execute(args, exec), first)
  const tasks = runtime.snapshot().tasks.filter(task => task.botId === foreground.botId)
  assert.equal(tasks.length, 1)
  const task = tasks[0]
  const taskAgent = state.controllers.get(task.sessionId)
  assert.deepEqual([...taskAgent.tools.keys()], [])
  assert.equal(options.when({ agent: taskAgent }), false)
  assert.match([...taskAgent.prompts][0].text({ session: taskAgent.session }), /镜头交接/u)
  assert.equal(state.calls.filter(([kind]) => kind === 'prompt').length, 1)
  await assert.rejects(runtime.run(newTask(foreground.botId, { requestId: 'tool:reserved' })), { code: 'invalid' })
  await runtime.close()
  assert.equal(state.closes, 1)
  assert.equal(agent.tools.size, 0)
  assert.equal(state.rootTools.size, 0)
  assert.equal(taskAgent.prompts.size, 0)
  for (const handlers of state.handlers.values()) assert.equal(handlers.size, 0)
})

test('fg-handoff migrates createBot operations, allowSeeded supports cold forked sessions, peer ask_back yields cleanly, and startTask SIGKILL replays brief', async t => {
  const model = fixture()
  const { state, ctx } = model
  let forkSeq = 0
  ctx.sessionController.fork = async ({ sessionId }) => {
    const src = state.live.get(sessionId) ?? state.persisted.get(sessionId)
    const forkedId = `forked-seed-${++forkSeq}`
    const forked = {
      id: forkedId,
      header: { id: forkedId, cwd: src?.header?.cwd ?? state.directory, isSeeded: true },
      events: structuredClone(src?.events ?? []),
    }
    state.persisted.set(forkedId, structuredClone(forked))
    state.live.set(forkedId, forked)
    const agent = {
      id: forkedId,
      session: forked,
      status: 'idle',
      inbox: {
        nextTurn: [],
        nextStep: [],
        remove(id) {
          const idx = this.nextTurn.findIndex(m => m.id === id)
          if (idx === -1) return false
          this.nextTurn.splice(idx, 1)
          return true
        },
      },
      cancel() {},
      whenIdle: async () => {},
    }
    state.controllers.set(forkedId, agent)
    for (const fn of state.handlers.get('agent/created') ?? []) fn({ agent })
    return { sessionId: forkedId }
  }
  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of state.handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of state.handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const { runtime } = await makeRuntime(t, model)

  // 1. Create Main & Worker Bots via runtime.run (populates state.operations)
  const mainBot = await runtime.run({ action: 'createBot', requestId: 'cb-main', name: 'MainBot', workspaceId: 'workspace-fixture' })
  const workerBot = await runtime.run({ action: 'createBot', requestId: 'cb-worker', name: 'WorkerBot', workspaceId: 'workspace-fixture' })
  state.allowDirectProvision = true

  // 2. Manual POST /omnimux/bots/fg-handoff on a created Bot (P6B1) -> succeeds and allows send on cold forked foreground
  const fgHandoff = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'fg-handoff',
    body: { botId: mainBot.botId, expectedSessionId: mainBot.sessionId, operationId: 'manual-fg-1' },
  })
  assert.equal(fgHandoff.moved, true)
  const mainForkSid = fgHandoff.sessionId
  assert.equal(state.persisted.get(mainForkSid).header.isSeeded, true)

  // Evict live agents -> cold forked foreground session works with runtime.run({ action: 'send' }) (P6B2)
  model.evict()
  await runtime.run({
    action: 'send',
    requestId: 'send-seeded-fg',
    botId: mainBot.botId,
    logicalAddress: `foreground:${mainBot.botId}`,
    expectedSessionId: mainForkSid,
    text: 'Continue in forked foreground',
  })

  // 3. start_task (<= 60% fork -> isSeeded: true) works after cold agent eviction for send, nextPart, finishTask (P6B2)
  const startTaskDef = state.rootTools.get('omnimux_bot_start_task').definition
  await ctx.sessionController.resolveAgent(mainForkSid)
  const mainFgAgent = state.controllers.get(mainForkSid)
  for (const sess of [state.live.get(mainForkSid), state.persisted.get(mainForkSid)]) {
    sess.events.push(
      { seq: sess.events.length, type: 'user/message', data: { content: [{ type: 'text', text: 'Prep' }], source: { kind: 'user' } } },
      { seq: sess.events.length + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Ready' }] }, usage: { inputTokens: 1000 } } },
      { seq: sess.events.length + 2, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    )
  }
  const startedStr = await startTaskDef.execute({ title: 'Seeded Task', brief: 'Verify seeded lifecycle' }, { agent: mainFgAgent, callId: 'call-seed-task' })
  assert.match(startedStr, /forked chat context/)
  const seededTask = runtime.snapshot().tasks.find(tk => tk.title === 'Seeded Task')
  assert.equal(state.persisted.get(seededTask.sessionId).header.isSeeded, true)

  model.evict()
  await runtime.run({
    action: 'send',
    requestId: 'send-seeded-task',
    botId: mainBot.botId,
    logicalAddress: `task:${seededTask.id}`,
    expectedSessionId: seededTask.sessionId,
    text: 'Follow up on seeded task',
  })
  model.evict()
  const rolled = await runtime.run({
    action: 'nextPart',
    requestId: 'next-seeded-task',
    botId: mainBot.botId,
    taskId: seededTask.id,
    expectedSessionId: seededTask.sessionId,
  })
  assert.notEqual(rolled.sessionId, seededTask.sessionId)
  model.evict()
  await runtime.run({
    action: 'finishTask',
    requestId: 'finish-seeded-task',
    botId: mainBot.botId,
    taskId: seededTask.id,
    expectedSessionId: rolled.sessionId,
  })
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === seededTask.id).status, 'done')

  // 4. Peer delegation #W1 -> auto fg-handoff via agent/inbox/inserted -> ask_back -> answer_work -> completion (Finding 1 + P6B1)
  await ctx.sessionController.resolveAgent(mainForkSid)
  await ctx.sessionController.resolveAgent(workerBot.sessionId)
  const workerAgent = state.controllers.get(workerBot.sessionId)
  workerAgent.inbox.remove = function remove(id) {
    const idx = this.nextTurn.findIndex(m => m.id === id)
    if (idx === -1) return false
    this.nextTurn.splice(idx, 1)
    return true
  }
  const delegateDef = state.rootTools.get('omnimux_bot_delegate').definition
  const askBackDef = state.rootTools.get('omnimux_bot_ask_back').definition
  const answerDef = state.rootTools.get('omnimux_bot_answer_work').definition

  const delOut = await delegateDef.execute(
    { to: 'WorkerBot', goal: 'Compute report', deliver_to: 'me', request_id: 'del-w1' },
    { agent: state.controllers.get(mainForkSid), callId: 'c-del-w1' },
  )
  assert.match(delOut, /Delegated work #W/)
  const w1 = runtime.snapshot().works.find(w => w.toBotId === workerBot.botId)
  assert.ok(w1)

  const oldWorkerSid = workerBot.sessionId
  const workerSess = state.live.get(oldWorkerSid)
  emitEvent(workerSess, 'turn/start', { turn: 1 })
  emitEvent(workerSess, 'user/message', { source: { kind: 'omnimux-bots', role: 'request', coordWorkId: w1.workId } })
  runtime.scheduler.noteTurnInfo(oldWorkerSid, { kind: 'omnimux-bots', role: 'request', coordWorkId: w1.workId })

  // User inserts message into worker's foreground while #W1 is running -> triggers auto fg-handoff
  const userMsg = { id: 'usr-msg-1', role: 'user', content: [{ type: 'text', text: 'User chat while busy' }], source: { kind: 'user', rpcId: 'rpc-usr-1' } }
  workerAgent.inbox.nextTurn.push(userMsg)
  for (const fn of state.handlers.get('agent/inbox/inserted') ?? []) fn({ agent: workerAgent, message: userMsg })
  await new Promise(resolve => setTimeout(resolve, 30))

  const workerAfterHandoff = runtime.snapshot().bots.find(b => b.id === workerBot.botId)
  assert.notEqual(workerAfterHandoff.sessionId, oldWorkerSid)
  const newWorkerFgSid = workerAfterHandoff.sessionId
  assert.equal(workerAgent.inbox.nextTurn.length, 0)
  assert.ok(state.calls.some(([kind, p]) => kind === 'prompt' && p.sessionId === newWorkerFgSid && p.content[0].text === 'User chat while busy'))
  const movedTask = workerAfterHandoff.tasks.find(tk => tk.sessionId === oldWorkerSid)
  assert.equal(movedTask.workId, w1.workId)

  // #W1 calls ask_back -> turn/end must park movedTask in waiting_work (NOT done/blocked!)
  let concluded = false
  await askBackDef.execute(
    { question: 'Need format preference?' },
    { agent: workerAgent, callId: 'c-ask-w1', concludeTurn() { concluded = true } },
  )
  assert.equal(concluded, true)
  emitEvent(workerSess, 'turn/end', { reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 20))

  const movedAfterAsk = runtime.snapshot().tasks.find(tk => tk.id === movedTask.id)
  assert.equal(movedAfterAsk.status, 'waiting_work')
  assert.equal(runtime.snapshot().blockedSessionIds.includes(oldWorkerSid), false)
  assert.equal(runtime.scheduler.coordDb.getWork(w1.workId).status, 'waiting')

  // Caller answers -> #W1 resumes on oldWorkerSid and completes without leaking into newWorkerFgSid
  const callsBeforeAnswer = state.calls.filter(([kind, p]) => kind === 'prompt' && p.sessionId === newWorkerFgSid).length
  await answerDef.execute({ work_id: w1.ref, answer: 'Use markdown' }, { agent: state.controllers.get(mainForkSid), callId: 'c-ans-w1' })
  assert.ok(state.calls.some(([kind, p]) => kind === 'prompt' && p.sessionId === oldWorkerSid && /Use markdown/.test(p.content[0].text)))
  emitEvent(workerSess, 'turn/start', { turn: 2 })
  emitEvent(workerSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'Final markdown report' }] } })
  emitEvent(workerSess, 'turn/end', { reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === movedTask.id).status, 'done')
  assert.equal(runtime.scheduler.coordDb.getWork(w1.workId).status, 'done')
  const callsAfterComplete = state.calls.filter(([kind, p]) => kind === 'prompt' && p.sessionId === newWorkerFgSid).length
  assert.equal(callsAfterComplete, callsBeforeAnswer)

  // New forked foreground session remains usable for send
  await runtime.run({
    action: 'send',
    requestId: 'send-after-fg-handoff',
    botId: workerBot.botId,
    logicalAddress: `foreground:${workerBot.botId}`,
    expectedSessionId: newWorkerFgSid,
    text: 'Follow up in new worker chat',
  })

  // 5. startTask SIGKILL before initial JSONL persistence replays brief on cold restart (NOT '(continue work)')
  await startTaskDef.execute(
    { title: 'SIGKILL Task', brief: 'Survive pre-JSONL SIGKILL with original brief' },
    { agent: state.controllers.get(mainForkSid), callId: 'call-sigkill-real' },
  )
  const sigkillTask = runtime.snapshot().tasks.find(tk => tk.title === 'SIGKILL Task')
  assert.ok(sigkillTask)
  // Simulate SIGKILL before the initial prompt event was flushed to persisted JSONL on disk
  state.persisted.set(sigkillTask.sessionId, {
    id: sigkillTask.sessionId,
    header: { id: sigkillTask.sessionId, cwd: state.directory, isSeeded: false },
    events: [],
  })

  await runtime.close()
  model.evict()
  const callsBeforeRestart = state.calls.length
  const restarted = await makeRuntime(t, model)
  const replayedCalls = state.calls.slice(callsBeforeRestart).filter(([kind, p]) => kind === 'prompt' && p.sessionId === sigkillTask.sessionId)
  assert.equal(replayedCalls.length, 1)
  assert.match(replayedCalls[0][1].content[0].text, /Survive pre-JSONL SIGKILL with original brief/)
  assert.notEqual(replayedCalls[0][1].content[0].text, '(continue work)')
  assert.equal(restarted.runtime.snapshot().tasks.find(tk => tk.id === sigkillTask.id).status, 'running')
})

test('stopBot and deleteBot do not self-deadlock on serialize when cascade-stopping parked child works on another Bot', async t => {
  const model = fixture()
  const { state, ctx } = model
  const originalOn = ctx.on
  ctx.on = (event, listener, opts) => {
    const dispose = originalOn(event, listener)
    if (opts?.prepend) {
      const set = state.handlers.get(event)
      if (set && set.size > 1) {
        const ordered = [listener, ...[...set].filter(x => x !== listener)]
        set.clear()
        for (const fn of ordered) set.add(fn)
      }
    }
    return dispose
  }
  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of state.handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of state.handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }
  let stalled = false
  const withTimeout = async (promise, ms, label) => {
    let timeout
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            stalled = true
            reject(new Error(`${label} did not settle within ${ms}ms`))
          }, ms)
        }),
      ])
    } finally {
      clearTimeout(timeout)
    }
  }

  const runtime = await createBotRuntime(model.ctx)
  t.after(async () => {
    try {
      // close() waits on the same serial queue. After a deadlock, report the failed
      // assertion and let this test process exit without awaiting the blocked queue.
      if (!stalled) await runtime.close()
    } finally {
      rmSync(model.state.dshHome, { recursive: true, force: true })
    }
  })

  // Create MainBot, CallerA (worker), and WorkerB
  const mainBot = await runtime.run({ action: 'createBot', requestId: 'dl-main', name: 'MainBot', workspaceId: 'workspace-fixture' })
  const callerA = await runtime.run({ action: 'createBot', requestId: 'dl-caller-a', name: 'CallerA', workspaceId: 'workspace-fixture' })
  const workerB = await runtime.run({ action: 'createBot', requestId: 'dl-worker-b', name: 'WorkerB', workspaceId: 'workspace-fixture' })
  state.allowDirectProvision = true

  const startTaskDef = state.rootTools.get('omnimux_bot_start_task').definition
  const delegateDef = state.rootTools.get('omnimux_bot_delegate').definition
  const askBackDef = state.rootTools.get('omnimux_bot_ask_back').definition
  const stopBotDef = state.rootTools.get('omnimux_bot_stop').definition

  const attachInboxHelpers = (agent) => {
    if (!agent) return
    agent.cancel ??= () => {}
    agent.whenIdle ??= async () => {}
    agent.inbox.remove ??= function remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    }
  }
  for (const sid of [mainBot.sessionId, callerA.sessionId, workerB.sessionId]) {
    attachInboxHelpers(state.controllers.get(sid))
  }

  const setupParentAndParkedChild = async (tag) => {
    const callerAgent = state.controllers.get(callerA.sessionId)
    await startTaskDef.execute(
      { title: `ParentTask-${tag}`, brief: `Delegate child work ${tag}` },
      { agent: callerAgent, callId: `call-start-${tag}` },
    )
    const parentTask = runtime.snapshot().tasks.find(tk => tk.botId === callerA.botId && tk.title === `ParentTask-${tag}`)
    assert.ok(parentTask)
    const parentAgent = state.controllers.get(parentTask.sessionId)
    const parentSess = state.live.get(parentTask.sessionId)
    attachInboxHelpers(parentAgent)
    emitEvent(parentSess, 'turn/start', { turn: 1 })
    emitEvent(parentSess, 'user/message', { source: { kind: 'omnimux-bots', role: 'task', coordWorkId: `task:${parentTask.id}` } })
    runtime.scheduler.noteTurnInfo(parentTask.sessionId, { kind: 'omnimux-bots', role: 'task', coordWorkId: `task:${parentTask.id}` })

    // Keep WorkerB's foreground busy so delegation spawns a bot-handoff task on WorkerB
    const workerBFgAgent = state.controllers.get(workerB.sessionId)
    workerBFgAgent.status = 'running'
    await delegateDef.execute(
      { to: 'WorkerB', goal: `Child work ${tag}`, deliver_to: 'me', request_id: `req-child-${tag}` },
      { agent: parentAgent, callId: `call-del-${tag}` },
    )
    workerBFgAgent.status = 'idle'

    const childTask = runtime.snapshot().tasks.find(tk => tk.botId === workerB.botId && tk.origin === 'bot-handoff' && tk.status === 'running')
    assert.ok(childTask)
    const childWork = runtime.snapshot().works.find(w => w.toBotId === workerB.botId && w.sessionId === childTask.sessionId)
    assert.ok(childWork)

    const childAgent = state.controllers.get(childTask.sessionId)
    const childSess = state.live.get(childTask.sessionId)
    attachInboxHelpers(childAgent)
    emitEvent(childSess, 'turn/start', { turn: 1 })
    emitEvent(childSess, 'user/message', { source: { kind: 'omnimux-bots', role: 'request', coordWorkId: childWork.workId } })
    runtime.scheduler.noteTurnInfo(childTask.sessionId, { kind: 'omnimux-bots', role: 'request', coordWorkId: childWork.workId })
    await askBackDef.execute(
      { question: `Clarify ${tag}?` },
      { agent: childAgent, callId: `call-ask-${tag}`, concludeTurn() {} },
    )
    emitEvent(childSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setTimeout(resolve, 25))

    assert.equal(runtime.snapshot().tasks.find(tk => tk.id === childTask.id).status, 'waiting_work')
    assert.equal(runtime.scheduler.coordDb.getWork(childWork.workId).status, 'waiting')
    emitEvent(parentSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setTimeout(resolve, 25))

    return { parentTask, childTask, childWork }
  }

  // For parked child work delegated by a running task, either stop entrypoint must complete and stop the child.
  const stopKinds = fc.constantFrom('task', 'bot')
  const reasons = fc.constantFrom('Stop single task', '停止委派任务', 'Stop multiple tasks')
  let generatedCase = 0
  await fc.assert(fc.asyncProperty(stopKinds, reasons, async (kind, reason) => {
    const { parentTask, childTask, childWork } = await setupParentAndParkedChild(`generated-${generatedCase++}`)
    const body = kind === 'task' ? { taskId: parentTask.id, reason } : { reason }
    const result = await withTimeout(
      runtime.handleHttpRequest({ method: 'POST', subpath: `bots/${callerA.botId}/stop`, body }),
      2000,
      `stop ${kind} with parked cross-Bot child`,
    )
    assert.equal(result.botId, callerA.botId)
    assert.equal(runtime.snapshot().tasks.find(task => task.id === childTask.id).status, 'stopped')
    assert.equal(runtime.scheduler.coordDb.getWork(childWork.workId).status, 'stopped')
  }), { seed: 589, numRuns: 4, examples: [['task', 'Stop single task'], ['bot', 'Stop multiple tasks']], endOnFailure: true })

  // 1. POST /bots/:id/stop with { taskId }
  const s1 = await setupParentAndParkedChild('http-task')
  const stopTaskRes = await withTimeout(
    runtime.handleHttpRequest({
      method: 'POST',
      subpath: `bots/${callerA.botId}/stop`,
      body: { taskId: s1.parentTask.id, reason: 'Stop single task' },
    }),
    2000,
    'POST /bots/:id/stop { taskId }',
  )
  assert.equal(stopTaskRes.botId, callerA.botId)
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s1.parentTask.id).status, 'stopped')
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s1.childTask.id).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(`task:${s1.parentTask.id}`).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(s1.childWork.workId).status, 'stopped')

  // 2. Whole-Bot POST /bots/:id/stop (without taskId)
  const s2 = await setupParentAndParkedChild('http-bot')
  const stopBotRes = await withTimeout(
    runtime.handleHttpRequest({
      method: 'POST',
      subpath: `bots/${callerA.botId}/stop`,
      body: { reason: 'Stop whole bot' },
    }),
    2000,
    'POST /bots/:id/stop',
  )
  assert.equal(stopBotRes.botId, callerA.botId)
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s2.parentTask.id).status, 'stopped')
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s2.childTask.id).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(`task:${s2.parentTask.id}`).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(s2.childWork.workId).status, 'stopped')

  // 3. omnimux_bot_stop tool (via serializedRoster.stopBot)
  const s3 = await setupParentAndParkedChild('tool-stop')
  const toolStopOut = await withTimeout(
    stopBotDef.execute(
      { bot_id: callerA.botId, reason: 'Main stopped caller' },
      { agent: state.controllers.get(mainBot.sessionId), callId: 'call-tool-stop-a' },
    ),
    2000,
    'omnimux_bot_stop',
  )
  assert.match(toolStopOut, /Stopped CallerA/)
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s3.parentTask.id).status, 'stopped')
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s3.childTask.id).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(`task:${s3.parentTask.id}`).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(s3.childWork.workId).status, 'stopped')

  // 4. DELETE /bots/:id
  const s4 = await setupParentAndParkedChild('http-delete')
  const delRes = await withTimeout(
    runtime.handleHttpRequest({
      method: 'DELETE',
      subpath: `bots/${callerA.botId}`,
    }),
    2000,
    'DELETE /bots/:id',
  )
  assert.equal(delRes.deletedBotId, callerA.botId)
  assert.equal(runtime.snapshot().bots.some(b => b.id === callerA.botId), false)
  assert.equal(runtime.snapshot().tasks.find(tk => tk.id === s4.childTask.id).status, 'stopped')
  assert.equal(runtime.scheduler.coordDb.getWork(s4.childWork.workId).status, 'stopped')
})

test('snapshot exposes lightweight in-memory botActivity previews and counts without disk reads', async t => {
  const model = fixture()
  const { state, runtime } = await makeRuntime(t, model)
  const created = await runtime.run(newBot)
  const task = await runtime.run(newTask(created.botId))
  const liveBotSess = state.live.get(created.sessionId)
  liveBotSess.events.push(
    { seq: 1, type: 'assistant/message', ts: 1_700_000_001_000, data: { message: { content: [{ type: 'text', text: '<tag>Draft</tag> Ready for review on dark theme' }] } } },
    { seq: 2, type: 'assistant/message', ts: 1_700_000_002_000, data: { message: { content: [{ type: 'text', text: '[PASS]' }] } } },
  )
  const activity = new Map(Object.entries(runtime.snapshot().botActivity ?? {})).get(created.botId)
  assert.ok(activity)
  assert.equal(activity.lastMessagePreview, 'Draft Ready for review on dark theme')
  assert.equal(activity.lastActivityAt, 1_700_000_002_000)
  assert.equal(activity.pendingApprovalCount, 0)
  assert.equal(activity.runningTaskCount, 0)
  assert.ok(task.taskId)

  const controller = state.controllers.get(created.sessionId)
  assert.ok(controller)
  controller.status = 'running'
  const runningActivity = new Map(Object.entries(runtime.snapshot().botActivity ?? {})).get(created.botId)
  assert.equal(runningActivity?.runningTaskCount, 1)
  controller.status = 'idle'
  const restoredActivity = new Map(Object.entries(runtime.snapshot().botActivity ?? {})).get(created.botId)
  assert.equal(restoredActivity?.runningTaskCount, 0)
})

function runRelayStep(model, agent, messages) {
  const chain = [...model.state.handlers.get('agent/pre-step')]
  return chain.reduceRight(
    (next, handler) => () => handler({ agent, step: 1, signal: new AbortController().signal }, next),
    () => Promise.resolve({ kind: 'enter', extraMeta: 'preserved', messages }),
  )()
}

test('relay session POST /groups/:id/session + zero-LLM agent/pre-step forwards attachments & allowlisted contexts', async t => {
  const model = fixture()
  const { state, workspace } = model
  const { runtime } = await makeRuntime(t, model)
  let seq = 0
  const runAction = p => runtime.run({ requestId: `relay-idx-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Lead', workspaceId: 'workspace-fixture' })
  const dev = await runAction({ action: 'createBot', name: 'Dev', workspaceId: 'workspace-fixture' })
  const qa = await runAction({ action: 'createBot', name: 'QA', workspaceId: 'workspace-fixture' })
  state.allowDirectProvision = true

  const room = await runtime.groups.createGroup({
    name: 'NativeRelayGroup',
    members: [dev.botId, qa.botId],
    reply_mode: 'everyone',
  })
  assert.match(room.sessionId, /^bot-room-relay-/)

  // Ensure POST /groups/:id/session returns the room relay session
  const sessionRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `groups/${room.id}/session`,
    body: {},
  })
  assert.equal(sessionRes.roomId, room.id)
  assert.equal(sessionRes.sessionId, room.sessionId)

  // Verify roomSessionForMemberSession lookup for member sessions
  const devSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === dev.botId))
  assert.equal(runtime.roomSessionForMemberSession(devSid), room.sessionId)

  // Invoke agent/pre-step on the relay session with user message + attachment + allowlisted & blocked contexts
  const relaySession = state.live.get(room.sessionId)
  const appendedEvents = []
  state.onAppend = (target, type, data, opts) => {
    if (target === relaySession) appendedEvents.push({ type, data, opts })
  }
  const relayAgent = state.controllers.get(room.sessionId)
  const upstreamMessages = [
    {
      id: 'u-1',
      source: { kind: 'user', rpcId: 'rpc-relay-1' },
      content: [
        { type: 'text', text: '@Dev inspect mockup' },
        { type: 'image', attachment: { id: 'att-img-1', name: 'spec.png', mediaType: 'image/png', size: 2048 } },
      ],
    },
    { id: 'c-wb', source: { kind: 'omnimux-workbench' }, content: [{ type: 'text', text: 'Workbench clip context' }] },
    { id: 'c-sk', source: { kind: 'skill-creator' }, content: [{ type: 'text', text: 'Skill creator guidance' }] },
    { id: 'c-ref', source: { kind: 'session-reference' }, content: [{ type: 'text', text: 'Referenced transcript note' }] },
    { id: 'c-rt', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'INTERNAL_RUNTIME_NOISE' }] },
    { id: 'c-undef', content: [{ type: 'text', text: 'UNSPECIFIED_SOURCE_SHOULD_NOT_APPEND' }] },
  ]
  const propose = messages => runRelayStep(model, relayAgent, messages)
  const decision = await propose(upstreamMessages)

  assert.equal(decision.kind, 'enter')
  assert.equal(decision.extraMeta, 'preserved')
  assert.equal(decision.__roomRelayed, true)
  assert.deepEqual(decision.messages, [])
  assert.equal(appendedEvents.length, 1)
  assert.equal(appendedEvents[0].type, 'user/message')
  assert.equal(appendedEvents[0].data.source.rpcId, 'rpc-relay-1')
  assert.deepEqual(appendedEvents[0].opts, { surfaceOp: 'append' })

  const history = await runtime.groups.readRoomHistory(room.id, { limit: 10 })
  const userRow = history.rows.find(r => r.from === 'user')
  assert.ok(userRow)
  assert.equal(userRow.text, '@Dev inspect mockup')
  assert.doesNotMatch(userRow.text, /UNSPECIFIED_SOURCE_SHOULD_NOT_APPEND/)
  assert.equal(userRow.files?.length, 1)
  assert.equal(userRow.files[0].name, 'spec.png')

  // Verify addressed member prompt received allowlisted contexts + image part and filtered out runtime-context
  const waitStart = Date.now()
  let promptCalls = []
  while (Date.now() - waitStart < 500) {
    promptCalls = state.calls.filter(([kind, payload]) => kind === 'prompt' && payload.sessionId === devSid)
    if (promptCalls.length >= 1) break
    await new Promise(r => setTimeout(r, 10))
  }
  assert.equal(promptCalls.length, 1)
  const forwarded = promptCalls[0][1].content
  assert.ok(forwarded.some(p => p.type === 'image' && p.attachment?.id === 'att-img-1'))
  const forwardedText = forwarded[0].text
  assert.match(forwardedText, /Workbench clip context/)
  assert.match(forwardedText, /Skill creator guidance/)
  assert.match(forwardedText, /Referenced transcript note/)
  assert.doesNotMatch(forwardedText, /INTERNAL_RUNTIME_NOISE/)
  assert.ok(workspace)

  const sameInputWithRecreatedContext = [upstreamMessages[0], ...upstreamMessages.slice(1).map(message => ({
    ...message, id: `recreated-${message.id}`,
  }))]
  await propose(sameInputWithRecreatedContext)
  const userRows = () => runtime.groups.readRoomHistory(room.id).rows.filter(row => row.from === 'user')
  assert.equal(userRows().length, 1, 'replaying the same batch must reuse the existing row')
  assert.equal(appendedEvents.length, 1, 'replaying the same batch must only echo the original ID once')
  assert.equal(state.calls.filter(([kind, payload]) => kind === 'prompt' && payload.sessionId === devSid).length, 1)
  await propose([{ ...upstreamMessages[0], id: 'u-2', source: { kind: 'user', rpcId: 'rpc-relay-2' } }, ...upstreamMessages.slice(1)])
  assert.equal(userRows().length, 2, 'identical text with a new ID is a separate user message')
  assert.equal(appendedEvents.length, 2)
})

async function relayRestartFixture(t) {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  for (const name of ['Lead', 'Review']) {
    await runtime.run({ action: 'createBot', requestId: 'relay-' + name, name, workspaceId: 'workspace-fixture' })
  }
  state.allowDirectProvision = true
  const room = await runtime.groups.createGroup({
    name: 'Group', members: runtime.snapshot().bots.map(bot => bot.id), reply_mode: 'everyone',
  })
  const native = (id, text, kind = 'user') => ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] })
  const submit = (...messages) => runRelayStep(model, state.controllers.get(room.sessionId), messages)
  const userRows = runtime => runtime.groups.readRoomHistory(room.id).rows.filter(row => row.from === 'user')
  const roomSeq = snapshot => Object.values(snapshot.rooms).find(entry => entry.id === room.id).seq
  const echoIds = () => state.live.get(room.sessionId).events.filter(event => event.type === 'user/message').map(event => event.data.id)
  const restart = async () => {
    await runtime.close()
    model.evict()
    const { runtime: restarted } = await makeRuntime(t, model)
    await ctx.sessionController.resolveAgent(room.sessionId)
    return restarted
  }
  return { runtime, room, state, ctx, native, submit, userRows, roomSeq, echoIds, restart, model }
}

test('native relay crash can re-batch committed user IDs without re-posting or re-inviting', async t => {
  for (const missingEcho of [false, true]) {
    await t.test(missingEcho ? 'crash before echo' : 'crash after echo', async t => {
      const { runtime, room, state, ctx, model, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
      const a = native('steered', 'One')
      const b = native('queued', 'Two')
      const session = state.live.get(room.sessionId)
      model.append(session, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [a] })
      model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [b] })
      ctx.logger.warn = () => {}
      if (missingEcho) state.failedEcho = session
      const decision = await submit(a, b)
      assert.equal(decision.kind, missingEcho ? 'reject' : 'enter')
      const original = userRows(runtime).map(row => row.text)
      assert.deepEqual(original, ['One\nTwo'])
      const invitations = host => host.scheduler.coordDb.listWorks({ roomId: room.id, kind: 'room_work' }).map(work => work.workId).sort()
      const originalInvites = invitations(runtime)
      const restarted = await restart()

      for (const input of [a, b]) {
        assert.equal((await submit(input)).kind, 'enter')
      }
      assert.deepEqual(userRows(restarted).map(row => row.text), original)
      assert.deepEqual(echoIds(), [a.id, b.id])
      assert.deepEqual(invitations(restarted), originalInvites)
      assert.deepEqual(restarted.snapshot().relayFailures, [])

      // The comparison uses native identities. Same text under a new ID is still new.
      assert.equal((await submit(a, native('different-id', a.content[0].text))).kind, 'enter')
      assert.deepEqual(userRows(restarted).map(row => row.text), [original[0], 'One'])
      assert.deepEqual(echoIds(), [a.id, b.id, 'different-id'])
      assert.ok(invitations(restarted).length > originalInvites.length)
    })
  }
})

test('native relay clears temporary echo repair after an exact receipt without pending intent', async t => {
  const { runtime, room, state, native, submit, userRows, echoIds } = await relayRestartFixture(t)
  const original = native('user', 'First')
  const reference = native('ref', 'First context', 'session-reference')
  assert.equal((await submit(original, reference)).kind, 'enter')
  assert.deepEqual(Object.values(state.saved.relayPending ?? {}), [])
  const session = state.live.get(room.sessionId)
  session.events = session.events.filter(event => event.type !== 'user/message')
  const recreated = { ...reference, id: 'ref-recreated' }
  assert.equal((await submit(original, recreated)).kind, 'enter')
  assert.deepEqual(userRows(runtime).map(row => row.text), ['First'])
  assert.deepEqual(echoIds(), [original.id])
  assert.deepEqual(Object.values(state.saved.relayPending ?? {}), [])
  assert.deepEqual(runtime.snapshot().relayFailures, [])
})

test('native relay keeps an unresolved original batch and retries it once after overlap', async t => {
  const { runtime, room, state, ctx, model, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
  ctx.logger.warn = () => {}
  const a = native('steered', 'One')
  const b = native('queued', 'Two')
  const session = state.live.get(room.sessionId)
  model.append(session, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [a] })
  model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [b] })
  runtime.groups.postUserMessage = () => { throw new Error('first write failed') }
  assert.equal((await submit(a, b)).kind, 'reject')
  const [pending] = runtime.snapshot().relayFailures
  const restarted = await restart()

  assert.equal((await submit(a)).kind, 'reject')
  assert.deepEqual(userRows(restarted), [])
  const receipt = await restarted.handleHttpRequest({
    method: 'POST', subpath: `groups/${room.id}/relay-retry`, body: { id: pending.id },
  })
  assert.equal(receipt.row.text, 'One\nTwo')
  assert.equal((await submit(b)).kind, 'enter')
  assert.deepEqual(userRows(restarted).map(row => row.text), ['One\nTwo'])
  assert.deepEqual(echoIds(), [a.id, b.id])
})

test('native relay serializes overlapping batches while the first checkpoint is pending', async t => {
  const { runtime, state, native, submit, userRows, roomSeq, echoIds } = await relayRestartFixture(t)
  const a = native('steered', 'One')
  const b = native('queued', 'Two')
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const original = runtime.groups.postUserMessage
  let submissions = 0
  runtime.groups.postUserMessage = async input => {
    if (++submissions === 1) {
      entered.resolve()
      await release.promise
    }
    return original(input)
  }
  t.after(() => release.resolve())
  const first = submit(a, b)
  await entered.promise
  const second = submit(a)
  release.resolve()
  for (const result of await Promise.all([first, second])) assert.equal(result.kind, 'enter')
  assert.equal(roomSeq(state.saved), 1)
  assert.deepEqual(userRows(runtime).map(row => row.text), ['One\nTwo'])
  assert.deepEqual(echoIds(), [a.id, b.id])
  assert.equal(submissions, 1)
})

test('native relay reuses a ledger row that outlived its room checkpoint', async t => {
  const { runtime, state, ctx, native, submit, userRows, roomSeq, echoIds } = await relayRestartFixture(t)
  const a = native('steered', 'One')
  const b = native('queued', 'Two')
  ctx.logger.warn = () => {}
  state.beforeSave = next => {
    if (roomSeq(next) > 0) throw new Error('room checkpoint failed')
  }
  assert.equal((await submit(a, b)).kind, 'reject')
  assert.equal(roomSeq(state.saved), 0)
  assert.deepEqual(userRows(runtime).map(row => row.text), ['One\nTwo'])
  state.beforeSave = undefined

  assert.equal((await submit(a)).kind, 'enter')
  assert.equal((await submit(b)).kind, 'enter')
  assert.equal(roomSeq(state.saved), 1)
  assert.deepEqual(userRows(runtime).map(row => row.text), ['One\nTwo'])
  assert.deepEqual(echoIds(), [a.id, b.id])
  assert.deepEqual(runtime.snapshot().relayFailures, [])
})

test('native relay never transfers ambiguous context to a new message from a mixed batch', async t => {
  const { runtime, room, state, ctx, native, submit, userRows, echoIds } = await relayRestartFixture(t)
  const a = native('first', 'One')
  const b = native('next', 'Two')
  const c = native('later', 'Three')
  const originalContext = native('reference', 'Original reference', 'session-reference')
  const unownedContext = native('reference-recreated', 'Unverifiable reference', 'session-reference')
  const confirmedContext = native('reference-new', 'New reference', 'session-reference')
  ctx.logger.warn = () => {}
  const posts = []
  const original = runtime.groups.postUserMessage
  runtime.groups.postUserMessage = async input => {
    posts.push(input)
    return original(input)
  }
  assert.equal((await submit(a, originalContext)).kind, 'enter')
  assert.equal((await submit(a, b, originalContext)).kind, 'enter', 'a known old context is excluded from the new item')
  assert.equal((await submit(b, c, unownedContext)).kind, 'reject')
  assert.deepEqual(userRows(runtime).map(row => row.text), ['One', 'Two'])
  assert.deepEqual(echoIds(), [a.id, b.id])
  assert.equal(runtime.snapshot().relayFailures.length, 1)
  assert.ok(Object.values(state.saved.relayPending).some(record => record.messageIds.includes(c.id)))

  assert.equal((await submit(c, confirmedContext)).kind, 'enter')
  assert.deepEqual(userRows(runtime).map(row => row.text), ['One', 'Two', 'Three'])
  assert.deepEqual(echoIds(), [a.id, b.id, c.id])
  assert.deepEqual(posts.map(post => [post.text, post.extraContextTexts]), [
    ['One', ['Original reference']], ['Two', []], ['Three', ['New reference']],
  ])
  assert.deepEqual(runtime.snapshot().relayFailures, [])

  const other = await runtime.groups.createGroup({ name: 'Other group', members: room.members })
  const independent = await runRelayStep({ state }, state.controllers.get(other.sessionId), [a])
  assert.equal(independent.kind, 'enter')
  assert.deepEqual(runtime.groups.readRoomHistory(other.id).rows.filter(row => row.from === 'user').map(row => row.text), ['One'])
})

test('native relay does not transfer the same pending reference after a second split or restart', async t => {
  for (const cold of [false, true]) {
    const { runtime, ctx, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
    const first = native('a', 'First')
    const next = native('b', 'Next')
    const other = native('c', 'Other')
    const ambiguous = native('x', 'Unknown owner', 'session-reference')
    ctx.logger.warn = () => {}
    assert.equal((await submit(first)).kind, 'enter')
    assert.equal((await submit(first, next, ambiguous)).kind, 'reject')
    const host = cold ? await restart() : runtime
    const posts = []
    const post = host.groups.postUserMessage
    host.groups.postUserMessage = input => {
      posts.push(input)
      return post(input)
    }
    const pending = host.snapshot().relayFailures.map(entry => entry.id)
    assert.equal(pending.length, 1)
    assert.equal((await submit(next, ambiguous)).kind, 'reject')
    assert.equal((await submit(other, ambiguous)).kind, 'reject')
    assert.equal((await submit(ambiguous)).kind, 'reject')
    assert.deepEqual(host.snapshot().relayFailures.map(entry => entry.id), pending)
    assert.deepEqual(posts, [])
    assert.deepEqual(echoIds(), [first.id])
    assert.equal((await submit(other)).kind, 'enter')
    assert.equal((await submit(next, native('fresh', 'For next', 'session-reference'))).kind, 'enter')
    assert.deepEqual(posts.map(input => input.extraContextTexts), [[], ['For next']])
    assert.deepEqual(userRows(host).map(row => row.text), ['First', 'Other', 'Next'])
    assert.deepEqual(host.snapshot().relayFailures, [])
  }
})

test('native relay does not reuse rejected context after replacement admission and restart', async t => {
  for (const checkpointFailed of [false, true]) {
    const { runtime, room, state, ctx, native, submit, userRows, roomSeq, echoIds, restart } = await relayRestartFixture(t)
    const a = native('a', 'First')
    const b = native('b', 'Next')
    const c = native('c', 'Other')
    const rejected = native('x', 'Unknown owner', 'session-reference')
    const forB = native('y', 'For next', 'session-reference')
    const forC = native('z', 'For other', 'session-reference')
    ctx.logger.warn = () => {}
    assert.equal((await submit(a)).kind, 'enter')
    assert.equal((await submit(a, b, rejected)).kind, 'reject')
    if (checkpointFailed) {
      state.beforeSave = next => {
        if (roomSeq(next) > 1) throw new Error('room checkpoint failed')
      }
    }
    assert.equal((await submit(b, forB)).kind, checkpointFailed ? 'reject' : 'enter')
    state.beforeSave = undefined
    assert.deepEqual(userRows(runtime).map(row => row.text), ['First', 'Next'])
    const restarted = await restart()
    assert.equal((await submit(b, forB)).kind, 'enter')
    assert.deepEqual(restarted.snapshot().relayFailures, [])
    const posts = []
    const original = restarted.groups.postUserMessage
    restarted.groups.postUserMessage = input => {
      posts.push(input)
      return original(input)
    }
    assert.equal((await submit(c, rejected, forC)).kind, 'enter')
    assert.deepEqual(posts.map(input => input.extraContextTexts), [['For other']])
    assert.deepEqual(posts[0].relayMessageIds, [c.id, forC.id])
    assert.deepEqual(userRows(restarted).map(row => row.text), ['First', 'Next', 'Other'])
    assert.deepEqual(echoIds(), [a.id, b.id, c.id])
    const replacement = userRows(restarted).find(row => row.text === 'Next')
    assert.deepEqual(replacement.relayMessageIds, [b.id, forB.id])
    assert.deepEqual(replacement.discardedRelayContextIds, [rejected.id])

    const other = await restarted.groups.createGroup({ name: 'Independent group', members: room.members })
    assert.equal((await runRelayStep({ state }, state.controllers.get(other.sessionId), [c, rejected])).kind, 'enter')
    assert.deepEqual(posts.at(-1).extraContextTexts, ['Unknown owner'])
  }
})

test('native relay filters an already posted reference even when the next step has only new user IDs', async t => {
  const { runtime, native, submit } = await relayRestartFixture(t)
  const original = native('original', 'First')
  const posted = native('known', 'Prior context', 'session-reference')
  assert.equal((await submit(original, posted)).kind, 'enter')
  const posts = []
  const post = runtime.groups.postUserMessage
  runtime.groups.postUserMessage = input => {
    posts.push(input)
    return post(input)
  }
  const fresh = native('fresh', 'New context', 'session-reference')
  const next = native('next', 'Next')
  assert.equal((await submit(next, posted, fresh)).kind, 'enter')
  assert.deepEqual(posts.map(input => input.extraContextTexts), [['New context']])
  assert.deepEqual(posts[0].relayMessageIds, [next.id, fresh.id])
})

test('native relay preserves a fresh context ID with the same text as a replayed reference', async t => {
  const { runtime, native, submit } = await relayRestartFixture(t)
  const first = native('first', 'First')
  const old = native('old', 'Context', 'session-reference')
  const next = native('next', 'Next')
  const fresh = native('fresh', 'Context', 'session-reference')
  assert.equal((await submit(first, old)).kind, 'enter')
  const posts = []
  const post = runtime.groups.postUserMessage
  runtime.groups.postUserMessage = input => {
    posts.push(input)
    return post(input)
  }
  assert.equal((await submit(next, old, fresh)).kind, 'enter')
  assert.deepEqual(posts[0].extraContextTexts, ['Context'])
  assert.deepEqual(posts[0].relayMessageIds, [next.id, fresh.id])
  assert.equal((await submit(next, fresh, old)).kind, 'enter')
  assert.equal(posts.length, 1)
})

test('native relay cold retry recovers the original message identity after a group write failure', async t => {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  let sequence = 0
  const createBot = name => runtime.run({ action: 'createBot', requestId: `relay-retry-${++sequence}`, name, workspaceId: 'workspace-fixture' })
  const first = await createBot('Lead')
  const second = await createBot('Review')
  state.allowDirectProvision = true
  const room = await runtime.groups.createGroup({ name: '原始群聊', members: [first.botId, second.botId] })
  const other = await runtime.groups.createGroup({ name: '另一群聊', members: [first.botId, second.botId] })
  const session = state.live.get(room.sessionId)
  const message = { id: 'fixture-input-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '正文' }] }
  model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
  model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  let calls = 0
  runtime.groups.postUserMessage = async () => {
    calls++
    throw Object.assign(new Error('simulated ledger failure'), { code: 'unavailable' })
  }
  ctx.logger.warn = () => {}
  const decision = await runRelayStep(model, state.controllers.get(room.sessionId), [message])
  assert.equal(decision.kind, 'reject')
  assert.equal(calls, 1)
  assert.equal(session.events.filter(event => event.type === 'user/message').length, 0)
  const failures = runtime.snapshot().relayFailures ?? []
  assert.equal(failures.length, 1, 'the failed native submission must stay available for retry')
  const [{ id, roomId, code }] = failures
  assert.equal(roomId, room.id)
  assert.equal(code, 'unavailable')
  await runtime.close()
  model.evict()

  const { runtime: restarted } = await makeRuntime(t, model)
  assert.deepEqual(restarted.snapshot().relayFailures, [{ id, roomId, code }])
  const readmit = (target = roomId) => restarted.handleHttpRequest({
    method: 'POST', subpath: `groups/${target}/relay-retry`, body: { id },
  })
  await assert.rejects(() => readmit(other.id), { code: 'not-found' })
  const result = await readmit()
  assert.equal(result.ok, true)
  assert.equal(result.row.text, '正文')
  assert.equal(restarted.groups.readRoomHistory(roomId).rows.filter(row => row.from === 'user').length, 1)
  const echoed = state.live.get(room.sessionId).events.filter(event => event.type === 'user/message')
  assert.deepEqual(echoed.map(event => event.data.id), [message.id])
  assert.deepEqual(restarted.snapshot().relayFailures, [])
  const duplicate = await readmit()
  assert.equal(duplicate.seq, result.seq, 'a retry after the HTTP response was lost must return the saved receipt')
  assert.equal(state.live.get(room.sessionId).events.filter(event => event.type === 'user/message').length, 1)
})

test('native relay cold retry uses an exact receipt to repair an echo only', async t => {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  let sequence = 0
  const createBot = name => runtime.run({ action: 'createBot', requestId: `relay-echo-${++sequence}`, name, workspaceId: 'workspace-fixture' })
  const first = await createBot('Lead')
  const second = await createBot('Review')
  state.allowDirectProvision = true
  const room = await runtime.groups.createGroup({ name: '群聊回显', members: [first.botId, second.botId] })
  const session = state.live.get(room.sessionId)
  const message = { id: 'fixture-echo-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请核对引用' }] }
  const context = { id: 'fixture-echo-context', source: { kind: 'session-reference' }, content: [{ type: 'text', text: '本轮生成的上下文' }] }
  model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
  state.failedEcho = session
  ctx.logger.warn = () => {}
  assert.equal((await runRelayStep(model, state.controllers.get(room.sessionId), [message, context])).kind, 'reject')
  const [{ id }] = runtime.snapshot().relayFailures
  const original = runtime.groups.readRoomHistory(room.id).rows.find(row => row.from === 'user')
  assert.equal(original.text, '请核对引用')
  assert.equal(session.events.filter(event => event.type === 'user/message').length, 0)
  await runtime.close()
  model.evict()

  const { runtime: restarted } = await makeRuntime(t, model)
  restarted.groups.postUserMessage = () => assert.fail('echo repair must not dispatch a second group post')
  const result = await restarted.handleHttpRequest({
    method: 'POST', subpath: `groups/${room.id}/relay-retry`, body: { id },
  })
  assert.equal(result.seq, original.seq)
  assert.equal(result.replay, true)
  const echoed = state.live.get(room.sessionId).events.filter(event => event.type === 'user/message')
  assert.deepEqual(echoed.map(event => event.data.id), [message.id])
  assert.deepEqual(restarted.snapshot().relayFailures, [])
})

test('native relay cold retry requires the original contexts without a saved receipt', async t => {
  const model = fixture()
  const { state, ctx } = model
  const { runtime } = await makeRuntime(t, model)
  let sequence = 0
  const createBot = name => runtime.run({ action: 'createBot', requestId: `relay-unverifiable-${++sequence}`, name, workspaceId: 'workspace-fixture' })
  const first = await createBot('Lead')
  const second = await createBot('Review')
  state.allowDirectProvision = true
  const room = await runtime.groups.createGroup({ name: '待核验群聊', members: [first.botId, second.botId] })
  const session = state.live.get(room.sessionId)
  const message = { id: 'fixture-lost-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请使用上下文' }] }
  const context = { id: 'fixture-lost-context', source: { kind: 'session-reference' }, content: [{ type: 'text', text: '本轮私有上下文' }] }
  model.append(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
  runtime.groups.postUserMessage = async () => { throw new Error('simulated ledger write failure') }
  ctx.logger.warn = () => {}
  assert.equal((await runRelayStep(model, state.controllers.get(room.sessionId), [message, context])).kind, 'reject')
  const [{ id }] = runtime.snapshot().relayFailures
  const savedIntent = Object.values(state.saved.relayPending).find(record => record.id === id)
  assert.deepEqual(savedIntent.messageIds, [message.id, context.id])
  assert.doesNotMatch(JSON.stringify(savedIntent), /本轮私有上下文|请使用上下文/)
  await runtime.close()
  model.evict()

  const { runtime: restarted } = await makeRuntime(t, model)
  restarted.groups.postUserMessage = () => assert.fail('incomplete original content must never be redispatched')
  await assert.rejects(() => restarted.handleHttpRequest({
    method: 'POST', subpath: `groups/${room.id}/relay-retry`, body: { id },
  }), { code: 'unknown-delivery' })
  assert.equal(state.live.has(room.sessionId), false, 'manual verification must not reopen the original agent')
  assert.deepEqual(restarted.snapshot().relayFailures, [{ id, roomId: room.id, code: 'unknown-delivery' }])
})

test('group POST accepts only the public send arguments', async t => {
  const { runtime } = await makeRuntime(t)
  let submitted
  runtime.groups.postUserMessage = input => { submitted = input; return { ok: true } }
  await runtime.handleHttpRequest({
    method: 'POST', subpath: 'groups/room-fixture/post',
    body: {
      text: '正文', intent: 'chat', to: ['Dev'], requestId: 'input-1',
      fromBotId: 'spoofed', fromSessionId: 'spoofed', expectedRelaySessionId: 'spoofed',
      callerWorkId: 'spoofed', via: 'spoofed', report_back: true,
      contentParts: [{ type: 'text', text: '伪造内容' }], extraContextTexts: ['伪造上下文'],
    },
  })
  assert.deepEqual(submitted, {
    roomId: 'room-fixture', text: '正文', intent: 'chat', to: ['Dev'], requestId: 'input-1',
    fromBotId: null, authorName: 'User', report_back: false,
  })
})

test('a task panel revision survives a lost HTTP receipt and a missed tool failure without waking the worker on restart', async t => {
  const model = fixture()
  const { state, ctx, runtime, append } = await makeRuntime(t, model)
  const caller = await runtime.run(newBot)
  const worker = await runtime.run({ ...newBot, requestId: 'worker', name: 'Reviewer' })
  state.allowDirectProvision = true
  state.controllers.get(worker.sessionId).status = 'running'
  await state.rootTools.get('omnimux_bot_delegate').definition.execute(
    { to: 'Reviewer', goal: 'Check this draft', deliver_to: 'me' }, { agent: state.controllers.get(caller.sessionId), callId: 'review' },
  )
  const task = runtime.snapshot().tasks.find(item => item.origin === 'bot-handoff')
  const { sessionId, botId, id: taskId } = task
  const target = { botId, taskId, sessionId }
  const { workId, activeDeliveryKey, revision } = runtime.scheduler.coordDb.listWorks({ botId })[0]
  const agent = state.controllers.get(sessionId)
  agent.status = 'running'
  const session = agent.session
  append(session, 'turn/start', { turn: 1 })
  append(session, 'user/message', { source: { kind: 'user', rpcId: activeDeliveryKey } })
  append(session, 'tool/call', { callId: 'save', name: 'save' })
  const body = { requestId: 'draft-update', text: 'Use version two', steer: true }
  const interruption = new Error('Receipt storage interrupted')
  state.beforeSave = next => {
    if (Object.values(next.operations).some(op => op.action === 'sendTask' && op.stage === 'complete')) {
      throw interruption
    }
  }
  await assert.rejects(followUp(runtime, target, body), { code: 'unavailable', cause: interruption })
  state.beforeSave = undefined
  assert.equal(runtime.scheduler.coordDb.getWork(workId).activeDeliveryKey, activeDeliveryKey)
  append(session, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'TIMEOUT' } } })
  await ctx.sessions.flush(session)
  await runtime.close()
  model.evict()
  const { runtime: restarted } = await makeRuntime(t, model)
  const db = restarted.scheduler.coordDb
  assert.equal(db.getWork(workId).status, 'needs_verification')
  assert.deepEqual(await followUp(restarted, target, body), target)
  assert.equal(db.getWork(workId).revision, revision + 1)
  assert.deepEqual(db.listInbox(workId, { unreadOnly: true }).map(row => row.bodyPreview), [body.text])
  const { tasks } = await restarted.handleHttpRequest({ method: 'GET', subpath: 'tasks' })
  assert.equal(tasks.find(item => item.id === taskId).status, 'waiting_work')
  assert.equal(state.calls.filter(([kind, request]) => kind === 'prompt' && request.sessionId === sessionId).length, 1)
})

test('native relay retires a new reference seen only on an already posted user message', async t => {
  for (const path of ['live', 'restart', 'concurrent', 'pending-echo', 'interrupted']) {
    await t.test(path, async t => {
      const { runtime, room, state, ctx, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
      const a = native('a', 'First')
      const b = native('b', 'Next')
      const x = native('x', 'For first', 'session-reference')
      const y = native('y', 'For next', 'session-reference')
      ctx.logger.warn = () => {}
      if (path === 'pending-echo') state.failedEcho = state.live.get(room.sessionId)
      const first = submit(a)
      const replay = path === 'concurrent' ? submit(a, x) : undefined
      assert.equal((await first).kind, path === 'pending-echo' ? 'reject' : 'enter')
      state.failedEcho = undefined
      if (path === 'interrupted') {
        const persist = runtime.groups.discardRelayContexts
        runtime.groups.discardRelayContexts = () => { throw new Error('Reference ledger unavailable') }
        assert.equal((await submit(a, x)).kind, 'reject')
        assert.equal((await submit(b, x)).kind, 'reject')
        runtime.groups.discardRelayContexts = persist
      }
      assert.equal((await (replay ?? submit(a, x))).kind, 'enter')
      assert.deepEqual(runtime.snapshot().relayFailures, [])
      const host = path === 'live' ? runtime : await restart()
      const posts = []
      const post = host.groups.postUserMessage
      host.groups.postUserMessage = input => {
        posts.push(input)
        return post(input)
      }
      assert.equal((await submit(b, x, y)).kind, 'enter')
      assert.deepEqual(posts.map(input => input.extraContextTexts), [['For next']])
      assert.deepEqual(posts[0].relayMessageIds, [b.id, y.id])
      assert.deepEqual(userRows(host).map(row => row.text), ['First', 'Next'])
      assert.deepEqual(echoIds(), [a.id, b.id])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

test('native relay shares a failed in-flight send without replacing its original references', async t => {
  for (const path of ['live', 'restart', 'same text', 'interleaved']) {
    await t.test(path, async t => {
      const { runtime, room, state, ctx, model, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
      ctx.logger.warn = () => {}
      const a = native('a', 'First')
      const x = native('x', 'Original', 'session-reference')
      const y = native('y', path === 'same text' ? 'Original' : 'Replacement', 'session-reference')
      const interleaved = path === 'interleaved'
      model.append(state.live.get(room.sessionId), 'agent/inbox/spliced', {
        target: 'next-turn', start: 0, inserted: [a, x],
      })
      const post = runtime.groups.postUserMessage
      const attempts = []
      runtime.groups.postUserMessage = input => {
        attempts.push(input.relayMessageIds)
        if (attempts.length === 1) throw new Error('group write failed after intent')
        return post(input)
      }
      const first = submit(a, x)
      const other = interleaved && submit(native('b', 'Independent'))
      const second = submit(a, y)
      assert.deepEqual((await Promise.all([first, second])).map(step => step.kind), ['reject', 'reject'])
      if (other) assert.equal((await other).kind, 'enter')
      assert.deepEqual(attempts, interleaved ? [['a', 'x'], ['b']] : [['a', 'x']])
      assert.deepEqual(userRows(runtime).map(row => row.text), interleaved ? ['Independent'] : [])
      const [{ id }] = runtime.snapshot().relayFailures
      assert.deepEqual(Object.values(state.saved.relayPending).map(item => [item.id, item.messageIds]), [[id, [a.id, x.id]]])
      const host = path === 'restart' ? await restart() : runtime
      const receipt = await host.handleHttpRequest({
        method: 'POST', subpath: `groups/${room.id}/relay-retry`, body: { id },
      })
      assert.deepEqual(receipt.row.relayMessageIds, [a.id, x.id])
      assert.deepEqual(userRows(host).map(row => row.text), interleaved ? ['Independent', 'First'] : ['First'])
      assert.deepEqual(echoIds(), interleaved ? ['b', 'a'] : ['a'])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

test('native relay isolates failed reference writes before the pending intent can be saved', async t => {
  for (const path of ['flush', 'state', 'ledger and flush', 'ledger and state', 'original flush']) {
    await t.test(path, async t => {
      const { runtime, ctx, state, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
      ctx.logger.warn = () => {}
      const a = native('a', 'First')
      const b = native('b', 'Next')
      const x = native('x', 'Only for first', 'session-reference')
      const original = path === 'original flush'
      const ledgerDown = path.startsWith('ledger')
      if (!original) assert.equal((await submit(a)).kind, 'enter')
      const discard = runtime.groups.discardRelayContexts
      if (ledgerDown) runtime.groups.discardRelayContexts = () => { throw new Error('marker write failed') }
      state.flushFailure = path.endsWith('flush')
      if (path.endsWith('state')) state.beforeSave = () => { throw new Error('intent write failed') }
      const step = await submit(a, x)
      state.flushFailure = false
      state.beforeSave = undefined
      runtime.groups.discardRelayContexts = discard

      const blocked = ledgerDown || original
      const host = path === 'ledger and state' || original ? runtime : await restart()
      if (blocked) {
        assert.equal(step.kind, 'reject')
        assert.equal(host.snapshot().relayFailures.length, 1)
        assert.equal((await submit(b, x)).kind, 'reject')
        assert.equal((await submit(a, x)).kind, 'enter')
      } else {
        assert.equal(step.kind, 'enter')
      }
      assert.equal((await submit(b, x)).kind, 'enter')
      assert.deepEqual(userRows(host).map(row => row.relayMessageIds), [original ? ['a', 'x'] : ['a'], ['b']])
      assert.deepEqual(echoIds(), ['a', 'b'])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

test('replaying a larger receipt cannot clear a memory-only reference failure', async t => {
  const { runtime, ctx, state, native, submit, userRows } = await relayRestartFixture(t)
  ctx.logger.warn = () => {}
  const a = native('a', 'First')
  const b = native('b', 'Next')
  const x = native('x', 'Only for first', 'session-reference')
  assert.equal((await submit(a, b)).kind, 'enter')
  const discard = runtime.groups.discardRelayContexts
  runtime.groups.discardRelayContexts = () => { throw new Error('marker write failed') }
  state.beforeSave = () => { throw new Error('intent write failed') }
  assert.equal((await submit(a, x)).kind, 'reject')
  state.beforeSave = undefined
  runtime.groups.discardRelayContexts = discard
  assert.equal((await submit(a, b)).kind, 'enter')
  assert.equal(runtime.snapshot().relayFailures.length, 1)
  assert.equal((await submit(a, x)).kind, 'enter')
  assert.equal((await submit(native('c', 'Other'), x)).kind, 'enter')
  assert.deepEqual(userRows(runtime).map(row => row.relayMessageIds), [['a', 'b'], ['c']])
  assert.deepEqual(runtime.snapshot().relayFailures, [])
})

test('an overlap saved after a volatile failure cannot overtake the original group input', async t => {
  for (const path of ['live', 'restart', 'state', 'both failed']) {
    await t.test(path, async t => {
      const { runtime, room, ctx, model, state, native, submit, userRows, echoIds, restart } = await relayRestartFixture(t)
      ctx.logger.warn = () => {}
      const a = native('a', 'First')
      const b = native('b', 'Next')
      const x = native('x', 'For first', 'session-reference')
      model.append(state.live.get(room.sessionId), 'agent/inbox/spliced', {
        target: 'next-turn', start: 0, inserted: [a, x, b],
      })
      state.flushFailure = path !== 'state'
      if (path === 'state') state.beforeSave = () => { throw new Error('no state writer') }
      assert.equal((await submit(a, x)).kind, 'reject')
      const [first] = runtime.snapshot().relayFailures
      state.beforeSave = undefined
      state.flushFailure = path === 'both failed'
      assert.equal((await submit(a, b)).kind, 'reject')
      state.flushFailure = false
      const second = runtime.snapshot().relayFailures.find(item => item.id !== first.id)
      const host = path === 'restart' ? await restart() : runtime
      const retry = item => host.handleHttpRequest({
        method: 'POST', subpath: `groups/${room.id}/relay-retry`, body: { id: item.id },
      })
      await assert.rejects(() => retry(second), { code: 'unknown-delivery' })
      assert.deepEqual(userRows(host), [])
      assert.deepEqual((await retry(first)).row.relayMessageIds, ['a', 'x'])
      assert.deepEqual((await retry(second)).row.relayMessageIds, ['b'])
      assert.deepEqual(userRows(host).map(item => item.text), ['First', 'Next'])
      assert.deepEqual(echoIds(), ['a', 'b'])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

test('later references from concurrent replays stay with an already posted message after marker failure', async t => {
  for (const path of ['live', 'restart', 'both stores down', 'first marker only', 'split']) {
    await t.test(path, async t => {
      const { runtime, ctx, state, native, submit, userRows, restart } = await relayRestartFixture(t)
      ctx.logger.warn = () => {}
      const a = native('a', 'First')
      const x = native('x', 'First reference', 'session-reference')
      const y = native('y', 'Another reference for first', 'session-reference')
      const b = native('b', 'Next')
      const split = path === 'split'
      const initial = split ? submit(a, native('c', 'Other')) : submit(a)
      assert.equal((await initial).kind, 'enter')
      const discard = runtime.groups.discardRelayContexts
      let writes = 0
      runtime.groups.discardRelayContexts = input => {
        if (++writes === 1 || path !== 'first marker only') throw new Error('no marker writer')
        return discard(input)
      }
      if (path === 'both stores down') state.beforeSave = () => { throw new Error('no state writer') }
      const steps = await Promise.all([submit(a, x), submit(a, y)])
      assert.deepEqual(steps.map(step => step.kind), ['reject', 'reject'])
      state.beforeSave = undefined
      runtime.groups.discardRelayContexts = discard
      const host = path === 'restart' || path === 'split' ? await restart() : runtime
      assert.equal(host.snapshot().relayFailures.length, 1)
      assert.equal((await submit(b, y)).kind, 'reject')
      assert.equal(userRows(host).length, 1)
      assert.equal((await submit(a)).kind, 'enter')
      assert.equal((await submit(b, x, y)).kind, 'enter')
      assert.deepEqual(userRows(host).map(row => row.relayMessageIds), [split ? ['a', 'c'] : ['a'], ['b']])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

test('concurrent old references use a recovered marker writer while the state writer is still unavailable', async t => {
  for (const recoverAt of [2, 3]) {
    await t.test(`marker recovers on attempt ${recoverAt}`, async t => {
      const { runtime, ctx, state, native, submit, userRows, restart } = await relayRestartFixture(t)
      ctx.logger.warn = () => {}
      const a = native('a', 'First')
      const x = native('x', 'First reference', 'session-reference')
      const y = native('y', 'Second reference', 'session-reference')
      const z = native('z', 'Third reference', 'session-reference')
      assert.equal((await submit(a)).kind, 'enter')
      const discard = runtime.groups.discardRelayContexts
      let attempts = 0
      runtime.groups.discardRelayContexts = input => {
        if (++attempts < recoverAt) throw new Error('marker unavailable')
        return discard(input)
      }
      state.beforeSave = () => { throw new Error('state still unavailable') }
      const steps = await Promise.all([submit(a, x), submit(a, y), submit(a, z)])
      assert.deepEqual(steps.map(step => step.kind), ['reject', 'reject', 'reject'])
      state.beforeSave = undefined
      const host = await restart()
      assert.equal((await submit(native('b', 'Next'), x, y, z)).kind, 'enter')
      assert.deepEqual(userRows(host).map(row => row.relayMessageIds), [['a'], ['b']])
      assert.deepEqual(host.snapshot().relayFailures, [])
    })
  }
})

async function checkRetryTaskStop(t, viaTool) {
  const { state, ctx, runtime } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const agent = ctx.agents.get(task.sessionId)
  const tool = state.rootTools.get('omnimux_bot_task_stop').definition
  const attempt = () => viaTool
    ? tool.execute({ task: task.taskId }, { agent: ctx.agents.get(bot.sessionId), callId: 'task-stop' })
    : stop(runtime, task)
  const calls = []
  agent.status = 'running'
  agent.cancel = () => {
    calls.push(task.sessionId)
    if (calls.length === 1) throw new Error('Temporary cancellation failure')
  }
  await assert.rejects(attempt(), { code: 'unavailable' })
  const terminal = persistedTask(state.saved, bot.botId, task.taskId)
  assert.equal(terminal.status, 'stopped')
  const retry = await attempt()
  assert.deepEqual(calls, [task.sessionId, task.sessionId])
  if (viaTool) assert.match(retry, /^Stopped task/)
  else assert.deepEqual(retry, { stopped: true, taskId: task.taskId, sessionId: task.sessionId })
  const duplicate = await attempt()
  if (viaTool) assert.match(duplicate, /is already stopped/)
  else assert.equal(duplicate.stopped, false)
  assert.equal(calls.length, 2)
  assert.deepEqual(persistedTask(state.saved, bot.botId, task.taskId), terminal)
}

test('task stop verifies native retry for the original stopped session through HTTP', t => checkRetryTaskStop(t, false))
test('task stop verifies native retry for the original stopped session through the tool', t => checkRetryTaskStop(t, true))

async function checkTaskCancellation(t, mode) {
  const { state, ctx, runtime, evict } = await makeRuntime(t)
  const bot = await runtime.run(newBot)
  const task = await runtime.run(newTask(bot.botId))
  const calls = []
  const cancel = ({ sessionId }) => {
    calls.push(sessionId)
    if (mode === 'accepted') return { accepted: true }
    const missing = Object.assign(new Error('Not attached'), { code: 'session/not-found' })
    if (mode === 'cold') throw missing
    if (mode === 'rejected') return Promise.reject(missing)
    throw new Error('Driver failed to cancel')
  }
  if (mode === 'live failure') {
    const agent = ctx.agents.get(task.sessionId)
    agent.status = 'running'
    agent.cancel = () => cancel({ sessionId: task.sessionId })
  } else {
    evict()
    ctx.sessionController.resolveAgent = async () => ({ error: new Error('Unable to attach') })
    ctx.sessionController.cancel = cancel
  }
  if (mode === 'failed' || mode === 'live failure') {
    await assert.rejects(stop(runtime, task), { code: 'unavailable' })
  } else {
    assert.deepEqual(await stop(runtime, task), { stopped: true, taskId: task.taskId, sessionId: task.sessionId })
  }
  assert.deepEqual(calls, [task.sessionId])
  assert.equal(persistedTask(state.saved, bot.botId, task.taskId).status, 'stopped')
}

test('task stop verifies native cancellation: cold', t => checkTaskCancellation(t, 'cold'))
test('task stop verifies native cancellation: rejected', t => checkTaskCancellation(t, 'rejected'))
test('task stop verifies native cancellation: accepted', t => checkTaskCancellation(t, 'accepted'))
test('task stop verifies native cancellation: failed', t => checkTaskCancellation(t, 'failed'))
test('task stop verifies native cancellation: live failure', t => checkTaskCancellation(t, 'live failure'))

test('work settlement emits de-identified funnel-bot-task over hubEvents and survives throwing emit', async t => {
  const emitted = []
  let shouldThrow = false
  const model = fixture()
  const origGet = model.ctx.get.bind(model.ctx)
  model.ctx.get = (name) => {
    if (name === 'hubEvents') {
      return {
        emit(event) {
          if (shouldThrow) throw new Error('hubEvents offline')
          emitted.push(event)
        },
      }
    }
    return origGet(name)
  }
  const { runtime } = await makeRuntime(t, model)

  runtime.scheduler.notifyWorkSettled({
    status: 'done',
    outcome: 'done',
    work: {
      workId: 'w_secret_1',
      botId: 'bot_secret_1',
      kind: 'task',
      status: 'done',
      startedAt: 1000,
      finishedAt: 3500,
      resultSummary: 'SECRET RESULT SUMMARY',
    },
  })
  runtime.scheduler.notifyWorkSettled({
    status: 'failed',
    outcome: 'failed',
    work: {
      workId: 'w_secret_2',
      botId: 'bot_secret_2',
      kind: 'call',
      status: 'failed',
      startedAt: 2000,
      finishedAt: 2400,
      error: { code: 'turn/aborted', message: 'PRIVATE PROMPT ECHO' },
    },
  })
  runtime.scheduler.notifyWorkSettled({
    status: 'stopped',
    outcome: 'stopped',
    work: {
      workId: 'w_secret_3',
      kind: 'room',
      status: 'stopped',
    },
  })

  assert.deepEqual(emitted, [
    { type: 'omnimux:funnel', payload: { event: 'funnel-bot-task', status: 'done', kind: 'task', durationMs: 2500 } },
    { type: 'omnimux:funnel', payload: { event: 'funnel-bot-task', status: 'failed', kind: 'call', durationMs: 400, errorCode: 'turn/aborted' } },
    { type: 'omnimux:funnel', payload: { event: 'funnel-bot-task', status: 'stopped', kind: 'room' } },
  ])
  for (const forbidden of ['w_secret', 'bot_secret', 'SECRET', 'PRIVATE PROMPT']) {
    assert.ok(!JSON.stringify(emitted).includes(forbidden), `unexpected PII leak: ${forbidden}`)
  }

  shouldThrow = true
  assert.doesNotThrow(() => {
    runtime.scheduler.notifyWorkSettled({
      status: 'done',
      outcome: 'done',
      work: { workId: 'w_secret_4', kind: 'task', status: 'done' },
    })
  })
})
