import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createBotRuntime } from './index.js'

async function makeTeamHarness(t, { failCreateOnTitle } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-team-bp-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const extDir = join(rootDir, 'ext')
  const privDir = join(rootDir, 'priv')
  const binDir = join(rootDir, 'bin')
  for (const dir of [dshHome, wsDir, extDir, privDir, binDir]) mkdirSync(dir, { recursive: true })

  const demoBin = join(binDir, 'render-check-bin')
  writeFileSync(demoBin, '#!/bin/sh\necho "RenderBin 1.2.3"\n', 'utf8')
  chmodSync(demoBin, 0o755)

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
  const loopFiber = root.plugin({ name: 'test-loop-team', inject: ['systemPrompt', 'tools'], apply() {} })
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
  const approvalRequests = []
  let failTitle = failCreateOnTitle
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [], snapshotEvents: () => [] }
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
      if (name === 'systemPrompt') return root.systemPrompt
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
    systemPrompt: root.systemPrompt,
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
      create: async ({ sessionId, cwd }) => {
        makeAgent(sessionId, cwd)
        return { sessionId }
      },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async ({ title }) => {
        if (failTitle && title === failTitle) {
          throw new Error('simulated session creation failure')
        }
      },
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  return {
    root,
    runtime,
    agentsMap,
    approvalRequests,
    rootDir,
    wsDir,
    extDir,
    privDir,
    binDir,
    setFailTitle(next) { failTitle = next },
  }
}

test('team blueprint preflight rejects invalid specs before creating any entity', async (t) => {
  const h = await makeTeamHarness(t)
  const main = await h.runtime.run({ requestId: 'tb-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const helper = await h.runtime.run({ requestId: 'tb-helper', action: 'createBot', name: 'Helper', workspaceId: 'ws-1', role: 'Dev', instructions: 'Help' })
  const priv = await h.runtime.run({ requestId: 'tb-priv', action: 'createBot', name: 'Vault', workDir: h.privDir, private: true, role: 'Guard', instructions: 'Private' })

  const mainAgent = h.agentsMap.get(main.sessionId)
  const helperAgent = h.agentsMap.get(helper.sessionId)
  const teamTool = h.root.tools.get('omnimux_bot_team', mainAgent)

  const before = h.runtime.snapshot()

  // Non-Main Bot cannot create team blueprints
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'Unauthorized',
      members: [
        { name: 'A1', role: 'Dev', instructions: 'Do A' },
        { name: 'B1', role: 'QA', instructions: 'Do B' },
      ],
    }, { agent: helperAgent, callId: 't0' }),
    { code: 'forbidden' },
  )

  // Duplicate existing Bot name
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'DupTeam',
      members: [
        { name: 'Helper', role: 'Dev', instructions: 'Dup' },
        { name: 'FreshOne', role: 'QA', instructions: 'New' },
      ],
    }, { agent: mainAgent, callId: 't1' }),
    { code: 'conflict' },
  )

  // Missing env_profile
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'MissingEnvTeam',
      env_profile: 'does-not-exist',
      members: [
        { name: 'EnvA', role: 'Dev', instructions: 'Do A' },
        { name: 'EnvB', role: 'QA', instructions: 'Do B' },
      ],
    }, { agent: mainAgent, callId: 't2' }),
    { code: 'not-found' },
  )

  // Invalid admin not in members
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'BadAdminTeam',
      admin: 'Ghost',
      members: [
        { name: 'AdA', role: 'Dev', instructions: 'Do A' },
        { name: 'AdB', role: 'QA', instructions: 'Do B' },
      ],
    }, { agent: mainAgent, callId: 't3' }),
    { code: 'invalid' },
  )

  // Privacy folder overlap
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'PrivOverlapTeam',
      work_dir: h.privDir,
      members: [
        { name: 'PvA', role: 'Dev', instructions: 'Do A' },
        { name: 'PvB', role: 'QA', instructions: 'Do B' },
      ],
    }, { agent: mainAgent, callId: 't4' }),
    { code: 'conflict' },
  )

  // Private existing member refused
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'PrivMemberTeam',
      members: [{ ref: priv.botId }, { ref: helper.botId }],
    }, { agent: mainAgent, callId: 't5' }),
    { code: 'forbidden' },
  )

  // Main Bot cannot escalate a blueprint member via main: true
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'MainEscalationTeam',
      members: [
        { name: 'EscA', role: 'Dev', instructions: 'Do A', main: true },
        { name: 'EscB', role: 'QA', instructions: 'Do B' },
      ],
    }, { agent: mainAgent, callId: 't6' }),
    { code: 'forbidden' },
  )

  const after = h.runtime.snapshot()
  assert.equal(after.bots.length, before.bots.length)
  assert.equal(after.rooms.length, before.rooms.length)
  assert.equal(after.sections.length, before.sections.length)
})

test('team blueprint rolls back only newly created entities on partial failure and keeps pre-existing entities intact', async (t) => {
  const h = await makeTeamHarness(t)
  const main = await h.runtime.run({ requestId: 'rb-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  await h.runtime.run({ requestId: 'rb-sec', action: 'saveSection', name: 'ExistingSec' })
  const mainAgent = h.agentsMap.get(main.sessionId)
  const teamTool = h.root.tools.get('omnimux_bot_team', mainAgent)

  h.setFailTitle('DoomedMember')
  await assert.rejects(
    () => teamTool.execute({
      action: 'create',
      name: 'AtomicFailTeam',
      section: 'TempRollbackSec',
      members: [
        { name: 'CreatedThenRolledBack', role: 'Dev', instructions: 'Should roll back' },
        { name: 'DoomedMember', role: 'QA', instructions: 'Triggers fail' },
      ],
    }, { agent: mainAgent, callId: 'rb-1' }),
    /simulated session creation failure/,
  )

  const snap = h.runtime.snapshot()
  assert.deepEqual(snap.bots.map(b => b.name), ['Chief'])
  assert.deepEqual(snap.sections.map(s => s.name), ['ExistingSec'])
  assert.equal(snap.rooms.length, 0)
})

test('team blueprint uses single approval batch and reports honest three-state readiness across tool and HTTP', async (t) => {
  const h = await makeTeamHarness(t)
  const main = await h.runtime.run({ requestId: 'ok-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const mainAgent = h.agentsMap.get(main.sessionId)
  const teamTool = h.root.tools.get('omnimux_bot_team', mainAgent)

  // Save an unchecked env profile
  await h.runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'env-profiles',
    body: {
      id: 'render-3d',
      name: '3D Render',
      pathPrepend: [h.binDir],
      probes: [{ id: 'cli', kind: 'binary', target: 'render-check-bin', expectedSubstr: '1.2.3' }],
    },
  })

  // Create a skill folder with a valid skill inside extDir
  const skillDir = join(h.extDir, '.agents', 'skills', 'scene-check')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: scene-check\ndescription: Validate scenes\n---\nBody\n', 'utf8')

  const created = JSON.parse(await teamTool.execute({
    action: 'create',
    name: 'StudioTeam',
    section: 'Production',
    admin: 'Director',
    work_dir: h.extDir,
    skill_dirs: [h.extDir],
    env_profile: 'render-3d',
    members: [
      { name: 'Director', role: 'Dir', instructions: 'Direct production' },
      { name: 'Renderer', role: '3D', instructions: 'Render assets' },
    ],
  }, { agent: mainAgent, callId: 'ok-1' }))

  assert.equal(created.ok, true)
  assert.equal(created.createdBotIds.length, 2)
  assert.ok(created.createdSectionId)
  assert.equal(h.approvalRequests.length, 1, 'external dirs must be approved in a single batch')

  // Initial readiness must be honest: created=ready, env_ready=unchecked, workflow_verified=not_verified
  assert.equal(created.readiness.created.status, 'ready')
  assert.equal(created.readiness.env_ready.status, 'unchecked')
  assert.equal(created.readiness.env_ready.skillCount, 1)
  assert.equal(created.readiness.workflow_verified.status, 'not_verified')

  // Run real probes via HTTP POST /teams/:id/readiness/check -> env_ready becomes ready
  const checked = await h.runtime.handleHttpRequest({
    method: 'POST',
    subpath: `teams/${created.team.id}/readiness/check`,
  })
  assert.equal(checked.env_ready.status, 'ready')
  assert.equal(checked.workflow_verified.status, 'not_verified')

  // Non-admin member can read readiness but cannot record verification
  const rendererBot = h.runtime.snapshot().bots.find(b => b.name === 'Renderer')
  const rendererAgent = h.agentsMap.get(rendererBot.sessionId)
  const memberRead = JSON.parse(await teamTool.execute({ action: 'readiness', team: created.team.id }, { agent: rendererAgent, callId: 'ok-r1' }))
  assert.equal(memberRead.env_ready.status, 'ready')

  // Private Bot gets forbidden for both existing and non-existent rooms (no existence oracle)
  const privBot = await h.runtime.run({ requestId: 'ok-priv', action: 'createBot', name: 'VaultProbe', workDir: h.privDir, private: true, role: 'Guard', instructions: 'Private' })
  const privAgent = h.agentsMap.get(privBot.sessionId)
  await assert.rejects(
    () => teamTool.execute({ action: 'readiness', team: 'StudioTeam' }, { agent: privAgent, callId: 'ok-p1' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => teamTool.execute({ action: 'readiness', team: 'DefinitelyNoSuchRoom' }, { agent: privAgent, callId: 'ok-p2' }),
    { code: 'forbidden' },
  )

  await assert.rejects(
    () => teamTool.execute({
      action: 'record_verification',
      team: created.team.id,
      kind: 'handoff',
      summary: 'Attempt',
      evidence: 'None',
    }, { agent: rendererAgent, callId: 'ok-v0' }),
    { code: 'forbidden' },
  )

  // Admin records explicit verification evidence -> workflow_verified becomes verified
  const directorBot = h.runtime.snapshot().bots.find(b => b.name === 'Director')
  const directorAgent = h.agentsMap.get(directorBot.sessionId)
  const verified = JSON.parse(await teamTool.execute({
    action: 'record_verification',
    team: created.team.id,
    kind: 'handoff',
    summary: 'Verified Director to Renderer handoff',
    evidence: 'Task #W1 completed with rendered preview',
  }, { agent: directorAgent, callId: 'ok-v1' }))
  assert.equal(verified.workflow_verified.status, 'verified')
  assert.equal(verified.workflow_verified.records.length, 1)

  const httpRead = await h.runtime.handleHttpRequest({
    method: 'GET',
    subpath: `teams/${created.team.id}/readiness`,
  })
  assert.equal(httpRead.workflow_verified.status, 'verified')

  // Read-only secondary runtime blocks mutating blueprint actions and runProbes
  const origRO = h.runtime.scheduler.isReadOnly
  h.runtime.scheduler.isReadOnly = () => true
  try {
    await assert.rejects(
      () => h.runtime.handleHttpRequest({ method: 'POST', subpath: 'teams', body: { name: 'RO', members: [] } }),
      { code: 'readonly' },
    )
    await assert.rejects(
      () => h.runtime.handleHttpRequest({ method: 'POST', subpath: `teams/${created.team.id}/readiness/check` }),
      { code: 'readonly' },
    )
    await assert.rejects(
      () => h.runtime.handleHttpRequest({ method: 'POST', subpath: `teams/${created.team.id}/readiness/verify`, body: { summary: 'x', evidence: 'y' } }),
      { code: 'readonly' },
    )
  } finally {
    h.runtime.scheduler.isReadOnly = origRO
  }
})
