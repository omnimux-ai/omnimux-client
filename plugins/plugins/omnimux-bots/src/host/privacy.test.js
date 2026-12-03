import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { realBeyond } from './folders.js'
import { createBotRuntime } from './index.js'
import { createPrivacyService } from './privacy.js'
import { createRuntimeConfig } from './runtime-config.js'
import { BotError, INITIAL_STATE, botDomain, indexSessions } from './state.js'

const require = createRequire(import.meta.url)
const toolsRequire = createRequire(require.resolve('@deepseek-ai/dsh-tools/package.json'))
const promptRequire = createRequire(toolsRequire.resolve('@deepseek-ai/dsh-system-prompt/package.json'))
const { Context } = toolsRequire('@deepseek-ai/cordis')
const { SessionProjectionRegistry } = promptRequire('@deepseek-ai/dsh-session-projection')
const { ApprovalService, setApprovalPolicy } = toolsRequire('@deepseek-ai/dsh-user-approval')

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeRuntimeHarness(t, opts = {}) {
  const root = makeTempDir('omx-privacy-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh-home')
  const teamDir = join(root, 'team-workspace')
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

  const wsTeam = { id: 'ws-team', path: teamDir, status: async () => 'ok' }
  const extraWorkspaces = opts.extraWorkspaces ?? new Map()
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
    workspaceRegistry: {
      get: id => (id === 'ws-team' ? wsTeam : extraWorkspaces.get(id)),
      async archiveSession() {},
    },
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
    clientModules: { graph: () => ({ release: { version: '0.2.3-alpha.2', commit: '4b399c39a6d1479cd84ca591b4d7c88e24d38a96' } }) },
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
  assert.equal(createTool.parameters.properties?.private, undefined)
  assert.equal(updateTool.parameters.properties?.private, undefined)
  assert.equal(h.tools.size, 27)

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

test('DSH 0.2.3-alpha.2 non-never approval policy guard rejects never presets and forces ask on real ApprovalService', async t => {
  const rootDir = makeTempDir('omx-dsh-real-')
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const dshRoot = new Context()
  const projFiber = dshRoot.plugin(SessionProjectionRegistry)
  const approvalFiber = dshRoot.plugin(ApprovalService, { policy: 'never' })
  await projFiber
  await approvalFiber
  t.after(async () => {
    await approvalFiber.dispose()
    await projFiber.dispose()
  })

  const liveSessions = new Map()
  const agents = new Map()
  const sandboxModes = new Map()
  const presetDefs = {
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }
  const makeSession = (id, parentSession) => {
    const events = []
    const session = {
      id,
      header: { id, cwd: rootDir, ...(parentSession ? { parentSession } : {}) },
      inheritedEventCount: 0,
      events,
      get seq() { return events.length },
      eventAt: idx => events[idx],
      append(type, data) {
        const event = { seq: events.length, type, data }
        events.push(event)
        dshRoot.emit('session/event', session, event)
      },
      snapshotEvents: (start = 0, end = events.length) => events.slice(start, end),
      snapshot: () => ({ header: session.header, events: [...events] }),
    }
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

  // Confirm DSH 0.2.3-alpha.2 rejects 'always' with TypeError
  const { session: probeSess, agent: probeAgent } = makeSession('probe-always')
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
  const { session: privSess, agent: privAgent } = makeSession('sess-priv-real')
  const { session: subSess, agent: subAgent } = makeSession('sess-priv-child', 'sess-priv-real')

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
  const extraWorkspaces = new Map([
    ['ws-priv', { id: 'ws-priv', path: privDir, status: async () => 'ok' }],
  ])
  const h = makeRuntimeHarness(t, { extraWorkspaces })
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
  const projFiber = dshRoot.plugin(SessionProjectionRegistry)
  const approvalFiber = dshRoot.plugin(ApprovalService, { policy: 'never' })
  await projFiber
  await approvalFiber
  t.after(async () => {
    await approvalFiber.dispose()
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
  const makeSessionAndAgent = (sessionId, cwd) => {
    const events = []
    const session = {
      id: sessionId,
      header: { id: sessionId, cwd, isSeeded: false },
      inheritedEventCount: 0,
      events,
      get seq() { return events.length },
      eventAt: idx => events[idx],
      append(type, data) {
        const event = { seq: events.length, type, data }
        events.push(event)
        dshRoot.emit('session/event', session, event)
      },
      snapshotEvents: (start = 0, end = events.length) => events.slice(start, end),
      snapshot: () => ({ header: session.header, events: [...events] }),
    }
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
    workspaceRegistry: {
      get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined),
      async archiveSession() {},
    },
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
        makeSessionAndAgent(sessionId, cwd)
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async cancel() {},
      async prompt() { return { accepted: true } },
    },
    systemPrompt: { section: () => () => {} },
    clientModules: { graph: () => ({ release: { version: '0.2.3-alpha.2', commit: '4b399c39a6d1479cd84ca591b4d7c88e24d38a96' } }) },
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
