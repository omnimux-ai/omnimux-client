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
import {
  auditSkillCapabilities,
  normalizeSkillMetadata,
  parseSkillFrontmatter,
} from './workspace-skills.js'

function writeSkillFile(root, folder, lines) {
  const dir = join(root, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), lines.join('\n') + '\n', 'utf8')
}

test('parseSkillFrontmatter and normalizeSkillMetadata parse optional capability arrays backward-compatibly', () => {
  const plain = normalizeSkillMetadata(parseSkillFrontmatter([
    '---',
    'name: plain-skill',
    'description: Legacy skill without capability fields.',
    '---',
    'Body.',
  ].join('\n')))
  assert.equal(plain.error, undefined)
  assert.equal('capabilities' in plain, false)

  const declared = normalizeSkillMetadata(parseSkillFrontmatter([
    '---',
    'name: render-pipeline',
    'description: Run declarative 3D render pipeline.',
    'requires_tools: [omnimux_bot_env, "render,export"]',
    'optional_tools:',
    '  - optional_preview',
    'requires_models:',
    '  - vendor/video-pro',
    'optional_models: [vendor/fast-preview]',
    'requires_env_profile: blender-lts',
    '---',
    'Guide.',
  ].join('\n')))
  assert.equal(declared.error, undefined)
  assert.deepEqual(declared.capabilities, {
    requires_tools: ['omnimux_bot_env', 'render,export'],
    optional_tools: ['optional_preview'],
    requires_models: ['vendor/video-pro'],
    optional_models: ['vendor/fast-preview'],
    requires_env_profile: 'blender-lts',
  })

  const boolEnv = normalizeSkillMetadata(parseSkillFrontmatter([
    '---',
    'name: env-any',
    'description: Needs any bound env profile.',
    'requires_env_profile: true',
    '---',
    'Body.',
  ].join('\n')))
  assert.deepEqual(boolEnv.capabilities, { requires_env_profile: true })

  const disabledEnv = normalizeSkillMetadata(parseSkillFrontmatter([
    '---',
    'name: env-none',
    'description: False env profile flag.',
    'requires_env_profile: false',
    '---',
    'Body.',
  ].join('\n')))
  assert.equal('capabilities' in disabledEnv, false)

  const commentedAndQuoted = normalizeSkillMetadata(parseSkillFrontmatter([
    '---',
    'name: comment-safe',
    'description: Handles YAML comments and quoted comma scalars.',
    'requires_tools: [tool_a, tool_b] # inline note',
    'optional_tools:',
    '  - tool_c # optional note',
    'requires_models: "acme/model,v1"',
    'requires_env_profile: "1"',
    '---',
    'Body.',
  ].join('\n')))
  assert.deepEqual(commentedAndQuoted.capabilities, {
    requires_tools: ['tool_a', 'tool_b'],
    optional_tools: ['tool_c'],
    requires_models: ['acme/model,v1'],
    requires_env_profile: '1',
  })
})

test('auditSkillCapabilities classifies available, missing_required, missing_optional, unchecked, and gates alternatives', () => {
  const skills = [
    { name: 'legacy', path: '/s/legacy/SKILL.md' },
    {
      name: 'blocked-skill',
      path: '/s/blocked/SKILL.md',
      capabilities: {
        requires_tools: ['blender_render'],
        requires_models: ['acme/video-gen-v2'],
        requires_env_profile: 'blender-lts',
      },
    },
    {
      name: 'degraded-skill',
      path: '/s/degraded/SKILL.md',
      capabilities: {
        requires_tools: ['omnimux_bot_list'],
        optional_tools: ['optional_hud'],
      },
    },
    {
      name: 'unchecked-skill',
      path: '/s/unchecked/SKILL.md',
      capabilities: {
        requires_tools: ['omnimux_bot_list'],
        requires_env_profile: true,
      },
    },
    {
      name: 'unbound-env-skill',
      path: '/s/unbound/SKILL.md',
      capabilities: {
        requires_env_profile: 'global-ready',
      },
    },
  ]

  const audit = auditSkillCapabilities(skills, {
    availableTools: ['omnimux_bot_list'],
    availableModels: [
      { ref: 'openai/gpt-image-1', id: 'gpt-image-1', name: 'GPT Image 1' },
    ],
    envProfiles: {
      'blender-lts': { id: 'blender-lts', name: 'Blender LTS', lastCheck: { status: 'failed' } },
      'p-unchecked': { id: 'p-unchecked', name: 'Pending Env', lastCheck: { status: 'unchecked' } },
      'global-ready': { id: 'global-ready', name: 'Global Ready', lastCheck: { status: 'ready' } },
    },
    boundEnvProfileIds: ['p-unchecked'],
    alternatives: {
      blender_render: [{ label: 'Cloud Render Service', modelId: 'cloud/render-v1' }],
      'acme/video-gen-v2': [
        { label: 'Same Model Bad Alt', modelId: 'acme/video-gen-v2' },
        { label: 'Valid Alt', modelId: 'openai/gpt-image-1' },
      ],
    },
  })

  assert.equal(audit.declaredCount, 4)
  assert.equal(audit.readyCount, 1)
  assert.equal(audit.degradedCount, 1)
  assert.equal(audit.uncheckedCount, 1)
  assert.equal(audit.blockedCount, 2)
  assert.equal(audit.hasBlocked, true)

  const blocked = audit.skills.find(s => s.name === 'blocked-skill')
  assert.equal(blocked.status, 'blocked')
  assert.deepEqual(
    blocked.missingRequired.map(c => `${c.kind}:${c.name}:${c.status}`),
    [
      'tool:blender_render:missing_required',
      'model:acme/video-gen-v2:missing_required',
      'env_profile:blender-lts:missing_required',
    ],
  )
  assert.equal(blocked.alternatives.length, 2)
  const toolAlt = blocked.alternatives.find(a => a.kind === 'tool')
  assert.equal(toolAlt.modelId, 'cloud/render-v1')
  assert.equal(toolAlt.advisoryOnly, true)
  assert.equal(toolAlt.requiresUserApproval, true)
  assert.equal(toolAlt.mayIncurCost, true)
  const modelAlt = blocked.alternatives.find(a => a.kind === 'model')
  assert.equal(modelAlt.requested, 'acme/video-gen-v2')
  assert.equal(modelAlt.modelId, 'openai/gpt-image-1')
  assert.notEqual(modelAlt.modelId, modelAlt.requested)
  assert.equal(modelAlt.advisoryOnly, true)
  assert.equal(modelAlt.requiresUserApproval, true)
  assert.equal(modelAlt.mayIncurCost, true)

  const unbound = audit.skills.find(s => s.name === 'unbound-env-skill')
  assert.equal(unbound.status, 'blocked')
  assert.equal(unbound.missingRequired[0].reason, 'env-profile-not-bound')

  const degraded = audit.skills.find(s => s.name === 'degraded-skill')
  assert.equal(degraded.status, 'degraded')
  assert.equal(degraded.missingOptional[0].status, 'missing_optional')

  const unchecked = audit.skills.find(s => s.name === 'unchecked-skill')
  assert.equal(unchecked.status, 'unchecked')
  assert.equal(unchecked.unchecked[0].kind, 'env_profile')

  const unknownAvail = auditSkillCapabilities([skills[2]], {})
  assert.equal(unknownAvail.skills[0].status, 'unchecked')
  assert.equal(unknownAvail.skills[0].unchecked.length, 2)

  // Raw model availability error keeps distinct reason from bridge absence
  const errAudit = auditSkillCapabilities([skills[1]], {
    availableTools: ['blender_render'],
    modelAvailabilityError: 'bridge timeout',
  })
  assert.equal(errAudit.skills[0].unchecked.find(c => c.kind === 'model')?.reason, 'model-availability-error')
})

test('workspace_skills and team readiness isolate per-member scopes and handle partial/failing bridges', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-cap-iso-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const mainOnlySkillRoot = join(rootDir, 'main-only-skill')
  const envSkillRoot = join(rootDir, 'env-skill')
  const binDir = join(rootDir, 'bin')
  for (const d of [dshHome, wsDir, mainOnlySkillRoot, envSkillRoot, binDir]) mkdirSync(d, { recursive: true })
  const probeBin = join(binDir, 'ok-bin')
  writeFileSync(probeBin, '#!/bin/sh\necho "OK 1.0"\n', 'utf8')
  chmodSync(probeBin, 0o755)
  writeSkillFile(mainOnlySkillRoot, 'admin-tool-skill', [
    '---',
    'name: admin-tool-skill',
    'description: Requires a Main-only tool.',
    'requires_tools: [omnimux_bot_create]',
    '---',
    'Guide.',
  ])
  writeSkillFile(envSkillRoot, 'needs-env-skill', [
    '---',
    'name: needs-env-skill',
    'description: Needs a bound ready env profile.',
    'requires_env_profile: true',
    '---',
    'Guide.',
  ])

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
  const loopFiber = root.plugin({ name: 'test-loop-cap-iso', inject: ['systemPrompt', 'tools'], apply() {} })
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
  const warnings = []
  let bridgeMode = 'partial'
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [], snapshotEvents: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
        session, ctx: scope.ctx, cancel() {}, whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }
  let savedState
  const fakeCtx = {
    get: name => {
      if (name === 'dshHome') return dshHome
      if (name === 'systemPrompt') return root.systemPrompt
      if (name === 'omnimuxBotLlmBridge') {
        if (bridgeMode === 'partial') return {}
        if (bridgeMode === 'throw') return { listSelectableModels: async () => { throw new Error('boom') } }
      }
      return undefined
    },
    systemPrompt: root.systemPrompt,
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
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
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {}, cancel: async () => {}, prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  const main = await runtime.run({ requestId: 'iso-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const worker = await runtime.run({ requestId: 'iso-w', action: 'createBot', name: 'Worker', workspaceId: 'ws-1', role: 'Maker', instructions: 'Make', skillDirs: [mainOnlySkillRoot] })
  const envLessWorker = await runtime.run({ requestId: 'iso-w2', action: 'createBot', name: 'EnvLess', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops', skillDirs: [envSkillRoot] })
  const envSaved = await runtime.handleHttpRequest({
    method: 'POST', subpath: 'env-profiles',
    body: { id: 'env-a', name: 'Env A', probes: [{ id: 'p1', label: 'OK', kind: 'binary', target: probeBin, versionArgs: [], expectedSubstr: 'OK' }] },
  })
  await runtime.handleHttpRequest({ method: 'POST', subpath: `env-profiles/${envSaved.envProfile.id}/check`, body: {} })
  await runtime.run({ requestId: 'iso-bind-main', action: 'updateBot', botId: main.botId, envProfileId: envSaved.envProfile.id })

  const mainAgent = agentsMap.get(main.sessionId)
  const skillsTool = root.tools.get('omnimux_bot_workspace_skills', mainAgent)
  // Main Bot inspecting worker must NOT audit worker skills against Main's omnimux_bot_create tool
  const inspectWorker = await skillsTool.execute({ bot: worker.botId }, { agent: mainAgent, callId: 'iso-1' })
  assert.match(inspectWorker, /admin-tool-skill \[bot-linked, blocked\]/)
  assert.match(inspectWorker, /missing_required tool:omnimux_bot_create/)

  // Offline worker must be reported as unchecked, not audited against Main's live tools
  agentsMap.delete(worker.sessionId)
  const inspectOffline = await skillsTool.execute({ bot: worker.botId }, { agent: mainAgent, callId: 'iso-2' })
  assert.match(inspectOffline, /admin-tool-skill \[bot-linked, unchecked\]/)

  // Team readiness must NOT bleed Main's env profile to envLessWorker or Main's tools to offline worker
  const team = await runtime.handleHttpRequest({
    method: 'POST', subpath: 'teams',
    body: { name: 'IsoTeam', members: [main.botId, worker.botId, envLessWorker.botId], admin: main.botId },
  })
  assert.equal(team.readiness.env_ready.status, 'failed')
  const envLessAudit = team.readiness.env_ready.skillCapabilityAudit.skills.find(s => s.ownerId === envLessWorker.botId)
  assert.equal(envLessAudit.status, 'blocked')
  assert.equal(envLessAudit.missingRequired[0].reason, 'no-bound-env-profile')
  const offlineWorkerAudit = team.readiness.env_ready.skillCapabilityAudit.skills.find(s => s.ownerId === worker.botId)
  assert.equal(offlineWorkerAudit.status, 'unchecked')

  // Partial bridge object must NOT fabricate 0 models, and throwing bridge must log warning
  const modelSkillRoot = join(rootDir, 'model-skill')
  writeSkillFile(modelSkillRoot, 'needs-model', [
    '---',
    'name: needs-model',
    'description: Needs a model.',
    'requires_models: [acme/video-x]',
    '---',
    'Guide.',
  ])
  const partialScan = await skillsTool.execute({ path: modelSkillRoot }, { agent: mainAgent, callId: 'iso-3' })
  assert.match(partialScan, /needs-model \[bot-linked, unchecked\]/)
  assert.match(partialScan, /model-availability-unavailable/)

  bridgeMode = 'throw'
  const errScan = await skillsTool.execute({ path: modelSkillRoot }, { agent: mainAgent, callId: 'iso-4' })
  assert.match(errScan, /model-availability-error/)
  assert.ok(warnings.some(w => w.includes('skill audit model lookup failed')))
})

test('workspace_skills tool and team readiness enforce capability blocking without disturbing legacy skills', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-cap-audit-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const skillRoot = join(rootDir, 'skills')
  const plainSkillRoot = join(rootDir, 'plain-skills')
  const binDir = join(rootDir, 'bin')
  for (const d of [dshHome, wsDir, skillRoot, plainSkillRoot, binDir]) mkdirSync(d, { recursive: true })

  const probeBin = join(binDir, 'ok-bin')
  writeFileSync(probeBin, '#!/bin/sh\necho "OK 1.0"\n', 'utf8')
  chmodSync(probeBin, 0o755)

  writeSkillFile(plainSkillRoot, 'simple-guide', [
    '---',
    'name: simple-guide',
    'description: Legacy skill without capability fields.',
    '---',
    'Guide body.',
  ])

  writeSkillFile(skillRoot, 'studio-render', [
    '---',
    'name: studio-render',
    'description: Needs specialized tool and model.',
    'requires_tools: [missing_specialized_tool]',
    'requires_models: [vendor/missing-video]',
    'requires_env_profile: true',
    '---',
    'Guide body.',
  ])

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
  const loopFiber = root.plugin({ name: 'test-loop-cap', inject: ['systemPrompt', 'tools'], apply() {} })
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
      if (name === 'omnimuxBotLlmBridge') {
        return {
          listSelectableModels: async () => [
            { ref: 'alt/cheaper-model', id: 'cheaper-model', name: 'Alt Model' },
          ],
        }
      }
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
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())

  const main = await runtime.run({ requestId: 'cap-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const worker = await runtime.run({ requestId: 'cap-worker', action: 'createBot', name: 'Worker', workspaceId: 'ws-1', role: 'Maker', instructions: 'Make', skillDirs: [skillRoot] })
  const envSaved = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'env-profiles',
    body: {
      id: 'env-ok',
      name: 'Verified Env',
      probes: [{ id: 'p1', label: 'OK Bin', kind: 'binary', target: probeBin, versionArgs: [], expectedSubstr: 'OK' }],
    },
  })
  const envProfile = envSaved.envProfile
  await runtime.handleHttpRequest({ method: 'POST', subpath: `env-profiles/${envProfile.id}/check`, body: {} })

  const mainAgent = agentsMap.get(main.sessionId)
  const skillsTool = root.tools.get('omnimux_bot_workspace_skills', mainAgent)
  const scanOutput = await skillsTool.execute({ bot: worker.botId }, { agent: mainAgent, callId: 'sk-1' })
  assert.match(scanOutput, /studio-render \[bot-linked, blocked\]/)
  assert.match(scanOutput, /Capability audit \(blocked: 1,/)
  assert.match(scanOutput, /missing_required tool:missing_specialized_tool/)
  assert.match(scanOutput, /missing_required model:vendor\/missing-video/)
  assert.match(scanOutput, /Advisory alternative \(requires user approval, may incur cost, modelId: alt\/cheaper-model\)/)

  // Team with blocked skill fails env_ready
  const blockedTeam = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'teams',
    body: {
      name: 'BlockedTeam',
      members: [main.botId, worker.botId],
      admin: main.botId,
      env_profile: envProfile.id,
    },
  })
  assert.equal(blockedTeam.readiness.env_ready.status, 'failed')
  assert.equal(blockedTeam.readiness.env_ready.blockedSkillCount, 1)
  assert.equal(blockedTeam.readiness.env_ready.skillCapabilityAudit.blockedCount, 1)

  // Team with plain legacy skill passes env_ready cleanly
  const plainWorker = await runtime.run({ requestId: 'cap-plain', action: 'createBot', name: 'PlainWorker', workspaceId: 'ws-1', role: 'Writer', instructions: 'Write', skillDirs: [plainSkillRoot] })
  const plainTeam = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'teams',
    body: {
      name: 'PlainTeam',
      members: [main.botId, plainWorker.botId],
      admin: main.botId,
      env_profile: envProfile.id,
    },
  })
  assert.equal(plainTeam.readiness.env_ready.status, 'ready')
  assert.equal(plainTeam.readiness.env_ready.blockedSkillCount, 0)
})
