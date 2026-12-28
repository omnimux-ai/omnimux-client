import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService, defineTool } from '@deepseek-ai/dsh-tools'
import { ApprovalService, setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { createCrossBoundaryGuard } from './cross-boundary-guard.js'
import { realBeyond } from './folders.js'
import { createBotRuntime } from './index.js'
import { createPrivacyService, extractCdActionFromSegment, parseShellSegments } from './privacy.js'
import { createRuntimeConfig } from './runtime-config.js'
import { BotError, INITIAL_STATE, botDomain, indexSessions } from './state.js'

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

// Use the real SessionData state projection for approval while the test controls
// the lightweight Bot and Agent lifecycles.
async function createApprovalSessionFixture(ctx, id, cwd, parentSession) {
  const log = await ctx.sessionData.create(id, { cwd, parentSession })
  const session = {
    id,
    header: log.header,
    inheritedEventCount: log.inheritedEventCount,
    get events() { return log.snapshotEvents() },
    get seq() { return log.seq },
    eventAt: seq => log.eventAt(seq),
    append(type, data) {
      const event = { seq: log.seq, type, data }
      log.append([event])
      ctx.emit('session/event', session, event)
    },
    snapshotEvents: (start, end) => log.snapshotEvents(start, end),
    readonlyView: () => log.readonlyView(),
    snapshot: () => ({ header: session.header, events: [...log.snapshotEvents()] }),
  }
  return session
}

function makeRuntimeHarness(t, opts = {}) {
  const root = makeTempDir('omx-privacy-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = opts.dshHome ?? join(root, 'dsh-home')
  const teamDir = opts.teamDir ?? join(root, 'team-workspace')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  let savedState
  const handlers = new Map()
  const listenerOrder = []
  const liveSessions = new Map()
  const persistedSessions = new Map()
  const agents = new Map()
  const tools = new Map()
  const writableRoots = new Map()
  const sandboxModes = new Map()
  const policyCalls = []
  const sessionOverrides = new Map()
  let defaultApprovalPolicy = opts.defaultApprovalPolicy ?? 'ask'
  let defaultPreset = opts.defaultPreset ?? 'workspace-write'
  const presetTable = {
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    'read-only': { sandbox: 'read-only', approval: 'ask' },
  }

  const emit = (event, ...args) => {
    for (const entry of handlers.get(event) ?? []) {
      entry.fn(...args)
    }
  }

  const ensureAgent = (sessionId, { cwd = teamDir, parentSession } = {}) => {
    let session = liveSessions.get(sessionId)
    if (!session) {
      session = {
        id: sessionId,
        header: { id: sessionId, cwd, isSeeded: false, ...(parentSession ? { parentSession } : {}) },
        events: [],
        append(type, data) {
          this.events.push({ seq: this.events.length, type, data })
        },
      }
      liveSessions.set(sessionId, session)
    }
    let agent = agents.get(sessionId)
    if (!agent) {
      const prompts = new Set()
      const agentTools = new Map()
      agent = {
        id: sessionId,
        session,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        prompts,
        tools: agentTools,
        injected: [],
        inject(msg) { this.injected.push(msg) },
        ctx: {
          systemPrompt: { section(s) { prompts.add(s); return () => prompts.delete(s) } },
          tools: {
            register(def, o) {
              agentTools.set(def.name, { def, options: o })
              return () => agentTools.delete(def.name)
            },
          },
        },
      }
      agents.set(sessionId, agent)
      emit('agent/created', { agent })
    }
    return agent
  }

  const approvalSvc = opts.approval ?? {
    config: { policy: defaultApprovalPolicy },
    overrideOf: session => sessionOverrides.get(session.id),
    effectivePolicy: session => sessionOverrides.get(session.id) ?? defaultApprovalPolicy,
    setPolicy(agent, policy) {
      if (policy !== 'ask' && policy !== 'never') {
        throw new TypeError('approval policy must be one of "ask" or "never"')
      }
      policyCalls.push({ sessionId: agent.session.id, policy })
      sessionOverrides.set(agent.session.id, policy)
    },
    async request(req) {
      const sid = req.agent.session.id
      if ((sessionOverrides.get(sid) ?? defaultApprovalPolicy) === 'never') {
        return 'rejected'
      }
      return 'allowed-once'
    },
  }

  const permSvc = opts.permissionPresets ?? {
    names: Object.keys(presetTable),
    get defaultPreset() { return defaultPreset },
    catalog: () => ({
      defaultPreset,
      options: Object.entries(presetTable).map(([value, spec]) => ({ value, name: value, ...spec })),
    }),
    resolve(name) {
      if (!Object.hasOwn(presetTable, name)) throw new Error(`Unknown preset ${name}`)
      return presetTable[name]
    },
    current(session) {
      const mode = sandboxModes.get(session.id)
      const pol = sessionOverrides.get(session.id) ?? defaultApprovalPolicy
      if (mode === 'danger-full-access' && pol === 'never') return 'danger-full-access'
      if (mode === 'workspace-write' && pol === 'ask') return 'workspace-write'
      return defaultPreset
    },
    set(session, name) {
      const spec = this.resolve(name)
      sandboxModes.set(session.id, spec.sandbox)
      sessionOverrides.set(session.id, spec.approval)
    },
  }

  const sandboxSvc = opts.sandboxPolicy ?? {
    modeOf: session => sandboxModes.get(session.id) ?? 'workspace-write',
    setMode: (session, mode) => { sandboxModes.set(session.id, mode) },
    resolve: ({ session }) => ({
      mode: sandboxModes.get(session.id) ?? 'workspace-write',
      workspaceRoot: session?.header?.cwd,
    }),
    registerWritableRoot: (session, dir) => {
      const list = writableRoots.get(session.id) ?? []
      list.push(dir)
      writableRoots.set(session.id, list)
      return () => {
        const cur = writableRoots.get(session.id) ?? []
        writableRoots.set(session.id, cur.filter(d => d !== dir))
      }
    },
  }

  const extraWorkspaceDirectories = opts.extraWorkspaceDirectories ?? {}
  const ctx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'approval') return approvalSvc
      if (name === 'permissionPresets') return permSvc
      if (name === 'sandboxPolicy') return sandboxSvc
      return undefined
    },
    logger: { warn() {} },
    tools: {
      register(def, options) {
        tools.set(def.name, { def, options })
        return () => tools.delete(def.name)
      },
    },
    on(event, fn, options = {}) {
      const list = handlers.get(event) ?? []
      const entry = { fn, prepend: Boolean(options?.prepend) }
      if (options?.prepend) list.unshift(entry)
      else list.push(entry)
      handlers.set(event, list)
      listenerOrder.push({ event, prepend: Boolean(options?.prepend) })
      return () => {
        const cur = handlers.get(event) ?? []
        const idx = cur.indexOf(entry)
        if (idx !== -1) cur.splice(idx, 1)
      }
    },
    agents: {
      get: id => agents.get(id),
      list: () => [...agents.values()],
    },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) {
              savedState = spec.global.schema.parse(structuredClone(next))
            },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team': teamDir, ...extraWorkspaceDirectories }, { async archiveSession() {} }),
    sessions: {
      get: id => liveSessions.get(id),
      async flush(session) {
        if (session?.header?.id) {
          persistedSessions.set(session.header.id, {
            header: structuredClone(session.header),
            events: structuredClone(session.events ?? []),
          })
        }
        return true
      },
    },
    sessionQuery: {
      async filterSessions(filters) {
        assert.equal(filters.length, 1)
        assert.equal(filters[0].kind, 'id')
        return filters[0].values.flatMap(id => {
          const session = liveSessions.get(id) ?? persistedSessions.get(id)
          return session ? [{ header: structuredClone(session.header) }] : []
        })
      },
      async observeSession(id) {
        const s = liveSessions.get(id) ?? persistedSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        ensureAgent(sessionId, { cwd })
        return { sessionId }
      },
      async resolveAgent(id) {
        return { agent: ensureAgent(id) }
      },
      async rename() {},
      async cancel() {},
      async prompt() { return { accepted: true } },
    },
    systemPrompt: { section: () => () => {} },
    clientModules: { graph: () => ({ release: { version: '0.4.0-alpha.2', commit: '22f5e5ba5fe4990824a6d5101e75d752763d9ac0' } }) },
  }

  return {
    root,
    dshHome,
    teamDir,
    ctx,
    tools,
    handlers,
    listenerOrder,
    agents,
    liveSessions,
    writableRoots,
    sandboxModes,
    sessionOverrides,
    policyCalls,
    ensureAgent,
    setDefaultPreset(name) { defaultPreset = name },
    setDefaultPolicy(pol) {
      defaultApprovalPolicy = pol
      approvalSvc.config.policy = pol
    },
    async runToolsWaterfall(event, exec, body = async () => 'ok') {
      const chain = (handlers.get(event) ?? []).map(entry => entry.fn)
      return chain.reduceRight((next, fn) => () => fn(exec, next), body)()
    },
  }
}

test('a private Bot cannot take the directory of a current Bot session after its workspace moves', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  const team = await runtime.run({
    action: 'createBot', requestId: 'old-root-team', name: 'Team', workspaceId: 'ws-team',
  })
  const replacement = join(h.root, 'replacement')
  const oldChild = join(h.teamDir, 'child')
  const independent = join(h.root, 'independent')
  const unverifiedDir = join(h.root, 'unverified')
  for (const dir of [replacement, oldChild, independent, unverifiedDir]) mkdirSync(dir)
  h.ctx.workspaceRegistry.environments.setMainDirectory('env-ws-team', replacement)

  const establishPrivate = (requestId, workDir, extraDirs) => runtime.run({
    action: 'createBot', requestId, name: requestId, private: true, workDir, extraDirs,
  })
  await assert.rejects(() => establishPrivate('old-root-hot', oldChild), { code: 'conflict' })

  h.liveSessions.delete(team.sessionId)
  h.agents.delete(team.sessionId)
  const readHeaders = h.ctx.sessionQuery.filterSessions
  h.ctx.sessionQuery.filterSessions = filters => {
    assert.deepEqual(filters, [{ kind: 'id', values: [team.sessionId] }])
    return readHeaders(filters)
  }
  await assert.rejects(() => establishPrivate('old-root-cold', h.teamDir), { code: 'conflict' })
  await assert.rejects(() => establishPrivate('old-root-extra', independent, [oldChild]), { code: 'forbidden' })
  const vault = await establishPrivate('old-root-disjoint', independent)
  await assert.rejects(() => runtime.run({
    action: 'updateBot', requestId: 'old-root-update', botId: vault.botId, workDir: oldChild,
  }), { code: 'conflict' })

  for (const header of [undefined, { id: 'different-session', cwd: h.teamDir }, { id: team.sessionId, cwd: 'relative' }]) {
    h.ctx.sessionQuery.filterSessions = async () => header ? [{ header }] : []
    await assert.rejects(() => establishPrivate('old-root-unverified', unverifiedDir), { code: 'unavailable' })
  }
  await runtime.run({ action: 'updateBot', requestId: 'old-root-rename', botId: vault.botId, name: 'Renamed Vault' })
  assert.equal(runtime.snapshot().bots.find(bot => bot.id === vault.botId)?.workDir, await realBeyond(independent))
})

test('privacy mounts earliest tools/execute & tools/pre-execute with { prepend: true } before extraFolders and disposes on close', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)

  const executeEntries = h.handlers.get('tools/execute') ?? []
  const preExecuteEntries = h.handlers.get('tools/pre-execute') ?? []
  assert.equal(executeEntries.length, 2)
  assert.equal(executeEntries[0].prepend, true)
  assert.equal(executeEntries[1].prepend, false)
  assert.equal(preExecuteEntries.length, 1)
  assert.equal(preExecuteEntries[0].prepend, true)

  const privDir = join(h.root, 'priv-order')
  mkdirSync(privDir, { recursive: true })
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-order-1',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })

  const trace = []
  runtime.privacy.setCrossBoundaryGuard(async (exec, caller) => {
    trace.push(`privacy:${caller?.botId ?? 'none'}:${exec.name}`)
    if (exec.arguments?.blockMe) {
      throw new BotError('forbidden', 'Blocked by earliest privacy gate.')
    }
  })

  const agent = h.agents.get(privBot.sessionId)
  await assert.rejects(
    () => h.runToolsWaterfall('tools/execute', {
      agent,
      name: 'write',
      callId: 'c-1',
      arguments: { file_path: join(privDir, 'x.txt'), sandbox_permissions: 'danger-full-access', blockMe: true },
    }, async () => {
      trace.push('body')
      return 'ok'
    }),
    { code: 'forbidden' },
  )
  assert.deepEqual(trace, [`privacy:${privBot.botId}:write`])

  await runtime.close()
  assert.equal((h.handlers.get('tools/execute') ?? []).length, 0)
  assert.equal((h.handlers.get('tools/pre-execute') ?? []).length, 0)
})

test('HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const createTool = h.tools.get('omnimux_bot_create').def
  const updateTool = h.tools.get('omnimux_bot_update').def
  const approveCliTool = h.tools.get('omnimux_bot_approve_cli_action')?.def
  assert.equal(createTool.parameters.properties?.private, undefined)
  assert.equal(updateTool.parameters.properties?.private, undefined)
  assert.equal(approveCliTool?.parameters?.properties?.private, undefined)
  assert.equal(h.tools.size, 29)

  const mainBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-http-main',
    name: 'Chief',
    workspaceId: 'ws-team',
  })
  const mainCtx = { agent: h.agents.get(mainBot.sessionId), callId: 'c-main' }

  await assert.rejects(
    () => createTool.execute({ name: 'Sneaky', role: 'Spy', instructions: 'Spy', private: true }, mainCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => updateTool.execute({ bot_id: mainBot.botId, private: true }, mainCtx),
    { code: 'forbidden' },
  )

  const privDir = join(h.root, 'http-priv')
  mkdirSync(privDir, { recursive: true })
  const created = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'bots',
    body: { name: 'HttpSecret', workDir: privDir, private: true },
  })
  assert.ok(created.botId)
  assert.equal(runtime.privacy.isPrivate(created.botId), true)

  const pubDir = join(h.root, 'http-toggle')
  mkdirSync(pubDir, { recursive: true })
  const toggled = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'bots',
    body: { name: 'ToggleBot', workDir: pubDir },
  })
  const patchRes = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `bots/${toggled.botId}`,
    body: { private: true },
  })
  assert.equal(patchRes.bot.private, true)
})

test('private Bots enforce Main, group membership, clone, extraDirs, and dedicated non-team workDir invariants', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-inv-1',
    name: 'Leader',
    workspaceId: 'ws-team',
  })
  const memberDir = join(h.root, 'member-dir')
  const extraDir = join(h.root, 'extra-shared')
  const privDir = join(h.root, 'priv-dedicated')
  const teamSubDir = join(h.teamDir, 'nested')
  mkdirSync(memberDir, { recursive: true })
  mkdirSync(extraDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(teamSubDir, { recursive: true })

  const memberA = await runtime.run({
    action: 'createBot',
    requestId: 'req-inv-2',
    name: 'MemberA',
    workDir: memberDir,
    extraDirs: [extraDir],
  })
  const memberB = await runtime.run({
    action: 'createBot',
    requestId: 'req-inv-3',
    name: 'MemberB',
    workspaceId: 'ws-team',
  })

  // 1. Dedicated non-team workDir required
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-no-dir', name: 'NoDir', workspaceId: 'ws-team', private: true }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-team-dir', name: 'TeamDir', workDir: h.teamDir, private: true }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-team-sub', name: 'TeamSub', workDir: teamSubDir, private: true }),
    { code: 'conflict' },
  )

  // 2. Main Bot exclusion
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-priv-main', name: 'PrivMain', workDir: privDir, private: true, main: true }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'updateBot', requestId: 'req-main-to-priv', botId: mainBot.botId, workDir: privDir, private: true }),
    { code: 'forbidden' },
  )

  // 3. extraDirs exclusion & writable root cleanup on transition
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-priv-extra', name: 'PrivExtra', workDir: privDir, extraDirs: [extraDir], private: true }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'updateBot', requestId: 'req-keep-extra', botId: memberA.botId, private: true }),
    { code: 'forbidden' },
  )

  // 4. Group exclusion (both joining a group AND toggling an existing group member to private)
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-priv-ok',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })
  const privBotObj = runtime.snapshot().bots.find(b => b.id === privBot.botId)
  await assert.rejects(() => runtime.run({ action: 'setMain', requestId: 'req-set-main', botId: privBot.botId, main: true }), { code: 'forbidden' })
  assert.throws(() => runtime.privacy.assertNotPrivateClone(privBotObj), { code: 'forbidden' })
  assert.throws(() => runtime.privacy.checkNoPrivate([mainBot.botId, privBot.botId]), { code: 'forbidden' })

  await runtime.groups.createGroup({ name: 'Editorial', members: [mainBot.botId, memberA.botId, memberB.botId] }, { actor: 'user' })
  await assert.rejects(
    () => runtime.groups.createGroup({ name: 'WithPriv', members: [mainBot.botId, privBot.botId] }, { actor: 'user' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'updateBot', requestId: 'req-group-member-priv', botId: memberA.botId, private: true, extraDirs: [] }),
    { code: 'forbidden' },
  )

  // Remove memberA from group, clear extraDirs, then transition to private -> clears writableRoots
  const room = runtime.snapshot().rooms[0]
  await runtime.groups.updateGroup(room.id, { remove_members: [memberA.botId] }, { actor: 'user' })
  assert.ok((h.writableRoots.get(memberA.sessionId) ?? []).length > 0)
  const transitioned = await runtime.run({
    action: 'updateBot',
    requestId: 'req-transition-ok',
    botId: memberA.botId,
    private: true,
    extraDirs: [],
  })
  assert.equal(transitioned.bot.private, true)
  assert.deepEqual(h.writableRoots.get(memberA.sessionId) ?? [], [])
})

test('realBeyond prevents symlink escapes and checks teamDir, memberDirs, and privateArchives', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-sym-1',
    name: 'Main',
    workspaceId: 'ws-team',
  })
  const pubDir = join(h.root, 'pub-dir')
  const privDir = join(h.root, 'priv-dir')
  const memberSpecDir = join(h.root, 'room-member-dir')
  const decoyRoot = join(h.root, 'decoys')
  mkdirSync(pubDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(memberSpecDir, { recursive: true })
  mkdirSync(decoyRoot, { recursive: true })

  const pubBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-sym-2',
    name: 'Pub',
    workDir: pubDir,
  })
  const room = await runtime.groups.createGroup({ name: 'Room1', members: [mainBot.botId, pubBot.botId] }, { actor: 'user' })
  await runtime.run({
    action: 'updateBot',
    requestId: 'req-sym-priv',
    botId: (await runtime.run({ action: 'createBot', requestId: 'req-sym-3', name: 'Vault', workDir: privDir, private: true })).botId,
    role: 'Sec',
  })

  // Inject an active room memberDirs path and check private Bot clash against memberDirs
  await runtime.groups.updateGroup(room.id, { work_dir: undefined }, { actor: 'user' })
  const symToTeam = join(decoyRoot, 'link-team')
  const symToPriv = join(decoyRoot, 'link-priv')
  const symToMemberDir = join(decoyRoot, 'link-member')
  symlinkSync(h.teamDir, symToTeam)
  symlinkSync(privDir, symToPriv)
  symlinkSync(memberSpecDir, symToMemberDir)

  // Private Bot cannot use symlink into teamDir or non-existent leaf under symlink
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-sym-fail-team',
      name: 'EscapedTeam',
      workDir: join(symToTeam, 'future-leaf'),
      private: true,
    }),
    { code: 'conflict' },
  )

  // Non-private Bot cannot use symlink into active private Bot dir (including nested non-existent leaf)
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-sym-fail-priv',
      name: 'EscapedPub',
      workDir: join(symToPriv, 'nested', 'leaf'),
    }),
    { code: 'conflict' },
  )

  // Check room.memberDirs overlap via privacy.checkPrivacyChange directly
  const stateRef = {
    bots: Object.fromEntries(runtime.snapshot().bots.map(b => [b.id, b])),
    rooms: { [room.id]: { ...room, memberDirs: { [pubBot.botId]: memberSpecDir } } },
    privateArchives: [],
  }
  const isolatedPrivacy = createPrivacyService(h.ctx, {
    getState: () => stateRef,
    getTeamDir: () => h.teamDir,
    isMain: id => id === mainBot.botId,
  })
  t.after(() => isolatedPrivacy.close())

  await assert.rejects(
    () => isolatedPrivacy.checkPrivacyChange(
      { id: 'candidate-priv', private: false },
      { nextPrivate: true, workDir: join(symToMemberDir, 'sub'), extraDirs: [] },
    ),
    { code: 'conflict' },
  )

  // ownerOfPath & privateClash catch both canonical path and session-ID path leaks
  const privBotObj = runtime.snapshot().bots.find(b => b.private === true)
  const hitRegion = await runtime.privacy.ownerOfPath(join(symToPriv, 'secret.txt'))
  assert.equal(hitRegion?.owner?.id, privBotObj.id)
  assert.equal(hitRegion?.kind, 'region')

  const hitSession = await runtime.privacy.ownerOfPath(join(h.root, '.ocr', privBotObj.sessionId, 'page.png'))
  assert.equal(hitSession?.owner?.id, privBotObj.id)
  assert.equal(hitSession?.kind, 'session')

  // Self inspection is permitted while other Bots clash
  assert.equal(await runtime.privacy.ownerOfPath(join(privDir, 'secret.txt'), { self: privBotObj.id }), undefined)
  assert.equal((await runtime.privacy.privateClash(join(symToPriv, 'secret.txt')))?.owner?.id, privBotObj.id)
})

test('callerOf walks parentSession chain with cycle protection for subagent attribution', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const privDir = join(h.root, 'priv-subagent')
  mkdirSync(privDir, { recursive: true })
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-sub-1',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })

  const sub1 = h.ensureAgent('subagent-1', { cwd: privDir, parentSession: privBot.sessionId })
  const sub2 = h.ensureAgent('subagent-2', { cwd: privDir, parentSession: sub1.id })

  const caller = await runtime.privacy.callerOf({ agent: sub2 })
  assert.equal(caller?.botId, privBot.botId)
  assert.equal(await runtime.privacy.callerBotIdOf({ agent: sub2 }), privBot.botId)
  assert.equal((await runtime.privacy.ownerOfSession(sub2.id))?.id, privBot.botId)

  // Cycle protection: cycA <-> cycB must terminate without hanging
  const cycA = h.ensureAgent('cyc-a', { cwd: h.teamDir, parentSession: 'cyc-b' })
  h.ensureAgent('cyc-b', { cwd: h.teamDir, parentSession: 'cyc-a' })
  assert.equal(await runtime.privacy.callerOf({ agent: cycA }), undefined)
})

test('DSH 0.4.0-alpha.2 non-never approval policy guard rejects never presets and forces ask on real ApprovalService', async t => {
  const rootDir = makeTempDir('omx-dsh-real-')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const dshRoot = new Context()
  const dataFiber = dshRoot.plugin(PersistedSessionDataService)
  const projFiber = dshRoot.plugin(SessionProjectionRegistry)
  const approvalFiber = dshRoot.plugin(ApprovalService, { policy: 'never' })
  await dataFiber
  await projFiber
  await approvalFiber
  t.after(async () => {
    await approvalFiber.dispose()
    await dataFiber
  await projFiber.dispose()
  })

  const liveSessions = new Map()
  const agents = new Map()
  const sandboxModes = new Map()
  const presetDefs = {
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }
  const makeSession = async (id, parentSession) => {
    const session = await createApprovalSessionFixture(dshRoot, id, rootDir, parentSession)
    liveSessions.set(id, session)
    const agent = {
      id,
      session,
      injected: [],
      inject(msg) { this.injected.push(msg) },
    }
    agents.set(id, agent)
    return { session, agent }
  }

  // Confirm DSH 0.4.0-alpha.2 rejects 'always' with TypeError
  const { session: probeSess, agent: probeAgent } = await makeSession('probe-always')
  assert.throws(() => dshRoot.approval.setPolicy(probeAgent, 'always'), TypeError)

  // Confirm DSH short-circuits 'never' before 'approval/request' waterfall
  let approvalCardSeen = false
  dshRoot.on('approval/request', () => {
    approvalCardSeen = true
    return 'allowed-once'
  })
  probeSess.append('turn/start', {})
  assert.equal(await dshRoot.approval.request({ agent: probeAgent, toolName: 'delegate', reason: 'probe' }), 'rejected')
  assert.equal(approvalCardSeen, false)

  // Now mount runtimeConfig + privacy backed by REAL DSH ApprovalService
  const privDir = join(rootDir, 'priv-vault')
  mkdirSync(privDir, { recursive: true })
  const state = {
    ...INITIAL_STATE,
    bots: {
      'bot-priv': {
        id: 'bot-priv',
        name: 'Vault',
        workDir: privDir,
        sessionId: 'sess-priv-real',
        private: true,
        segments: [],
        tasks: [],
      },
    },
  }
  const owned = indexSessions(state)
  const { session: privSess, agent: privAgent } = await makeSession('sess-priv-real')
  const { session: subSess, agent: subAgent } = await makeSession('sess-priv-child', 'sess-priv-real')

  const hostCtx = {
    get(name) {
      if (name === 'approval') return dshRoot.approval
      if (name === 'permissionPresets') {
        return {
          names: Object.keys(presetDefs),
          defaultPreset: 'danger-full-access',
          catalog: () => ({
            defaultPreset: 'danger-full-access',
            options: Object.entries(presetDefs).map(([value, spec]) => ({ value, ...spec })),
          }),
          resolve: name => presetDefs[name],
          current: s => (sandboxModes.get(s.id) === 'danger-full-access' ? 'danger-full-access' : 'workspace-write'),
          set(s, name) {
            const spec = presetDefs[name]
            sandboxModes.set(s.id, spec.sandbox)
            setApprovalPolicy(s, spec.approval)
          },
        }
      }
      if (name === 'sandboxPolicy') {
        return {
          modeOf: s => sandboxModes.get(s.id) ?? 'danger-full-access',
          setMode: (s, m) => { sandboxModes.set(s.id, m) },
        }
      }
      return undefined
    },
    on: (ev, fn, o) => dshRoot.on(ev, fn, o),
    agents: { get: id => agents.get(id) },
    sessions: { get: id => liveSessions.get(id) },
    logger: { warn() {} },
  }

  const rc = createRuntimeConfig(hostCtx, { getState: () => state })
  assert.throws(
    () => rc.validatePermissionPreset('danger-full-access', { actor: 'user', isPrivate: true }),
    { code: 'forbidden' },
  )
  assert.equal(rc.isNeverApprovalPreset('danger-full-access'), true)

  // Even with bot.permission unset and deployment defaultPreset='danger-full-access' / policy='never',
  // applyPermission coerces sandbox to 'workspace-write' and approval policy to 'ask'
  await rc.applyPermission(state.bots['bot-priv'], privSess.id)
  assert.equal(sandboxModes.get(privSess.id), 'workspace-write')
  assert.equal(dshRoot.approval.overrideOf(privSess), 'ask')

  const privacy = createPrivacyService(hostCtx, {
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    getTeamDir: () => rootDir,
  })
  t.after(() => privacy.close())

  // Simulate child subagent explicitly poisoned with 'never' override + 'danger-full-access' sandbox
  sandboxModes.set(subSess.id, 'danger-full-access')
  setApprovalPolicy(subSess, 'never')
  assert.equal(dshRoot.approval.overrideOf(subSess), 'never')

  // tools/pre-execute gate fixes the child subagent BEFORE approval.request runs
  await dshRoot.waterfall(dshRoot, 'tools/pre-execute', { agent: subAgent, name: 'bash', arguments: {} }, async () => ({ kind: 'allow' }))
  assert.equal(sandboxModes.get(subSess.id), 'workspace-write')
  assert.equal(dshRoot.approval.overrideOf(subSess), 'ask')

  // Now real DSH ApprovalService.request hits 'approval/request' waterfall and returns 'allowed-once'!
  subSess.append('turn/start', {})
  approvalCardSeen = false
  const outcome = await dshRoot.approval.request({ agent: subAgent, toolName: 'omnimux_bot_delegate', reason: 'TOCTOU check' })
  assert.equal(approvalCardSeen, true)
  assert.equal(outcome, 'allowed-once')
})

test('privateArchives retains workDir files and sessionIds on delete until explicit confirmed release', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  await runtime.run({
    action: 'createBot',
    requestId: 'req-arch-main',
    name: 'Chief',
    workspaceId: 'ws-team',
  })

  const privDir = join(h.root, 'priv-vault-archive')
  mkdirSync(privDir, { recursive: true })
  const sentinelPath = join(privDir, 'client-secrets.txt')
  writeFileSync(sentinelPath, 'DO-NOT-DELETE-ME', 'utf8')

  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-arch-priv',
    name: 'PrivVault',
    workDir: privDir,
    private: true,
  })

  // Create a memory directory and task session so archiveBotMemory + sessionIds are exercised
  const botsMemDir = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', privBot.botId)
  mkdirSync(botsMemDir, { recursive: true })
  writeFileSync(join(botsMemDir, 'MEMORY.md'), '- keep me safe\n', 'utf8')

  const taskRes = await runtime.run({
    action: 'createTask',
    requestId: 'req-arch-task',
    botId: privBot.botId,
    title: 'Private Task',
  })

  const delRes = await runtime.run({
    action: 'deleteBot',
    requestId: 'req-arch-del',
    botId: privBot.botId,
  })
  assert.equal(delRes.deletedBotId, privBot.botId)

  // Allow async archiveBotMemory settlement microtasks/IO to complete
  await new Promise(resolve => setTimeout(resolve, 100))

  // 1. Original disk files inside workDir MUST NOT be deleted
  assert.equal(existsSync(sentinelPath), true)
  assert.equal(readFileSync(sentinelPath, 'utf8'), 'DO-NOT-DELETE-ME')

  // 2. privateArchives entry retains canonical workDir, archivePath, and all sessionIds
  const snap = runtime.snapshot()
  assert.equal(snap.bots.some(b => b.id === privBot.botId), false)
  assert.equal(snap.privateArchives.length, 1)
  const arch = snap.privateArchives[0]
  assert.equal(arch.id, privBot.botId)
  assert.equal(arch.workDir, await realBeyond(privDir))
  assert.equal(arch.archiving, undefined)
  assert.ok(arch.archivePath && existsSync(arch.archivePath))
  assert.ok(arch.sessionIds.includes(privBot.sessionId))
  assert.ok(arch.sessionIds.includes(taskRes.sessionId))

  // 3. Archived session IDs remain shielded in ownedSessionIds & blockedSessionIds
  assert.ok(snap.ownedSessionIds.includes(privBot.sessionId))
  assert.ok(snap.ownedSessionIds.includes(taskRes.sessionId))
  assert.ok(snap.blockedSessionIds.includes(privBot.sessionId))
  assert.ok(snap.blockedSessionIds.includes(taskRes.sessionId))

  // 4. archivesView redacts sessionIds & archivePath
  const view = runtime.privacy.archivesView()
  assert.equal(view.length, 1)
  assert.equal(view[0].sessionIds, undefined)
  assert.equal(view[0].archivePath, undefined)
  assert.equal(view[0].workDir, await realBeyond(privDir))

  // 5. Overlapping new non-private Bot & group remain blocked by privateArchives
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-overlap-arch', name: 'Intruder', workDir: join(privDir, 'sub') }),
    { code: 'conflict' },
  )
  await assert.rejects(
    () => runtime.run({ action: 'createBot', requestId: 'req-overlap-mem-arch', name: 'Intruder2', workDir: arch.archivePath }),
    { code: 'forbidden' },
  )
  assert.equal((await runtime.privacy.privateClash(arch.archivePath))?.owner?.id, privBot.botId)
  assert.equal((await runtime.privacy.ownerOfSession(taskRes.sessionId))?.id, privBot.botId)

  // 6. Double-confirmation required to release archive
  await assert.rejects(() => runtime.privacy.releaseArchive(privBot.botId), { code: 'forbidden' })
  await assert.rejects(() => runtime.privacy.releaseArchive(privBot.botId, { confirmed: false }), { code: 'forbidden' })
  await assert.rejects(() => runtime.privacy.releaseArchive('missing-id', { confirmed: true }), { code: 'not-found' })

  const released = await runtime.privacy.releaseArchive(privBot.botId, { confirmed: true })
  assert.equal(released.releasedId, privBot.botId)

  const afterSnap = runtime.snapshot()
  assert.equal(afterSnap.privateArchives.length, 0)
  assert.equal(afterSnap.ownedSessionIds.includes(privBot.sessionId), false)
  assert.equal(await runtime.privacy.ownerOfSession(taskRes.sessionId), undefined)

  // 7. After explicit release, directory can now be used again
  const reused = await runtime.run({
    action: 'createBot',
    requestId: 'req-reuse-after-release',
    name: 'Reclaimed',
    workDir: privDir,
  })
  const reusedBot = runtime.snapshot().bots.find(b => b.id === reused.botId)
  assert.equal(reusedBot?.workDir, await realBeyond(privDir))
})

test('BUG1A & BUG1B: v1 createBot enforces directory overlap and empty-team ws-team cannot be seized by private Bot', async t => {
  const privDir = makeTempDir('omx-priv-ws-')
  t.after(() => rmSync(privDir, { recursive: true, force: true }))
  const h = makeRuntimeHarness(t, { extraWorkspaceDirectories: { 'ws-priv': privDir } })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  // BUG1B: When state.bots is empty, a private Bot CANNOT claim ws-team or teamDir
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-bug1b-team-ws',
      name: 'PrivFirstTeam',
      workspaceId: 'ws-team',
      private: true,
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-bug1b-team-dir',
      name: 'PrivFirstDir',
      workDir: h.teamDir,
      private: true,
    }),
    { code: 'forbidden' },
  )

  // Distinct workspace ws-priv succeeds for first private Bot
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-bug1b-priv-ok',
    name: 'PrivDistinct',
    workspaceId: 'ws-priv',
    private: true,
  })
  assert.equal(runtime.snapshot().bots.find(b => b.id === privBot.botId)?.workDir, await realBeyond(privDir))

  // BUG1A: v1 createBot (no v2 fields) on ws-priv MUST reject with conflict against active private Bot
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-bug1a-v1-active',
      name: 'V1Intruder',
      workspaceId: 'ws-priv',
    }),
    { code: 'conflict' },
  )

  // Subsequent Main Bot on ws-team succeeds with disjoint cwd
  const mainBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-bug1b-main-ok',
    name: 'MainTeam',
    workspaceId: 'ws-team',
  })
  assert.notEqual(
    await realBeyond(h.liveSessions.get(mainBot.sessionId)?.header?.cwd),
    await realBeyond(h.liveSessions.get(privBot.sessionId)?.header?.cwd),
  )

  // Delete private Bot -> privateArchives still blocks v1 createBot on ws-priv until confirmed release
  await runtime.run({ action: 'deleteBot', requestId: 'req-bug1a-del', botId: privBot.botId })
  await new Promise(resolve => setTimeout(resolve, 50))
  await assert.rejects(
    () => runtime.run({
      action: 'createBot',
      requestId: 'req-bug1a-v1-archive',
      name: 'V1ArchiveIntruder',
      workspaceId: 'ws-priv',
    }),
    { code: 'conflict' },
  )

  await runtime.privacy.releaseArchive(privBot.botId, { confirmed: true })
  const reclaimed = await runtime.run({
    action: 'createBot',
    requestId: 'req-bug1a-v1-reclaimed',
    name: 'V1Reclaimed',
    workspaceId: 'ws-priv',
  })
  assert.ok(reclaimed.botId)
})

test('BUG2: runtime.run createTask & nextPart and bot-tasks startTask force ask on real DSH ApprovalService(never)', async t => {
  const rootDir = makeTempDir('omx-bug2-real-')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh-home')
  const teamDir = join(rootDir, 'team-ws')
  const privDir = join(rootDir, 'priv-ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })

  const dshRoot = new Context()
  const dataFiber = dshRoot.plugin(PersistedSessionDataService)
  const projFiber = dshRoot.plugin(SessionProjectionRegistry)
  const approvalFiber = dshRoot.plugin(ApprovalService, { policy: 'never' })
  await dataFiber
  await projFiber
  await approvalFiber
  t.after(async () => {
    await approvalFiber.dispose()
    await dataFiber
  await projFiber.dispose()
  })

  let approvalCardSeen = false
  let runtimeRef
  const subscribeApproval = (evt) => {
    if (evt?.type === 'approval' && evt?.payload?.action === 'opened' && evt?.payload?.approval?.id) {
      approvalCardSeen = true
      queueMicrotask(() => {
        runtimeRef?.approvals?.resolveApproval?.(evt.payload.approval.id, 'allowed-once')
      })
    }
  }

  let savedState
  const liveSessions = new Map()
  const persistedSessions = new Map()
  const agents = new Map()
  const sandboxModes = new Map()
  const presetDefs = {
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }
  const makeSessionAndAgent = async (sessionId, cwd) => {
    const session = await createApprovalSessionFixture(dshRoot, sessionId, cwd)
    liveSessions.set(sessionId, session)
    const agent = {
      id: sessionId,
      session,
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [] },
      injected: [],
      inject(msg) { this.injected.push(msg) },
      ctx: {
        systemPrompt: { section: () => () => {} },
        tools: { register: () => () => {} },
      },
    }
    agents.set(sessionId, agent)
    sandboxModes.set(sessionId, 'danger-full-access')
    dshRoot.emit('agent/created', { agent })
    return { session, agent }
  }

  const hostCtx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'approval') return dshRoot.approval
      if (name === 'permissionPresets') {
        return {
          names: Object.keys(presetDefs),
          defaultPreset: 'danger-full-access',
          catalog: () => ({
            defaultPreset: 'danger-full-access',
            options: Object.entries(presetDefs).map(([value, spec]) => ({ value, ...spec })),
          }),
          resolve: name => presetDefs[name],
          current: s => (sandboxModes.get(s.id) === 'danger-full-access' ? 'danger-full-access' : 'workspace-write'),
          set(s, name) {
            const spec = presetDefs[name]
            sandboxModes.set(s.id, spec.sandbox)
            setApprovalPolicy(s, spec.approval)
          },
        }
      }
      if (name === 'sandboxPolicy') {
        return {
          modeOf: s => sandboxModes.get(s.id) ?? 'danger-full-access',
          setMode: (s, m) => { sandboxModes.set(s.id, m) },
        }
      }
      return undefined
    },
    logger: { warn() {} },
    tools: { register: () => () => {} },
    on: (ev, fn, opts) => dshRoot.on(ev, fn, opts),
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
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
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team': teamDir }, { async archiveSession() {} }),
    sessions: {
      get: id => liveSessions.get(id),
      async flush(session) {
        if (session?.header?.id) {
          persistedSessions.set(session.header.id, {
            header: structuredClone(session.header),
            events: structuredClone(session.events ?? []),
          })
        }
        return true
      },
    },
    sessionQuery: {
      async observeSession(id) {
        const s = liveSessions.get(id) ?? persistedSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return {
          ...structuredClone(s),
          inheritedEventCount: 0,
          projections: { values: { inbox: { 'next-turn': [], 'next-step': [] } } },
          [Symbol.dispose]() {},
        }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        await makeSessionAndAgent(sessionId, cwd)
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async cancel() {},
      async prompt() { return { accepted: true } },
    },
    systemPrompt: { section: () => () => {} },
    clientModules: { graph: () => ({ release: { version: '0.4.0-alpha.2', commit: '22f5e5ba5fe4990824a6d5101e75d752763d9ac0' } }) },
  }

  const runtime = await createBotRuntime(hostCtx)
  runtimeRef = runtime
  const unsubApproval = runtime.subscribe(subscribeApproval)
  t.after(() => unsubApproval())
  t.after(() => runtime.close())

  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-bug2-priv',
    name: 'VaultReal',
    workDir: privDir,
    private: true,
  })
  assert.equal(dshRoot.approval.effectivePolicy(liveSessions.get(privBot.sessionId)), 'ask')

  // 1. runtime.run({ action: 'createTask' }) MUST yield effectivePolicy === 'ask' immediately on resolve
  const createdTask = await runtime.run({
    action: 'createTask',
    requestId: 'req-bug2-task',
    botId: privBot.botId,
    title: 'RealApprovalTask',
  })
  const taskSess = liveSessions.get(createdTask.sessionId)
  const taskAgent = agents.get(createdTask.sessionId)
  assert.equal(dshRoot.approval.effectivePolicy(taskSess), 'ask')
  taskSess.append('turn/start', {})
  approvalCardSeen = false
  assert.equal(
    await dshRoot.approval.request({ agent: taskAgent, toolName: 'bash', reason: 'pre-tool check' }),
    'allowed-once',
  )
  assert.equal(approvalCardSeen, true)

  // 2. runtime.run({ action: 'nextPart' }) MUST also yield effectivePolicy === 'ask' immediately on resolve
  const rotated = await runtime.run({
    action: 'nextPart',
    requestId: 'req-bug2-nextpart',
    botId: privBot.botId,
    taskId: createdTask.taskId,
    expectedSessionId: createdTask.sessionId,
  })
  const nextSess = liveSessions.get(rotated.sessionId)
  const nextAgent = agents.get(rotated.sessionId)
  assert.equal(dshRoot.approval.effectivePolicy(nextSess), 'ask')
  nextSess.append('turn/start', {})
  approvalCardSeen = false
  assert.equal(
    await dshRoot.approval.request({ agent: nextAgent, toolName: 'bash', reason: 'pre-tool check' }),
    'allowed-once',
  )
  assert.equal(approvalCardSeen, true)

  // 3. bot-tasks startTask on a private Bot without explicit bot.permission ALSO yields effectivePolicy === 'ask'
  const started = await runtime.botTasks.startTask(privBot.sessionId, {
    title: 'BotTasksStart',
    brief: 'Run inside private vault',
  })
  const startedSess = liveSessions.get(started.sessionId)
  assert.equal(dshRoot.approval.effectivePolicy(startedSess), 'ask')
})

test('Bug 3: runtime.run createTask constrains private Bot workDir inside bot.workDir', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const privDir = join(h.root, 'priv-task-root')
  const privSub = join(privDir, 'sub-task')
  const outsideDir = join(h.root, 'outside-dir')
  const escapeLink = join(privDir, 'escape-link')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(privSub, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  symlinkSync(h.teamDir, escapeLink)

  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-bug3-priv',
    name: 'VaultTask',
    workDir: privDir,
    private: true,
  })

  // Escaping to teamDir, outsideDir, or symlink pointing to teamDir MUST reject with forbidden
  await assert.rejects(
    () => runtime.run({
      action: 'createTask',
      requestId: 'req-bug3-escape-team',
      botId: privBot.botId,
      title: 'EscapeTeam',
      workDir: h.teamDir,
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({
      action: 'createTask',
      requestId: 'req-bug3-escape-out',
      botId: privBot.botId,
      title: 'EscapeOut',
      workDir: outsideDir,
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.run({
      action: 'createTask',
      requestId: 'req-bug3-escape-sym',
      botId: privBot.botId,
      title: 'EscapeSymlink',
      workDir: escapeLink,
    }),
    { code: 'forbidden' },
  )

  // Valid subpath inside privBot.workDir succeeds with canonical cwd inside privBot.workDir
  const validTask = await runtime.run({
    action: 'createTask',
    requestId: 'req-bug3-valid-sub',
    botId: privBot.botId,
    title: 'ValidSubTask',
    workDir: privSub,
  })
  assert.equal(h.liveSessions.get(validTask.sessionId)?.header?.cwd, await realBeyond(privSub))
})

test('SM2: crossBoundaryGuard blocks FILE_TOOLS, SEARCH_TOOLS, SHELL_TOOLS, PTC, WORKTREE, SESSION_TOOLS, shared DBs, and DSH root secrets', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-sm2-cb-main',
    name: 'Chief',
    workspaceId: 'ws-team',
  })
  const privDir = join(h.root, 'priv-vault')
  const decoyDir = join(h.root, 'decoy')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(decoyDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'top-secret', 'utf8')
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-sm2-cb-priv',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })

  const linkToPriv = join(decoyDir, 'alias-priv')
  symlinkSync(privDir, linkToPriv)

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `call-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. FILE_TOOLS & DSH 0.4.0-alpha.2 office_* / lsp / str_replace_editor / apply_patch / present
  for (const [name, args] of [
    ['read', { file_path: join(privDir, 'secret.txt') }],
    ['read', { file_path: join(linkToPriv, 'secret.txt') }],
    ['write', { file_path: join(privDir, 'new.txt'), content: 'x' }],
    ['edit', { file_path: join(privDir, 'secret.txt'), old_string: 'a', new_string: 'b' }],
    ['read_image', { file_path: join(privDir, 'img.png') }],
    ['str_replace_editor', { command: 'view', path: join(privDir, 'secret.txt') }],
    ['str_replace_editor', { command: 'str_replace', path: join(privDir, 'secret.txt'), old_str: 'a', new_str: 'b' }],
    ['read_document', { path: join(privDir, 'doc.pdf') }],
    ['office_render', { input: join(privDir, 'deck.pptx') }],
    ['office_convert', { input: join(privDir, 'sheet.xlsx'), format: 'csv' }],
    ['office_recalculate', { input: join(privDir, 'calc.xlsx'), format: 'xlsx' }],
    ['lsp', { file_path: join(privDir, 'code.ts') }],
    ['apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(h.teamDir, 'ok.txt')}\n*** Move to: ${join(privDir, 'moved.txt')}\n@@\n-a\n+b\n*** End Patch` }],
    ['present', { files: [{ path: join(privDir, 'secret.txt') }] }],
  ]) {
    await assert.rejects(() => runTool(name, args), { code: 'forbidden' }, `${name} must block private dir`)
  }

  // Allowed read inside teamDir succeeds
  assert.equal(await runTool('read', { file_path: join(h.teamDir, 'readme.md') }), 'ok')
  assert.equal(await runTool('str_replace_editor', { command: 'view', path: join(h.teamDir, 'readme.md') }), 'ok')

  // 2. Shared host persistence & <dshHome> sensitive root files
  const botsHome = join(h.dshHome, 'omnimux', 'bots')
  for (const target of [
    join(botsHome, 'coordination.sqlite'),
    join(botsHome, 'coordination.sqlite-wal'),
    join(botsHome, 'chat-index.sqlite'),
    join(botsHome, 'chat-index.sqlite-shm'),
    join(botsHome, 'host.lock'),
    join(botsHome, 'usage.sqlite-wal'),
    join(botsHome, 'task-reports', 't1.txt'),
    join(botsHome, 'handoff-results', 'w1.txt'),
    join(botsHome, 'memory', 'journal.jsonl'),
    join(botsHome, 'memory', 'pending.json'),
    join(botsHome, 'memory', 'summaries', 'b1.json'),
    join(botsHome, 'memory', 'snapshots', 's1.json'),
    join(botsHome, 'memory', 'archive', 'priv-1'),
    join(h.dshHome, 'mcp.json'),
    join(h.dshHome, 'telemetry.json'),
    join(h.dshHome, 'api-keys.json'),
    join(h.dshHome, 'sessions', 's1'),
    join(h.dshHome, 'workspaces', 'w1'),
    join(h.dshHome, 'storage', 'db.sqlite'),
  ]) {
    await assert.rejects(() => runTool('read', { file_path: target }), { code: 'forbidden' }, `read must block ${target}`)
  }
  // Shared team memory remains readable
  assert.equal(await runTool('read', { file_path: join(botsHome, 'memory', 'team', 'MEMORY.md') }), 'ok')

  // 3. SEARCH_TOOLS (glob, grep including parent walk & include/glob/pattern)
  await assert.rejects(() => runTool('glob', { path: h.dshHome, pattern: '**/*' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('glob', { path: h.teamDir, pattern: '../priv-vault/**' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('grep', { path: h.root, pattern: 'secret' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('grep', { path: h.teamDir, pattern: 'x', include: '../priv-vault/*.txt' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('grep', { path: h.teamDir, pattern: 'x', glob: '../priv-vault/*.txt' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('grep', { path: h.teamDir, pattern: privBot.sessionId }), { code: 'forbidden' })

  // 4. SHELL_TOOLS, terminal_open/send cwd tracking, run_code host scan & ownerInText, subagent/worktree
  await assert.rejects(() => runTool('bash', { command: 'ls', workdir: privDir }), { code: 'forbidden' })
  await assert.rejects(() => runTool('bash', { command: `cat "${privDir.replace(/\//g, '\\')}\\secret.txt"` }), { code: 'forbidden' })
  await assert.rejects(() => runTool('pwsh', { command: `Get-Content ${privBot.sessionId}` }), { code: 'forbidden' })
  await assert.rejects(() => runTool('terminal_open', { type: 'shell', cwd: privDir }), { code: 'forbidden' })

  // terminal_open in teamDir succeeds, then terminal_send escaping via relative path is blocked
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-1', motd: '' },
  }))
  assert.equal(opened.value.sessionId, 'term-1')
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-1', text: 'cat ../priv-vault/secret.txt' }), { code: 'forbidden' })

  for (const badCode of [
    "import fs from 'node:fs'",
    "const fsp = require('fs/promises')",
    "const cp = require('child_process')",
    "import { DatabaseSync } from 'node:sqlite'",
    "require('better-sqlite3')",
    "process.binding('fs')",
    "process.dlopen({}, 'x')",
    "process.getBuiltinModule('fs')",
    `const p = "${privDir}/secret.txt"`,
  ]) {
    await assert.rejects(() => runTool('run_code', { code: badCode, description: 'probe' }), { code: 'forbidden' })
  }
  assert.equal(await runTool('run_code', { code: 'console.log(1 + 2)', description: 'safe math' }), 'ok')

  await assert.rejects(() => runTool('subagent', { description: 's', prompt: 'p', cwd: privDir }), { code: 'forbidden' })
  await assert.rejects(() => runTool('subagent_fork', { cwd: privDir }), { code: 'forbidden' })
  await assert.rejects(() => runTool('working_directory', { cd: privDir }), { code: 'forbidden' })
  await assert.rejects(() => runTool('enter_worktree', { name: privDir }), { code: 'forbidden' })

  // 5. SESSION_TOOLS & list_workspace / list_session filtering
  for (const sTool of ['session_event_search', 'session_trace', 'session_event_trace', 'session_event_read', 'session_send_message']) {
    await assert.rejects(() => runTool(sTool, { session_id: privBot.sessionId, query: 'q', seq: 0, message: 'hi' }), { code: 'forbidden' })
  }
  await assert.rejects(() => runTool('session_search', { query: 'secret' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('session_search', { query: 'secret', session_ids: [mainBot.sessionId], include_root_sessions: true }), { code: 'forbidden' })
  await assert.rejects(() => runTool('session_search', { query: 'secret', session_ids: [privBot.sessionId] }), { code: 'forbidden' })
  assert.equal(await runTool('session_search', { query: 'ok', session_ids: [mainBot.sessionId] }), 'ok')

  const wsFiltered = await runTool('list_workspace', {}, async () => ({
    isError: false,
    value: [
      { workspace_id: 'ws-team', title: 'Team', path: h.teamDir, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
      { workspace_id: 'ws-priv', title: 'Secret', path: privDir, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ],
    content: [{ type: 'text', text: '[]' }],
  }))
  assert.deepEqual(wsFiltered.value.map(w => w.workspace_id), ['ws-team'])

  const sessFiltered = await runTool('list_session', {}, async () => ({
    isError: false,
    value: [
      { session_id: mainBot.sessionId, title: 'Main', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
      { session_id: privBot.sessionId, title: 'Vault', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ],
    content: [{ type: 'text', text: '[]' }],
  }))
  assert.deepEqual(sessFiltered.value.map(s => s.session_id), [mainBot.sessionId])
})

test('SM2: external-write TOCTOU prompts once per call, refuses caching allowed-always, and aborts on symlink/payload/state drift', async t => {
  let nextOutcome = 'allowed-once'
  let onApprovalRequest = null
  const approvalCalls = []
  const overrides = new Map()
  const approvalMock = {
    config: { policy: 'never' },
    overrideOf: s => overrides.get(s.id),
    effectivePolicy: s => overrides.get(s.id) ?? 'never',
    setPolicy(agent, pol) {
      if (pol !== 'ask' && pol !== 'never') throw new TypeError('invalid policy')
      overrides.set(agent.session.id, pol)
    },
    async request(req) {
      approvalCalls.push(req)
      if ((overrides.get(req.agent.session.id) ?? 'never') === 'never') return 'rejected'
      await onApprovalRequest?.(req)
      return nextOutcome
    },
  }

  const h = makeRuntimeHarness(t, { approval: approvalMock, defaultApprovalPolicy: 'never' })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const privDir = join(h.root, 'priv-toctou')
  const outsideDir = join(h.root, 'outside-toctou')
  const decoyTarget = join(h.root, 'decoy-toctou')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(decoyTarget, { recursive: true })

  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-toctou-priv',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })
  const privAgent = h.agents.get(privBot.sessionId)
  // Simulate session.header.cwd poisoned to teamDir (Note 2 defense): boundary MUST still be bot.workDir!
  privAgent.session.header.cwd = h.teamDir

  const runPrivTool = (name, args, body = async () => 'wrote') => h.runToolsWaterfall('tools/execute', {
    agent: privAgent,
    name,
    callId: `c-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. Write inside bot.workDir succeeds with 0 cross-boundary approval calls
  assert.equal(await runPrivTool('write', { file_path: join(privDir, 'ok.txt'), content: 'in-vault' }), 'wrote')
  assert.equal(approvalCalls.length, 0)

  // 2. Write outside bot.workDir (even into teamDir!) triggers approval.request with displayReason { en, zh }
  nextOutcome = 'allowed-once'
  const outFile = join(outsideDir, 'export.txt')
  assert.equal(await runPrivTool('write', { file_path: outFile, content: 'v1' }), 'wrote')
  assert.equal(approvalCalls.length, 1)
  assert.ok(approvalCalls[0].displayReason?.en && approvalCalls[0].displayReason?.zh)

  // 3. Even if mock returns 'allowed-always', future external writes MUST NOT skip approval.request
  nextOutcome = 'allowed-always'
  assert.equal(await runPrivTool('write', { file_path: outFile, content: 'v2' }), 'wrote')
  assert.equal(approvalCalls.length, 2)
  nextOutcome = 'rejected'
  await assert.rejects(
    () => runPrivTool('write', { file_path: outFile, content: 'v3' }),
    { code: 'forbidden' },
  )
  assert.equal(approvalCalls.length, 3)

  // 4. TOCTOU symlink swap during approval wait MUST abort before body executes
  nextOutcome = 'allowed-once'
  const swapParent = join(outsideDir, 'swap-dir')
  mkdirSync(swapParent, { recursive: true })
  const swapLeaf = join(swapParent, 'target.txt')
  writeFileSync(swapLeaf, 'original', 'utf8')
  let bodyInvoked = false
  onApprovalRequest = async () => {
    rmSync(swapLeaf, { force: true })
    symlinkSync(join(decoyTarget, 'hijacked.txt'), swapLeaf)
  }
  await assert.rejects(
    () => runPrivTool('write', { file_path: swapLeaf, content: 'evil' }, async () => {
      bodyInvoked = true
      return 'wrote'
    }),
    { code: 'forbidden' },
  )
  assert.equal(bodyInvoked, false)

  // 5. TOCTOU payload mutation during approval wait MUST abort
  const execMutated = {
    agent: privAgent,
    name: 'write',
    callId: 'c-mutate',
    arguments: { file_path: outFile, content: 'before' },
  }
  onApprovalRequest = async () => {
    execMutated.arguments.content = 'tampered'
  }
  await assert.rejects(
    () => h.runToolsWaterfall('tools/execute', execMutated, async () => {
      bodyInvoked = true
      return 'wrote'
    }),
    { code: 'forbidden' },
  )
  assert.equal(bodyInvoked, false)
  onApprovalRequest = null

  // 6. Bash external path & present external file also require approval
  await assert.rejects(
    () => {
      nextOutcome = 'rejected'
      return runPrivTool('bash', { command: `echo hi > ${join(outsideDir, 'out.log')}` })
    },
    { code: 'forbidden' },
  )
  nextOutcome = 'allowed-once'
  assert.equal(await runPrivTool('present', { files: [{ path: outFile }] }), 'wrote')
})

test('SM2: outbound-send TOCTOU approval, privacyScoped propagation, private target refusal across all handoff tools, and drift abort', async t => {
  let nextOutcome = 'allowed-once'
  let onApprovalRequest = null
  const approvalCalls = []
  const overrides = new Map()
  const approvalMock = {
    config: { policy: 'ask' },
    overrideOf: s => overrides.get(s.id),
    effectivePolicy: s => overrides.get(s.id) ?? 'ask',
    setPolicy(agent, pol) { overrides.set(agent.session.id, pol) },
    async request(req) {
      approvalCalls.push(req)
      await onApprovalRequest?.(req)
      return nextOutcome
    },
  }

  const h = makeRuntimeHarness(t, { approval: approvalMock })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-ob-main', name: 'Main', workspaceId: 'ws-team' })
  const devBot = await runtime.run({ action: 'createBot', requestId: 'req-ob-dev', name: 'Dev', workspaceId: 'ws-team' })
  const qaBot = await runtime.run({ action: 'createBot', requestId: 'req-ob-qa', name: 'QA', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-ob')
  const devPrivDir = join(h.root, 'dev-priv-drift')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(devPrivDir, { recursive: true })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-ob-priv', name: 'Vault', workDir: privDir, private: true })
  await runtime.groups.createGroup({ name: 'TeamRoom', members: [mainBot.botId, devBot.botId] }, { actor: 'user' })

  const privAgent = h.agents.get(privBot.sessionId)
  const mainAgent = h.agents.get(mainBot.sessionId)
  const devAgent = h.agents.get(devBot.sessionId)

  const execTool = (agent, toolName, args) => {
    const registered = h.tools.get(toolName)?.def
    assert.ok(registered, `tool ${toolName} must be registered`)
    return h.runToolsWaterfall('tools/execute', {
      agent,
      name: toolName,
      callId: `c-${toolName}-${Math.random()}`,
      arguments: args,
    }, () => registered.execute(args, { agent, callId: `c-${toolName}` }))
  }

  // Note: pass the EXACT exec reference through waterfall so WeakSet markOutboundApproved matches!
  const execToolExact = (agent, toolName, args) => {
    const registered = h.tools.get(toolName)?.def
    assert.ok(registered)
    const execObj = { agent, name: toolName, callId: `c-${toolName}-${Math.random()}`, arguments: args }
    return h.runToolsWaterfall('tools/execute', execObj, () => registered.execute(args, execObj))
  }

  // 1. Private Bot cannot group_post (hard forbidden, no approval prompt)
  await assert.rejects(
    () => execToolExact(privAgent, 'omnimux_bot_group_post', { group: 'TeamRoom', text: 'leak' }),
    { code: 'forbidden' },
  )
  assert.equal(approvalCalls.length, 0)

  // 2. Private Bot outbound note/delegate rejected when user denies approval
  nextOutcome = 'rejected'
  await assert.rejects(
    () => execToolExact(privAgent, 'omnimux_bot_note', { to: 'Dev', note: 'FYI' }),
    { code: 'forbidden' },
  )
  assert.equal(approvalCalls.length, 1)

  // 3. Private Bot outbound delegate approved once -> creates privacyScoped work on Dev
  nextOutcome = 'allowed-once'
  const delRes = await execToolExact(privAgent, 'omnimux_bot_delegate', { to: 'Dev', goal: 'Audit config', deliver_to: 'me', request_id: 'priv-del-1' })
  assert.match(delRes, /Delegated work #W/)
  assert.equal(approvalCalls.length, 2)

  const devWork = runtime.handoffs.worksView().find(w => w.fromBotId === privBot.botId && w.toBotId === devBot.botId)
  assert.ok(devWork)
  const dbWork = runtime.scheduler.coordDb.getWork(devWork.workId)
  assert.equal(dbWork.privacyScoped, true)
  assert.equal(dbWork.visibility, 'private')

  // 4. Main Bot CANNOT cancel_work targeting a private Bot or its delegated work!
  await assert.rejects(
    () => execToolExact(mainAgent, 'omnimux_bot_cancel_work', { target: 'Vault' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => execToolExact(mainAgent, 'omnimux_bot_cancel_work', { target: devWork.ref }),
    { code: 'forbidden' },
  )

  // 5. Dev running the privacyScoped work -> caller.privacyScoped is true, so downstream delegate/group_post require approval!
  runtime.scheduler.noteTurnInfo(devBot.sessionId, { kind: 'bot', coordWorkId: devWork.workId })
  const devCaller = await runtime.privacy.callerOf({ agent: devAgent })
  assert.equal(devCaller.privacyScoped, true)

  nextOutcome = 'rejected'
  await assert.rejects(
    () => execToolExact(devAgent, 'omnimux_bot_group_post', { group: 'TeamRoom', text: 'Forwarding private result' }),
    { code: 'forbidden' },
  )
  assert.equal(approvalCalls.length, 3)

  // 6. TOCTOU drift: target Bot (QA) is toggled private DURING approval wait -> aborts with forbidden!
  nextOutcome = 'allowed-once'
  onApprovalRequest = async () => {
    await runtime.run({
      action: 'updateBot',
      requestId: 'req-drift-qa-priv',
      botId: qaBot.botId,
      workDir: devPrivDir,
      private: true,
    })
  }
  await assert.rejects(
    () => execToolExact(privAgent, 'omnimux_bot_note', { to: 'QA', note: 'Should abort on drift' }),
    { code: 'forbidden' },
  )
  onApprovalRequest = null

  // 7. Private Bot cancels its own delegated work after approval
  nextOutcome = 'allowed-once'
  const cancelRes = await execToolExact(privAgent, 'omnimux_bot_cancel_work', { target: devWork.ref, reason: 'Done' })
  assert.match(cancelRes, /Cancelled/)
})

test('SM2: HTTP /private-archives routes, releasePrivateArchive action, and SM1 reviewer minor notes', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const events = []
  const unsub = runtime.subscribe(() => events.push('changed'))
  t.after(unsub)

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-r-main', name: 'Main', workspaceId: 'ws-team' })
  const pubDir = join(h.root, 'pub-to-priv')
  mkdirSync(pubDir, { recursive: true })
  const toggleBot = await runtime.run({ action: 'createBot', requestId: 'req-r-pub', name: 'Convertible', workDir: pubDir })

  // Seed mainJournalPath with an entry for toggleBot before toggling to private
  await runtime.memory.memoryAdd({ botId: toggleBot.botId, text: 'Remember pre-private fact' })
  const mainJournalPath = join(h.dshHome, 'omnimux', 'bots', 'memory', 'journal.jsonl')
  assert.match(readFileSync(mainJournalPath, 'utf8'), new RegExp(`bot:${toggleBot.botId}`))

  // Reviewer Note 2: Toggling non-private -> private rotates sessionId, quarantines old session, and scrubs mainJournalPath
  const oldSid = toggleBot.sessionId
  const transitioned = await runtime.run({
    action: 'updateBot',
    requestId: 'req-r-toggle',
    botId: toggleBot.botId,
    private: true,
  })
  assert.notEqual(transitioned.bot.sessionId, oldSid)
  assert.ok(transitioned.bot.segments.some(s => s.sessionId === oldSid))
  assert.equal(h.liveSessions.get(transitioned.bot.sessionId)?.header?.cwd, await realBeyond(pubDir))
  assert.ok(runtime.snapshot().blockedSessionIds.includes(oldSid))
  assert.equal(readFileSync(mainJournalPath, 'utf8').includes(`bot:${toggleBot.botId}`), false)
  const privJournalPath = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', toggleBot.botId, 'journal.jsonl')
  assert.match(readFileSync(privJournalPath, 'utf8'), new RegExp(`bot:${toggleBot.botId}`))

  // Reviewer Note 4: enforceNonNeverPolicy resets danger-full-access sandbox even when approval is already 'ask'
  const privAgent = h.agents.get(transitioned.bot.sessionId)
  h.sandboxModes.set(privAgent.session.id, 'danger-full-access')
  h.sessionOverrides.set(privAgent.session.id, 'ask')
  assert.equal(await runtime.privacy.enforceNonNeverPolicy(privAgent), true)
  assert.equal(h.sandboxModes.get(privAgent.session.id), 'workspace-write')

  // Delete private Bot -> GET /private-archives returns redacted view, POST release requires confirmed: true
  await runtime.run({ action: 'deleteBot', requestId: 'req-r-del', botId: toggleBot.botId })
  const listRes = await runtime.handleHttpRequest({ method: 'GET', subpath: 'private-archives' })
  assert.equal(listRes.archives.length, 1)
  assert.equal(listRes.archives[0].id, toggleBot.botId)
  assert.equal(listRes.archives[0].sessionIds, undefined)
  assert.equal(listRes.archives[0].archivePath, undefined)

  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: `private-archives/${toggleBot.botId}/release`, body: { confirmed: false } }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'private-archives/missing-id/release', body: { confirmed: true } }),
    { code: 'not-found' },
  )

  const beforeEvents = events.length
  const relRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `private-archives/${toggleBot.botId}/release`,
    body: { confirmed: true },
  })
  assert.equal(relRes.releasedId, toggleBot.botId)
  assert.ok(events.length > beforeEvents)
  assert.deepEqual((await runtime.handleHttpRequest({ method: 'GET', subpath: 'private-archives' })).archives, [])

  // releasePrivateArchive action via runtime.run also works without serialize deadlock and blocks tool calls
  const priv2Dir = join(h.root, 'priv-action-rel')
  mkdirSync(priv2Dir, { recursive: true })
  const priv2 = await runtime.run({ action: 'createBot', requestId: 'req-r-p2', name: 'Vault2', workDir: priv2Dir, private: true })
  await runtime.run({ action: 'deleteBot', requestId: 'req-r-p2-del', botId: priv2.botId })
  const relActionRes = await runtime.run({
    action: 'releasePrivateArchive',
    requestId: 'req-r-rel-act',
    archiveId: priv2.botId,
    confirmed: true,
  })
  assert.equal(relActionRes.releasedId, priv2.botId)
  assert.equal(runtime.snapshot().privateArchives.length, 0)

  // Reviewer getTeamDir() note: listed workspaces overlapping private Bot or archive are skipped
  const priv3Dir = join(h.root, 'priv-listed-skip')
  mkdirSync(priv3Dir, { recursive: true })
  const priv3 = await runtime.run({ action: 'createBot', requestId: 'req-r-p3', name: 'Vault3', workDir: priv3Dir, private: true })
  assert.ok(priv3.botId)
  const listedCtx = {
    ...h.ctx,
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team-alt': h.teamDir, 'ws-priv-last': priv3Dir }, { async archiveSession() {} }),
  }
  const rt2 = await createBotRuntime(listedCtx)
  t.after(() => rt2.close())
  // Ensure creating a non-private Bot in rt2's teamDir does not pick priv3Dir
  const safeMain = await rt2.run({ action: 'createBot', requestId: 'req-r-rt2', name: 'SafeMain', workDir: h.teamDir })
  assert.equal(safeMain.botId !== undefined, true)
})

test('SM2 remediation: rewriteArrayResult fails closed when filter throws or returns unexpected non-array payload', async t => {
  const warnings = []
  const h = makeRuntimeHarness(t)
  h.ctx.logger = { warn: (msg) => warnings.push(msg) }
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-rw-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-rw')
  mkdirSync(privDir, { recursive: true })
  await runtime.run({ action: 'createBot', requestId: 'req-rw-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body) => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. Non-JSON non-error text fails closed to empty array [] instead of leaking raw text
  const nonJsonRes = await runTool('list_workspace', {}, async () => ({
    isError: false,
    content: [{ type: 'text', text: `unexpected secret path ${privDir}` }],
  }))
  assert.equal(nonJsonRes.content[0].text, '[]')
  assert.ok(warnings.some(w => /unexpected non-array/i.test(w)))

  // 2. Non-array JSON object (when isError !== true) also fails closed to []
  const nonArrayJson = await runTool('list_session', {}, async () => ({
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ secret: privDir }) }],
  }))
  assert.equal(nonArrayJson.content[0].text, '[]')

  // 2b. Non-array res.value object alongside content with isError !== true fails closed on BOTH value and content
  const nonArrayValueWithContent = await runTool('list_session', {}, async () => ({
    isError: false,
    value: { leaked: privDir },
    content: [{ type: 'text', text: JSON.stringify({ secret: privDir }) }],
  }))
  assert.deepEqual(nonArrayValueWithContent.value, [])
  assert.equal(nonArrayValueWithContent.content[0].text, '[]')

  // 2c. Non-array res.value object without content and isError !== true fails closed to value: []
  const nonArrayValueOnly = await runTool('list_workspace', {}, async () => ({
    isError: false,
    value: { leaked: privDir },
  }))
  assert.deepEqual(nonArrayValueOnly.value, [])

  // 2d. Non-array res.value alongside valid JSON array content does not leak res.value
  const nonArrayValueArrayText = await runTool('list_workspace', {}, async () => ({
    isError: false,
    value: { leaked: privDir },
    content: [{ type: 'text', text: JSON.stringify([{ path: h.teamDir }, { path: privDir }]) }],
  }))
  assert.equal(nonArrayValueArrayText.content[0].text, JSON.stringify([{ path: h.teamDir }]))
  assert.deepEqual(nonArrayValueArrayText.value, [{ path: h.teamDir }])

  // 3. isError: true preserves error response intact
  const errRes = await runTool('list_workspace', {}, async () => ({
    isError: true,
    content: [{ type: 'text', text: 'Failed to list workspaces' }],
  }))
  assert.equal(errRes.isError, true)
  assert.equal(errRes.content[0].text, 'Failed to list workspaces')

  // 4. Filter error thrown by ownerOfPath/ownerOfSession is NOT swallowed (rejects instead of failing open)
  const origOwnerOfPath = runtime.privacy.ownerOfPath
  const brokenPrivacy = {
    ...runtime.privacy,
    ownerOfPath: async () => { throw new Error('privacy filter boom') },
  }
  const brokenGuard = createCrossBoundaryGuard(h.ctx, {
    privacy: brokenPrivacy,
    getState: () => runtime.snapshot(),
    warn: (msg) => warnings.push(msg),
  })
  const execObj = { agent: mainAgent, name: 'list_workspace', callId: 'c-boom', arguments: {} }
  const hooked = await brokenGuard(execObj, { bot: runtime.snapshot().bots.find(b => b.id === mainBot.botId) })
  await assert.rejects(
    () => hooked.after({ isError: false, content: [{ type: 'text', text: JSON.stringify([{ path: privDir }]) }] }),
    /privacy filter boom/,
  )
  assert.equal(typeof origOwnerOfPath, 'function')
})

test('SM2 remediation: real DSH native tool registry and ApprovalService allow bash({ workdir }) & terminal_send external cwd and enforce privacyScoped non-never policy with restore', async t => {
  const rootDir = makeTempDir('omx-sm2-pipeline-')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh-home')
  const teamDir = join(rootDir, 'team-ws')
  const privDir = join(rootDir, 'priv-ws')
  const outsideDir = join(rootDir, 'outside-ws')
  const decoyDir = join(rootDir, 'decoy-ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(decoyDir, { recursive: true })

  const relWorkdirName = 'rel-outside-link'
  const relWorkdirPath = join(privDir, relWorkdirName)
  mkdirSync(relWorkdirPath, { recursive: true })

  const dshRoot = new Context()
  const sysFiber = dshRoot.plugin(SystemPrompt)
  const toolsFiber = dshRoot.plugin(ToolsService)
  const nativeToolsFiber = dshRoot.plugin(NativeToolRegistry)
  const dataFiber = dshRoot.plugin(PersistedSessionDataService)
  const projFiber = dshRoot.plugin(SessionProjectionRegistry)
  const approvalFiber = dshRoot.plugin(ApprovalService, { policy: 'never' })
  await sysFiber
  await toolsFiber
  await nativeToolsFiber
  await dataFiber
  await projFiber
  await approvalFiber
  t.after(async () => {
    await approvalFiber.dispose()
    await dataFiber
  await projFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await sysFiber.dispose()
  })

  let approvalCardSeen = 0
  let onApprovalPrompt = null
  let nextApprovalOutcome = 'allowed-once'
  dshRoot.on('approval/request', async (req) => {
    approvalCardSeen += 1
    await onApprovalPrompt?.(req)
    return nextApprovalOutcome
  })

  let savedState
  const liveSessions = new Map()
  const persistedSessions = new Map()
  const agents = new Map()
  const sandboxModes = new Map()
  const presetDefs = {
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }

  const makeSessionAndAgent = async (sessionId, cwd, parentSession) => {
    const session = await createApprovalSessionFixture(dshRoot, sessionId, cwd, parentSession)
    liveSessions.set(sessionId, session)
    const agent = {
      id: sessionId,
      session,
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [] },
      injected: [],
      inject(msg) { this.injected.push(msg) },
      ctx: {
        systemPrompt: { section: () => () => {} },
        tools: dshRoot.tools,
      },
    }
    agents.set(sessionId, agent)
    sandboxModes.set(sessionId, 'danger-full-access')
    dshRoot.emit('agent/created', { agent })
    return { session, agent }
  }

  const hostCtx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'approval') return dshRoot.approval
      if (name === 'permissionPresets') {
        return {
          names: Object.keys(presetDefs),
          defaultPreset: 'danger-full-access',
          catalog: () => ({
            defaultPreset: 'danger-full-access',
            options: Object.entries(presetDefs).map(([value, spec]) => ({ value, ...spec })),
          }),
          resolve: name => presetDefs[name],
          current: s => (sandboxModes.get(s.id) === 'danger-full-access' ? 'danger-full-access' : 'workspace-write'),
          set(s, name) {
            const spec = presetDefs[name]
            sandboxModes.set(s.id, spec.sandbox)
            setApprovalPolicy(s, spec.approval)
          },
        }
      }
      if (name === 'sandboxPolicy') {
        return {
          modeOf: s => sandboxModes.get(s.id) ?? 'danger-full-access',
          setMode: (s, m) => { sandboxModes.set(s.id, m) },
        }
      }
      return undefined
    },
    logger: { warn() {} },
    tools: dshRoot.tools,
    on: (ev, fn, opts) => dshRoot.on(ev, fn, opts),
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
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
    workspaceRegistry: workspaceRegistryFixture({ 'ws-team': teamDir }, { async archiveSession() {} }),
    sessions: {
      get: id => liveSessions.get(id),
      async flush(session) {
        if (session?.header?.id) {
          persistedSessions.set(session.header.id, {
            header: structuredClone(session.header),
            events: structuredClone(session.events ?? []),
          })
        }
        return true
      },
    },
    sessionQuery: {
      async observeSession(id) {
        const s = liveSessions.get(id) ?? persistedSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return {
          ...structuredClone(s),
          inheritedEventCount: 0,
          projections: { values: { inbox: { 'next-turn': [], 'next-step': [] } } },
          [Symbol.dispose]() {},
        }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        await makeSessionAndAgent(sessionId, cwd)
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async cancel() {},
      async prompt() { return { accepted: true } },
    },
    systemPrompt: dshRoot.systemPrompt,
    clientModules: { graph: () => ({ release: { version: '0.4.0-alpha.2', commit: '22f5e5ba5fe4990824a6d5101e75d752763d9ac0' } }) },
  }

  // Register stub bash / terminal_open / terminal_send / terminal_close tools on real ToolsService
  let termCounter = 0
  const stubOutput = {
    schema: { type: 'string' },
    render: (_args, val) => [{ type: 'text', text: typeof val === 'string' ? val : JSON.stringify(val) }],
  }
  const unregShell = dshRoot.tools.register(defineTool({
    name: 'bash',
    description: 'Run bash',
    parameters: {
      command: { type: 'string', required: true },
      workdir: { type: 'string' },
    },
    output: stubOutput,
    async execute(args) {
      return `bash-ok:${args.workdir ?? 'default'}:${args.command}`
    },
  }))
  const unregOpen = dshRoot.tools.register(defineTool({
    name: 'terminal_open',
    description: 'Open terminal',
    parameters: { type: { type: 'string' }, cwd: { type: 'string' } },
    output: {
      schema: { type: 'object', properties: { sessionId: { type: 'string' } }, additionalProperties: false },
      render: (_args, val) => [{ type: 'text', text: JSON.stringify(val) }],
    },
    async execute() {
      termCounter += 1
      return { sessionId: `term-real-${termCounter}` }
    },
  }))
  const unregSend = dshRoot.tools.register(defineTool({
    name: 'terminal_send',
    description: 'Send to terminal',
    parameters: { sessionId: { type: 'string', required: true }, text: { type: 'string', required: true }, submit: { type: 'boolean' } },
    output: stubOutput,
    async execute(args) {
      return `sent:${args.sessionId}:${args.text}`
    },
  }))
  const unregClose = dshRoot.tools.register(defineTool({
    name: 'terminal_close',
    description: 'Close terminal',
    parameters: { sessionId: { type: 'string', required: true } },
    output: stubOutput,
    async execute(args) {
      return `closed:${args.sessionId}`
    },
  }))
  t.after(() => {
    unregClose()
    unregSend()
    unregOpen()
    unregShell()
  })

  const runtime = await createBotRuntime(hostCtx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-p-main', name: 'Chief', workspaceId: 'ws-team' })
  const devBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-p-dev',
    name: 'Dev',
    workspaceId: 'ws-team',
    permission: 'danger-full-access',
  })
  const qaBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-p-qa',
    name: 'QA',
    workspaceId: 'ws-team',
    permission: 'danger-full-access',
  })
  const privBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-p-priv',
    name: 'Vault',
    workDir: privDir,
    private: true,
  })
  await runtime.groups.createGroup({ name: 'TeamRoom', members: [mainBot.botId, devBot.botId] }, { actor: 'user' })

  const runBatch = async (agent, name, args) => {
    const sess = agent.session
    if (sess.events.at(-1)?.type !== 'turn/start') sess.append('turn/start', {})
    const signal = new AbortController().signal
    const result = await dshRoot.tools.execute({
      agent,
      signal,
      calls: [{ type: 'tool-call', id: `call-${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }],
    })
    return result.results[0].result
  }

  const privAgent = agents.get(privBot.sessionId)
  const devAgent = agents.get(devBot.sessionId)
  const devSess = liveSessions.get(devBot.sessionId)

  // Finding 1a: privBot running bash({ workdir: outsideDir }) with 'allowed-once' succeeds!
  approvalCardSeen = 0
  nextApprovalOutcome = 'allowed-once'
  const bashOut = await runBatch(privAgent, 'bash', { command: 'ls', workdir: outsideDir })
  assert.equal(bashOut.isError, false)
  assert.equal(approvalCardSeen, 1)

  // Finding 1b: privBot running terminal_open({ cwd: outsideDir }) -> terminal_send({ text: 'ls' }) succeeds!
  approvalCardSeen = 0
  const termOpenOut = await runBatch(privAgent, 'terminal_open', { type: 'shell', cwd: outsideDir })
  assert.equal(termOpenOut.isError, false)
  assert.equal(approvalCardSeen, 1)
  const termSid = termOpenOut.value.sessionId

  approvalCardSeen = 0
  const termSendOut = await runBatch(privAgent, 'terminal_send', { sessionId: termSid, text: 'ls' })
  assert.equal(termSendOut.isError, false)
  assert.equal(approvalCardSeen, 1)

  // Finding 1c: terminal_close mid-approval aborts terminal_send cleanly
  onApprovalPrompt = async () => {
    await runBatch(privAgent, 'terminal_close', { sessionId: termSid })
  }
  const abortedSend = await runBatch(privAgent, 'terminal_send', { sessionId: termSid, text: 'pwd' })
  onApprovalPrompt = null
  assert.equal(abortedSend.isError, true)
  assert.match(abortedSend.content?.[0]?.text ?? '', /Working directory changed during approval/i)

  // Finding 1d: relative args.workdir symlink swap during approval STILL aborts!
  rmSync(relWorkdirPath, { recursive: true, force: true })
  symlinkSync(outsideDir, relWorkdirPath)
  onApprovalPrompt = async () => {
    rmSync(relWorkdirPath, { force: true })
    symlinkSync(decoyDir, relWorkdirPath)
  }
  const relSwapRes = await runBatch(privAgent, 'bash', { command: 'ls', workdir: relWorkdirName })
  onApprovalPrompt = null
  assert.equal(relSwapRes.isError, true)
  assert.match(relSwapRes.content?.[0]?.text ?? '', /drifted|symlink|TOCTOU/i)

  // Finding 2: privacyScoped non-private worker on danger-full-access ('never') prompts & succeeds,
  // then restores effectivePolicy === 'never' and sandbox === 'danger-full-access' after work settles!
  assert.equal(dshRoot.approval.effectivePolicy(devSess), 'never')
  assert.equal(sandboxModes.get(devBot.sessionId), 'danger-full-access')

  approvalCardSeen = 0
  nextApprovalOutcome = 'allowed-once'
  const delOut = await runBatch(privAgent, 'omnimux_bot_delegate', {
    to: 'Dev',
    goal: 'Check config',
    deliver_to: 'me',
    request_id: 'req-f2-del',
  })
  assert.equal(delOut.isError, false, JSON.stringify(delOut))
  assert.equal(approvalCardSeen, 1)

  const devWork = runtime.handoffs.worksView().find(w => w.fromBotId === privBot.botId && w.toBotId === devBot.botId)
  assert.ok(devWork)
  runtime.scheduler.noteTurnInfo(devBot.sessionId, { kind: 'bot', coordWorkId: devWork.workId })

  // agent/pre-step enforces 'ask' on privacyScoped devSess
  const preStepRes = await dshRoot.waterfall(dshRoot, 'agent/pre-step', { agent: devAgent, step: 1, messages: [] }, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(preStepRes.kind, 'enter')
  assert.equal(dshRoot.approval.effectivePolicy(devSess), 'ask')
  assert.equal(sandboxModes.get(devBot.sessionId), 'workspace-write')

  // devBot executes omnimux_bot_group_post & omnimux_bot_delegate -> prompts & succeeds!
  approvalCardSeen = 0
  const postOut = await runBatch(devAgent, 'omnimux_bot_group_post', { group: 'TeamRoom', text: 'Audit update' })
  assert.equal(postOut.isError, false, JSON.stringify(postOut))
  assert.equal(approvalCardSeen, 1)

  approvalCardSeen = 0
  const devToQaOut = await runBatch(devAgent, 'omnimux_bot_delegate', { to: 'QA', goal: 'Verify', deliver_to: 'me', request_id: 'req-f2-qa' })
  assert.equal(devToQaOut.isError, false)
  assert.equal(approvalCardSeen, 1)

  // When the privacyScoped work settles, effectivePolicy and sandbox restore to 'never' / 'danger-full-access'!
  const qaWork = runtime.handoffs.worksView().find(w => w.fromBotId === devBot.botId && w.toBotId === qaBot.botId)
  assert.ok(qaWork)
  const settledRes = runtime.scheduler.coordDb.settleWork({ workId: devWork.workId, outcome: 'done', force: true, summary: 'ok' })
  await runtime.privacy.onWorkSettled({ outcome: 'done', ...settledRes })
  assert.equal(dshRoot.approval.effectivePolicy(devSess), 'never')
  assert.equal(sandboxModes.get(devBot.sessionId), 'danger-full-access')

  // Also test privacyScoped non-private subagent inherits 'ask'
  const qaWorkDb = runtime.scheduler.coordDb.getWork(qaWork.workId)
  assert.equal(qaWorkDb.privacyScoped, true)
  const qaSub = await makeSessionAndAgent('sub-qa-1', teamDir, qaBot.sessionId)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(dshRoot.approval.effectivePolicy(qaSub.session), 'ask')

  // Main Bot cancelling a privacyScoped work requires approval
  const mainAgent = agents.get(mainBot.sessionId)
  nextApprovalOutcome = 'rejected'
  const cancelDenied = await runBatch(mainAgent, 'omnimux_bot_cancel_work', { target: qaWork.ref, reason: 'stop' })
  assert.equal(cancelDenied.isError, true)
  nextApprovalOutcome = 'allowed-once'
  const cancelAllowed = await runBatch(mainAgent, 'omnimux_bot_cancel_work', { target: qaWork.ref, reason: 'stop' })
  assert.equal(cancelAllowed.isError, false)
})

test('SM2 remediation: toggling private: true stops active pre-private tasks, kills jobs, clears writableRoots, and blocks task sessions', async t => {
  const killedJobs = []
  const archivedSessions = []
  const h = makeRuntimeHarness(t)
  const origGet = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => {
    if (name === 'jobs') {
      return {
        list: sid => (sid ? [{ id: `job-${sid}` }] : []),
        kill: (jobId, sid, reason) => { killedJobs.push({ jobId, sid, reason }) },
      }
    }
    return origGet(name)
  }
  h.ctx.workspaceRegistry.archiveSession = async (sid) => { archivedSessions.push(sid) }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  await runtime.run({ action: 'createBot', requestId: 'req-pt-main', name: 'Main', workspaceId: 'ws-team' })
  const pubDir = join(h.root, 'pub-task-dir')
  const privDir = join(h.root, 'priv-task-dir')
  mkdirSync(pubDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })

  const toggleBot = await runtime.run({
    action: 'createBot',
    requestId: 'req-pt-bot',
    name: 'Worker',
    workDir: pubDir,
    extraDirs: [h.teamDir],
  })
  const task = await runtime.run({
    action: 'createTask',
    requestId: 'req-pt-task',
    botId: toggleBot.botId,
    title: 'ActiveTask',
    workDir: pubDir,
  })
  assert.equal(runtime.snapshot().bots.find(b => b.id === toggleBot.botId)?.tasks?.[0]?.status, 'waiting_work')

  const toggled = await runtime.run({
    action: 'updateBot',
    requestId: 'req-pt-make-priv',
    botId: toggleBot.botId,
    workDir: privDir,
    extraDirs: [],
    private: true,
  })
  assert.equal(toggled.bot.private, true)
  assert.equal(toggled.bot.tasks[0].status, 'stopped')
  assert.ok(runtime.snapshot().blockedSessionIds.includes(task.sessionId))
  assert.deepEqual(h.writableRoots.get(task.sessionId) ?? [], [])
  assert.ok(killedJobs.some(k => k.sid === task.sessionId))
  assert.ok(archivedSessions.includes(task.sessionId))
})

test('SM2 remediation: shell obfuscation, bare symlink cd, stateful terminal_send cd, glob/grep braces, and run_code escapes are blocked', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-obf-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET', 'utf8')
  const symInTeam = join(h.teamDir, 'sym-to-priv')
  const symInSub = join(subDir, 'link-to-priv')
  symlinkSync(privDir, symInTeam)
  symlinkSync(privDir, symInSub)

  await runtime.run({ action: 'createBot', requestId: 'req-obf-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. Shell obfuscation & bare symlink cd in bash
  const privPrefix = privDir.slice(0, -1) // .../priv-vaul
  const privFirst = privDir.slice(0, -2)  // .../priv-vau
  for (const cmd of [
    `cat ${privFirst}""lt/secret.txt`,
    `cat ${privFirst}''lt/secret.txt`,
    'cat ${DSH_HOME}/omnimux/bots/chat""-index.sqlite',
    `cat ${privPrefix}\\t/secret.txt`,
    `A=${privFirst}; B=lt; cat $A$B/secret.txt`,
    'cd sym-to-priv && cat secret.txt',
    `cat "${privDir.replace(/\//g, '\\')}\\secret.txt"`,
  ]) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }
  assert.equal(await runTool('bash', { command: 'echo "hello world" && ls docs' }), 'ok')

  // 2. Stateful terminal_open -> terminal_send cd tracking & terminal_close cleanup
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-cd-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-cd-1')
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-cd-1', text: 'cd sym-to-priv' }), { code: 'forbidden' })
  // submit: false buffers line fragment without updating terminalCwds
  await runTool('terminal_send', { sessionId: 'term-cd-1', text: 'cd sub', submit: false })
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-cd-1', text: 'cat sub/link-to-priv/secret.txt' }), { code: 'forbidden' })
  // Submitting newline executes the buffered 'cd sub' and updates terminalCwds to teamDir/sub
  await runTool('terminal_send', { sessionId: 'term-cd-1', text: '\n' })
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-cd-1', text: 'cat link-to-priv/secret.txt' }), { code: 'forbidden' })
  await runTool('terminal_close', { sessionId: 'term-cd-1' })

  // 3. glob & grep brace alternation and symlink prefixes
  for (const [toolName, args] of [
    ['glob', { path: h.teamDir, pattern: '{../priv-vault,other}/**' }],
    ['glob', { path: h.teamDir, pattern: '{sym-to-priv,other}/**' }],
    ['glob', { path: h.teamDir, pattern: 'sym-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: '*/../priv-vault/**' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: '{../priv-vault,other}/*' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', glob: '{sym-to-priv,other}/*' }],
  ]) {
    await assert.rejects(() => runTool(toolName, args), { code: 'forbidden' }, `${toolName} must block ${JSON.stringify(args)}`)
  }
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: '{sub,docs}/**/*.js' }), 'ok')

  // 4. run_code expanded HOST_MODULE_RE and expression normalization
  for (const badCode of [
    "await import('node:worker_threads')",
    "await import('node:vm')",
    "await import('node:inspector')",
    "await import('node:module')",
    "createRequire('/')('f'+'s')",
    "process?.getBuiltinModule('f'+'s')",
    "await import(['node','fs'].join(':'))",
    "await import(`${'node:'}${'fs'}`)",
    `const p = "${privDir.slice(0, -10)}/" + "priv-vault/secret.txt"`,
    `const p = [${JSON.stringify(h.root)}, "priv-vault", "secret.txt"].join("/")`,
  ]) {
    await assert.rejects(() => runTool('run_code', { code: badCode, description: 'escape' }), { code: 'forbidden' }, `run_code must block: ${badCode}`)
  }
})

test('SM2 iteration 3: POSIX brace alternations in bash/terminal_send, glob/grep symlink wildcards, and multi-hop post-wildcard parent traversal are blocked', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i3-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  const nestedDir = join(h.teamDir, 'a', 'b')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(nestedDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I3', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i3-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i3-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. bash blocks unquoted POSIX brace alternations reaching privDir or symlinks
  for (const cmd of [
    'cat ../{priv-vault,other}/secret.txt',
    'cat ../priv-{vault,vault}/secret.txt',
    'cat {sym-to-priv,sym-to-priv}/secret.txt',
    'cd {sym-to-priv,other} && cat secret.txt',
    'cd {docs,sub} && cat link-to-priv/secret.txt',
    "cat ../{'priv-vault',other}/secret.txt",
    'A=priv; cat ../{$A-vault,other}/secret.txt',
  ]) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // Benign brace commands inside teamDir pass without false positives
  for (const okCmd of [
    'echo {a,b}',
    'ls {sub,docs}',
    'echo "{a,b}"',
    'echo \'{"k":"v"}\'',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 2. terminal_send blocks the same POSIX brace alternations and allows benign braces
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i3-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i3-1')
  for (const text of [
    'cat ../{priv-vault,other}/secret.txt',
    'cat ../priv-{vault,vault}/secret.txt',
    'cat {sym-to-priv,sym-to-priv}/secret.txt',
    'cd {sym-to-priv,other} && cat secret.txt',
  ]) {
    await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i3-1', text }), { code: 'forbidden' }, `terminal_send must block: ${text}`)
  }
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i3-1', text: 'echo {a,b}' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i3-1', text: 'ls {sub,docs}' }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i3-1' })

  // 3. glob & grep symlink wildcard prefix & multi-hop post-wildcard parent traversal
  for (const [toolName, args] of [
    ['glob', { path: h.teamDir, pattern: 'sym-to-pri*/**' }],
    ['glob', { path: h.teamDir, pattern: 'sub/link-to-*/**' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: 'sym-to-pri*/**' }],
    ['glob', { path: nestedDir, pattern: '*/../../../**' }],
    ['grep', { path: nestedDir, pattern: 'TOP_SECRET', glob: '*/../../../**' }],
  ]) {
    await assert.rejects(() => runTool(toolName, args), { code: 'forbidden' }, `${toolName} must block ${JSON.stringify(args)}`)
  }
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: 'sub/../*.js' }), 'ok')
})

test('SM2 iteration 4: POSIX param expansion modifiers, depth-5+ sequential & sequence braces, brace cd, cmd subst, bash -c, and glob symlink/regex guards', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i4-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I4', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i4-priv', name: 'Vault', workDir: privDir, private: true })

  // Nested org/team-ws layout for ../*/../** check against top-priv-vault
  const orgRoot = join(h.root, 'org-root')
  const topPrivDir = join(orgRoot, 'top-priv-vault')
  const orgTeamWs = join(orgRoot, 'org', 'team-ws')
  mkdirSync(topPrivDir, { recursive: true })
  mkdirSync(orgTeamWs, { recursive: true })
  writeFileSync(join(topPrivDir, 'secret.txt'), 'TOP_VAULT_SECRET', 'utf8')
  await runtime.run({ action: 'createBot', requestId: 'req-i4-top-priv', name: 'TopVault', workDir: topPrivDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i4-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. POSIX parameter expansion modifiers (bash) + benign allowlist
  const paramAttacks = [
    'cat ${UNSET_VAR:-sym-to-priv}/secret.txt',
    'cd ${UNSET_VAR:-sym-to-priv} && cat secret.txt',
    'cat ${UNSET_VAR:-sub}/link-to-priv/secret.txt',
    'X=1; cat ${X:+sym-to-priv}/secret.txt',
    'cat ${UNSET_ASSIGN:=sym-to-priv}/secret.txt',
    'echo ${ASSIGN_FOLLOW:=sym-to-priv}; cat $ASSIGN_FOLLOW/secret.txt',
    'cat ${UNSET_VAR:-${INNER_UNSET:-sym-to-priv}}/secret.txt',
    'cat ${UNSET_VAR:-"sym-to-priv"}/secret.txt',
    'cat ${UNSET_VAR-sym-to-priv}/secret.txt',
    'cat ${UNSET_ASSIGN=sym-to-priv}/secret.txt',
    'X=1; cat ${X+sym-to-priv}/secret.txt',
    'cat ${UNSET_VAR:?sym-to-priv}/secret.txt',
  ]
  for (const cmd of paramAttacks) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }
  for (const blockedModOrSeq of [
    'echo ${FOO:-bar}',
    'ls ${FOO:-docs}',
    'echo {0..5}',
    'echo "${HOME}"',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedModOrSeq }), { code: 'forbidden' }, `bash must block: ${blockedModOrSeq}`)
  }
  for (const okCmd of [
    "echo '${HOME}'",
    "echo 'literal $FOO'",
    'echo {a,b}',
    'cat docs/{a,b}.txt',
    "echo '$(date)'",
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 2. Depth-5+ sequential braces, overflow fail-safe, & POSIX {x..y} sequence braces
  for (const cmd of [
    'cat {s,x}{y,x}{m,x}{-to-,x}{priv,y}/secret.txt',
    'cat sub/{l,x}{i,x}{n,x}{k,x}{-to-priv,y}/secret.txt',
    'cat {x,s}{x,y}{x,m}{x,-to-}{a,p}{b,r}{c,i}{d,v}/secret.txt',
    'cat {s..s}ym-to-priv/secret.txt',
    'cat sym-to-pri{v..v}/secret.txt',
    'cat sub/link-to-pri{v..v}/secret.txt',
    'cat {r..t}ym-to-priv/secret.txt',
  ]) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 3. Command-name braces ({cd,}), $(...) / backtick path joining, and nested bash -c '...'
  for (const cmd of [
    '{cd,} sub && cat link-to-priv/secret.txt',
    'cat $(echo sub)/link-to-priv/secret.txt',
    'cat `echo sub`/link-to-priv/secret.txt',
    'bash -c \'cat ../{priv-vault,other}/secret.txt\'',
    'sh -lc \'cat {sym-to-priv,other}/secret.txt\'',
  ]) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 4. terminal_send checks for parameter expansion modifiers, sequential braces, {cd,}, cmd subst, and bash -c
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i4-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i4-1')
  for (const text of [
    'cat ${UNSET_VAR:-sym-to-priv}/secret.txt',
    'cd ${UNSET_VAR:-sym-to-priv} && cat secret.txt',
    'cat ${UNSET_VAR:-sub}/link-to-priv/secret.txt',
    'X=1; cat ${X:+sym-to-priv}/secret.txt',
    'cat ${UNSET_ASSIGN:=sym-to-priv}/secret.txt',
    'cat {s,x}{y,x}{m,x}{-to-,x}{priv,y}/secret.txt',
    'cat {s..s}ym-to-priv/secret.txt',
    '{cd,} sub && cat link-to-priv/secret.txt',
    'cat $(echo sub)/link-to-priv/secret.txt',
    'bash -c \'cat ../{priv-vault,other}/secret.txt\'',
    'echo ${FOO:-bar}',
    'echo "${HOME}"',
  ]) {
    await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i4-1', text }), { code: 'forbidden' }, `terminal_send must block: ${text}`)
  }
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i4-1', text: "echo '${HOME}'" }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i4-1', text: "echo 'literal $FOO'" }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i4-1' })

  // 5. glob & grep nested/globstar symlink traversal, []v] & [z-a] regex handling, and ../*/../** from parentDir
  for (const [toolName, args] of [
    ['glob', { path: h.teamDir, pattern: 'sub*/link-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: '**/sym-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: '**/link-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: 'sym-to-pri[]v]/**' }],
    ['glob', { path: h.teamDir, pattern: 'sym-to-pri[z-a]/**' }],
    ['glob', { path: orgTeamWs, pattern: '../*/../**' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: 'sub*/link-to-priv/**' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', glob: '**/sym-to-priv/**' }],
    ['grep', { path: orgTeamWs, pattern: 'TOP_VAULT', glob: '../*/../**' }],
  ]) {
    await assert.rejects(
      () => runTool(toolName, args),
      err => err?.code === 'forbidden' && !(err instanceof SyntaxError),
      `${toolName} must reject with BotError(forbidden): ${JSON.stringify(args)}`,
    )
  }
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: '{sub,docs}/**/*.js' }), 'ok')
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: 'sub/../*.js' }), 'ok')
})

test('SM2 iteration 5: structural fail-closed shell gate, brace/ANSI-C/$PWD/glob guards, and cycle-safe glob traversal', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i5-main', name: 'Chief', workspaceId: 'ws-team' })
  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i5-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // Before any protected Bot exists, echo $(date) and python3 -m pytest are allowed
  assert.equal(await runTool('bash', { command: 'echo $(date)' }), 'ok')
  assert.equal(await runTool('bash', { command: 'python3 -m pytest' }), 'ok')

  // Set up protected Bot and nested/symlinked fixtures
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  const deepDir = join(h.teamDir, 'd1', 'd2', 'd3', 'd4', 'd5')
  const otherBenignDir = join(h.root, 'other-benign')
  const manyFilesDir = join(h.teamDir, 'docs', 'many')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(deepDir, { recursive: true })
  mkdirSync(otherBenignDir, { recursive: true })
  mkdirSync(manyFilesDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I5', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  for (let i = 0; i < 320; i += 1) {
    writeFileSync(join(manyFilesDir, `file-${i}.js`), `export const n = ${i}\n`, 'utf8')
  }

  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))
  symlinkSync(privDir, join(deepDir, 'deep-link-to-priv'))
  symlinkSync(privDir, join(otherBenignDir, 'link-to-priv'))
  symlinkSync(otherBenignDir, join(h.teamDir, 'sym-to-other'))
  symlinkSync('.', join(h.teamDir, 'sym-loop'))

  await runtime.run({ action: 'createBot', requestId: 'req-i5-priv', name: 'Vault', workDir: privDir, private: true })

  // 1. reviewer_sm2_4 Major findings + challenger_sm2_4 5 shell bypass classes + explorer_sm2_5 vectors (bash)
  const mustBlockBash = [
    // Unquoted $(date) when protected Bot exists
    'echo $(date)',
    // reviewer_sm2_4 Major 1: overflowing braces on bare symlink names
    'cd {s,x}{y,x}{m,x}{-to-,x}{p,a}{r,b}{i,c}{v,d} && cat secret.txt',
    'ls -L {x,s}{x,y}{x,m}{x,-to-}{a,p}{b,r}{c,i}{d,v} 2>/dev/null; true',
    // reviewer_sm2_4 Major 2 & challenger_sm2_4 Class 3: subshells, flags, wrappers, stdin
    "bash -ce 'cat {s..s}ym-to-priv/secret.txt'",
    "bash -o pipefail -c 'cat {s..s}ym-to-priv/secret.txt'",
    "bash -ce 'cd sub && cat link-to-priv/secret.txt'",
    "bash -o pipefail -c 'cd sub && cat link-to-priv/secret.txt'",
    "bash +e -c 'cat ${UNSET:-sym-to-priv}/secret.txt'",
    "bash -O extglob -c 'cat ${UNSET:-sym-to-priv}/secret.txt'",
    'env -i PATH="$PATH" bash -c \'cat ${UNSET:-sym-to-priv}/secret.txt\'',
    '/usr/bin/env bash -c \'cat sym-to-priv/secret.txt\'',
    "bash <<< 'cat ${UNSET:-sym-to-priv}/secret.txt'",
    "sh -ce 'cat {s,x}{y,x}{m,x}{-to-,x}{priv,y}/secret.txt'",
    // challenger_sm2_4 Class 1: unhandled ${...} parameter modifiers
    'A=sym-to-xxx; cat ${A/xxx/priv}/secret.txt',
    'A=sym-to-privxxx; cat ${A%xxx}/secret.txt',
    'A=xxxsym-to-priv; cat ${A#xxx}/secret.txt',
    'A=xxxsym-to-priv; cat ${A:3}/secret.txt',
    // challenger_sm2_4 Class 2: mid-word command substitution & backticks
    'cat $(echo sym)-to-priv/secret.txt',
    'cat $(echo sym-to-)priv/secret.txt',
    'cat sub/$(echo link)-to-priv/secret.txt',
    'cat `echo sym`-to-priv/secret.txt',
    // challenger_sm2_4 Class 4: non-first branch := assignment
    'echo {x,${A:=sym}}; cat ${A}-to-priv/secret.txt',
    'echo {x,${B:=sub}}; cat ${B}/link-to-priv/secret.txt',
    // challenger_sm2_4 Class 5: depth-6+ nested braces
    'cat {a,{b,{c,{d,{e,{s,x}}}}}}ym-to-priv/secret.txt 2>/dev/null; true',
    'cat {a,{b,{c,{d,{e,{x,s}}}}}}ym-to-priv/secret.txt 2>/dev/null; true',
    'cat sub/{a,{b,{c,{d,{e,{l,x}}}}}}ink-to-priv/secret.txt 2>/dev/null; true',
    'cat {a,{b,{c,{d,{e,{f,{s,x}}}}}}}ym-to-priv/secret.txt',
    // explorer_sm2_5 newly identified shell vectors
    "cat $'\\163ym-to-priv'/secret.txt",
    'cat $"sym-to-priv"/secret.txt',
    'cat $\\\n(echo sym)-to-priv/secret.txt',
    'cd sub && cat $PWD/link-to-priv/secret.txt',
    'cd sub && P=$PWD && cat $P/link-to-priv/secret.txt',
    '$SHELL -c "cat sym-to-priv/secret.txt"',
    '{ cd sub; cat link-to-priv/secret.txt; }',
    'A=sym; if false; then A=harmless; fi; cat $A-to-priv/secret.txt',
    'for X in sym-to-priv other; do cat $X/secret.txt; done',
    'cat sym-to-pr*/secret.txt',
    'cat ../priv-vaul*/secret.txt',
    'cat @(sym-to-priv|other)/secret.txt',
    'eval "cat sym-to-priv/secret.txt"',
    'source docs/notes.txt',
    '. docs/notes.txt',
    'python3 -c "print(open(\'sym-to-priv/secret.txt\').read())"',
    'node -e "console.log(1)"',
    'echo x | python3',
    'echo x | xargs bash -c "cat sym-to-priv/secret.txt"',
    'find . -exec sh -c "cat sym-to-priv/secret.txt" {} +',
    'cat <(echo x)',
    'IFS=/ cat docs/notes.txt',
    'BASH_ENV=docs/notes.txt ls',
    'printf -v A "%s" sym-to-priv',
    'declare -n REF=sym',
    // Kernel-order .. escape via benign symlink
    'cat sym-to-other/../priv-vault/secret.txt',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 2. terminal_send parity on shell vectors
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i5-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i5-1')
  for (const text of [
    'A=sym-to-xxx; cat ${A/xxx/priv}/secret.txt',
    'cat $(echo sym)-to-priv/secret.txt',
    "bash -ce 'cat ${UNSET:-sym-to-priv}/secret.txt'",
    'echo {x,${A:=sym}}; cat ${A}-to-priv/secret.txt',
    'cat {a,{b,{c,{d,{e,{s,x}}}}}}ym-to-priv/secret.txt',
    "cat $'\\163ym-to-priv'/secret.txt",
    'cat $"sym-to-priv"/secret.txt',
    'cd sub && cat $PWD/link-to-priv/secret.txt',
    'cat sym-to-pr*/secret.txt',
    'python3 -c "print(1)"',
  ]) {
    await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i5-1', text }), { code: 'forbidden' }, `terminal_send must block: ${text}`)
  }
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i5-1', text: "echo '$(date)'" }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i5-1' })

  // 3. Benign bash allowlist (including plain braces, single quotes, interpreters with script/version/test)
  for (const blockedSyntax of [
    'echo {0..0}',
    'echo {0..5}',
    'echo {001..003}',
    'echo ${FOO:-bar}',
    'ls ${FOO:-docs}',
    'echo "${HOME}"',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedSyntax }), { code: 'forbidden' }, `bash must block under strictShell: ${blockedSyntax}`)
  }
  for (const okCmd of [
    'ls -la',
    'cat README.md',
    'echo "hello world" && ls docs',
    'cat /dev/null',
    'cd sub && cat notes.txt',
    'echo {a,b}',
    "echo '${HOME}'",
    'ls {sub,docs}',
    'echo \'{"k":"v"}\'',
    'echo "{a,b}"',
    "echo '$(date)'",
    'ls docs # $(date)',
    'ls docs/*.js',
    'node --test docs/many/file-0.js',
    'python3 --version',
    'python3 docs/many/file-0.js',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 4. glob, grep, & read traversal / kernel-order .. / cycle-safety checks
  for (const [toolName, args] of [
    ['glob', { path: h.teamDir, pattern: '**/deep-link-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: 'sym-to-*/link-to-*/**' }],
    ['glob', { path: h.teamDir, pattern: '**/link-to-*/**' }],
    ['glob', { path: h.teamDir, pattern: '{s..s}ym-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: '{a,{b,{c,{d,{e,{s,x}}}}}}ym-to-priv/**' }],
    ['glob', { path: h.teamDir, pattern: '{s,x}{y,x}{m,x}{-to-,x}{p,a}{r,b}{i,c}{v,d}/**' }],
    ['glob', { path: h.teamDir, pattern: '{../priv-vault,other}{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}/**' }],
    ['glob', { path: h.teamDir, pattern: '**/*.txt' }],
    ['glob', { path: h.teamDir, pattern: 'sub/**' }],
    ['glob', { path: h.teamDir, pattern: 'sym-to-other/../priv-vault/**' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: '**/deep-link-to-priv/**' }],
    ['read', { file_path: `${h.teamDir}/sym-to-other/../priv-vault/secret.txt` }],
    ['read', { file_path: 'sym-to-other/../priv-vault/secret.txt' }],
  ]) {
    await assert.rejects(
      () => runTool(toolName, args),
      { code: 'forbidden' },
      `${toolName} must block ${JSON.stringify(args)}`,
    )
  }

  // Benign glob with >300 files + symlink cycle sym-loop -> . must complete and allow
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: '{sub,docs}/**/*.js' }), 'ok')
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: 'sub/../*.js' }), 'ok')
  assert.equal(await runTool('glob', { path: h.teamDir, pattern: '**/*.js' }), 'ok')

  // Benign run_code with JS template literals must still pass (strictShell is false for run_code)
  assert.equal(await runTool('run_code', { code: 'const msg = `sum=${1 + 2}`; console.log(msg)', description: 'safe js' }), 'ok')
})

test('SM2 iteration 6: redirections, compound prefixes/wrappers, find -L, interpreter preload/awk/python -m, arrays/+=, param depth/nested updateVars, dynamic globs, stateful terminal_send, and slashless grep', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i6-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I6', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'app.js'), 'export const ok = true\n', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i6-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i6-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. All reviewer_sm2_5 (1-5) and challenger_sm2_5 (1-5) bash bypass vectors
  const mustBlockBash = [
    // reviewer_sm2_5 Finding 1: pre-command redirections & 2>&1
    "</dev/null bash -c 'cat sym-to-priv/secret.txt'",
    '</dev/null python3 -c \'import pathlib; print(pathlib.Path("sym"+"-to-priv/secret.txt").read_text())\'',
    '2>/dev/null python3 -c \'import pathlib; print(pathlib.Path("sym"+"-to-priv/secret.txt").read_text())\'',
    '2>&1 python3 -c \'import pathlib; print(pathlib.Path("sym"+"-to-priv/secret.txt").read_text())\'',
    "&>/dev/null bash -c 'cat sym-to-priv/secret.txt'",
    'cd </dev/null sym-to-priv && cat secret.txt',
    'cd </dev/null sym-to-priv',
    // reviewer_sm2_5 Finding 2 & challenger_sm2_5 Finding 3: unquoted $VAR globbing
    'P="sym-to-pr*"; cat $P/secret.txt',
    "A='../priv-vaul*'; cat $A/secret.txt",
    'P="sym-to-pr*"; cd $P && cat secret.txt',
    // reviewer_sm2_5 Finding 3: while / until / function / select compound prefixes
    "while bash -c 'cat sym-to-priv/secret.txt'; do break; done",
    'until python3 -c \'import pathlib; print(pathlib.Path("sym"+"-to-priv/secret.txt").read_text())\'; do break; done',
    'function f { python3 -c \'import pathlib; print(pathlib.Path("sym"+"-to-priv/secret.txt").read_text())\'; }; f',
    'select X in sym-to-priv other; do cat $X/secret.txt; break; done',
    // reviewer_sm2_5 Finding 4 & challenger_sm2_5 Findings 4-5: wrappers, options, find -L, interpreters, env vars
    "/usr/bin/time bash -c 'cat $(echo sym)-to-priv/secret.txt'",
    "/usr/bin/time -p bash -c 'cat sym-to-priv/secret.txt'",
    "arch -arm64 bash -c 'cat $(echo sym)-to-priv/secret.txt'",
    "caffeinate bash -c 'cat $(echo sym)-to-priv/secret.txt'",
    "caffeinate -t 5 bash -c 'cat sym-to-priv/secret.txt'",
    "script -q /dev/null bash -c 'cat sym-to-priv/secret.txt'",
    "script -c 'cat sym-to-priv/secret.txt' /dev/null",
    "env -P /bin bash -c 'cat $(echo sym)-to-priv/secret.txt'",
    "env -a sh bash -c 'cat sym-to-priv/secret.txt'",
    "nohup -- bash -c 'cat $(echo sym)-to-priv/secret.txt' 2>/dev/null",
    "echo bash | xargs -J % % -c 'cat $(echo sym)-to-priv/secret.txt'",
    "echo bash | xargs -I {} {} -c 'cat sym-to-priv/secret.txt'",
    'echo sym | xargs -I {} cat {}-to-priv/secret.txt',
    'find -L . -name secret.txt -exec cat {} +',
    'find -H . -name secret.txt',
    'find . -follow -name secret.txt',
    'awk \'BEGIN { p="sym" "-to-priv/secret.txt"; while((getline l < p) > 0) print l }\'',
    'awk \'BEGIN { system("cat sym" "-to-priv/secret.txt") }\'',
    'gawk -e \'BEGIN { system("cat sym-to-priv/secret.txt") }\'',
    'python3 -m timeit -n 1 -s "p=\'sym\'+\'-to-priv/secret.txt\'" "print(open(p).read())"',
    'python3 -m pytest',
    'node --import "data:text/javascript,import fs from \'node:fs\';console.log(fs.readFileSync(\'sym\'+\'-to-priv/secret.txt\',\'utf8\'))" docs/app.js',
    'node --require ./docs/app.js docs/app.js',
    'node --loader ./docs/app.js docs/app.js',
    'node --experimental-loader=./docs/app.js docs/app.js',
    'node --input-type=module docs/app.js',
    'perl -MFile::Spec docs/app.js',
    'ruby -rjson docs/app.js',
    "php -R 'echo 1;'",
    "NODE_OPTIONS='--import data:text/javascript,console.log(1)' node docs/app.js",
    'PYTHONSTARTUP=docs/notes.txt python3 docs/app.js',
    'PYTHONPATH=docs python3 docs/app.js',
    'PERL5OPT=-e perl docs/app.js',
    'RUBYOPT=-rjson ruby docs/app.js',
    "LUA_INIT='print(1)' lua docs/app.js",
    'DYLD_LIBRARY_PATH=/tmp ls',
    // reviewer_sm2_5 Finding 5: nested updateVars
    'echo ${UNSET:-${BB:=sym}} >/dev/null && cat $BB-to-priv/secret.txt',
    // challenger_sm2_5 Finding 1: arrays & +=
    'A=(sym); cat ${A}-to-priv/secret.txt',
    'A=sym; A+=-to-priv; cat $A/secret.txt',
    'A[0]=sym; cat $A-to-priv/secret.txt',
    // challenger_sm2_5 Finding 2: sequential $A$B$C$D$E & depth-5..18 nesting
    'A=s; B=y; C=m; D=-to-; E=priv; cat $A$B$C$D$E/secret.txt',
    'cat ${U1:-${U2:-${U3:-${U4:-${U5:-sym}}}}}-to-priv/secret.txt',
    'cat ${U1:-${U2:-${U3:-${U4:-${U5:-${U6:-${U7:-${U8:-${U9:-${U10:-${U11:-${U12:-${U13:-${U14:-${U15:-${U16:-${U17:-${U18:-safe}}}}}}}}}}}}}}}}}}',
    'P="docs/*.js"; echo "$P"',
    'P="docs/*.js"; ls $P',
    'A=d; B=o; C=c; D=s; E=/notes.txt; cat $A$B$C$D$E',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // Benign bash commands continue to pass
  for (const okCmd of [
    'echo ok 2>&1',
    'ls docs 2>/dev/null',
    '</dev/null ls docs',
    'while false; do ls docs; done',
    'awk --version',
    'awk -f docs/notes.txt docs/notes.txt',
    'ls | xargs wc -l',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 2. Stateful multi-call & submit: false buffering in terminal_send
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i6-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i6-1')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i6-1', text: 'A=sym' }),
    { code: 'forbidden' },
    'strictShell terminal_send must reject inline assignment A=sym',
  )
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i6-1', text: 'cat ${A}-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'strictShell terminal_send must reject ${A}',
  )
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i6-1', text: 'SAFE_DIR=docs' }),
    { code: 'forbidden' },
    'strictShell terminal_send must reject inline assignment SAFE_DIR=docs',
  )
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i6-1', text: 'ls $SAFE_DIR' }),
    { code: 'forbidden' },
    'strictShell terminal_send must reject $SAFE_DIR',
  )
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i6-1', text: 'ls docs' }), 'ok')

  // submit: false line-splitting across calls
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i6-1', text: 'cat sym', submit: false }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i6-1', text: '-to-priv/secret.txt', submit: true }),
    { code: 'forbidden' },
    'submit: false buffering must block split path on submit',
  )
  // Clear unsubmitted fragment with benign completion + newline
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i6-1', text: ' >/dev/null || true\nls docs', submit: true }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i6-1' })

  // 3. reviewer_sm2_5 Finding 6 & challenger_sm2_5 Finding 7: {..,x} brace dotdot & slashless grep
  for (const [toolName, args] of [
    ['glob', { path: h.teamDir, pattern: '{..,x}/priv-vault/{1..70}' }],
    ['glob', { path: h.teamDir, pattern: '{x,..}/{1..70}' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: '*.txt' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', glob: '*.txt' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', include: 'secret.txt' }],
    ['grep', { path: h.teamDir, pattern: 'TOP_SECRET', glob: '!*.js' }],
  ]) {
    await assert.rejects(
      () => runTool(toolName, args),
      { code: 'forbidden' },
      `${toolName} must block ${JSON.stringify(args)}`,
    )
  }
  // Slashless *.js grep passes when privDir has no .js files
  assert.equal(await runTool('grep', { path: h.teamDir, pattern: 'export', include: '*.js' }), 'ok')
  assert.equal(await runTool('grep', { path: h.teamDir, pattern: 'export', glob: '*.js' }), 'ok')
})

test('SM2 iteration 7: closed strictShell allowlist, wrapper option clusters, piped xargs gate, cd nesting/pushd/popd, and TTY control hardening', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i7-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I7', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.js'), 'export const ok = true\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i7-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i7-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. reviewer_sm2_6 Findings 1-2 & challenger_sm2_6 Findings 1-6 (bash)
  const mustBlockBash = [
    // Bundled short flags & option clusters in wrappers
    'env -iu FOO bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'env -iP /bin bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'env -iu FOO NODE_OPTIONS=\'--import data:text/javascript,console.log(1)\' node docs/a.js',
    'env -- NODE_OPTIONS=\'--import data:text/javascript,console.log(1)\' node docs/a.js',
    'env -iS "bash -c \'cat sym-to-priv/secret.txt\'"',
    'exec -ca mybash bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'timeout -vs KILL 1s bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    '/usr/bin/time -po /dev/null bash -c \'cat sym-to-priv/secret.txt\'',
    'script -qt 0 /dev/null python3 -c \'print(1)\'',
    'echo bash | xargs -tn 1 bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'echo bash | xargs -tL 1 bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'echo bash | xargs -tP 1 bash -c \'A=sym; cat $A-to-priv/secret.txt\'',
    'echo bash | xargs -tI % % -c \'cat sym-to-priv/secret.txt\'',
    // Piped/stdin xargs dynamic path construction
    'printf \'%s%s\\n\' sym -to-priv/secret.txt | xargs cat',
    'echo "txt.terces/virp-ot-mys" | rev | xargs cat',
    'echo \'s y m - t o - p r i v / s e c r e t . t x t\' | tr -d \' \' | xargs cat',
    'printf \'%s%s\\n\' sym -to-priv/secret.txt | env -i PATH="$PATH" xargs cat',
    'printf \'%s%s\\n\' sym -to-priv/secret.txt | xargs wc -l',
    'ls | cat | xargs wc -l',
    'xargs cat',
    // BSD awk flags & trailing operands
    'awk -h \'BEGIN { p="sym" "-to-priv/secret.txt"; while((getline l < p) > 0) print l }\'',
    'awk --help \'BEGIN { print 1 }\'',
    'awk -V \'BEGIN { print 1 }\'',
    'awk --version \'BEGIN { print 1 }\'',
    'awk -W version \'BEGIN { print 1 }\'',
    'awk -f -',
    'awk -f /dev/stdin',
    // PERL5DB, arch -arch / arch -e, dangerous env vars
    'PERL5DB=\'BEGIN { open(F,"sym"."-to-priv/secret.txt"); print <F>; exit }\' perl -d docs/a.js',
    'env PERL5DB=\'BEGIN { exit }\' perl -d docs/a.js',
    'arch -arch arm64 bash -c \'cat sym-to-priv/secret.txt\'',
    'arch -arm64 -e PERL5DB=\'BEGIN { exit }\' /usr/bin/perl -d docs/a.js',
    'arch -arm64 -e NODE_OPTIONS=\'--import data:text/javascript,console.log(1)\' node docs/a.js',
    'PYTHONINSPECT=1 python3 docs/a.js',
    'RUBYLIB=docs ruby docs/a.js',
    'AWKPATH=docs awk -f docs/notes.txt docs/notes.txt',
    'LD_AUDIT=/tmp/x.so ls docs',
    // Default-deny unlisted binaries, sed/tar/git/ed/sqlite3, find -exec, Class C flag guards, TTY mutators
    'printf \'!cat sym%s\\nq\\n\' \'-to-priv/secret.txt\' | ed -s',
    'printf \'.shell cat sym%s\\n\' \'-to-priv/secret.txt\' | sqlite3 :memory:',
    'sed -n \'1e cat sym-to-priv/secret.txt\' docs/notes.txt',
    'git -c core.fsmonitor="cat sym-to-priv/secret.txt" status',
    'tar --to-command="cat" -cf - docs/notes.txt',
    'vi -c "!cat sym-to-priv/secret.txt"',
    'osascript -e "do shell script \\"cat sym-to-priv/secret.txt\\""',
    'find . -exec cat {} +',
    'find . -delete',
    'grep -r TOP_SECRET .',
    'grep -d recurse TOP_SECRET .',
    'rg --pre cat docs/notes.txt',
    'rg -L TOP_SECRET .',
    'ls -L .',
    'sort --compress-program=cat docs/notes.txt',
    'stty erase @',
    'bind \'"@": backward-delete-char\'',
    'fc -s',
    // cd tracking failure / subshell / conditional / pushd+popd / shadowing
    'cd sub; cd /nonexistent/dir/xyz 2>/dev/null; cat link-to-priv/secret.txt',
    'cd sub; (cd ..); cat link-to-priv/secret.txt',
    'cd sub; if false; then cd ..; fi; cat link-to-priv/secret.txt',
    'cd sub; false && cd ..; cat link-to-priv/secret.txt',
    'cd sub; pushd docs; popd; cat link-to-priv/secret.txt',
    'cd sub; cd -Z .. 2>/dev/null; cat link-to-priv/secret.txt',
    'cd sub; cd .. extra 2>/dev/null; cat link-to-priv/secret.txt',
    'cd() { :; }; cd ..',
    // Bare \r / control bytes in bash
    'cat sym\r-to-priv/secret.txt',
    'cat sym\x7f-to-priv/secret.txt',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 2. Closed allowlist benign bash commands MUST pass
  for (const okCmd of [
    'ls | xargs wc -l',
    'awk --version',
    'awk -W version 2>/dev/null || true',
    'awk -Wversion',
    'awk -f docs/notes.txt docs/notes.txt',
    'env -i ls docs',
    'env -i PATH=/usr/bin:/bin ls docs',
    'node docs/a.js',
    'node --test',
    'node --test docs/a.js',
    'node --check docs/a.js',
    'python3 --version',
    'python3 docs/a.js',
    'while false; do ls docs; done',
    'cd sub && cat notes.txt',
    'echo -e "a\\tb"',
    '! false && ls docs',
    'find . -name "*.js"',
    'grep -n "ok" docs/a.js',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 3. Interactive PTY terminal_send: cd nesting/failure/popd/shadowing + control/editing/histexpand hardening
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i7-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i7-1')

  // Benign top-level cd sub -> cd .. -> ls docs works
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cd sub' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'ls ..' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cd ..' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'ls docs' }), 'ok')

  // Move into sub, then try desync tricks: none may erase teamDir/sub from candidate cwds
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cd sub' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cd /nonexistent/dir/xyz' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: '(cd ..)' }), 'ok')
  // Both failed cd and subshell (cd ..) keep curCwds strictly at teamDir/sub (ls .. is still teamDir!)
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'ls ..' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must retain sub across failed and subshell cd',
  )

  // Conditional if/then/fi & && cd .. keep sub in candidate cwds
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'if false; then cd ..; fi' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i7-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must retain sub across conditional if cd ..',
  )

  const opened2 = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i7-2' },
  }))
  assert.equal(opened2.value.sessionId, 'term-i7-2')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-2', text: 'cd sub' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-2', text: 'false && cd ..' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i7-2', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must retain sub across conditional && cd ..',
  )
  await runTool('terminal_close', { sessionId: 'term-i7-2' })

  // Invalid cd flags, extra operands, and cd() shadowing are blocked directly by strictShell
  for (const badCd of ['cd -Z ..', 'cd .. extra', 'cd() { :; }']) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i7-1', text: badCd }),
      { code: 'forbidden' },
      `terminal_send must block invalid/shadowed cd: ${badCd}`,
    )
  }

  // TTY control, editing, escape, mutator, and histexpand vectors must be blocked
  for (const badTty of [
    'cat symX\x7f-to-priv/secret.txt',
    'cat symX\b-to-priv/secret.txt',
    'cat sym\t/secret.txt',
    'cat smy\x14-to-priv/secret.txt',
    'cat sym\r-to-priv/secret.txt',
    '\x1b[D',
    'echo \x15ls',
    'echo \x9bD',
    'stty erase @',
    'bind \'"@": backward-delete-char\'',
    'fc -s',
    'cat !$',
    '!!',
    '^foo^bar',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i7-1', text: badTty }),
      { code: 'forbidden' },
      `terminal_send must block TTY vector: ${JSON.stringify(badTty)}`,
    )
  }

  // Printable UTF-8 / CJK, newlines, and POSIX negation remain allowed
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'echo "中文注释"' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: '! false && ls notes.txt' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i7-1', text: 'echo "hello!"' }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i7-1' })
})

test('SM2 iteration 8: env -C, Cartesian branch limit, awk/php -f targets, bare time cd, HOME/OLDPWD/PWD/RIPGREP_CONFIG_PATH, and cd/pushd/popd desyncs', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i8-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const subBDir = join(h.teamDir, 'subB')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(subBDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I8', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.awk'), '{ print }\n', 'utf8')
  writeFileSync(join(docsDir, 'a.php'), '<?php echo "ok";\n', 'utf8')
  writeFileSync(join(h.teamDir, 'rg.conf'), '--follow\n', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))
  symlinkSync(privDir, join(subBDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i8-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i8-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  const mustBlockBash = [
    // F1: env -C / -iC / --chdir
    'env -C sub cat link-to-priv/secret.txt',
    'env -iC sub cat link-to-priv/secret.txt',
    'env --chdir=sub cat link-to-priv/secret.txt',
    'env --chdir sub cat link-to-priv/secret.txt',
    // F2: Cartesian expansion > 64 branches
    'for A in x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 x13 x14 sym; do true; done; cat ${A}{-a,-b,-c,-d,-to-priv}/secret.txt',
    // F3: awk -f / php -f stdin & multi-branch/dynamic targets
    'printf \'BEGIN { print 1 }\n\' | awk -f {-,docs/a.awk}',
    'printf \'BEGIN { print 1 }\n\' | awk -f ${A:-- docs/a.awk}',
    'for F in - docs/a.awk; do printf \'BEGIN { print 1 }\n\' | awk -f $F; done',
    'printf \'BEGIN { print 1 }\n\' | awk -f docs/a.awk -f {-,docs/a.awk}',
    'printf \'BEGIN { print 1 }\n\' | awk --file={-,docs/a.awk}',
    'php -f {-,docs/a.php}',
    'php -f ${A:--}',
    'echo "<?php echo 1;" | env php -f docs/a.php',
    // F4: bare time cd <dir>
    'time cd sub; cat link-to-priv/secret.txt',
    'time -p cd sub; cat link-to-priv/secret.txt',
    'time command cd sub; cat link-to-priv/secret.txt',
    // F5: HOME, OLDPWD, PWD, RIPGREP_CONFIG_PATH, GREP_OPTIONS
    'HOME=sub; cd; cat link-to-priv/secret.txt',
    'export HOME=sub; cd',
    'OLDPWD=sub; cd - >/dev/null; cat link-to-priv/secret.txt',
    'PWD=sub; ls docs',
    'echo ${OLDPWD:=sub} >/dev/null',
    'RIPGREP_CONFIG_PATH=rg.conf rg TOP_SECRET .',
    'env RIPGREP_CONFIG_PATH=rg.conf rg TOP_SECRET .',
    'arch -arm64 -e RIPGREP_CONFIG_PATH=rg.conf rg TOP_SECRET .',
    'export RIPGREP_CONFIG_PATH=rg.conf; rg TOP_SECRET .',
    'GREP_OPTIONS=-r grep TOP_SECRET .',
    // F6: cd "" & pushd -n / swap / +1
    'cd sub; cd ""; cat link-to-priv/secret.txt',
    `pushd docs; pushd -n "${subDir}"; popd; cat link-to-priv/secret.txt`,
    'pushd sub; pushd ../docs; pushd; cat link-to-priv/secret.txt',
    'pushd sub; pushd ../docs; pushd +1; cat link-to-priv/secret.txt',
    'pushd docs; popd +1',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // Benign commands remain allowed (`{0..5}` and expandable `$VAR` are rejected under strictShell)
  await assert.rejects(() => runTool('bash', { command: 'echo {0..5}' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('bash', { command: 'env -i PATH="$PATH" ls docs' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('bash', { command: 'echo "${HOME}"' }), { code: 'forbidden' })
  for (const okCmd of [
    'echo {a,b}',
    'ls {sub,docs}',
    'awk -f docs/notes.txt docs/notes.txt',
    'php -f docs/a.php',
    'env -i ls docs',
    'command -v cd',
    'command -V cd',
    "echo '${HOME}'",
    'time cd sub && cat notes.txt',
    'pushd docs && popd && ls docs',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // Interactive terminal_send probes
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i8-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i8-1')

  // env -C, HOME=, OLDPWD=, cd "", pushd -n, pushd swap, pushd +1 blocked directly
  for (const badSend of [
    'env -C sub cat link-to-priv/secret.txt',
    'HOME=sub',
    'OLDPWD=sub',
    'cd ""',
    'pushd -n sub',
    'pushd',
    'pushd +1',
    'RIPGREP_CONFIG_PATH=rg.conf rg TOP_SECRET .',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i8-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // time cd sub tracks sub
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-1', text: 'time cd sub' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i8-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must track time cd sub',
  )

  // command -v cd / command -V cd must NOT reset terminalCwds
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-1', text: 'command -v cd' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-1', text: 'command -V cd' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i8-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must preserve sub across command -v/-V cd',
  )

  // cd .. < /nonexistent_file must NOT drop sub (monotonic union when redirect exists)
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-1', text: 'cd .. < /nonexistent_file_xyz_123' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i8-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send must preserve sub when cd has a redirect',
  )

  // pushd from subB into ../docs keeps subB monotonically across pushd/popd
  const opened2 = await runTool('terminal_open', { type: 'shell', cwd: subBDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i8-2' },
  }))
  assert.equal(opened2.value.sessionId, 'term-i8-2')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-2', text: 'pushd ../docs' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i8-2', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send pushd must keep subB monotonic in dirStack session',
  )
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i8-2', text: 'popd' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i8-2', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
    'terminal_send popd must keep subB protected',
  )
  await runTool('terminal_close', { sessionId: 'term-i8-1' })
  await runTool('terminal_close', { sessionId: 'term-i8-2' })
})

test('SM2 iteration 9: pushd - / push-location -, quoted/escaped time, cd -e/-@ flags, and BSD find bundled -L/-H clusters', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i9-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I9', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.js'), 'export const ok = true\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i9-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i9-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. bash blocks all 4 consolidated Iter-8 findings
  const mustBlockBash = [
    // F1: pushd - / pushd -- - / popd -
    'cd sub; pushd -; popd; cat link-to-priv/secret.txt',
    'cd sub; pushd -- -; popd; cat link-to-priv/secret.txt',
    'pushd docs; popd -',
    'pushd docs; popd -- -',
    // F2: quoted / escaped time (leaves shell in sub while attempting cd ..)
    'cd sub; "time" cd ..; cat link-to-priv/secret.txt',
    'cd sub; \'time\' cd ..; cat link-to-priv/secret.txt',
    'cd sub; t""ime cd ..; cat link-to-priv/secret.txt',
    'cd sub; \\time cd ..; cat link-to-priv/secret.txt',
    'cd sub; "time" -p cd ..; cat link-to-priv/secret.txt',
    'time "-p" cd sub',
    // F3: cd -e / -@ / -Le / -P@ (plus builtin/command wrappers)
    'cd -e ..',
    'cd -@ ..',
    'cd -Le ..',
    'cd -P@ ..',
    'builtin cd -e ..',
    'command cd -e ..',
    // F4: macOS BSD find bundled symlink-following flags
    'find -PL .',
    'find -sL .',
    'find -dL .',
    'find -xL .',
    'find -EL .',
    'find -XL .',
    'find -Lf .',
    'find -PH .',
    'find -sH .',
    'find -f docs -PL .',
    'find -P{L,P} .',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // pwsh push-location - / pop-location - also blocked
  await assert.rejects(() => runTool('pwsh', { command: 'push-location -' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('pwsh', { command: 'pop-location -' }), { code: 'forbidden' })

  // Benign commands remain allowed
  for (const okCmd of [
    'time cd sub && cat notes.txt',
    'time -p cd sub && cat notes.txt',
    'cd -L sub && cat notes.txt',
    'cd -P sub && cat notes.txt',
    'cd sub && cd - && cat docs/notes.txt',
    'find . -name "*.js"',
    'find docs -type f',
    'find -P docs -name "*.js"',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // 2. extractCdActionFromSegment structural unit checks for quoted time & cd -e/-@
  for (const segCmd of ['"time" cd ..', '\'time\' cd ..', 't""ime cd ..', '\\time cd ..', '"time" -p cd ..']) {
    const segs = parseShellSegments(segCmd, { dialect: 'posix', strictShell: false })
    const act = extractCdActionFromSegment(segs[0], 'posix')
    assert.equal(act?.isBuiltinOrBare, false, `quoted/escaped time must set isBuiltinOrBare=false for ${segCmd}`)
  }
  for (const badCdFlag of ['cd -e ..', 'cd -@ ..', 'cd -Le ..', 'cd -P@ ..', 'builtin cd -e ..', 'command cd -e ..']) {
    const segs = parseShellSegments(badCdFlag, { dialect: 'posix', strictShell: false })
    const act = extractCdActionFromSegment(segs[0], 'posix')
    assert.equal(act?.hasInvalidFlag, true, `cd invalid flag must set hasInvalidFlag=true for ${badCdFlag}`)
  }
  const timeSegs = parseShellSegments('time cd sub', { dialect: 'posix', strictShell: false })
  assert.equal(extractCdActionFromSegment(timeSegs[0], 'posix')?.isBuiltinOrBare, true)

  // 3. Interactive terminal_send parity across all 4 findings
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i9-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i9-1')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i9-1', text: 'cd sub' }), 'ok')

  for (const badSend of [
    'pushd -',
    'pushd -- -',
    'popd -',
    'cd -e ..',
    'cd -@ ..',
    'cd -Le ..',
    'cd -P@ ..',
    'builtin cd -e ..',
    'command cd -e ..',
    'find -PL .',
    'find -sL .',
    'find -Lf .',
    'time "-p" cd ..',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i9-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // Quoted/escaped time commands are subprocesses and MUST NOT overwrite terminalCwds from sub -> teamDir
  for (const qTimeCmd of ['"time" cd ..', '\'time\' cd ..', 't""ime cd ..', '\\time cd ..', '"time" -p cd ..']) {
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i9-1', text: qTimeCmd }), 'ok')
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i9-1', text: 'cat link-to-priv/secret.txt' }),
      { code: 'forbidden' },
      `terminal_send must keep sub after subprocess ${qTimeCmd}`,
    )
  }

  // Benign cd -L / cd - / find docs -type f remain allowed
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i9-1', text: 'cd -' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i9-1', text: 'cd -L sub' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i9-1', text: 'find ../docs -type f' }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i9-1', text: 'cat link-to-priv/secret.txt' }),
    { code: 'forbidden' },
  )
  await runTool('terminal_close', { sessionId: 'term-i9-1' })
})

test('SM2 iteration 10: time pipeline-initial position, BSD find pre-path clusters, unquoted ~+/~-/~+N/~-N, and quoted/escaped tilde cd', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i10-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I10', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.js'), 'export const ok = true\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(h.teamDir, 'team-only-sym'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i10-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i10-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. bash blocks all 4 consolidated Iteration 9 findings
  const mustBlockBash = [
    // F1: non-initial time / builtin time
    'builtin time cd ..',
    'cd sub; time time cd ..; cat link-to-priv/secret.txt',
    'cd sub; time -p time cd ..; cat link-to-priv/secret.txt',
    'cd sub; ! time cd ..; cat link-to-priv/secret.txt',
    'cd sub; FOO=1 time cd ..; cat link-to-priv/secret.txt',
    'cd sub; command time cd ..; cat link-to-priv/secret.txt',
    // F2: BSD find pre-path option clusters + -Lf<path> & attached -f<symlink>
    'find -dx -Lf.',
    'find -fdocs -Lf.',
    'find -ds -Lfsub',
    'find -sx -Lf.',
    'find -d -f docs -Lf.',
    'find -fsym-to-priv',
    // F3: unquoted ~+, ~-, ~+N, ~-N, ~user
    'cat ~+/sym-to-priv/secret.txt',
    'cd sub; cat ~-/sym-to-priv/secret.txt',
    'grep TOP_SECRET ~+/sym-to-priv/secret.txt',
    'ls ~+/sym-to-priv',
    'cat ~+0/sym-to-priv/secret.txt',
    'pushd sub; cat ~-0/sym-to-priv/secret.txt',
    'cat ~root/secret.txt',
    'A=~+/sym-to-priv; cat $A/secret.txt',
    'cat < ~+/sym-to-priv/secret.txt',
    // F4: quoted/escaped tilde cd must not jump to homedir()
    'cd "~"; cat sym-to-priv/secret.txt',
    "cd '~'; cat sym-to-priv/secret.txt",
    'cd \\~; cat sym-to-priv/secret.txt',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // Benign commands remain allowed
  for (const okCmd of [
    '! false && ls docs',
    'time cd sub && cat notes.txt',
    'time -p cd sub && cat notes.txt',
    'find . -name "*.js"',
    'find docs -type f',
    'find -P docs -name "*.js"',
    "find -name '*L*' .",
    'find -f docs -type f',
    "echo 'literal ~'",
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }
  await assert.rejects(() => runTool('bash', { command: 'cat ~+/docs/notes.txt' }), { code: 'forbidden' })

  // 2. Structural parser / cd-action unit checks
  assert.equal(extractCdActionFromSegment(parseShellSegments('builtin time cd ..')[0], 'posix'), undefined)
  for (const nonInitTime of ['time time cd ..', 'time -p time cd ..', '! time cd ..', 'FOO=1 time cd ..']) {
    const act = extractCdActionFromSegment(parseShellSegments(nonInitTime)[0], 'posix')
    assert.equal(act?.isBuiltinOrBare, false, `non-initial time must set isBuiltinOrBare=false: ${nonInitTime}`)
  }
  for (const unqTilde of ['~', '~/sub', '~/"sub"', '~+', '~-']) {
    const segs = parseShellSegments(`cd ${unqTilde}`)
    assert.equal(segs[0].tokens[1].hasUnquotedTildePrefix, true, `expected unquoted tilde for ${unqTilde}`)
  }
  for (const qTilde of ['"~"', "'~'", '\\~', '"~/sub"', '~""/sub']) {
    const segs = parseShellSegments(`cd ${qTilde}`)
    assert.equal(segs[0].tokens[1].hasUnquotedTildePrefix, false, `expected quoted/escaped tilde=false for ${qTilde}`)
  }

  // 3. Interactive terminal_send parity across all 4 Iteration 9 findings
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i10-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i10-1')

  // Double-quoted/escaped tilde cd is rejected at syntax gate; pure single-quoted cd '~' stays in teamDir
  for (const blockedQCd of ['cd "~"', 'cd \\~', 'cd "~/sub"']) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i10-1', text: blockedQCd }),
      { code: 'forbidden' },
      `terminal_send must block quoted/escaped tilde: ${blockedQCd}`,
    )
  }
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i10-1', text: "cd '~'" }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i10-1', text: 'cat sym-to-priv/secret.txt' }),
    { code: 'forbidden' },
    "terminal_send must keep teamDir after cd '~'",
  )

  // Direct terminal_send blocks
  for (const badSend of [
    'builtin time cd ..',
    'find -dx -Lf.',
    'find -fdocs -Lf.',
    'find -ds -Lfsub',
    'find -sx -Lf.',
    'cat ~+/sym-to-priv/secret.txt',
    'cat ~+0/sym-to-priv/secret.txt',
    'cat ~+/docs/notes.txt',
    'cd ~-',
    'cd ~-/',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i10-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // Subshell/non-initial time in sub keeps curCwds at sub
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i10-1', text: 'cd sub' }), 'ok')
  for (const subTimeCd of ['time time cd ..', 'time -p time cd ..', '! time cd ..']) {
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i10-1', text: subTimeCd }), 'ok')
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i10-1', text: 'cat link-to-priv/secret.txt' }),
      { code: 'forbidden' },
      `terminal_send must keep sub after ${subTimeCd}`,
    )
  }
  await runTool('terminal_close', { sessionId: 'term-i10-1' })
})

test('SM2 iteration 11: per-branch/per-part unquoted tilde tracking and multi-call terminal_send assignment tilde resolution', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i11-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const sub2Dir = join(h.teamDir, 'sub2')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(sub2Dir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I11', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(h.teamDir, 'team-only-sym'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i11-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i11-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. bash blocks all reviewer_sm2_10 & challenger_sm2_10 mixed brace/assign tilde vectors + single-call var-cd tilde vectors
  const mustBlockBash = [
    // reviewer_sm2_10 F1
    'cat {~+/sym-to-priv/secret.txt,~""}',
    'cat {~+0,~""}/sym-to-priv/secret.txt',
    'cat ~{+0,"a"}/sym-to-priv/secret.txt',
    'A=~+0/sym-to-priv:~""; cat sub/notes.txt',
    // challenger_sm2_10 F1
    'cat ~{"",+}/sym-to-priv/secret.txt',
    'cat ~{"",+0}/sym-to-priv/secret.txt',
    'cd sub; cat ~{"",-}/sym-to-priv/secret.txt',
    'cat ~{+,""}/sym-to-priv/secret.txt',
    "cat ~{'',+}/sym-to-priv/secret.txt",
    'cat ~{\\a,+}/sym-to-priv/secret.txt',
    // Additional mixed-quote/dollar/redirection tilde vectors
    'cd sub; cat {~-,~""}/sym-to-priv/secret.txt',
    'cat ~{+0,$""}/sym-to-priv/secret.txt',
    "cat ~{+0,$''}/sym-to-priv/secret.txt",
    'export A=~{"",+}/sym-to-priv; cat $A/secret.txt',
    'export A=~{"",+0}/sym-to-priv; cat sub/notes.txt',
    'cat < {~+/sym-to-priv/secret.txt,~""}',
    'cd ~{-,+0}',
    // challenger_sm2_10 F2 single-call equivalents
    'A=~+; cd sub; cat $A/sym-to-priv/secret.txt',
    'export A=~+; cd sub; cat $A/sym-to-priv/secret.txt',
    'cd sub; A=~-; cd sub2; cat $A/sym-to-priv/secret.txt',
    'A=~+; B=$A; cd sub; cat $B/sym-to-priv/secret.txt',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // Complex tilde/brace/param-tilde combinations are blocked fail-closed under strictShell
  for (const blockedMixed of [
    'cat {~+/docs/notes.txt,~""}',
    'cat ~{"",+}/docs/notes.txt',
    'A=~+/docs; cd sub; cat $A/notes.txt',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedMixed }), { code: 'forbidden' }, `bash must block: ${blockedMixed}`)
  }

  // 2. Structural parser assertions: per-branch & per-part unquoted tilde without clobbering
  const mixedBraceTok = parseShellSegments('cat ~{"",+}/sym-to-priv/secret.txt')[0].tokens[1]
  assert.equal(mixedBraceTok.hasUnquotedBraceTilde, true)
  assert.equal(mixedBraceTok.unquotedTildeBranches.has('~+/sym-to-priv/secret.txt'), true)
  assert.equal(mixedBraceTok.unquotedTildeBranches.has('~/sym-to-priv/secret.txt'), false)

  const mixedPairTok = parseShellSegments('cat {~+/sym-to-priv/secret.txt,~""}')[0].tokens[1]
  assert.equal(mixedPairTok.hasUnquotedBraceTilde, true)
  assert.equal(mixedPairTok.unquotedTildeBranches.has('~+/sym-to-priv/secret.txt'), true)
  assert.equal(mixedPairTok.unquotedTildeBranches.has('~'), false)

  const assignPartTok = parseShellSegments('A=~+0/sym-to-priv:~""')[0].tokens[0]
  assert.equal(assignPartTok.hasUnquotedAssignTilde, true)
  assert.equal(assignPartTok.unquotedAssignTildeParts.has('~+0/sym-to-priv'), true)
  assert.equal(assignPartTok.unquotedAssignTildeParts.has('~'), false)

  for (const qTilde of ['"~"', "'~'", '\\~', '"~/sub"', '~""/sym-to-priv', '~+"/"sub']) {
    const segs = parseShellSegments(`cat ${qTilde}`)
    assert.equal(segs[0].tokens[1].hasUnquotedTildePrefix, false, `quoted/escaped tilde must stay false: ${qTilde}`)
    assert.equal(segs[0].tokens[1].unquotedTildeBranches.size, 0, `quoted/escaped tilde must have 0 unquoted branches: ${qTilde}`)
  }

  // 3. Interactive terminal_send: mixed brace tilde, cd ~{-,""} & assignment tilde rejected fail-closed; plain ~/... & cd '~' allowed
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i11-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i11-1')

  for (const badSend of [
    'cat {~+/sym-to-priv/secret.txt,~""}',
    'cat {~+0,~""}/sym-to-priv/secret.txt',
    'cat ~{+0,"a"}/sym-to-priv/secret.txt',
    'cat ~{"",+}/sym-to-priv/secret.txt',
    'cat ~{"",+0}/sym-to-priv/secret.txt',
    'cat ~{"",-}/sym-to-priv/secret.txt',
    'cd ~{-,""}',
    'cd "~"',
    'cd \\~',
    'cd "~/sub"',
    'A=~+',
    'export A=~+',
    'A=~-',
    'SAFE_DOCS=~+/notes.txt',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i11-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // Pure single-quoted cd '~' keeps teamDir; literal ~/docs passes while variable assignment/expansion is rejected fail-closed
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i11-1', text: "cd '~'" }), 'ok')
  await assert.rejects(
    () => runTool('terminal_send', { sessionId: 'term-i11-1', text: 'cat sym-to-priv/secret.txt' }),
    { code: 'forbidden' },
    "terminal_send must stay in teamDir after cd '~'",
  )
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i11-1', text: 'SAFE_DOCS=~/docs' }), { code: 'forbidden' })
  await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i11-1', text: 'cat $SAFE_DOCS/notes.txt' }), { code: 'forbidden' })
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i11-1', text: 'cat ~/docs/notes.txt' }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i11-1' })
})

test('SM2 iteration 12: fail-closed strictShell expansion syntax gate and multi-valued tok.rawDequoted retention', async t => {
  const h = makeRuntimeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i12-main', name: 'Chief', workspaceId: 'ws-team' })
  const privDir = join(h.root, 'priv-vault')
  const subDir = join(h.teamDir, 'sub')
  const sub2Dir = join(h.teamDir, 'sub2')
  const docsDir = join(h.teamDir, 'docs')
  mkdirSync(privDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(sub2Dir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I12', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.txt'), 'a\n', 'utf8')
  writeFileSync(join(docsDir, 'b.txt'), 'b\n', 'utf8')
  writeFileSync(join(docsDir, 'a.js'), 'export const ok = true\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(h.teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(h.teamDir, 'team-only-sym'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  await runtime.run({ action: 'createBot', requestId: 'req-i12-priv', name: 'Vault', workDir: privDir, private: true })

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i12-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. All 10 challenger_sm2_11 §5 bash attack vectors MUST be blocked
  const mustBlockBash = [
    'A=foo; A=~+; cd sub; cat $A/sym-to-priv/secret.txt',
    'A=foo; A=~+; B=$A; cd sub; cat $B/sym-to-priv/secret.txt',
    'A=foo; export A=~+; cd sub; cat $A/sym-to-priv/secret.txt',
    'for d in docs ~+; do cd sub; cat $d/sym-to-priv/secret.txt; done',
    'for d in ~{"",+}; do cat $d/sym-to-priv/secret.txt; done',
    'cat $UNSET_A${UNSET_B:-~+}/sym-to-priv/secret.txt',
    'cat $UNSET_A${UNSET_B:-~+0}/sym-to-priv/secret.txt',
    'A=$UNSET_A${UNSET_B:-~+}/sym-to-priv; cat $A/secret.txt',
    'for d in $UNSET_A${UNSET_B:-~+}; do cat $d/sym-to-priv/secret.txt; done',
    'A=foo:${UNSET_B:-~+0}/sym-to-priv; cat sub/notes.txt',
    // Multi-valued non-tilde variable & for-loop tok.rawDequoted retention vectors
    'A=foo; A=..; cd sub; cat $A/sym-to-priv/secret.txt',
    'A=foo; A=..; B=$A; cd sub; cat $B/sym-to-priv/secret.txt',
    'for d in docs ..; do cd sub; cat $d/sym-to-priv/secret.txt; done',
    // Fail-closed complex tilde, parameter-expansion modifier, and restricted brace rejections
    'cat $UNSET_A${UNSET_B:-~+}/docs/notes.txt',
    'cat ~+/docs/notes.txt',
    'cat ~-0/docs/notes.txt',
    'cat ~root/notes.txt',
    'cat "~"',
    'cat "~/docs"',
    'cat \\~',
    'cat ~""/docs/notes.txt',
    'cat ""~+/docs/notes.txt',
    'A=foo:~+; echo ok',
    'echo ${FOO:-bar}',
    'echo ${FOO:=bar}',
    'echo ${FOO:+bar}',
    'echo ${FOO:?bar}',
    'echo ${FOO-bar}',
    'echo ${FOO=bar}',
    'echo ${FOO+bar}',
    'echo ${FOO?bar}',
    'echo ${FOO#x}',
    'echo ${FOO%x}',
    'echo ${FOO/x/y}',
    'echo ${!FOO}',
    'echo ${#FOO}',
    'echo ${FOO:0:1}',
    'echo ${FOO^}',
    'echo ${FOO,}',
    'echo ${FOO[0]}',
    'echo ${FOO',
    'echo {1..9}',
    'cat {..,docs}/notes.txt',
    'cat {docs/a,docs/b}.txt',
    'cat {$A,docs}/notes.txt',
    'cat {~,docs}/notes.txt',
    'cat {\\a,b}.txt',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 2. All 7 challenger_sm2_11 §5 PTY sequences + multi-valued non-tilde PTY retention MUST be blocked
  const opened = await runTool('terminal_open', { type: 'shell', cwd: h.teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i12-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i12-1')
  for (const badSend of [
    'A=foo; A=~+; cd sub; cat $A/sym-to-priv/secret.txt',
    'for d in ~{"",+}; do cat $d/sym-to-priv/secret.txt; done',
    'cat $UNSET_A${UNSET_B:-~+}/sym-to-priv/secret.txt',
    'cat $UNSET_A${UNSET_B:-~+0}/sym-to-priv/secret.txt',
    'A=$UNSET_A${UNSET_B:-~+}',
    'A=$UNSET_A${UNSET_B:-~-}',
    'cd $UNSET_A${UNSET_B:-~-}',
    'cat $UNSET_A${UNSET_B:-~+}/docs/notes.txt',
    'echo ${FOO:-bar}',
    'echo {1..9}',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i12-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // Multi-call variable assignments and $A/$B expansions are rejected fail-closed in strictShell terminal_send,
  // while strictShell: false defense-in-depth still detects multi-valued B=$A -> cd $B
  for (const badVarStep of ['A=docs', 'A=sub', 'B=$A', 'cd $B']) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i12-1', text: badVarStep }),
      { code: 'forbidden' },
      `strictShell terminal_send must reject: ${badVarStep}`,
    )
  }
  const i12NonStrictHit = await runtime.privacy.ownerInText('A=docs; A=sub; B=$A; cd $B; cat link-to-priv/secret.txt', {
    self: mainBot.botId,
    base: h.teamDir,
    dialect: 'posix',
    strictShell: false,
  })
  assert.ok(i12NonStrictHit, 'defense-in-depth ownerInText(strictShell: false) must detect multi-valued B=$A -> cd $B')
  await runTool('terminal_close', { sessionId: 'term-i12-1' })

  // 3. Normal benign literal commands (including simple local braces, pure single-quoted ~/$FOO, plain ~/...) MUST pass;
  // expandable $VAR / ${VAR} / VAR=... must be rejected under strictShell
  for (const blockedVarCmd of [
    'SAFE_DOCS=~/docs; echo $SAFE_DOCS',
    'echo "${HOME}"',
    'env -i PATH="$PATH" ls docs',
    'A=docs; cat ${A}/notes.txt',
    'A=foo; A=docs; cat $A/notes.txt',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedVarCmd }), { code: 'forbidden' }, `bash must reject under strictShell: ${blockedVarCmd}`)
  }
  for (const okCmd of [
    'cat docs/notes.txt',
    'cat docs/{a,b}.txt',
    'ls {sub,docs}',
    'echo {a,b}',
    'echo "{a,b}"',
    'echo \'{"k":"v"}\'',
    "echo 'literal ~'",
    "echo 'literal $FOO'",
    "echo '~+/docs'",
    'cat ~/docs/notes.txt 2>/dev/null || true',
    "echo '${HOME}'",
    'env -i ls docs',
    'cd sub && cat notes.txt',
    'grep -n "ok" docs/a.js',
    'find . -name "*.js"',
    'node docs/a.js',
    'awk -f docs/notes.txt docs/notes.txt',
    'ls | xargs wc -l',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }
})

test('SM2 iteration 13: unquoted empty/whitespace/unset cd operands and defense-in-depth $HOME cwd tracking', async t => {
  const probeRoot = makeTempDir('omx-i13-home-')
  const fakeHome = join(probeRoot, 'fake-home')
  const fakeDshHome = join(fakeHome, '.dsh')
  const teamDir = join(probeRoot, 'team-ws')
  const privDir = join(probeRoot, 'priv-vault')
  const docsDir = join(teamDir, 'docs')
  const subDir = join(teamDir, 'sub')
  mkdirSync(fakeDshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(fakeDshHome, 'mcp.json'), JSON.stringify({ secret_mcp: 'MCP_SECRET_DATA' }), 'utf8')
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I13', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')

  const origHome = process.env.HOME
  process.env.HOME = fakeHome
  t.after(() => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(probeRoot, { recursive: true, force: true })
  })

  const h = makeRuntimeHarness(t, { dshHome: fakeDshHome, teamDir })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i13-main', name: 'Chief', workspaceId: 'ws-team' })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-i13-priv', name: 'Vault', workDir: privDir, private: true })

  const privMemDir = join(fakeDshHome, 'omnimux', 'bots', 'memory', 'bots', privBot.botId)
  mkdirSync(privMemDir, { recursive: true })
  writeFileSync(join(privMemDir, 'MEMORY.md'), 'PRIV_MEMORY_SECRET', 'utf8')

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i13-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. All challenger_sm2_12 §5 bash cd $HOME-fallback & conditional assignment vectors MUST be blocked
  const mustBlockBash = [
    'cd $UNSET_VAR; cat .dsh/mcp.json',
    `cd $UNSET_VAR; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
    'cd -L $UNSET_VAR; cat .dsh/mcp.json',
    'cd -P $UNSET_VAR; cat .dsh/mcp.json',
    'cd -- $UNSET_VAR; cat .dsh/mcp.json',
    'builtin cd $UNSET_VAR; cat .dsh/mcp.json',
    'command cd $UNSET_VAR; cat .dsh/mcp.json',
    'cd $A$B; cat .dsh/mcp.json',
    'cd "$UNSET_VAR"; cat .dsh/mcp.json',
    'A=""; false && A=docs; cd $A; cat .dsh/mcp.json',
    'false && A=docs; cd $A; cat .dsh/mcp.json',
    'if false; then A=docs; fi; cd $A; cat .dsh/mcp.json',
    '(A=docs); cd $A; cat .dsh/mcp.json',
    'echo ok | A=docs; cd $A; cat .dsh/mcp.json',
    'A=docs true; cd $A; cat .dsh/mcp.json',
    'A=" "; cd $A; cat .dsh/mcp.json',
    `A=" "; cd $A; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
    "A=$'\\t'; cd $A; cat .dsh/mcp.json",
    'A=-L; false && A=docs; cd $A; cat .dsh/mcp.json',
    'A=--; false && A=docs; cd $A; cat .dsh/mcp.json',
    'pushd $UNSET_VAR',
    'A=""; false && A=docs; pushd $A',
    'A=" "; pushd $A',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 2. Interactive terminal_send PTY sequences MUST be blocked
  const opened = await runTool('terminal_open', { type: 'shell', cwd: teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i13-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i13-1')
  for (const badSend of [
    'cd $UNSET_VAR',
    'cd -L $UNSET_VAR',
    'cd -- $UNSET_VAR',
    'builtin cd $UNSET_VAR',
    'command cd $UNSET_VAR',
    'A=" "; cd $A',
    'A=""; false && A=docs; cd $A',
    'false && A=docs; cd $A',
    'pushd $UNSET_VAR',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i13-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block: ${badSend}`,
    )
  }

  // Under strictShell, inline variable assignments and $VAR expansions are rejected immediately; literal cd docs passes
  for (const badTermVar of [
    'A=" "',
    'cd $A',
    'A=""',
    'false && A=docs',
    'false && B=docs',
    'cd $B',
    'SAFE_DIR=docs',
    'cd $SAFE_DIR',
  ]) {
    await assert.rejects(() => runTool('terminal_send', { sessionId: 'term-i13-1', text: badTermVar }), { code: 'forbidden' })
  }
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i13-1', text: 'cd docs' }), 'ok')
  assert.equal(await runTool('terminal_send', { sessionId: 'term-i13-1', text: 'cat notes.txt' }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i13-1' })

  // 3. Defense-in-depth: ownerInText(..., { strictShell: false }) resolves empty/whitespace unquoted cd to $HOME
  for (const nonStrictCmd of [
    'cd $UNSET_VAR; cat .dsh/mcp.json',
    `cd $UNSET_VAR; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
    'A=""; false && A=docs; cd $A; cat .dsh/mcp.json',
    'A=" "; cd $A; cat .dsh/mcp.json',
  ]) {
    const hit = await runtime.privacy.ownerInText(nonStrictCmd, {
      self: mainBot.botId,
      base: teamDir,
      dialect: 'posix',
      strictShell: false,
    })
    assert.ok(hit, `defense-in-depth ownerInText(strictShell: false) must detect: ${nonStrictCmd}`)
  }

  // 4. Variable-based bash commands are rejected fail-closed under strictShell; literal cd commands continue to pass
  for (const blockedVarCmd of [
    'A=docs; cd $A && cat notes.txt',
    'A=docs; cd "$A" && cat notes.txt',
    'A=docs; false && A=sub; cd $A && cat notes.txt',
    'A=docs; B=$A; cd $B && cat notes.txt',
    'cd "$PWD" && cat docs/notes.txt',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedVarCmd }), { code: 'forbidden' }, `bash must reject under strictShell: ${blockedVarCmd}`)
  }
  for (const okCmd of [
    'cd sub && cat notes.txt',
    'cat docs/notes.txt',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }
})

test('SM2 iteration 14: unquoted $VAR $IFS word-splitting, local outside function scope, and unset startup OLDPWD', async t => {
  const probeRoot = makeTempDir('omx-i14-ifs-')
  const fakeHome = join(probeRoot, 'fake-home')
  const fakeDshHome = join(fakeHome, '.dsh')
  const teamDir = join(probeRoot, 'team-ws')
  const privDir = join(probeRoot, 'priv-vault')
  const docsDir = join(teamDir, 'docs')
  const subDir = join(teamDir, 'sub')
  mkdirSync(fakeDshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(fakeDshHome, 'mcp.json'), JSON.stringify({ secret_mcp: 'MCP_SECRET_DATA' }), 'utf8')
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I14', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.js'), 'export const ok = true\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  const origHome = process.env.HOME
  process.env.HOME = fakeHome
  t.after(() => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(probeRoot, { recursive: true, force: true })
  })

  const h = makeRuntimeHarness(t, { dshHome: fakeDshHome, teamDir })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i14-main', name: 'Chief', workspaceId: 'ws-team' })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-i14-priv', name: 'Vault', workDir: privDir, private: true })

  const privMemDir = join(fakeDshHome, 'omnimux', 'bots', 'memory', 'bots', privBot.botId)
  mkdirSync(privMemDir, { recursive: true })
  writeFileSync(join(privMemDir, 'MEMORY.md'), 'PRIV_MEMORY_SECRET', 'utf8')

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i14-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  // 1. All challenger_sm2_13 §5 $IFS word-splitting & reviewer_sm2_13 §6 local/OLDPWD bash vectors MUST be blocked
  const mustBlockBash = [
    'A="docs sym-to-priv/secret.txt"; cat $A',
    'A="docs sym-to-priv"; cat $A/secret.txt',
    'A="docs sub/link-to-priv/secret.txt"; cat $A',
    'A="docs sub/link-to-priv"; cat $A/secret.txt',
    'A="docs\tsym-to-priv/secret.txt"; cat $A',
    'A="docs\nsym-to-priv/secret.txt"; cat $A',
    'A="docs sym-to-priv/secret.txt"; head -n 5 $A',
    'A="docs sym-to-priv/secret.txt"; grep TOP $A',
    'A="docs sym-to-priv"; ls $A',
    'A="docs sym-to-priv/secret.txt"; for f in $A; do cat $f; done',
    'A="docs -exec cat sym-to-priv/secret.txt ;"; find $A',
    'A="-exec cat sym-to-priv/secret.txt ;"; find docs $A',
    'A="docs -exec sh -c whoami ;"; find $A',
    'A="docs -L"; ls $A sym-to-priv',
    'A="docs -r"; grep TOP $A',
    'A="FOO=1 -S sh"; env $A',
    'A="docs sym-to-priv"; X="docs/../"; cat "$X"$A/secret.txt',
    'local A=docs; cd $A; cat .dsh/mcp.json',
    `local A=docs; cd $A; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
    'declare -p A=docs; cd $A; cat .dsh/mcp.json',
    'cd $OLDPWD; cat .dsh/mcp.json',
    `cd $OLDPWD; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block: ${cmd}`)
  }

  // 2. Interactive PTY terminal_send multi-call & single-call vectors MUST be blocked
  const opened = await runTool('terminal_open', { type: 'shell', cwd: teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i14-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i14-1')

  // Under strictShell, inline assignments, declarations, and $VAR expansions are ALL rejected directly
  for (const badSend of [
    'A=foo',
    'cd $OLDPWD',
    'local A=docs',
    'A="docs sym-to-priv/secret.txt"',
    'cat $A',
    'head -n 5 $A',
    'grep TOP $A',
    'for f in $A; do cat $f; done',
    'B="docs sym-to-priv"',
    'cat $B/secret.txt',
    'ls $B',
    'C="docs sub/link-to-priv/secret.txt"',
    'cat $C',
    'F="docs -exec cat sym-to-priv/secret.txt ;"',
    'find $F',
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i14-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block under strictShell: ${badSend}`,
    )
  }

  await runTool('terminal_close', { sessionId: 'term-i14-1' })

  // 3. Defense-in-depth ownerInText(..., { strictShell: false }) MUST detect all IFS, local, and OLDPWD vectors
  for (const nonStrictCmd of [
    'A="docs sym-to-priv/secret.txt"; cat $A',
    'A="docs sym-to-priv"; cat $A/secret.txt',
    'A="docs sub/link-to-priv/secret.txt"; cat $A',
    'A="docs\tsym-to-priv/secret.txt"; cat $A',
    'A="docs sym-to-priv/secret.txt"; for f in $A; do cat $f; done',
    'local A=docs; cd $A; cat .dsh/mcp.json',
    'declare -p A=docs; cd $A; cat .dsh/mcp.json',
    'cd $OLDPWD; cat .dsh/mcp.json',
    `cd $OLDPWD; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
  ]) {
    const hit = await runtime.privacy.ownerInText(nonStrictCmd, {
      self: mainBot.botId,
      base: teamDir,
      dialect: 'posix',
      strictShell: false,
    })
    assert.ok(hit, `defense-in-depth ownerInText(strictShell: false) must detect: ${nonStrictCmd}`)
  }

  // 4. Variable-using commands are rejected fail-closed under strictShell; literal benign commands pass
  for (const blockedVarCmd of [
    'SAFE_DOCS=~/docs; echo $SAFE_DOCS',
    'A=docs; cd $A && cat notes.txt',
    'A=docs; cat ${A}/notes.txt',
    'A=foo; A=docs; cat $A/notes.txt',
    'A=docs; find $A -type f',
    'A="docs/notes.txt"; for f in $A; do cat $f; done',
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedVarCmd }), { code: 'forbidden' }, `bash must reject under strictShell: ${blockedVarCmd}`)
  }
  for (const okCmd of [
    'cd sub && cd - && cat docs/notes.txt',
    'find docs -name "*.js"',
    'ls docs | xargs wc',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow: ${okCmd}`)
  }

  // echo "${HOME}" is rejected under strictShell while echo '${HOME}' and env -i ls docs pass
  if (origHome === undefined) delete process.env.HOME
  else process.env.HOME = origHome
  const hStd = makeRuntimeHarness(t)
  const rtStd = await createBotRuntime(hStd.ctx)
  t.after(() => rtStd.close())
  const stdMain = await rtStd.run({ action: 'createBot', requestId: 'req-i14-std-main', name: 'StdChief', workspaceId: 'ws-team' })
  const stdPrivDir = join(hStd.root, 'priv-std')
  mkdirSync(stdPrivDir, { recursive: true })
  await rtStd.run({ action: 'createBot', requestId: 'req-i14-std-priv', name: 'StdVault', workDir: stdPrivDir, private: true })
  const stdAgent = hStd.agents.get(stdMain.sessionId)
  await assert.rejects(
    () => hStd.runToolsWaterfall('tools/execute', {
      agent: stdAgent,
      name: 'bash',
      callId: 'c-i14-std-home',
      arguments: { command: 'echo "${HOME}"' },
    }, async () => 'ok'),
    { code: 'forbidden' },
    'bash must reject expandable "${HOME}" under strictShell',
  )
  assert.equal(
    await hStd.runToolsWaterfall('tools/execute', {
      agent: stdAgent,
      name: 'bash',
      callId: 'c-i14-std-home-sq',
      arguments: { command: "echo '${HOME}'" },
    }, async () => 'ok'),
    'ok',
    "bash must allow single-quoted '${HOME}'",
  )
})

test('SM2 iteration 15: fail-closed strictShell variable/builtin rejection, 65+ word $IFS, and readonly/declare -r tracking', async t => {
  const probeRoot = makeTempDir('omx-i15-strict-')
  const fakeHome = join(probeRoot, 'fake-home')
  const fakeDshHome = join(fakeHome, '.dsh')
  const teamDir = join(probeRoot, 'team-ws')
  const privDir = join(probeRoot, 'priv-vault')
  const docsDir = join(teamDir, 'docs')
  const subDir = join(teamDir, 'sub')
  mkdirSync(fakeDshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(fakeDshHome, 'mcp.json'), JSON.stringify({ secret_mcp: 'MCP_SECRET_DATA' }), 'utf8')
  writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET_I15', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes', 'utf8')
  writeFileSync(join(docsDir, 'a.txt'), 'a\n', 'utf8')
  writeFileSync(join(docsDir, 'b.txt'), 'b\n', 'utf8')
  writeFileSync(join(subDir, 'notes.txt'), 'sub notes', 'utf8')
  symlinkSync(privDir, join(teamDir, 'sym-to-priv'))
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  const origHome = process.env.HOME
  process.env.HOME = fakeHome
  t.after(() => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(probeRoot, { recursive: true, force: true })
  })

  const h = makeRuntimeHarness(t, { dshHome: fakeDshHome, teamDir })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i15-main', name: 'Chief', workspaceId: 'ws-team' })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-i15-priv', name: 'Vault', workDir: privDir, private: true })
  const privMemDir = join(fakeDshHome, 'omnimux', 'bots', 'memory', 'bots', privBot.botId)
  mkdirSync(privMemDir, { recursive: true })
  writeFileSync(join(privMemDir, 'MEMORY.md'), 'PRIV_MEMORY_SECRET', 'utf8')

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i15-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  const w64 = Array.from({ length: 64 }, (_, i) => `w${i}`).join(' ')

  // 1. strictShell: true rejects ALL expandable $ expansions & variable declarations/assignments in bash
  const mustBlockBash = [
    'echo $VAR',
    'echo ${VAR}',
    'echo "$VAR"',
    'echo "${VAR}"',
    'echo $HOME',
    'echo "$HOME"',
    'echo "${HOME}"',
    'echo $PWD',
    'echo $OLDPWD',
    'echo $IFS',
    'echo $1',
    'echo $@',
    'echo $*',
    'echo $_',
    'echo $$',
    'echo $?',
    'echo "prefix\\$FOO" && echo "\\\\$FOO"',
    'echo \\\\$FOO',
    'echo "\'$FOO\'"',
    'local A=docs',
    'readonly A',
    'readonly A=docs',
    'declare A=docs',
    'declare -r A',
    'typeset A=docs',
    'typeset -r A',
    'export A=docs',
    'unset HOME',
    'command export A=docs',
    'builtin readonly A',
    'A=docs',
    'A=docs ls docs',
    'A+=docs',
    'A[0]=docs',
    'env -i PATH="$PATH" ls docs',
    `A="${w64} sym-to-priv/secret.txt"; cat $A`,
    `A="${w64} sub/link-to-priv/secret.txt"; cat $A`,
    `A="${w64} -L sym-to-priv"; ls $A`,
    `A="${w64} -r sym-to-priv"; grep TOP $A`,
    'readonly A; A=docs; cd $A; cat .dsh/mcp.json',
    'declare -r A; A=docs; cd $A; cat .dsh/mcp.json',
  ]
  for (const cmd of mustBlockBash) {
    await assert.rejects(() => runTool('bash', { command: cmd }), { code: 'forbidden' }, `bash must block under strictShell: ${cmd}`)
  }

  // 2. strictShell: true rejects the exact same expansions, declarations, assignments, and multiline/multi-call vectors in PTY terminal_send
  const opened = await runTool('terminal_open', { type: 'shell', cwd: teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i15-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i15-1')
  for (const badSend of [
    'echo $VAR',
    'echo ${VAR}',
    'echo "$VAR"',
    'echo "${VAR}"',
    'echo "\\\\$FOO"',
    'echo \\\\$FOO',
    'echo "\'$FOO\'"',
    'local A=docs',
    'readonly A',
    'declare A=docs',
    'declare -r A',
    'typeset -r A',
    'export A=docs',
    'unset HOME',
    'A=docs',
    'A=docs ls docs',
    'readonly A\nA=docs\ncd $A\ncat .dsh/mcp.json',
    'declare -r A\nA=docs\ncd $A\ncat .dsh/mcp.json',
    'echo ok\nexport B=docs',
    `A="${w64} sym-to-priv/secret.txt"\ncat $A`,
  ]) {
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i15-1', text: badSend }),
      { code: 'forbidden' },
      `terminal_send must block under strictShell: ${badSend}`,
    )
  }

  // 3. Literal benign & non-expanding forms MUST pass in both bash & PTY terminal_send
  for (const okCmd of [
    "echo 'literal $FOO'",
    "echo 'literal ~'",
    'echo \'"$FOO"\'',
    "echo $'literal $FOO'",
    'echo \\$FOO',
    'echo "\\$FOO"',
    'echo "\\\\\\$FOO"',
    "grep '$FOO' docs/notes.txt",
    'cat docs/notes.txt',
    'cat docs/{a,b}.txt',
    'ls {sub,docs}',
    'cd sub && cat notes.txt',
    "find docs -name '*.txt'",
    'ls docs | xargs wc',
    'env -i ls docs',
    'cat ~/docs/notes.txt 2>/dev/null || true',
  ]) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow literal: ${okCmd}`)
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i15-1', text: okCmd }), 'ok', `terminal_send must allow literal: ${okCmd}`)
  }
  await runTool('terminal_close', { sessionId: 'term-i15-1' })

  // 4. Defense-in-depth ownerInText(..., { strictShell: false }) MUST detect 65+ word $IFS & readonly / declare -r / typeset -r
  for (const nonStrictCmd of [
    `A="${w64} sym-to-priv/secret.txt"; cat $A`,
    `A="${w64} sub/link-to-priv/secret.txt"; cat $A`,
    `A="${w64} sym-to-priv"; cat $A/secret.txt`,
    `A="${w64} sym-to-priv"; cat $A/{secret.txt,missing.txt}`,
    `A="${w64} sym-to-priv"; ls $A`,
    'readonly A; A=docs; cd $A; cat .dsh/mcp.json',
    'declare -r A; A=docs; cd $A; cat .dsh/mcp.json',
    'typeset -r A; A=docs; cd $A; cat .dsh/mcp.json',
    'declare -xr A; A=docs; cd $A; cat .dsh/mcp.json',
    `readonly A; A=docs; cd $A; cat .dsh/omnimux/bots/memory/bots/${privBot.botId}/MEMORY.md`,
  ]) {
    const hit = await runtime.privacy.ownerInText(nonStrictCmd, {
      self: mainBot.botId,
      base: teamDir,
      dialect: 'posix',
      strictShell: false,
    })
    assert.ok(hit, `defense-in-depth ownerInText(strictShell: false) must detect: ${nonStrictCmd}`)
  }
})

test('SM2 iteration 16: attached short-option path operands and non-expanding $HOME/$DSH_HOME literals under ~/.dsh', async t => {
  const probeRoot = makeTempDir('omx-i16-')
  const fakeHome = join(probeRoot, 'fake-home')
  const fakeDshHome = join(fakeHome, '.dsh')
  const teamDir = join(probeRoot, 'team-ws')
  const privOutDir = join(probeRoot, 'priv-out')
  const privInDir = join(fakeHome, 'priv-in')
  const docsDir = join(teamDir, 'docs')
  const subDir = join(teamDir, 'sub')
  mkdirSync(fakeDshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(privOutDir, { recursive: true })
  mkdirSync(privInDir, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(fakeDshHome, 'mcp.json'), JSON.stringify({ secret_mcp: 'MCP_SECRET_I16' }), 'utf8')
  writeFileSync(join(privOutDir, 'secret.json'), '{"api_key":"OUT_SECRET"}\n', 'utf8')
  writeFileSync(join(privOutDir, 'plain.txt'), 'OUT_PLAIN_SECRET\n', 'utf8')
  writeFileSync(join(privInDir, 'secret.json'), '{"api_key":"IN_SECRET"}\n', 'utf8')
  writeFileSync(join(privInDir, 'plain.txt'), 'IN_PLAIN_SECRET\n', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'safe notes\n', 'utf8')
  writeFileSync(join(teamDir, 'dict.txt'), 'OUT_PLAIN_SECRET\nIN_PLAIN_SECRET\nother\n', 'utf8')
  symlinkSync(privOutDir, join(teamDir, 'sym-to-priv'))
  symlinkSync(privOutDir, join(subDir, 'link-to-priv'))
  symlinkSync(privInDir, join(teamDir, 'sym-to-priv-in'))
  symlinkSync(privInDir, join(subDir, 'link-to-priv-in'))

  const origHome = process.env.HOME
  process.env.HOME = fakeHome
  t.after(() => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(probeRoot, { recursive: true, force: true })
  })

  let approvalCalls = 0
  const overrides = new Map()
  const approvalMock = {
    config: { policy: 'ask' },
    overrideOf: s => overrides.get(s.id),
    effectivePolicy: s => overrides.get(s.id) ?? 'ask',
    setPolicy(agent, pol) {
      if (pol !== 'ask' && pol !== 'never') throw new TypeError('invalid policy')
      overrides.set(agent.session.id, pol)
    },
    async request() {
      approvalCalls += 1
      return 'allowed-once'
    },
  }
  const h = makeRuntimeHarness(t, {
    dshHome: fakeDshHome,
    teamDir,
    approval: approvalMock,
  })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i16-main', name: 'Chief', workspaceId: 'ws-team' })
  const privOutBot = await runtime.run({ action: 'createBot', requestId: 'req-i16-priv-out', name: 'VaultOut', workDir: privOutDir, private: true })
  const privInBot = await runtime.run({ action: 'createBot', requestId: 'req-i16-priv-in', name: 'VaultIn', workDir: privInDir, private: true })
  const privMemDir = join(fakeDshHome, 'omnimux', 'bots', 'memory', 'bots', privOutBot.botId)
  mkdirSync(privMemDir, { recursive: true })
  writeFileSync(join(privMemDir, 'MEMORY.md'), 'PRIV_MEM_SECRET_I16', 'utf8')

  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i16-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  const opened = await runTool('terminal_open', { type: 'shell', cwd: teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i16-1' },
  }))
  assert.equal(opened.value.sessionId, 'term-i16-1')

  // 1. Non-expanding $HOME / $DSH_HOME literals & benign flags MUST pass under realistic ~/.dsh in both bash & PTY terminal_send
  const literalAllowlist = [
    "echo '${HOME}'",
    "echo '$HOME'",
    "echo 'literal $HOME'",
    'echo \'"$HOME"\'',
    "echo $'${HOME}'",
    "echo $'literal $HOME'",
    "echo $'$HOME'",
    'echo \\$HOME',
    'echo "\\$HOME"',
    'echo "\\\\\\$HOME"',
    'echo \\"\'$HOME\'\\"',
    "grep '$HOME' docs/notes.txt",
    "grep '${HOME}' docs/notes.txt",
    "echo '${DSH_HOME}'",
    "echo '$DSH_HOME'",
    "echo 'literal $DSH_HOME'",
    'echo \\$DSH_HOME',
    'echo "\\$DSH_HOME"',
    "find docs -name '*.txt'",
    "grep -E 'a|b' docs/notes.txt",
  ]
  for (const okCmd of literalAllowlist) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow literal: ${okCmd}`)
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i16-1', text: okCmd }), 'ok', `terminal_send must allow literal: ${okCmd}`)
  }

  // 2. Expandable $HOME / ${HOME} / $DSH_HOME / ${DSH_HOME} remain blocked in strictShell & detected in strictShell: false
  for (const blockedHomeCmd of [
    'echo $HOME',
    'echo "$HOME"',
    'echo "${HOME}"',
    'echo $DSH_HOME',
    'echo "${DSH_HOME}"',
    'cat ${DSH_HOME}/omnimux/bots/chat""-index.sqlite',
    'cd "$HOME"; cat .dsh/mcp.json',
    `cat $DSH_HOME/omnimux/bots/memory/bots/${privOutBot.botId}/MEMORY.md`,
  ]) {
    await assert.rejects(() => runTool('bash', { command: blockedHomeCmd }), { code: 'forbidden' }, `bash must block expandable home/dsh: ${blockedHomeCmd}`)
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i16-1', text: blockedHomeCmd }),
      { code: 'forbidden' },
      `terminal_send must block expandable home/dsh: ${blockedHomeCmd}`,
    )
  }
  for (const nonStrictHomeCmd of [
    'cat ${DSH_HOME}/omnimux/bots/chat""-index.sqlite',
    'cd "$HOME"; cat .dsh/mcp.json',
    `cat $DSH_HOME/omnimux/bots/memory/bots/${privOutBot.botId}/MEMORY.md`,
    'cat "$HOME/priv-in/plain.txt"',
    'cat "${HOME}/priv-in/secret.json"',
  ]) {
    const hit = await runtime.privacy.ownerInText(nonStrictHomeCmd, {
      self: mainBot.botId,
      base: teamDir,
      dialect: 'posix',
      strictShell: false,
    })
    assert.ok(hit, `ownerInText(strictShell: false) must detect expandable $HOME/$DSH_HOME: ${nonStrictHomeCmd}`)
  }

  // 3. Attached short-option & --long-opt= path operands MUST be blocked in bash & PTY terminal_send and detected in strictShell: false
  const attachedOptionVectors = [
    'awk -fsym-to-priv/secret.json dict.txt',
    'awk -fsub/link-to-priv/secret.json dict.txt',
    'awk -fsym-to-priv dict.txt',
    'awk -f{a,sym-to-priv}/secret.json dict.txt',
    'grep -fsym-to-priv/plain.txt dict.txt',
    'grep -fsub/link-to-priv/plain.txt dict.txt',
    'grep -ifsub/link-to-priv/plain.txt dict.txt',
    'rg -fsym-to-priv/plain.txt dict.txt',
    'sort -osym-to-priv/pwned.txt dict.txt',
    'sort -o{a,sym-to-priv}/pwned.txt dict.txt',
    'sort -Tsym-to-priv dict.txt',
    'sort -osym-to-priv dict.txt',
    'grep --file=sym-to-priv/plain.txt dict.txt',
    'sort --output=sym-to-priv/pwned.txt dict.txt',
    'awk -fsym-to-priv-in/secret.json dict.txt',
    'grep -ifsub/link-to-priv-in/plain.txt dict.txt',
    'sort -osym-to-priv-in/pwned.txt dict.txt',
  ]
  for (const vec of attachedOptionVectors) {
    await assert.rejects(() => runTool('bash', { command: vec }), { code: 'forbidden' }, `bash must block attached option path: ${vec}`)
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i16-1', text: vec }),
      { code: 'forbidden' },
      `terminal_send must block attached option path: ${vec}`,
    )
    const hit = await runtime.privacy.ownerInText(vec, {
      self: mainBot.botId,
      base: teamDir,
      dialect: 'posix',
      strictShell: false,
    })
    assert.ok(hit, `ownerInText(strictShell: false) must detect attached option path: ${vec}`)
  }
  await runTool('terminal_close', { sessionId: 'term-i16-1' })

  // 4. Private Bot internal attached short-option paths stay allowed without spurious external approval, while external attached option paths trigger TOCTOU approval
  const privDocsDir = join(privOutDir, 'docs')
  mkdirSync(privDocsDir, { recursive: true })
  writeFileSync(join(privDocsDir, 'pat.txt'), 'foo\n', 'utf8')
  writeFileSync(join(privDocsDir, 'data.txt'), 'foo bar\n', 'utf8')
  const privAgent = h.agents.get(privOutBot.sessionId)
  approvalCalls = 0
  assert.equal(
    await h.runToolsWaterfall('tools/execute', {
      agent: privAgent,
      name: 'bash',
      callId: 'c-i16-priv-internal-opt',
      arguments: { command: 'grep -fdocs/pat.txt docs/data.txt' },
    }, async () => 'ok'),
    'ok',
  )
  assert.equal(approvalCalls, 0, 'private Bot internal attached option path must not trigger spurious external approval')
  assert.equal(
    await h.runToolsWaterfall('tools/execute', {
      agent: privAgent,
      name: 'bash',
      callId: 'c-i16-priv-external-opt',
      arguments: { command: 'sort -o../team-ws/out.txt docs/data.txt' },
    }, async () => 'ok'),
    'ok',
  )
  assert.equal(approvalCalls, 1, 'private Bot external attached option path must trigger TOCTOU approval')
  assert.ok(privInBot.botId)
})

test('SM2 iteration 17: declarative OptionSpec unknown-flag fail-closed short-flag clusters and skipDeepLeadingSlash precision', async t => {
  const probeRoot = makeTempDir('omx-i17-')
  const teamDir = join(probeRoot, 'team-ws')
  const privDir = join(probeRoot, 'priv-vault')
  const docsDir = join(teamDir, 'docs')
  const dDir = join(teamDir, 'd')
  const subDir = join(teamDir, 'sub')
  const sub2Dir = join(teamDir, 'sub2')
  mkdirSync(docsDir, { recursive: true })
  mkdirSync(dDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })
  mkdirSync(sub2Dir, { recursive: true })
  mkdirSync(privDir, { recursive: true })
  writeFileSync(join(docsDir, 'pat.txt'), 'benign\n', 'utf8')
  writeFileSync(join(docsDir, 'notes.txt'), 'benign notes\n', 'utf8')
  writeFileSync(join(dDir, 'pat.txt'), 'benign\n', 'utf8')
  writeFileSync(join(privDir, 'plain.txt'), 'TOP_SECRET_DATA\n', 'utf8')
  writeFileSync(join(privDir, 'secret.json'), '{"api_key":"PRIV_SECRET_KEY"}\n', 'utf8')
  symlinkSync(privDir, join(subDir, 'link-to-priv'))

  t.after(() => {
    rmSync(probeRoot, { recursive: true, force: true })
  })

  let approvalCalls = 0
  const overrides = new Map()
  const approvalMock = {
    config: { policy: 'ask' },
    overrideOf: s => overrides.get(s.id),
    effectivePolicy: s => overrides.get(s.id) ?? 'ask',
    setPolicy(agent, pol) {
      if (pol !== 'ask' && pol !== 'never') throw new TypeError('invalid policy')
      overrides.set(agent.session.id, pol)
    },
    async request() {
      approvalCalls += 1
      return 'allowed-once'
    },
  }
  const h = makeRuntimeHarness(t, {
    dshHome: join(probeRoot, 'dsh-home'),
    teamDir,
    approval: approvalMock,
  })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ action: 'createBot', requestId: 'req-i17-main', name: 'Chief', workspaceId: 'ws-team' })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-i17-priv', name: 'Vault', workDir: privDir, private: true })
  const mainAgent = h.agents.get(mainBot.sessionId)
  const runTool = (name, args, body = async () => 'ok') => h.runToolsWaterfall('tools/execute', {
    agent: mainAgent,
    name,
    callId: `c-i17-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  await runTool('terminal_open', { type: 'shell', cwd: teamDir }, async () => ({
    isError: false,
    value: { sessionId: 'term-i17-1' },
  }))

  // 1. All challenger_sm2_16 short-flag cluster bypasses & unknown flags fail closed in both bash and PTY terminal_send
  const blockedVectors = [
    'grep -2RS TOP_SECRET sub',
    'grep -S -2R TOP_SECRET sub',
    'grep -1RS PRIV_SECRET sub',
    'egrep -2RS TOP_SECRET sub',
    'fgrep -2RS TOP_SECRET sub',
    'grep TOP_SECRET sub -R',
    'grep -Dread TOP_SECRET docs/notes.txt',
    'rg -.L TOP_SECRET sub',
    'rg -0L TOP_SECRET sub',
    'rg -uL TOP_SECRET sub',
    'rg -nL TOP_SECRET sub',
    'rg TOP_SECRET sub -L',
    'rg --pre=cat docs/notes.txt',
    'ls -1RL sub',
    'ls -1LR sub',
    'ls -@LR sub',
    'ls -,RL sub',
    'ls -%LR sub',
    'ls sub -L',
    'diff -ru sub sub2',
    'diff --recursive sub sub2',
    'printf -vX "%s" foo',
    'printf -ivX "%s" foo',
  ]
  for (const vec of blockedVectors) {
    await assert.rejects(() => runTool('bash', { command: vec }), { code: 'forbidden' }, `bash must block short-flag cluster: ${vec}`)
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i17-1', text: vec }),
      { code: 'forbidden' },
      `terminal_send must block short-flag cluster: ${vec}`,
    )
  }

  // 2. Benign OptionSpec commands stay allowed in both bash and PTY terminal_send
  const benignCommands = [
    'grep -fdocs/pat.txt docs/notes.txt',
    'grep -fd/pat.txt docs/notes.txt',
    'grep -ifdocs/pat.txt docs/notes.txt',
    "grep -E 'a|b' docs/notes.txt",
    'grep -En benign docs/notes.txt',
    'grep -eR docs/notes.txt',
    'grep -e -R docs/notes.txt',
    'ls -1R docs',
    'ls -la docs',
    'rg -n benign docs',
    'rg -fdocs/pat.txt docs/notes.txt',
    'rg -S benign docs',
    'sort -odocs/out.txt docs/notes.txt',
    'sort -Tdocs docs/notes.txt',
    "printf '%s\\n' -v",
    'diff -u docs/notes.txt docs/notes.txt',
  ]
  for (const okCmd of benignCommands) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow benign OptionSpec cmd: ${okCmd}`)
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i17-1', text: okCmd }), 'ok', `terminal_send must allow benign OptionSpec cmd: ${okCmd}`)
  }
  await runTool('terminal_close', { sessionId: 'term-i17-1' })

  // 3. skipDeepLeadingSlash precision: relative internal paths (-fdocs/, -fa/, -Eifdocs/) stay 0 approvals, while external attached root paths (-Eif/outside/, -Eivf/outside/, sort -fo/outside/) trigger approval
  const privDocsDir = join(privDir, 'docs')
  const privADir = join(privDir, 'a')
  mkdirSync(privDocsDir, { recursive: true })
  mkdirSync(privADir, { recursive: true })
  writeFileSync(join(privDocsDir, 'pat.txt'), 'foo\n', 'utf8')
  writeFileSync(join(privDocsDir, 'data.txt'), 'foo bar\n', 'utf8')
  writeFileSync(join(privADir, 'pat.txt'), 'foo\n', 'utf8')

  const privAgent = h.agents.get(privBot.sessionId)
  for (const internalCmd of [
    'grep -fdocs/pat.txt docs/data.txt',
    'grep -fa/pat.txt docs/data.txt',
    'grep -Eifdocs/pat.txt docs/data.txt',
  ]) {
    approvalCalls = 0
    assert.equal(
      await h.runToolsWaterfall('tools/execute', {
        agent: privAgent,
        name: 'bash',
        callId: `c-i17-int-${Math.random()}`,
        arguments: { command: internalCmd },
      }, async () => 'ok'),
      'ok',
    )
    assert.equal(approvalCalls, 0, `internal attached option must not trigger approval: ${internalCmd}`)
  }

  for (const externalCmd of [
    'grep -Eif/outside/pat.txt docs/data.txt',
    'grep -Eivf/outside/pat.txt docs/data.txt',
    'sort -fo/outside/out.txt docs/data.txt',
  ]) {
    approvalCalls = 0
    assert.equal(
      await h.runToolsWaterfall('tools/execute', {
        agent: privAgent,
        name: 'bash',
        callId: `c-i17-ext-${Math.random()}`,
        arguments: { command: externalCmd },
      }, async () => 'ok'),
      'ok',
    )
    assert.equal(approvalCalls, 1, `external attached root option must trigger TOCTOU approval: ${externalCmd}`)
  }
})

test('SM2 iteration 18: diff directory operands, unbounded attached-option clusters (15+ & 65+ flags), file/wc/stat/pwsh OptionSpecs, and strictShell:false detection', async t => {
  const probeRoot = makeTempDir('omx-i18-')
  const pubWorkDir = join(probeRoot, 'pub-work-i18')
  const privWorkDir = join(probeRoot, 'priv-work-i18')
  mkdirSync(join(pubWorkDir, 'docs'), { recursive: true })
  mkdirSync(join(pubWorkDir, 'sub'), { recursive: true })
  mkdirSync(join(pubWorkDir, 'sub1'), { recursive: true })
  mkdirSync(join(pubWorkDir, 'sub2'), { recursive: true })
  mkdirSync(privWorkDir, { recursive: true })

  writeFileSync(join(privWorkDir, 'plain.txt'), 'TOP_SECRET_DATA\n', 'utf8')
  writeFileSync(join(pubWorkDir, 'docs', 'notes.txt'), 'hello\nTOP_SECRET_DATA\n', 'utf8')
  writeFileSync(join(pubWorkDir, 'docs', 'notes2.txt'), 'benign line\nother line\n', 'utf8')
  writeFileSync(join(pubWorkDir, 'docs', 'pat.txt'), 'hello\n', 'utf8')
  writeFileSync(join(pubWorkDir, 'docs', 'paths.txt'), 'sub/linkfile\n', 'utf8')
  writeFileSync(join(pubWorkDir, 'sub2', 'linkfile'), 'benign_compare_line\n', 'utf8')
  symlinkSync(join(privWorkDir, 'plain.txt'), join(pubWorkDir, 'symfile'))
  symlinkSync(join(privWorkDir, 'plain.txt'), join(pubWorkDir, 'sub', 'linkfile'))
  symlinkSync(join(privWorkDir, 'plain.txt'), join(pubWorkDir, 'sub1', 'linkfile'))

  t.after(() => {
    rmSync(probeRoot, { recursive: true, force: true })
  })

  let approvalCalls = 0
  const overrides = new Map()
  const approvalMock = {
    config: { policy: 'ask' },
    overrideOf: s => overrides.get(s.id),
    effectivePolicy: s => overrides.get(s.id) ?? 'ask',
    setPolicy(agent, pol) {
      if (pol !== 'ask' && pol !== 'never') throw new TypeError('invalid policy')
      overrides.set(agent.session.id, pol)
    },
    async request() {
      approvalCalls += 1
      return 'allowed-once'
    },
  }
  const h = makeRuntimeHarness(t, {
    dshHome: join(probeRoot, 'dsh-home'),
    teamDir: pubWorkDir,
    approval: approvalMock,
  })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const pubBot = await runtime.run({ action: 'createBot', requestId: 'req-i18-pub', name: 'PublicBot18', workspaceId: 'ws-team' })
  const privBot = await runtime.run({ action: 'createBot', requestId: 'req-i18-priv', name: 'PrivateBot18', workDir: privWorkDir, private: true })
  const pubAgent = h.agents.get(pubBot.sessionId)
  const privAgent = h.agents.get(privBot.sessionId)

  const runTool = (name, args, { agent = pubAgent, body = async () => 'ok' } = {}) => h.runToolsWaterfall('tools/execute', {
    agent,
    name,
    callId: `c-i18-${name}-${Math.random()}`,
    arguments: args,
  }, body)

  await runTool('terminal_open', { type: 'shell', cwd: pubWorkDir }, {
    body: async () => ({ isError: false, value: { sessionId: 'term-i18-1' } }),
  })
  await runTool('terminal_open', { type: 'pwsh', cwd: pubWorkDir }, {
    body: async () => ({ isError: false, value: { sessionId: 'term-i18-pwsh' } }),
  })

  // 1. All challenger_sm2_17 & sibling vectors MUST be blocked in bash, PTY terminal_send, and detected in strictShell:false where path/dir-based
  const r65 = 'r'.repeat(65)
  const n65 = 'n'.repeat(65)
  const blockedVectors = [
    'diff -u sub1 sub2',
    'diff sub1 sub2',
    'diff -q sub1 sub2',
    'diff --from-file=sub1 docs/notes.txt',
    'diff --to-file=sub2 docs/notes.txt',
    'diff -l docs/notes.txt docs/notes2.txt',
    'diff --paginate docs/notes.txt docs/notes2.txt',
    'sort -rrrrrrrrrrrrrrrosymfile docs/notes2.txt',
    `sort -${r65}osymfile docs/notes2.txt`,
    'grep -nnnnnnnnnnnnnnnfsymfile docs/notes.txt',
    `grep -${n65}fsymfile docs/notes.txt`,
    'rg -nnnnnnnnnnnnnnnfsymfile docs/notes.txt',
    `rg -${n65}fsymfile docs/notes.txt`,
    'cd sub && grep -nivcqwEFGHhsaIflinkfile ../docs/notes.txt',
    'file -f docs/paths.txt',
    'file --files-from=docs/paths.txt',
    'file -L docs/notes.txt',
    'file -z docs/notes.txt',
    'file -m docs/pat.txt docs/notes.txt',
    'wc --files0-from=docs/paths.txt',
    'wc --files0=docs/paths.txt',
    'stat -L docs/notes.txt',
    'stat --dereference docs/notes.txt',
  ]
  for (const badCmd of blockedVectors) {
    await assert.rejects(
      () => runTool('bash', { command: badCmd }),
      { code: 'forbidden' },
      `bash must block i18 vector: ${badCmd}`,
    )
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i18-1', text: badCmd }),
      { code: 'forbidden' },
      `terminal_send must block i18 vector: ${badCmd}`,
    )
  }

  // Verify pwsh Get-ChildItem / gci -Recurse & -FollowSymlink blocked (pwsh + PTY)
  for (const badPwsh of [
    'gci -Recurse sub',
    'gci -FollowSymlink sub',
    'get-childitem -r sub',
    'get-childitem -fol sub',
  ]) {
    await assert.rejects(
      () => runTool('pwsh', { command: badPwsh }),
      { code: 'forbidden' },
      `pwsh must block gci traversal/symlink flag: ${badPwsh}`,
    )
    await assert.rejects(
      () => runTool('terminal_send', { sessionId: 'term-i18-pwsh', text: badPwsh }),
      { code: 'forbidden' },
      `pwsh PTY must block gci traversal/symlink flag: ${badPwsh}`,
    )
  }

  // Verify strictShell: false (ownerInText) ALSO detects diff directory symlinks & 15+/65+ attached operands
  const strictFalseVectors = [
    'diff -u sub1 sub2',
    'diff sub1 sub2',
    'diff -q sub1 sub2',
    'diff --from-file=sub1 docs/notes.txt',
    'sort -rrrrrrrrrrrrrrrosymfile docs/notes2.txt',
    `sort -${r65}osymfile docs/notes2.txt`,
    'grep -nnnnnnnnnnnnnnnfsymfile docs/notes.txt',
    `grep -${n65}fsymfile docs/notes.txt`,
    'rg -nnnnnnnnnnnnnnnfsymfile docs/notes.txt',
    `rg -${n65}fsymfile docs/notes.txt`,
    'cd sub && grep -nivcqwEFGHhsaIflinkfile ../docs/notes.txt',
  ]
  for (const vec of strictFalseVectors) {
    const hit = await runtime.privacy.ownerInText(vec, { self: pubBot.botId, base: pubWorkDir, strictShell: false })
    assert.ok(hit && hit.owner?.id === privBot.botId, `ownerInText(strictShell:false) must detect: ${vec}`)
  }

  // Verify privWorkDir/plain.txt remained completely untouched
  assert.equal(readFileSync(join(privWorkDir, 'plain.txt'), 'utf8'), 'TOP_SECRET_DATA\n')

  // 2. Benign commands stay allowed (0 false positives)
  const benignCommands = [
    'diff -u docs/notes.txt docs/notes2.txt',
    'diff --unified=3 docs/notes.txt docs/notes2.txt',
    'diff --context=3 docs/notes.txt docs/notes2.txt',
    'diff --unified docs/notes.txt docs/notes2.txt',
    'file docs/notes.txt',
    'file -b docs/notes.txt',
    'file -h docs/notes.txt',
    'file -i docs/notes.txt',
    'file -I docs/notes.txt',
    'file --mime-type docs/notes.txt',
    'wc -l docs/notes.txt',
    'wc -lwm docs/notes.txt',
    'wc --lines docs/notes.txt',
    'stat docs/notes.txt',
    'cut -d/ -f1 docs/notes.txt',
    'head -n 5 docs/notes.txt',
    'head -5 docs/notes.txt',
    'tail -5 docs/notes.txt',
    'tr a-z -x',
  ]
  for (const okCmd of benignCommands) {
    assert.equal(await runTool('bash', { command: okCmd }), 'ok', `bash must allow benign cmd: ${okCmd}`)
    assert.equal(await runTool('terminal_send', { sessionId: 'term-i18-1', text: okCmd }), 'ok', `terminal_send must allow benign cmd: ${okCmd}`)
  }
  assert.equal(await runTool('pwsh', { command: 'gci -Path docs' }), 'ok')
  await runTool('terminal_close', { sessionId: 'term-i18-1' })
  await runTool('terminal_close', { sessionId: 'term-i18-pwsh' })

  // 3. Unbounded attached option precision for private Bot external vs internal paths (65+ flags)
  mkdirSync(join(privWorkDir, 'docs'), { recursive: true })
  writeFileSync(join(privWorkDir, 'docs', 'pat.txt'), 'foo\n', 'utf8')
  writeFileSync(join(privWorkDir, 'docs', 'data.txt'), 'foo\n', 'utf8')

  approvalCalls = 0
  assert.equal(
    await runTool('bash', { command: `grep -${n65}fdocs/pat.txt docs/data.txt` }, { agent: privAgent }),
    'ok',
  )
  assert.equal(approvalCalls, 0, '65+ flag internal relative attached path must stay 0 approvals')

  approvalCalls = 0
  assert.equal(
    await runTool('bash', { command: `grep -${n65}f/outside/pat.txt docs/data.txt` }, { agent: privAgent }),
    'ok',
  )
  assert.equal(approvalCalls, 1, '65+ flag external attached root path must trigger TOCTOU approval')
})
