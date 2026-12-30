import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { mountBotAgentScopes } from './agent-scopes.js'
import { createBotRuntime } from './index.js'
import {
  BOT_LINKED_SKILLS_PROVIDER,
  cleanSkillDirs,
  createBotSkillProvider,
  normalizeSkillMetadata,
  parseSkillFrontmatter,
  resolveEffectiveBotSkillDirs,
  scanWorkspaceSkills,
} from './workspace-skills.js'

async function loadSkillRegistry() {
  const hoisted = new URL('../../../../../node_modules/.pnpm/node_modules/@deepseek-ai/dsh-skill/lib/index.js', import.meta.url)
  if (existsSync(hoisted)) return (await import(hoisted)).SkillRegistry
  const pnpmDir = fileURLToPath(new URL('../../../../../node_modules/.pnpm', import.meta.url))
  const match = readdirSync(pnpmDir).find(name => name.startsWith('@deepseek-ai+dsh-skill@'))
  if (!match) throw new Error('Could not locate @deepseek-ai/dsh-skill in node_modules/.pnpm')
  return (await import(pathToFileURL(join(pnpmDir, match, 'node_modules/@deepseek-ai/dsh-skill/lib/index.js')).href)).SkillRegistry
}

const SkillRegistry = await loadSkillRegistry()

function writeSkill(dir, { name, description, whenToUse, body = '# Guide\nUse this skill carefully.', raw }) {
  mkdirSync(dir, { recursive: true })
  const text = raw ?? [
    '---',
    `name: ${name}`,
    `description: "${description}"`,
    ...(whenToUse ? [`when_to_use: "${whenToUse}"`] : []),
    '---',
    '',
    body,
    '',
  ].join('\n')
  writeFileSync(join(dir, 'SKILL.md'), text, 'utf8')
}

test('parseSkillFrontmatter and normalizeSkillMetadata handle quotes, block scalars, and invalid entries', () => {
  const parsed = parseSkillFrontmatter([
    '---',
    'name: render-check',
    'description: >',
    '  Verify render',
    '  dependencies safely.',
    'when_to_use: |',
    '  Before exporting',
    '  a 3D scene.',
    'disable-model-invocation: false',
    'user-invocable: true',
    '---',
    '',
    'Body content here.',
  ].join('\n'))
  const normalized = normalizeSkillMetadata(parsed, 'render-check')
  assert.equal(normalized.error, undefined)
  assert.equal(normalized.name, 'render-check')
  assert.equal(normalized.description, 'Verify render dependencies safely.')
  assert.equal(normalized.whenToUse, 'Before exporting a 3D scene.')
  assert.deepEqual(normalized.invocation, { modelInvocable: true, userInvocable: true })

  const badName = normalizeSkillMetadata(parseSkillFrontmatter('---\nname: BadName\ndescription: oops\n---\nbody'), 'BadName')
  assert.match(badName.error, /kebab-case/)

  const missingDesc = normalizeSkillMetadata(parseSkillFrontmatter('---\nname: valid-name\n---\nbody'), 'valid-name')
  assert.match(missingDesc.error, /description/)
})

test('scanWorkspaceSkills covers .dsh/.agents/.claude, symlinks, duplicate links, cycles, broken roots, and privacy guards', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-skills-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const dshHome = join(rootDir, 'dsh-home')
  const privDir = join(rootDir, 'private-bot')
  const wsDir = join(rootDir, 'workspace')
  const sharedTarget = join(rootDir, 'shared-skill')
  const brokenWs = join(rootDir, 'broken-root-ws')
  const directDir = join(rootDir, 'direct-skills')
  for (const d of [dshHome, privDir, wsDir, sharedTarget, brokenWs, directDir]) mkdirSync(d, { recursive: true })

  // Valid skills across all 3 conventional roots
  writeSkill(join(wsDir, '.dsh', 'skills', 'dsh-one'), {
    name: 'dsh-one',
    description: 'Skill from .dsh/skills.',
  })
  writeSkill(join(wsDir, '.claude', 'skills', 'claude-one'), {
    name: 'claude-one',
    description: 'Skill from .claude/skills.',
  })
  writeSkill(sharedTarget, {
    name: 'shared-scene',
    description: 'Symlinked skill folder.',
    body: 'Full body from shared-scene.',
  })
  writeSkill(join(wsDir, '.agents', 'skills', 'bad-meta'), {
    raw: '---\nname: bad-meta\n---\nMissing description.',
  })
  // Valid symlinked skill dir + duplicate symlink pointing to the same real target
  mkdirSync(join(wsDir, '.agents', 'skills'), { recursive: true })
  symlinkSync(sharedTarget, join(wsDir, '.agents', 'skills', 'shared-scene'))
  symlinkSync(sharedTarget, join(wsDir, '.agents', 'skills', 'shared-scene-alias'))
  // Broken symlink
  symlinkSync(join(rootDir, 'does-not-exist'), join(wsDir, '.agents', 'skills', 'dangling-skill'))
  // True symlink cycle back to .agents/skills
  symlinkSync(join(wsDir, '.agents', 'skills'), join(wsDir, '.agents', 'skills', 'loop-back'))
  // Symlink pointing into guarded DSH_HOME and private Bot dir
  writeSkill(join(dshHome, 'secret-skill'), { name: 'secret-dsh', description: 'Guarded.' })
  symlinkSync(join(dshHome, 'secret-skill'), join(wsDir, '.agents', 'skills', 'guarded-link'))
  writeSkill(join(privDir, 'priv-skill'), { name: 'priv-only', description: 'Private.' })
  symlinkSync(join(privDir, 'priv-skill'), join(wsDir, '.agents', 'skills', 'private-link'))

  const scan = await scanWorkspaceSkills(wsDir, {
    dataRoots: [dshHome],
    bots: { priv: { id: 'priv', name: 'Vault', private: true, workDir: privDir } },
    rooms: {},
    privateArchives: [],
    isPrivate: false,
  })
  assert.deepEqual(scan.skills.map(s => s.name), ['claude-one', 'dsh-one', 'shared-scene'])
  const shared = scan.skills.find(s => s.name === 'shared-scene')
  assert.equal(shared.symlinked, true)
  const warningKinds = scan.warnings.map(w => w.kind)
  assert.ok(warningKinds.includes('broken-symlink'), `expected broken-symlink in ${warningKinds}`)
  assert.ok(warningKinds.includes('symlink-loop'), `expected symlink-loop in ${warningKinds}`)
  assert.ok(warningKinds.includes('invalid-frontmatter'), `expected invalid-frontmatter in ${warningKinds}`)
  assert.ok(warningKinds.includes('guarded-data-dir'), `expected guarded-data-dir in ${warningKinds}`)
  assert.ok(warningKinds.includes('private-overlap'), `expected private-overlap in ${warningKinds}`)
  // Exactly one symlink-loop warning (the duplicate alias must NOT trigger symlink-loop)
  const loopWarnings = scan.warnings.filter(w => w.kind === 'symlink-loop')
  assert.equal(loopWarnings.length, 1, `unexpected extra loop warnings: ${JSON.stringify(loopWarnings)}`)

  // Broken .agents/skills root must emit warning and NOT fall back to deep-scanning workspace root
  writeSkill(join(brokenWs, 'unrelated-sub', 'accidental'), {
    name: 'accidental',
    description: 'Should not be discovered when .agents/skills is broken.',
  })
  mkdirSync(join(brokenWs, '.agents'), { recursive: true })
  symlinkSync(join(rootDir, 'missing-skills-root'), join(brokenWs, '.agents', 'skills'))
  const brokenScan = await scanWorkspaceSkills(brokenWs, { dataRoots: [dshHome] })
  assert.deepEqual(brokenScan.skills, [])
  assert.equal(brokenScan.warnings.some(w => w.kind === 'broken-symlink'), true)

  // Direct skills folder fallback works when no conventional root exists
  writeSkill(join(directDir, 'direct-tool'), { name: 'direct-tool', description: 'Direct folder skill.' })
  const directScan = await scanWorkspaceSkills(directDir, { dataRoots: [dshHome] })
  assert.deepEqual(directScan.skills.map(s => s.name), ['direct-tool'])

  // Guarded DSH_HOME & private overlap rejected by cleanSkillDirs
  await assert.rejects(
    () => cleanSkillDirs([dshHome], { dataRoots: [dshHome] }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => cleanSkillDirs([privDir], {
      dataRoots: [dshHome],
      bots: { priv: { id: 'priv', name: 'Vault', private: true, workDir: privDir } },
      isPrivate: false,
    }),
    { code: 'conflict' },
  )
})

test('real SkillRegistry + createScope isolates bound skills per Bot and refreshes immediately on invalidateSkills', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-skill-reg-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsA = join(rootDir, 'ws-a')
  mkdirSync(dshHome, { recursive: true })
  writeSkill(join(wsA, '.agents', 'skills', 'scene-assembly'), {
    name: 'scene-assembly',
    description: 'Assemble 3D scene recipe.',
    body: 'Loaded full body for scene-assembly.',
  })

  const root = new Context()
  const skillFiber = root.plugin(SkillRegistry)
  await skillFiber
  t.after(() => skillFiber.dispose())

  let changeCount = 0
  const offChange = root.on('skills/change', () => { changeCount += 1 })
  t.after(() => offChange())

  const state = {
    bots: {
      'bot-a': { id: 'bot-a', name: 'Alpha', sessionId: 'sess-a', skillDirs: [wsA] },
      'bot-b': { id: 'bot-b', name: 'Beta', sessionId: 'sess-b', skillDirs: [] },
    },
    rooms: {},
    privateArchives: [],
  }
  assert.deepEqual(resolveEffectiveBotSkillDirs(state.bots['bot-a'], { skillDirs: ['/room/dir'] }), [wsA, '/room/dir'])
  assert.deepEqual(resolveEffectiveBotSkillDirs({ id: 'p', private: true, skillDirs: [wsA] }, { skillDirs: ['/room/dir'] }), [wsA])

  const agentA = { id: 'sess-a', session: { id: 'sess-a' } }
  const agentB = { id: 'sess-b', session: { id: 'sess-b' } }
  const scopeA = createScope(root, agentA)
  const scopeB = createScope(root, agentB)
  agentA.ctx = scopeA.ctx
  agentB.ctx = scopeB.ctx

  const listeners = { created: new Set(), disposed: new Set() }
  const fakeCtx = {
    logger: { warn() {}, debug() {} },
    agents: { list: () => [agentA, agentB], get: id => (id === 'sess-a' ? agentA : id === 'sess-b' ? agentB : undefined) },
    on: (ev, fn) => {
      if (ev === 'agent/created') { listeners.created.add(fn); return () => listeners.created.delete(fn) }
      if (ev === 'agent/disposed') { listeners.disposed.add(fn); return () => listeners.disposed.delete(fn) }
      return () => {}
    },
  }

  const scopes = mountBotAgentScopes(fakeCtx, id => {
    if (id === 'sess-a') return { bot: state.bots['bot-a'] }
    if (id === 'sess-b') return { bot: state.bots['bot-b'] }
    return undefined
  }, undefined, {
    getState: () => state,
    getDataRoots: () => [dshHome],
  })
  t.after(() => scopes.close())

  const listA1 = await root.skills.list({ scope: agentA })
  const listB1 = await root.skills.list({ scope: agentB })
  assert.deepEqual(listA1.map(s => s.name), ['scene-assembly'])
  assert.equal(listA1[0].provider, BOT_LINKED_SKILLS_PROVIDER)
  assert.equal(listA1[0].source, 'bot-linked')
  assert.deepEqual(listB1, [])

  const loaded = await root.skills.get('scene-assembly', { scope: agentA })
  assert.equal(loaded?.content.trim(), 'Loaded full body for scene-assembly.')
  assert.equal(await root.skills.get('scene-assembly', { scope: agentB }), undefined)

  // Direct provider get() refuses forged/unbound root paths and mismatched skill names
  const outsiderDir = join(rootDir, 'outsider-skill')
  writeSkill(outsiderDir, { name: 'outsider', description: 'Unbound skill.' })
  const forgedProvider = createBotSkillProvider('sess-a', {
    ownerOf: id => (id === 'sess-a' ? { bot: { id: 'bot-a', skillDirs: [wsA] } } : undefined),
    getState: () => state,
    getDataRoots: () => [dshHome],
  })({ signal: new AbortController().signal, invalidate() {} })
  assert.equal(await forgedProvider.get({
    name: 'outsider',
    locator: { rootPath: outsiderDir, locatorPath: join(outsiderDir, 'SKILL.md'), path: join(outsiderDir, 'SKILL.md') },
  }), undefined)
  const realWsA = realpathSync(wsA)
  assert.equal(await forgedProvider.get({
    name: 'wrong-name',
    locator: { rootPath: wsA, locatorPath: join(realWsA, '.agents', 'skills', 'scene-assembly', 'SKILL.md'), path: join(realWsA, '.agents', 'skills', 'scene-assembly', 'SKILL.md') },
  }), undefined)

  // Unbind Bot A skillDirs and invalidate: change event fires and scopeA clears immediately
  const beforeChanges = changeCount
  state.bots['bot-a'].skillDirs = []
  scopes.invalidateSkills({ botId: 'bot-a' })
  assert.ok(changeCount > beforeChanges, 'expected skills/change event after invalidateSkills')
  const listA2 = await root.skills.list({ scope: agentA })
  assert.deepEqual(listA2, [])
})

test('runtime tools and HTTP routes bind skill_dirs, enforce privacy and approval, and return live scan diagnostics', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-skill-rt-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws-main')
  const extSkillsWs = join(rootDir, 'ws-shared-skills')
  const groupSkillsWs = join(rootDir, 'ws-group-skills')
  const privDir = join(rootDir, 'priv-bot')
  for (const d of [dshHome, wsDir, extSkillsWs, groupSkillsWs, privDir]) mkdirSync(d, { recursive: true })
  writeSkill(join(extSkillsWs, '.agents', 'skills', 'scene-recipe'), {
    name: 'scene-recipe',
    description: 'Validate 3D scene recipe.',
    body: 'Recipe body.',
  })
  writeSkill(join(groupSkillsWs, '.dsh', 'skills', 'group-qa'), {
    name: 'group-qa',
    description: 'Shared group QA checklist.',
  })
  writeSkill(join(privDir, '.agents', 'skills', 'priv-skill'), {
    name: 'priv-skill',
    description: 'Private skill.',
  })
  symlinkSync(join(rootDir, 'missing-target'), join(extSkillsWs, '.agents', 'skills', 'broken-one'))

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  const skillFiber = root.plugin(SkillRegistry)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  await skillFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop-skills', inject: ['systemPrompt', 'tools', 'skills'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await skillFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  const approvalRequests = []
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
    get: name => {
      if (name === 'dshHome') return dshHome
      if (name === 'approval') {
        return {
          request: async (req) => {
            approvalRequests.push(req)
            return 'allowed-once'
          },
        }
      }
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: wsDir }) }
      return undefined
    },
    logger: { warn() {}, debug() {} },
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

  const mainBot = await runtime.run({
    requestId: 'sk-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead team',
  })
  const privBot = await runtime.run({
    requestId: 'sk-priv', action: 'createBot', name: 'Vault', workDir: privDir, private: true, role: 'Guard', instructions: 'Guard',
    skillDirs: [privDir],
  })
  const mainAgent = agentsMap.get(mainBot.sessionId)
  const createTool = root.tools.get('omnimux_bot_create', mainAgent)
  const updateTool = root.tools.get('omnimux_bot_update', mainAgent)
  const listTool = root.tools.get('omnimux_bot_list', mainAgent)
  const wsSkillsTool = root.tools.get('omnimux_bot_workspace_skills', mainAgent)
  const groupCreateTool = root.tools.get('omnimux_bot_group_create', mainAgent)

  // Create specialist Bot with external skill_dirs -> approval required + readback includes SkillDirs
  const createReceipt = await createTool.execute({
    name: 'Maker',
    role: 'Builder',
    instructions: 'Build scenes',
    skill_dirs: [extSkillsWs],
  }, { agent: mainAgent, callId: 'sk-c1', name: 'omnimux_bot_create' })
  assert.ok(approvalRequests.length >= 1, 'expected folder approval for external skill_dirs')
  assert.match(createReceipt, /SkillDirs:.*ws-shared-skills/)
  const makerDetail = await listTool.execute({ bot: 'Maker' }, { agent: mainAgent, callId: 'sk-l1' })
  assert.match(makerDetail, /SkillDirs:.*ws-shared-skills/)

  // Inspect Maker's bound skills and explicit path scan diagnostics
  const makerSkills = await wsSkillsTool.execute({ bot: 'Maker' }, { agent: mainAgent, callId: 'sk-ws1' })
  assert.match(makerSkills, /scene-recipe/)
  assert.match(makerSkills, /\[broken-symlink\]/)

  const pathScan = await wsSkillsTool.execute({ path: extSkillsWs }, { agent: mainAgent, callId: 'sk-ws2' })
  assert.match(pathScan, /scene-recipe/)
  assert.match(pathScan, /broken-one/)

  // Private Bot skill inspection by another Bot must be refused
  await assert.rejects(
    () => wsSkillsTool.execute({ bot: 'Vault' }, { agent: mainAgent, callId: 'sk-ws-priv' }),
    { code: 'forbidden' },
  )
  // Scanning a private Bot directory directly must skip with private-overlap warning and leak nothing
  const privPathScan = await wsSkillsTool.execute({ path: privDir }, { agent: mainAgent, callId: 'sk-ws-priv-path' })
  assert.match(privPathScan, /\[private-overlap\]/)
  assert.equal(privPathScan.includes('priv-skill'), false)

  // Group create/update with skill_dirs returns enriched group receipt
  const makerBot = runtime.snapshot().bots.find(b => b.name === 'Maker')
  const groupReceipt = JSON.parse(await groupCreateTool.execute({
    name: 'StudioRoom',
    members: [mainBot.botId, makerBot.id],
    admin: makerBot.id,
    skill_dirs: [groupSkillsWs],
  }, { agent: mainAgent, callId: 'sk-g1', name: 'omnimux_bot_group_create' }))
  assert.deepEqual(groupReceipt.skillDirs, [realpathSync(groupSkillsWs)])

  // Non-Main group admin cannot mutate group skill_dirs (snake_case or camelCase)
  const groupUpdateTool = root.tools.get('omnimux_bot_group_update', mainAgent)
  const roomObj = runtime.snapshot().rooms.find(r => r.id === groupReceipt.id)
  const makerRoomSid = await runtime.groups.ensureMemberSession(roomObj, makerBot)
  await assert.rejects(
    () => groupUpdateTool.execute({ group: roomObj.id, skill_dirs: [] }, { agent: agentsMap.get(makerRoomSid), callId: 'sk-gu-deny' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => groupUpdateTool.execute({ group: roomObj.id, skillDirs: [] }, { agent: agentsMap.get(makerRoomSid), callId: 'sk-gu-deny-camel' }),
    { code: 'forbidden' },
  )

  // Update Maker skill_dirs to empty clears it in readback
  const updateReceipt = await updateTool.execute({ bot_id: makerBot.id, skill_dirs: [] }, { agent: mainAgent, callId: 'sk-u1' })
  assert.match(updateReceipt, /SkillDirs: none/)

  // HTTP dual-delivery endpoints
  const httpChief = await runtime.handleHttpRequest({ method: 'GET', subpath: 'skills', query: { botId: mainBot.botId } })
  assert.deepEqual(httpChief.skillDirs, [])
  const httpRoom = await runtime.handleHttpRequest({ method: 'GET', subpath: 'skills', query: { roomId: roomObj.id } })
  assert.ok(httpRoom.skills.some(s => s.name === 'group-qa'))
  const httpScan = await runtime.handleHttpRequest({ method: 'POST', subpath: 'skills/scan', body: { path: extSkillsWs } })
  assert.ok(httpScan.skills.some(s => s.name === 'scene-recipe'))
  assert.ok(httpScan.warnings.some(w => w.kind === 'broken-symlink'))
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'GET', subpath: 'skills', query: { botId: 'missing-bot' } }),
    { code: 'not-found' },
  )
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'skills/scan', body: { path: '   ' } }),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'skills/scan', body: { path: extSkillsWs, botId: 'missing-bot' } }),
    { code: 'not-found' },
  )
  assert.ok(privBot.botId)
})
