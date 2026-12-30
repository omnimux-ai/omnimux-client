import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ToolsService, defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { createDomainGatedPromptText } from '../host-kit.js'
import * as expertToolScopePlugin from '../expert-tool-scope-plugin.js'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
// Compiled output lives in `plugins/plugins/omnimux-market/lib/tests/*.test.js`.
const PLUGINS_ROOT = resolve(THIS_DIR, '../../..')

const activationModuleUrl = new URL('../../../omnimux/src/tools/activation.js', import.meta.url).href
const mailboxModuleUrl = new URL('../../../omnimux/src/workbench/mailbox.js', import.meta.url).href

function makeTool(name: string, extraParamKeys: string[] = []) {
  const parameters: Record<string, { type: 'string'; description: string }> = {
    query: { type: 'string', description: `Query input for ${name}` },
  }
  for (const key of extraParamKeys) {
    parameters[key] = { type: 'string', description: `Parameter ${key} for ${name}` }
  }
  return defineTool({
    name,
    description: `Shipped OmniMux runtime tool ${name} providing domain operations.`,
    parameters,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          tool: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async () => ({ ok: true, tool: name }),
  })
}

function collectShippedManifestTools(): string[] {
  const out = new Set<string>()
  for (const dir of readdirSync(PLUGINS_ROOT).sort()) {
    const manifestPath = join(PLUGINS_ROOT, dir, 'dsh.manifest.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      capabilities?: { tools?: Array<string | { name?: string }> }
    }
    for (const entry of manifest.capabilities?.tools ?? []) {
      const name = typeof entry === 'string' ? entry : entry?.name
      if (name && name !== 'omnimux_activate_tools') out.add(name)
    }
  }
  return [...out].sort()
}

interface SimSessionView {
  header: {
    agentPreset?: string
    parentSession?: string
  }
  inheritedEventCount: number
  snapshotEvents: () => unknown[]
  seq: number
}

interface SimAgent {
  id: string
  ctx: Context
  session: {
    id: string
    header: {
      agentPreset?: string
      parentSession?: string
    }
    requestHeader: () => { tools: Array<{ name: string } | string> } | undefined
    readonlyView: () => SimSessionView
    nextSeq: () => number
  }
}

async function createRealActivationHarness() {
  const root = new Context()
  const sessionDataFiber = root.plugin(PersistedSessionDataService)
  await sessionDataFiber
  const projectionFiber = root.plugin(SessionProjectionRegistry)
  const systemPromptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await projectionFiber
  await systemPromptFiber
  await toolsFiber
  const registry = new NativeToolRegistry('omnimux-activation-test-root')
  const disposeRoot = root.tools.setRoot(registry)

  const liveAgents = new Map<string, SimAgent>()
  const presetByCtx = new WeakMap<Context, string>()

  const provide = root.provide.bind(root) as (name: string, value: unknown) => void
  provide('agentPresets', {
    composedPreset(agentCtx: Context) {
      return presetByCtx.get(agentCtx)
    },
  })
  provide('agents', {
    get: (id: string) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
  })

  return {
    root,
    liveAgents,
    presetByCtx,
    async dispose() {
      disposeRoot()
      await toolsFiber.dispose()
      await systemPromptFiber.dispose()
      await projectionFiber.dispose()
      await sessionDataFiber.dispose()
    },
  }
}

test('real Cordis + dsh-tools + dsh-system-prompt: omni-agent hides lazy domains on Turn 1, activates via all 4 channels, keeps concurrent/preset isolation, and cuts initial schema payload', async (t) => {
  const [{ mountToolActivationCoordinator, ACTIVATE_TOOLS_NAME, TOOL_DOMAINS_PROMPT_SECTION }, { createWorkbenchMailbox }] = await Promise.all([
    import(activationModuleUrl) as Promise<{
      mountToolActivationCoordinator: (ctx: object, deps?: object) => () => void
      ACTIVATE_TOOLS_NAME: string
      TOOL_DOMAINS_PROMPT_SECTION: { name: string; order: number }
    }>,
    import(mailboxModuleUrl) as Promise<{
      createWorkbenchMailbox: (deps?: object) => {
        updateViewport: (env: object) => { ok: boolean }
        getActiveView: (sessionId?: string) => { ok: boolean; uiContext?: object }
      }
    }>,
  ])

  const harness = await createRealActivationHarness()
  const { root, liveAgents, presetByCtx } = harness
  t.after(async () => { await harness.dispose() })

  const manifestTools = collectShippedManifestTools()
  assert.ok(manifestTools.length >= 100, `expected >= 100 shipped manifest tools, saw ${manifestTools.length}`)

  for (const name of manifestTools) {
    root.tools.register(makeTool(name, ['workspaceId', 'mode']))
  }

  // Register representative DSH built-in + external third-party MCP tools
  root.tools.register(
    defineTool({
      name: 'skill',
      description: 'Load a skill by name',
      parameters: { name: { type: 'string', required: true } },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: async (args) => ({ ok: true, loaded: args.name }),
    }),
  )
  root.tools.register(makeTool('read_file'))
  root.tools.register(makeTool('mcp__user_erp__query_inventory'))
  root.tools.register(makeTool('mcp__pibrowse__click'))

  const mailbox = createWorkbenchMailbox()
  const disposeCoordinator = mountToolActivationCoordinator(root, { mailbox })
  t.after(() => { disposeCoordinator() })

  const scopesToDispose: Array<{ dispose: () => Promise<void> | void }> = []
  t.after(async () => {
    for (const scope of scopesToDispose.reverse()) {
      await scope.dispose()
    }
  })

  function spawnAgent(opts: {
    sessionId: string
    presetId?: string
    parentKey?: object
    parentSession?: string
    declaredTools?: Array<{ name: string } | string>
  }): SimAgent {
    let seqCursor = 0
    const header = {
      agentPreset: opts.presetId,
      ...(opts.parentSession ? { parentSession: opts.parentSession } : {}),
    }
    const view: SimSessionView = {
      header,
      inheritedEventCount: 0,
      snapshotEvents: () => [],
      seq: 0,
    }
    const agent: SimAgent = {
      id: opts.sessionId,
      session: {
        id: opts.sessionId,
        header,
        requestHeader: () => (opts.declaredTools ? { tools: opts.declaredTools } : undefined),
        readonlyView: () => view,
        nextSeq: () => {
          const current = seqCursor
          seqCursor += 1
          view.seq = seqCursor
          return current
        },
      },
      ctx: undefined as unknown as Context,
    }
    const scope = createScope(root, agent, opts.parentKey ? { parent: opts.parentKey } : undefined)
    scopesToDispose.push(scope)
    agent.ctx = scope.ctx
    if (opts.presetId !== undefined) presetByCtx.set(agent.ctx, opts.presetId)
    liveAgents.set(agent.id, agent)
    ;(root as unknown as { emit: (ev: string, payload: unknown) => void }).emit('agent/created', { agent })
    return agent
  }

  // 1. Spawn omni-agent session 1, concurrent session 2, cordis Creator session, and ecom-visual-studio Market Expert
  const agent1 = spawnAgent({ sessionId: 'ses_omni_1', presetId: 'omni-agent' })
  const agent2 = spawnAgent({ sessionId: 'ses_omni_2', presetId: 'omni-agent' })
  const cordisAgent = spawnAgent({ sessionId: 'ses_cordis', presetId: 'cordis' })

  const expertPresetKey = { scope: 'preset:ecom-visual-studio' }
  const expertPresetScope = createScope(root, expertPresetKey)
  scopesToDispose.push(expertPresetScope)
  await expertPresetScope.ctx.plugin(expertToolScopePlugin, {
    presetId: 'ecom-visual-studio',
    allowedDomains: ['products', 'assets', 'inspiration', 'workflow', 'media_gen', 'viewer'],
  })
  const expertAgent = spawnAgent({
    sessionId: 'ses_expert_visual',
    presetId: 'ecom-visual-studio',
    parentKey: expertPresetKey,
  })

  // Register a domain-gated section for 'clip' to verify real DSH SystemPrompt gating end-to-end.
  const disposeClipPrompt = root.systemPrompt.section({
    name: 'clip:ops-gated-e2e',
    order: 55,
    text: createDomainGatedPromptText(root as { get?: (name: string) => unknown }, 'clip', 'CLIP_OPS_GATED_SENTINEL'),
  })

  // Measure real DSH ToolStep + SystemPrompt assembly on Turn 1 vs unmanaged cordis baseline
  const turn1Step = ToolStep.capture(root.tools, agent1 as never)
  const cordisStep = ToolStep.capture(root.tools, cordisAgent as never)

  const omniAssembly = await root.systemPrompt.assemble({
    scope: agent1,
    agent: agent1 as never,
    toolStep: turn1Step,
  } as never)
  const cordisAssembly = await root.systemPrompt.assemble({
    scope: cordisAgent,
    agent: cordisAgent as never,
    toolStep: cordisStep,
  } as never)
  const expertStep = ToolStep.capture(root.tools, expertAgent as never)
  const expertAssembly = await root.systemPrompt.assemble({
    scope: expertAgent,
    agent: expertAgent as never,
    toolStep: expertStep,
  } as never)

  // Before 'clip' is activated, omni-agent omits CLIP_OPS_GATED_SENTINEL while cordis keeps it.
  assert.equal(omniAssembly.sections.find((s) => s.name === 'clip:ops-gated-e2e')?.text ?? '', '')
  assert.equal(cordisAssembly.sections.find((s) => s.name === 'clip:ops-gated-e2e')?.text, 'CLIP_OPS_GATED_SENTINEL')

  const turn1ToolNames = new Set(omniAssembly.tools.map((t) => t.name))
  const cordisToolNames = new Set(cordisAssembly.tools.map((t) => t.name))

  const baselineChars = JSON.stringify(cordisAssembly.tools).length
  const turn1DomainSection = omniAssembly.sections.find((s) => s.name === TOOL_DOMAINS_PROMPT_SECTION.name)?.text ?? ''
  const turn1PayloadChars = JSON.stringify(omniAssembly.tools).length + turn1DomainSection.length

  t.diagnostic(
    `Turn-1 measured counts: baselineTools=${cordisToolNames.size} (${baselineChars} chars), ` +
    `omniAgentTurn1Tools=${turn1ToolNames.size} (${JSON.stringify(omniAssembly.tools).length} schema + ${turn1DomainSection.length} catalog = ${turn1PayloadChars} chars)`,
  )

  assert.ok(turn1ToolNames.size < cordisToolNames.size * 0.5, `expected >50% Turn-1 tool reduction (${turn1ToolNames.size} vs ${cordisToolNames.size})`)
  assert.ok(turn1PayloadChars < baselineChars * 0.5, `expected >50% Turn-1 char reduction (${turn1PayloadChars} vs ${baselineChars})`)

  // Verify always-on, Hub core utilities, native built-ins, and external MCP remain visible on Turn 1
  for (const visible of [
    ACTIVATE_TOOLS_NAME,
    'omnimux_catalog_search',
    'workbench_get_active_view',
    'workbench_open_tab',
    'display_file',
    'omnimux_bot_start_task',
    'omnimux_models_list',
    'omnimux_text_complete',
    'omnimux_page_fetch',
    'omnimux_jev_decision',
    'omnimux_speech_to_text',
    'skill',
    'read_file',
    'mcp__user_erp__query_inventory',
  ]) {
    assert.equal(turn1ToolNames.has(visible), true, `expected ${visible} visible on omni-agent Turn 1`)
  }

  // Lazy domain tools + mcp__pibrowse__* start hidden on Turn 1
  for (const hidden of [
    'clip_edit',
    'clip_export',
    'products_list',
    'workflow_run',
    'omnimux_image_submit',
    'omnimux_tiktok_video',
    'omnimux_publish_create',
    'social_accounts_list',
    'analytics_query_metrics',
    'mcp__pibrowse__click',
  ]) {
    assert.equal(turn1ToolNames.has(hidden), false, `expected ${hidden} hidden on omni-agent Turn 1`)
  }

  // cordis & market expert see empty omnimux:tool-domains section
  assert.ok(turn1DomainSection.includes('omnimux_activate_tools'))
  assert.equal(cordisAssembly.sections.find((s) => s.name === TOOL_DOMAINS_PROMPT_SECTION.name)?.text ?? '', '')
  assert.equal(expertAssembly.sections.find((s) => s.name === TOOL_DOMAINS_PROMPT_SECTION.name)?.text ?? '', '')

  // 2. Calling a hidden lazy tool in Step 1 fails with UNKNOWN_TOOL; calling omnimux_activate_tools unlocks clip on Step 2
  const hiddenExec = await root.tools.execute({
    calls: [{ type: 'tool-call', id: 'call_hidden_1' as never, name: 'clip_edit', arguments: '{}' }],
    signal: new AbortController().signal,
    agent: agent1 as never,
    toolStep: turn1Step,
  })
  assert.equal(hiddenExec.results[0].result.isError, true)
  assert.equal(hiddenExec.results[0].result.error?.info?.code, 'UNKNOWN_TOOL')

  const activateExec = await root.tools.execute({
    calls: [{
      type: 'tool-call',
      id: 'call_activate_1' as never,
      name: ACTIVATE_TOOLS_NAME,
      arguments: JSON.stringify({ domains: ['clip'] }),
    }],
    signal: new AbortController().signal,
    agent: agent1 as never,
    toolStep: turn1Step,
  })
  assert.equal(activateExec.results[0].result.isError, false)

  const step2Agent1 = ToolStep.capture(root.tools, agent1 as never)
  assert.ok(step2Agent1.declarations.some((d) => d.name === 'clip_edit'), 'Step 2 ToolStep must expose clip_edit')
  const omniStep2Assembly = await root.systemPrompt.assemble({
    scope: agent1,
    agent: agent1 as never,
    toolStep: step2Agent1,
  } as never)
  assert.equal(omniStep2Assembly.sections.find((s) => s.name === 'clip:ops-gated-e2e')?.text, 'CLIP_OPS_GATED_SENTINEL')
  disposeClipPrompt()
  const clipExec = await root.tools.execute({
    calls: [{ type: 'tool-call', id: 'call_clip_2' as never, name: 'clip_edit', arguments: '{}' }],
    signal: new AbortController().signal,
    agent: agent1 as never,
    toolStep: step2Agent1,
  })
  assert.equal(clipExec.results[0].result.isError, false)

  // Concurrent agent2 remains isolated
  const stepAgent2 = ToolStep.capture(root.tools, agent2 as never)
  assert.equal(stepAgent2.declarations.some((d) => d.name === 'clip_edit'), false)

  // 3. Live workbench viewport + virtual ref unlocks workflow/media_gen/assets/products/inspiration on agent1
  mailbox.updateViewport({
    schemaVersion: 1,
    ok: true,
    capturedAt: Date.now(),
    sessionId: agent1.id,
    surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
    attachedContextText: 'Analyze @inspiration/vid_1',
  })
  const afterViewportStep = ToolStep.capture(root.tools, agent1 as never)
  for (const name of ['clip_edit', 'workflow_run', 'omnimux_image_submit', 'assets_list', 'products_list', 'inspiration_search']) {
    assert.ok(afterViewportStep.declarations.some((d) => d.name === name), `expected ${name} visible after viewport update`)
  }

  // 4. Real ToolsService.execute('skill') fires tools/result -> unlocks social_data, analytics, publish_accounts on agent2
  const skillExec = await root.tools.execute({
    calls: [{
      type: 'tool-call',
      id: 'call_skill_1' as never,
      name: 'skill',
      arguments: JSON.stringify({ name: 'tiktok-growth' }),
    }],
    signal: new AbortController().signal,
    agent: agent2 as never,
    toolStep: stepAgent2,
  })
  assert.equal(skillExec.results[0].result.isError, false)

  // session/event user/message (skill-invocation + @product virtual ref) on agent2
  ;(root as unknown as { emit: (ev: string, ...args: unknown[]) => void }).emit('session/event', agent2.session, {
    seq: agent2.session.nextSeq(),
    type: 'user/message',
    data: {
      source: { kind: 'skill-invocation', name: 'tiktok-selection-risk-audit' },
      content: 'Audit @product/sku_1 before launch',
    },
  })

  const afterSkillAgent2 = ToolStep.capture(root.tools, agent2 as never)
  for (const name of ['omnimux_tiktok_video', 'analytics_query_metrics', 'omnimux_publish_create', 'tiktok_selection_list_tasks', 'products_list', 'omnimux_image_submit']) {
    assert.ok(afterSkillAgent2.declarations.some((d) => d.name === name), `expected ${name} unlocked on agent2`)
  }
  assert.equal(afterSkillAgent2.declarations.some((d) => d.name === 'clip_edit'), false)

  // 5. Late tool registration reconciles automatically without recursive tools/change loop
  let changeEvents = 0
  const stopCount = (root as unknown as { on: (ev: string, fn: () => void) => () => void }).on('tools/change', () => { changeEvents += 1 })
  t.after(stopCount)
  const beforeChangeCount = changeEvents
  const unregisterLate = root.tools.register(makeTool('omnimux_inspiration_late_fetch'))
  t.after(unregisterLate)

  const lateStep1 = ToolStep.capture(root.tools, agent1 as never)
  const lateStep2 = ToolStep.capture(root.tools, agent2 as never)
  assert.equal(lateStep1.declarations.some((d) => d.name === 'omnimux_inspiration_late_fetch'), true)
  assert.equal(lateStep2.declarations.some((d) => d.name === 'omnimux_inspiration_late_fetch'), false)
  assert.ok(changeEvents - beforeChangeCount <= 12, `bounded tools/change reconciliation events (observed ${changeEvents - beforeChangeCount})`)

  // 6. Session resume & live subagent parentSession inheritance
  const resumedAgent = spawnAgent({
    sessionId: 'ses_resumed',
    presetId: 'omni-agent',
    declaredTools: [{ name: 'omnimux_publish_create' }],
  })
  const resumedStep = ToolStep.capture(root.tools, resumedAgent as never)
  assert.ok(resumedStep.declarations.some((d) => d.name === 'omnimux_publish_create'))
  assert.equal(resumedStep.declarations.some((d) => d.name === 'clip_edit'), false)

  const childAgent = spawnAgent({
    sessionId: 'ses_child_1',
    presetId: 'omni-agent',
    parentSession: agent1.id,
  })
  const childStep = ToolStep.capture(root.tools, childAgent as never)
  assert.ok(childStep.declarations.some((d) => d.name === 'clip_edit'), 'subagent inherits parent active clip domain')
  assert.ok(childStep.declarations.some((d) => d.name === 'workflow_run'), 'subagent inherits parent active workflow domain')

  // 7. agent-preset/selected switches omni-agent -> cordis cleanly and unlocks all tools
  presetByCtx.set(agent2.ctx, 'cordis')
  agent2.session.header.agentPreset = 'cordis'
  ;(root as unknown as { emit: (ev: string, ...args: unknown[]) => void }).emit('session/event', agent2.session, {
    seq: agent2.session.nextSeq(),
    type: 'agent-preset/selected',
    data: { agentPreset: 'cordis' },
  })
  assert.equal(ToolStep.capture(root.tools, agent2 as never).declarations.length, ToolStep.capture(root.tools, cordisAgent as never).declarations.length)

  // 8. ecom-visual-studio Market Expert keeps expertToolScopePlugin restrictions and cannot bypass via omnimux_activate_tools
  assert.equal(expertStep.declarations.some((d) => d.name === 'clip_export'), false)
  assert.equal(expertStep.declarations.some((d) => d.name === 'omnimux_publish_create'), false)
  assert.ok(expertStep.declarations.some((d) => d.name === 'products_list'))

  const expertBypassAttempt = await root.tools.execute({
    calls: [{
      type: 'tool-call',
      id: 'call_expert_pass' as never,
      name: ACTIVATE_TOOLS_NAME,
      arguments: JSON.stringify({ domains: ['clip', 'publish_accounts'] }),
    }],
    signal: new AbortController().signal,
    agent: expertAgent as never,
    toolStep: expertStep,
  })
  assert.equal(expertBypassAttempt.results[0].result.isError, false)
  const afterExpertStep = ToolStep.capture(root.tools, expertAgent as never)
  assert.equal(afterExpertStep.declarations.some((d) => d.name === 'clip_export'), false)
  assert.equal(afterExpertStep.declarations.some((d) => d.name === 'omnimux_publish_create'), false)
})
