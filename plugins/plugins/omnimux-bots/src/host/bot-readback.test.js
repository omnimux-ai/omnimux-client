import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { buildBotProfileProjection, buildGroupReceipt } from './bot-readback.js'
import { createBotRuntime } from './index.js'

test('config readback returns enriched create/update/group receipts, full single-Bot details, HTTP parity, and redacts private Bots', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-readback-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const privDir = join(rootDir, 'priv')
  for (const d of [dshHome, wsDir, privDir]) mkdirSync(d, { recursive: true })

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
  const loopFiber = root.plugin({ name: 'test-loop-readback', inject: ['systemPrompt', 'tools'], apply() {} })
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
    get: name => (name === 'dshHome' ? dshHome : (name === 'omnimuxBotLlmBridge' ? bridge : undefined)),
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
      selectModel: async sel => ({ selected: sel }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({
    requestId: 'rb-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Coordinate team',
  })
  const mainAgent = agentsMap.get(mainBot.sessionId)
  const secretInstructions = 'Top secret private instructions that must never leak to another Bot.'
  const privBot = await runtime.run({
    requestId: 'rb-priv', action: 'createBot', name: 'Vault', workDir: privDir, private: true, role: 'Guard', instructions: secretInstructions,
  })
  await runtime.run({ requestId: 'rb-sec', action: 'saveSection', name: 'Ops Team' })
  const opsSec = runtime.snapshot().sections.find(s => s.name === 'Ops Team')

  const longInstructions = [
    'Line 1: Owns production build and release checklist.',
    `Line 2: ${'verify-all-assets '.repeat(12).trim()}`,
    'Line 3: Final sentinel TAIL_MARKER_FULL_INSTRUCTIONS.',
  ].join('\n')

  const createTool = root.tools.get('omnimux_bot_create', mainAgent)
  const updateTool = root.tools.get('omnimux_bot_update', mainAgent)
  const listTool = root.tools.get('omnimux_bot_list', mainAgent)
  const groupCreateTool = root.tools.get('omnimux_bot_group_create', mainAgent)

  // 1. omnimux_bot_create returns legacy line 1 plus complete applied config summary
  const createdReceipt = await createTool.execute({
    name: 'Builder',
    role: 'Build',
    instructions: longInstructions,
    section_id: opsSec.id,
    brief: 'Welcome aboard.',
  }, { agent: mainAgent, callId: 'rb-c1' })
  const builderBot = runtime.snapshot().bots.find(b => b.name === 'Builder')
  assert.ok(builderBot)
  const createdLines = createdReceipt.split('\n')
  assert.match(createdLines[0], new RegExp(`^Created Builder \\(${builderBot.id}\\)`))
  assert.match(createdReceipt, /Role: Build/)
  assert.match(createdReceipt, new RegExp(`Section: "Ops Team" \\[${opsSec.id}\\]`))
  assert.match(createdReceipt, new RegExp(`Instructions: ${longInstructions.length} chars`))
  assert.match(createdReceipt, /BriefSent: yes/)

  // 2. omnimux_bot_update returns line 1 plus applied fields
  const updatedReceipt = await updateTool.execute({
    bot_id: builderBot.id,
    role: 'Release',
    model: 'deepseek/deepseek-chat',
    effort: 'high',
  }, { agent: mainAgent, callId: 'rb-u1' })
  assert.match(updatedReceipt.split('\n')[0], new RegExp(`^Updated Builder \\(${builderBot.id}\\)\\.$`))
  assert.match(updatedReceipt, /Role: Release/)
  assert.match(updatedReceipt, /Model: deepseek\/deepseek-chat/)
  assert.match(updatedReceipt, /Effort: high/)
  assert.match(updatedReceipt, new RegExp(`Section: "Ops Team" \\[${opsSec.id}\\]`))

  // 3. Group create & update JSON receipts preserve base keys and add names/section/workDir/notice
  const groupCreated = JSON.parse(await groupCreateTool.execute({
    name: 'ReleaseSquad',
    members: ['Chief', 'Builder'],
    admin: 'Builder',
    section: opsSec.id,
    notice: 'Ship carefully',
  }, { agent: mainAgent, callId: 'rb-gc1' }))
  assert.equal(groupCreated.ok, true)
  assert.equal(groupCreated.name, 'ReleaseSquad')
  assert.deepEqual(groupCreated.members, [mainBot.botId, builderBot.id])
  assert.equal(groupCreated.admin, builderBot.id)
  assert.deepEqual(groupCreated.memberNames, { [mainBot.botId]: 'Chief', [builderBot.id]: 'Builder' })
  assert.equal(groupCreated.sectionId, opsSec.id)
  assert.equal(groupCreated.sectionName, 'Ops Team')
  assert.equal(groupCreated.notice, 'Ship carefully')

  const groupUpdateTool = root.tools.get('omnimux_bot_group_update', mainAgent)
  const groupUpdated = JSON.parse(await groupUpdateTool.execute({
    group: groupCreated.id,
    notice: 'Ship with checks',
  }, { agent: mainAgent, callId: 'rb-gu1' }))
  assert.equal(groupUpdated.notice, 'Ship with checks')
  assert.equal(groupUpdated.sectionId, opsSec.id)
  assert.equal(groupUpdated.memberNames[builderBot.id], 'Builder')

  // 4. Unfiltered list remains compact (truncates instructions to <= 100 chars)
  const listText = await listTool.execute({}, { agent: mainAgent, callId: 'rb-l1' })
  assert.equal(listText.includes('TAIL_MARKER_FULL_INSTRUCTIONS'), false)

  // 5. Filtered single-Bot lookup returns full un-truncated instructions and group membership
  const detailText = await listTool.execute({ bot: 'Builder' }, { agent: mainAgent, callId: 'rb-l2' })
  assert.match(detailText, new RegExp(`Section: "Ops Team" \\[${opsSec.id}\\]`))
  assert.match(detailText, /Role: Release|role: Release/)
  assert.match(detailText, /Groups: "ReleaseSquad" \([^)]*admin\)/)
  assert.match(detailText, new RegExp(`Instructions \\(${longInstructions.length} chars\\):`))
  assert.ok(detailText.includes('TAIL_MARKER_FULL_INSTRUCTIONS'))

  // 6. Private Bot lookup by another Bot stays strictly redacted
  const privDetailText = await listTool.execute({ bot: 'Vault' }, { agent: mainAgent, callId: 'rb-l3' })
  assert.match(privDetailText, /private Bot, closed to other Bots/)
  assert.equal(privDetailText.includes(secretInstructions), false)
  assert.equal(privDetailText.includes(privDir), false)
  assert.equal(privDetailText.includes('Instructions'), false)

  // 7. HTTP GET /bots/:id returns dual-delivery full projection (including user view of private Bot)
  const httpBuilder = await runtime.handleHttpRequest({ method: 'GET', subpath: `bots/${builderBot.id}` })
  assert.equal(httpBuilder.bot.redacted, false)
  assert.equal(httpBuilder.bot.id, builderBot.id)
  assert.equal(httpBuilder.bot.instructions, longInstructions)
  assert.equal(httpBuilder.bot.sectionId, opsSec.id)
  assert.equal(httpBuilder.bot.sectionName, 'Ops Team')
  assert.deepEqual(httpBuilder.bot.groups.map(g => ({ name: g.name, isAdmin: g.isAdmin })), [
    { name: 'ReleaseSquad', isAdmin: true },
  ])

  const httpBuilderByName = await runtime.handleHttpRequest({ method: 'GET', subpath: 'bots/%20builder%20' })
  assert.equal(httpBuilderByName.bot.id, builderBot.id)

  const httpPriv = await runtime.handleHttpRequest({ method: 'GET', subpath: `bots/${privBot.botId}` })
  assert.equal(httpPriv.bot.redacted, false)
  assert.equal(httpPriv.bot.instructions, secretInstructions)

  // Direct helper checks for not-found and redacted projection
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'GET', subpath: 'bots/non-existent-id' }),
    { code: 'not-found' },
  )
  const redacted = buildBotProfileProjection(
    { id: 'p1', name: 'Vault', role: 'Guard', private: true, instructions: 'secret', workDir: '/secret' },
    { sections: [], rooms: {} },
    { viewerBotId: 'other' },
  )
  assert.deepEqual(redacted, { redacted: true, id: 'p1', name: 'Vault', role: 'Guard', private: true })
  const roomReceipt = buildGroupReceipt(
    { id: 'r1', name: 'Squad', members: ['b1'], admin: 'b1', mode: 'admin', sectionId: 's1', notice: 'hi' },
    { bots: [{ id: 'b1', name: 'Alpha' }], sections: [{ id: 's1', name: 'Team' }] },
  )
  assert.equal(roomReceipt.sectionName, 'Team')
  assert.deepEqual(roomReceipt.memberNames, { b1: 'Alpha' })
  const roomReceiptFromMap = buildGroupReceipt(
    { id: 'r2', name: 'Squad2', members: ['b2'], admin: 'b2', mode: 'everyone' },
    { bots: { b2: { id: 'b2', name: 'Beta' } }, sections: [] },
  )
  assert.deepEqual(roomReceiptFromMap.memberNames, { b2: 'Beta' })
})
