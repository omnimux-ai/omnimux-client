import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { BUDGET_LIMITS, findDuplicatePairs, toolDefinitionChars } from '../../../../scripts/agent-tools-suite/budget.mjs'
import { createBotTasksService } from './bot-tasks.js'
import { installExtraFolders } from './extra-folders.js'
import { createGroupGoalsService } from './group-goals.js'
import { createGroupTasksService } from './group-tasks.js'
import { createGroupsService } from './groups.js'
import { createHandoffsService } from './handoffs.js'
import { createBotRuntime } from './index.js'
import { install as installMemory } from './memory.js'
import { installLocalAgents } from './local-agents/index.js'
import { createReadOwnChatService } from './read-own-chat.js'
import { createRosterService } from './roster.js'
import { createRuntimeConfig } from './runtime-config.js'
import { createScheduler } from './scheduler.js'
import { INITIAL_STATE } from './state.js'
import { mountBotTeamTools } from './tools.js'

test('5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-tools-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const teamDir = join(rootDir, 'team')
  const extDir = join(rootDir, 'external')
  const privDir = join(rootDir, 'priv')
  const dshHome = join(rootDir, 'dsh')
  for (const d of [teamDir, extDir, privDir, dshHome]) mkdirSync(d, { recursive: true })

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  let state = structuredClone(INITIAL_STATE)
  let seq = 0
  let approvalAnswer = 'allowed-once'
  const approvalRequests = []
  const agentsMap = new Map()
  const owners = new Map()

  const bridge = {
    listSelectableModels: async () => [
      {
        ref: 'deepseek/deepseek-chat',
        id: 'deepseek-chat',
        provider: 'deepseek',
        providerName: 'DeepSeek',
        name: 'DeepSeek Chat',
        supportsImage: true,
        isLocalCli: false,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      },
    ],
  }

  const fakeCtx = {
    tools: root.tools,
    logger: { warn() {} },
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => ({ id }) },
    on: () => () => {},
    get: (name) => {
      if (name === 'omnimuxBotLlmBridge') return bridge
      if (name === 'approval') {
        return {
          request: async (req) => {
            approvalRequests.push(req)
            return approvalAnswer
          },
        }
      }
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: teamDir }) }
      return undefined
    },
    workspaceRegistry: {
      ...workspaceRegistryFixture({ 'ws-team': teamDir }),
    },
    sessionController: {
      rename: async () => {},
      cancel: async () => {},
      selectModel: async sel => ({ selected: sel }),
    },
  }

  const runtimeConfig = createRuntimeConfig(fakeCtx, { getState: () => state })
  const extraFolders = installExtraFolders(fakeCtx, {
    getState: () => state,
    ownerOf: id => owners.get(id),
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
  })
  const roster = createRosterService(fakeCtx, {
    getState: () => state,
    commitState: async (next) => {
      state = structuredClone(next)
      owners.clear()
      for (const b of Object.values(state.bots)) {
        owners.set(b.sessionId, { bot: b, foreground: true })
      }
    },
    runtimeConfig,
    extraFolders,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
    provisionSession: async (_c, req) => {
      const scope = createScope(loopFiber.ctx, { id: req.sessionId })
      const agent = {
        id: req.sessionId,
        session: { id: req.sessionId, header: { cwd: req.cwd ?? teamDir } },
        ctx: scope.ctx,
        cancel() {},
        whenIdle: async () => {},
      }
      agentsMap.set(req.sessionId, agent)
      return () => undefined
    },
    mintId: p => `${p}-${++seq}`,
  })

  const mainBot = await roster.createBot({ name: 'Chief', workspaceId: 'ws-team', role: '主理人' })
  const memberBot = await roster.createBot({ name: 'Writer', workspaceId: 'ws-team', role: '文案' })
  const privBot = await roster.createBot({ name: 'Vault', workDir: privDir, private: true, role: '隐私' })

  const projectScope = createScope(loopFiber.ctx, { id: 'project-1' })
  const projectAgent = { id: 'project-1', ctx: projectScope.ctx }

  const toolsMount = mountBotTeamTools(fakeCtx, {
    getState: () => state,
    ownerOf: id => owners.get(id),
    roster,
    runtimeConfig,
    extraFolders,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
  })
  t.after(() => toolsMount.close())

  const toolNamesFor = (agent) => root.tools.getAll(agent).map(tool => tool.name).sort()

  const mainAgent = agentsMap.get(mainBot.sessionId)
  const memberAgent = agentsMap.get(memberBot.sessionId)

  // Verify `when` gating across Main Bot, Member Bot, and Project session
  assert.deepEqual(toolNamesFor(projectAgent), [])
  assert.deepEqual(toolNamesFor(memberAgent), ['omnimux_bot_env', 'omnimux_bot_list', 'omnimux_bot_list_models', 'omnimux_bot_team', 'omnimux_bot_update', 'omnimux_bot_workspace_search', 'omnimux_bot_workspace_skills'])
  assert.deepEqual(toolNamesFor(mainAgent), [
    'omnimux_bot_create',
    'omnimux_bot_delete_section',
    'omnimux_bot_env',
    'omnimux_bot_list',
    'omnimux_bot_list_models',
    'omnimux_bot_stop',
    'omnimux_bot_team',
    'omnimux_bot_update',
    'omnimux_bot_workspace_search',
    'omnimux_bot_workspace_skills',
  ])

  const byName = new Map(toolsMount.definitions.map(d => [d.name, d]))
  for (const def of toolsMount.definitions) {
    assert.deepEqual(def.output.render({}, 'sample'), [{ type: 'text', text: 'sample' }])
  }

  // `omnimux_bot_list` redacts private Bot details
  const listed = await byName.get('omnimux_bot_list').execute({}, { agent: mainAgent, callId: 'c1' })
  assert.match(listed, /Chief/)
  assert.match(listed, /Writer/)
  assert.match(listed, /private Bot, closed to other Bots/)
  assert.equal(listed.includes(privDir), false)

  // `omnimux_bot_list_models` returns models and reasoning efforts
  const modelsText = await byName.get('omnimux_bot_list_models').execute({}, { agent: memberAgent, callId: 'c2' })
  assert.match(modelsText, /deepseek\/deepseek-chat/)
  assert.match(modelsText, /efforts: low, high/)

  // `execute` double-checks reject non-Main calling create or stop
  await assert.rejects(
    () => byName.get('omnimux_bot_create').execute({ name: 'Rogue', role: 'x', instructions: 'y' }, { agent: memberAgent, callId: 'c3' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => byName.get('omnimux_bot_stop').execute({ bot_id: mainBot.id }, { agent: memberAgent, callId: 'c4' }),
    { code: 'forbidden' },
  )

  // `omnimux_bot_create` requires approval for external work_dir
  approvalAnswer = 'rejected'
  await assert.rejects(
    () => byName.get('omnimux_bot_create').execute({
      name: 'Designer', role: '设计', instructions: 'Make visuals', work_dir: extDir,
    }, { agent: mainAgent, callId: 'c5' }),
    { code: 'forbidden' },
  )
  assert.equal(approvalRequests.length, 1)

  approvalAnswer = 'allowed-once'
  const createdMsg = await byName.get('omnimux_bot_create').execute({
    name: 'Designer', role: '设计', instructions: 'Make visuals', work_dir: extDir,
  }, { agent: mainAgent, callId: 'c6' })
  assert.match(createdMsg, /Created Designer/)

  // `omnimux_bot_update` refuses permission/agentPreset/private mutations and cross-Bot member edits
  await assert.rejects(
    () => byName.get('omnimux_bot_update').execute({ permission: 'danger-full-access' }, { agent: memberAgent, callId: 'c7' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => byName.get('omnimux_bot_update').execute({ agentPreset: 'other' }, { agent: mainAgent, callId: 'c8' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => byName.get('omnimux_bot_update').execute({ private: true }, { agent: mainAgent, callId: 'c9' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => byName.get('omnimux_bot_update').execute({ bot_id: mainBot.id, role: 'Boss' }, { agent: memberAgent, callId: 'c10' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => byName.get('omnimux_bot_update').execute({ bot_id: privBot.id, role: 'Hacked' }, { agent: mainAgent, callId: 'c11' }),
    { code: 'forbidden' },
  )

  const selfUpdated = await byName.get('omnimux_bot_update').execute({ role: '主笔' }, { agent: memberAgent, callId: 'c12' })
  assert.match(selfUpdated, /Updated Writer/)
  assert.equal(state.bots[memberBot.id].role, '主笔')

  // `omnimux_bot_stop` stops member Bot and refuses private Bot
  const stoppedMsg = await byName.get('omnimux_bot_stop').execute({ bot_id: memberBot.id, reason: 'Done' }, { agent: mainAgent, callId: 'c13' })
  assert.match(stoppedMsg, /Stopped Writer/)
  await assert.rejects(
    () => byName.get('omnimux_bot_stop').execute({ bot_id: privBot.id }, { agent: mainAgent, callId: 'c14' }),
    { code: 'forbidden' },
  )

  // `omnimux_bot_create` without `work_dir` falls back to Main Bot's `workDir` when `workspaceId` is absent
  const customMainDir = join(rootDir, 'custom-main')
  mkdirSync(customMainDir, { recursive: true })
  const customMain = await roster.createBot({ name: 'CustomMain', workDir: customMainDir, main: true, role: '主理' })
  const customMainAgent = agentsMap.get(customMain.sessionId)
  const inheritedRes = await byName.get('omnimux_bot_create').execute({
    name: 'Helper', role: '助手', instructions: 'Assist CustomMain',
  }, { agent: customMainAgent, callId: 'c15' })
  assert.match(inheritedRes, /Created Helper/)
  const helperBot = Object.values(state.bots).find(b => b.name === 'Helper')
  assert.equal(helperBot.workDir, customMain.workDir)
})

test('all 33 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-tools-all-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const handlers = new Map()
  const registered = []
  const ctx = {
    tools: {
      register(def, opts) {
        registered.push({ def, opts })
        return () => {}
      },
    },
    on(event, fn) {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: () => undefined },
    sessionQuery: { observeSession: async () => { throw new Error('unused') } },
    sessionController: {},
    logger: { warn() {} },
  }

  const scheduler = createScheduler(ctx, { dshHome })
  const team = mountBotTeamTools(ctx, {
    getState: () => INITIAL_STATE,
    ownerOf: () => undefined,
    roster: {},
    runtimeConfig: {},
    extraFolders: {},
  })
  const handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => INITIAL_STATE,
    ownerOf: () => undefined,
    botOf: () => undefined,
    roster: {},
    scheduler,
  })
  const tasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => INITIAL_STATE,
    commitState: async () => {},
    ownerOf: () => undefined,
    botOf: () => undefined,
    scheduler,
    handoffs,
    approvals: {},
    extraFolders: {},
    mintId: k => `${k}-1`,
  })
  const groups = createGroupsService(ctx, {
    getState: () => INITIAL_STATE,
    commitState: async () => {},
    ownerOf: () => undefined,
    botOf: () => undefined,
    scheduler,
  })
  const groupTasks = createGroupTasksService(ctx, {
    getState: () => INITIAL_STATE,
    commitState: async () => {},
    ownerOf: () => undefined,
    botOf: () => undefined,
  })
  const groupGoals = createGroupGoalsService(ctx, {
    getState: () => INITIAL_STATE,
    commitState: async () => {},
    ownerOf: () => undefined,
    botOf: () => undefined,
  })
  const readOwnChat = createReadOwnChatService(ctx, {
    ownerOf: () => undefined,
    botOf: () => undefined,
  })
  const memory = installMemory({
    ctx,
    config: { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false },
    home: dshHome,
    state: INITIAL_STATE,
    readOnly: () => undefined,
    load: async () => {},
    warn() {},
    botOf: () => undefined,
    roomOf: () => undefined,
    isMain: () => false,
    isPrivate: () => false,
    findBot: () => undefined,
    selfOf: () => undefined,
    chatOf: () => undefined,
    groupSessionsOf: () => [],
    chatOwners: new Map(),
    groupOwners: new Map(),
    roomOwners: new Map(),
    taskOwners: new Map(),
    pastOwners: new Map(),
    eventsBackwards: async function* () {},
    historyEntry: () => undefined,
    partsOfThread: () => [],
    clock: () => '',
    groupLinesAfter: async () => [],
  })
  const localAgents = installLocalAgents({
    ctx,
    home: dshHome,
    state: INITIAL_STATE,
    readOnly: () => undefined,
    isLocalAgentRoute: () => false,
    updateState: async () => {},
    llmBridge: () => null,
  })
  t.after(() => {
    localAgents.dispose()
    memory.close()
    readOwnChat.close()
    groupGoals.close()
    groupTasks.close()
    groups.close()
    tasks.close()
    handoffs.close()
    team.close()
    scheduler.close()
  })

  const defs = registered.map(r => r.def)
  assert.equal(defs.length, 33)
  const manifestPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dsh.manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const manifestNames = manifest.capabilities.tools.map(entry => entry.name).sort()
  const regNames = defs.map(d => d.name).sort()
  assert.deepEqual(regNames, manifestNames)

  const byName = new Map(defs.map(d => [d.name, d]))
  const alwaysReadOnly = [
    ['omnimux_bot_list', {}],
    ['omnimux_bot_list_models', {}],
    ['omnimux_bot_task_list', {}],
    ['omnimux_bot_task_read', { task: 't1' }],
    ['omnimux_bot_group_read', { group: 'g1' }],
    ['omnimux_bot_read_own_chat', {}],
    ['omnimux_bot_recall', {}],
    ['omnimux_bot_workspace_skills', {}],
    ['omnimux_bot_workspace_search', { query: 'test' }],
  ]
  for (const [name, sampleArgs] of alwaysReadOnly) {
    assert.equal(byName.get(name)?.isConcurrencySafe?.(sampleArgs), true, `${name} must declare isConcurrencySafe() === true`)
  }
  assert.equal(byName.get('omnimux_bot_group_task')?.isConcurrencySafe?.({ action: 'show' }), true)
  assert.equal(byName.get('omnimux_bot_group_task')?.isConcurrencySafe?.({ action: 'open' }), false)
  assert.equal(byName.get('omnimux_bot_group_todo')?.isConcurrencySafe?.({ action: 'list' }), true)
  assert.equal(byName.get('omnimux_bot_group_todo')?.isConcurrencySafe?.({ action: 'add' }), false)
  assert.equal(byName.get('omnimux_bot_group_goal')?.isConcurrencySafe?.({ action: 'show' }), true)
  assert.equal(byName.get('omnimux_bot_group_goal')?.isConcurrencySafe?.({ action: 'start' }), false)
  assert.equal(byName.get('omnimux_bot_env')?.isConcurrencySafe?.({ action: 'list' }), true)
  assert.equal(byName.get('omnimux_bot_env')?.isConcurrencySafe?.({ action: 'get' }), true)
  assert.equal(byName.get('omnimux_bot_env')?.isConcurrencySafe?.({ action: 'check' }), false)
  assert.equal(byName.get('omnimux_bot_env')?.isConcurrencySafe?.({ action: 'save' }), false)
  assert.equal(byName.get('omnimux_bot_env')?.isConcurrencySafe?.({ action: 'delete' }), false)
  assert.equal(byName.get('omnimux_bot_team')?.isConcurrencySafe?.({ action: 'readiness' }), true)
  assert.equal(byName.get('omnimux_bot_team')?.isConcurrencySafe?.({ action: 'readiness', run_probes: true }), false)
  assert.equal(byName.get('omnimux_bot_team')?.isConcurrencySafe?.({ action: 'create' }), false)
  assert.equal(byName.get('omnimux_bot_team')?.isConcurrencySafe?.({ action: 'record_verification' }), false)
  assert.equal(byName.get('omnimux_bot_delete_section')?.isConcurrencySafe, undefined)
  assert.equal(byName.get('omnimux_bot_update')?.isConcurrencySafe, undefined)

  // Every mutating tool outside the 9 read-only tools and 5 action-gated read verbs must never return true
  const readOnlySet = new Set(alwaysReadOnly.map(([name]) => name))
  const actionGatedReadVerbs = new Map([
    ['omnimux_bot_group_task', { action: 'open' }],
    ['omnimux_bot_group_todo', { action: 'add' }],
    ['omnimux_bot_group_goal', { action: 'start' }],
    ['omnimux_bot_env', { action: 'save' }],
    ['omnimux_bot_team', { action: 'create' }],
  ])
  const sampleMutatingArgs = new Map([
    ['omnimux_bot_remember', { text: 'fact' }],
    ['omnimux_bot_forget', { entry: 'fact' }],
    ['omnimux_bot_create', { name: 'Bot', role: 'Dev', instructions: 'Help' }],
    ['omnimux_bot_update', { name: 'Bot' }],
    ['omnimux_bot_stop', { bot_id: 'b1' }],
    ['omnimux_bot_delete_section', { section_id: 'sec-1' }],
    ['omnimux_bot_start_task', { title: 'Task', brief: 'Do work' }],
    ['omnimux_bot_task_send', { task: 't1', message: 'hi' }],
    ['omnimux_bot_task_stop', { task: 't1' }],
    ['omnimux_bot_delegate', { to: 'b1', task: 'work' }],
    ['omnimux_bot_ask_back', { work_id: 'w1', question: 'why?' }],
    ['omnimux_bot_answer_work', { work_id: 'w1', answer: 'ok' }],
    ['omnimux_bot_cancel_work', { work_id: 'w1' }],
    ['omnimux_bot_note', { to: 'b1', text: 'fyi' }],
    ['omnimux_bot_group_create', { name: 'G', members: ['b1', 'b2'] }],
    ['omnimux_bot_group_update', { group: 'g1' }],
    ['omnimux_bot_group_delete', { group: 'g1', confirm: true }],
    ['omnimux_bot_group_post', { group: 'g1', text: 'hello' }],
    ['omnimux_bot_approve_cli_action', { action: 'run' }],
  ])
  for (const def of defs) {
    if (readOnlySet.has(def.name)) continue
    const sampleArgs = actionGatedReadVerbs.get(def.name) ?? sampleMutatingArgs.get(def.name) ?? {}
    assert.notEqual(
      def.isConcurrencySafe?.(sampleArgs),
      true,
      `mutating tool ${def.name} must not declare isConcurrencySafe() === true`,
    )
  }

  for (const def of defs) {
    assert.equal(typeof def.output?.schema, 'object')
    assert.equal(typeof def.output?.render, 'function')
    const chars = toolDefinitionChars(def)
    assert.ok(chars <= BUDGET_LIMITS.toolChars, `${def.name} exceeds budget: ${chars}`)
    assert.equal(JSON.stringify(def).includes('·'), false, `${def.name} contains middle dot`)
  }
  for (const entry of manifest.capabilities.tools) {
    assert.equal(JSON.stringify(entry).includes('·'), false, `manifest ${entry.name} contains middle dot`)
  }
  const annotated = defs.map(d => ({ ...d, _plugin: 'omnimux-bots' }))
  assert.deepEqual(findDuplicatePairs(annotated), [])
})

test('all 33 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-tools-when-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  for (const d of [dshHome, wsDir]) mkdirSync(d, { recursive: true })

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop-when', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        ctx: scope.ctx,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  let savedState
  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    tools: root.tools,
    on: () => () => {},
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => sessionsMap.get(id), async flush() { return true } },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) { savedState = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }),
    sessionQuery: {
      observeSession: async () => {
        throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())

  const toolNamesFor = (agent) => root.tools.getAll(agent).map(tool => tool.name).sort()

  const projectAgent = makeAgent('project-1')
  const mainBot = await runtime.run({ requestId: 'r1', action: 'createBot', name: 'Main', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runtime.run({ requestId: 'r2', action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runtime.run({ requestId: 'r3', action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
  const outsider = await runtime.run({ requestId: 'r4', action: 'createBot', name: 'Outsider', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })

  const mainAgent = agentsMap.get(mainBot.sessionId)
  const alphaFg = agentsMap.get(alpha.sessionId)
  const outsiderFg = agentsMap.get(outsider.sessionId)

  // 1. Project session sees ZERO omnimux_bot_* tools
  assert.deepEqual(toolNamesFor(projectAgent), [])

  // 2. Non-Main Bot foreground (0 groups) sees NO group_* tools, sees memory tools
  const alphaToolsBefore = toolNamesFor(alphaFg)
  assert.equal(alphaToolsBefore.some(n => n.startsWith('omnimux_bot_group_')), false)
  assert.ok(alphaToolsBefore.includes('omnimux_bot_read_own_chat'))
  assert.ok(alphaToolsBefore.includes('omnimux_bot_remember'))
  assert.ok(alphaToolsBefore.includes('omnimux_bot_forget'))
  assert.ok(alphaToolsBefore.includes('omnimux_bot_recall'))
  assert.ok(alphaToolsBefore.includes('omnimux_bot_workspace_skills'))

  // 3. Main Bot foreground (0 groups) sees ONLY omnimux_bot_group_create among group_* tools
  const mainToolsBefore = toolNamesFor(mainAgent)
  assert.deepEqual(mainToolsBefore.filter(n => n.startsWith('omnimux_bot_group_')), ['omnimux_bot_group_create'])

  // Create a group with Alpha (admin) and Beta (member); Outsider is NOT a member
  const room = await runtime.groups.createGroup({
    name: 'GatingRoom',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })
  const alphaRoomSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))
  const betaRoomSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === beta.botId))
  const alphaRoomAgent = agentsMap.get(alphaRoomSid)
  const betaRoomAgent = agentsMap.get(betaRoomSid)

  // 4. Project session still sees ZERO tools; Outsider sees NO group_* tools
  assert.deepEqual(toolNamesFor(projectAgent), [])
  assert.equal((toolNamesFor(outsiderFg)).some(n => n.startsWith('omnimux_bot_group_')), false)

  // 5. Non-Main Group Member inside group session sees group_{post,read,task,todo,goal} + read_own_chat, NOT create/update/delete/note
  const betaRoomTools = toolNamesFor(betaRoomAgent)
  assert.deepEqual(betaRoomTools.filter(n => n.startsWith('omnimux_bot_group_')), [
    'omnimux_bot_group_goal',
    'omnimux_bot_group_post',
    'omnimux_bot_group_read',
    'omnimux_bot_group_task',
    'omnimux_bot_group_todo',
  ])
  assert.ok(betaRoomTools.includes('omnimux_bot_read_own_chat'))
  assert.equal(betaRoomTools.includes('omnimux_bot_note'), false)

  // 6. Non-Main Group Admin inside group session also sees group_update (still not create/delete)
  const alphaRoomTools = toolNamesFor(alphaRoomAgent)
  assert.deepEqual(alphaRoomTools.filter(n => n.startsWith('omnimux_bot_group_')), [
    'omnimux_bot_group_goal',
    'omnimux_bot_group_post',
    'omnimux_bot_group_read',
    'omnimux_bot_group_task',
    'omnimux_bot_group_todo',
    'omnimux_bot_group_update',
  ])

  // 7. Main Bot (>= 1 group) sees all group tools except group_task (since Main is not inside a group session)
  const mainToolsAfter = toolNamesFor(mainAgent)
  assert.deepEqual(mainToolsAfter.filter(n => n.startsWith('omnimux_bot_group_')), [
    'omnimux_bot_group_create',
    'omnimux_bot_group_delete',
    'omnimux_bot_group_goal',
    'omnimux_bot_group_post',
    'omnimux_bot_group_read',
    'omnimux_bot_group_todo',
    'omnimux_bot_group_update',
  ])

  // 8. read_own_chat.execute refuses projectAgent even if args.botId is spoofed
  const readOwnDef = root.tools.get('omnimux_bot_read_own_chat', mainAgent)
  await assert.rejects(
    () => readOwnDef.execute({ botId: mainBot.botId }, { agent: projectAgent, callId: 'spoof' }),
    { code: 'forbidden' },
  )

  // 9. omnimux_bot_approve_cli_action is exposed ONLY on local CLI sessions and absent on all built-in sessions
  assert.equal(alphaToolsBefore.includes('omnimux_bot_approve_cli_action'), false)
  assert.equal(mainToolsBefore.includes('omnimux_bot_approve_cli_action'), false)
  assert.equal(betaRoomTools.includes('omnimux_bot_approve_cli_action'), false)
  assert.equal(alphaRoomTools.includes('omnimux_bot_approve_cli_action'), false)

  await runtime.run({ requestId: 'r-local', action: 'updateBot', botId: alpha.botId, model: 'local-claude-code/sonnet' })
  const localAlphaBot = runtime.snapshot().bots.find(b => b.id === alpha.botId)
  const localAlphaAgent = makeAgent(localAlphaBot.sessionId)
  const localTools = toolNamesFor(localAlphaAgent)
  assert.equal(localTools.includes('omnimux_bot_approve_cli_action'), true)

  // 10. Main Bot omnimux_bot_list includes Sidebar sections counts and omnimux_bot_delete_section deletes only empty sections
  await runtime.run({ requestId: 'sec-occupied', action: 'saveSection', name: 'Occupied', items: [beta.botId] })
  await runtime.run({ requestId: 'sec-empty', action: 'saveSection', name: 'Empty Drawer' })
  const sectionsAfter = runtime.snapshot().sections
  const occSec = sectionsAfter.find(s => s.name === 'Occupied')
  const emptySec = sectionsAfter.find(s => s.name === 'Empty Drawer')
  assert.ok(occSec && emptySec)

  const listDef = root.tools.get('omnimux_bot_list', mainAgent)
  const mainListText = await listDef.execute({}, { agent: mainAgent, callId: 'list-main-sec' })
  assert.match(mainListText, /Sidebar sections:/)
  assert.match(mainListText, new RegExp(`"${occSec.name}" \\[${occSec.id}\\] — 1 entry`))
  assert.match(mainListText, new RegExp(`"${emptySec.name}" \\[${emptySec.id}\\] — 0 entries \\(empty\\)`))

  const delSecDef = root.tools.get('omnimux_bot_delete_section', mainAgent)
  const refNonEmpty = await delSecDef.execute({ section_id: occSec.id }, { agent: mainAgent, callId: 'del-occ' })
  assert.match(refNonEmpty, /still has 1 entry/)
  assert.ok(runtime.snapshot().sections.some(s => s.id === occSec.id))

  const delEmptyOut = await delSecDef.execute({ section_id: emptySec.id }, { agent: mainAgent, callId: 'del-empty' })
  assert.match(delEmptyOut, new RegExp(`Deleted empty sidebar section "${emptySec.name}" \\[${emptySec.id}\\]`))
  assert.equal(runtime.snapshot().sections.some(s => s.id === emptySec.id), false)
})
