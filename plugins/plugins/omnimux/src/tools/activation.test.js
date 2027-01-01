import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { WORKBENCH_OCCUPANTS } from '../workbench/contract.js'
import { createWorkbenchMailbox } from '../workbench/mailbox.js'
import {
  ACTIVATE_TOOLS_NAME,
  createImplicitActivationContext,
  formatImplicitActivationNotice,
  IMPLICIT_ACTIVATION_CONTEXT_FORM,
  IMPLICIT_ACTIVATION_CONTEXT_KIND,
  mountToolActivationCoordinator,
  TOOL_DOMAINS_PROMPT_SECTION,
} from './activation.js'
import {
  ALL_OMNIMUX_TOOL_DOMAINS,
  ALWAYS_ON_OMNI_AGENT_DOMAINS,
  computeOmniAgentDeniedTools,
  DOMAIN_CATALOG_SUMMARIES,
  extractDomainsFromDeclaredTools,
  formatToolDomainsPromptSection,
  LAZY_OMNI_AGENT_DOMAINS,
  MANAGED_DOMAIN_RULES,
  resolveDomainsForSkill,
  resolveDomainsForTabId,
  resolveDomainsForVirtualReferences,
  resolveManagedToolDomain,
} from './domains.js'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const PLUGINS_ROOT = resolve(THIS_DIR, '../../..')
const MARKET_DOMAINS_TS = join(PLUGINS_ROOT, 'omnimux-market', 'src', 'expert-tool-domains.ts')
const MARKET_DOMAINS_LIB = join(PLUGINS_ROOT, 'omnimux-market', 'lib', 'expert-tool-domains.js')

const INTENTIONALLY_UNMANAGED_HUB_UTILITIES = new Set([
  'omnimux_activate_tools',
  'omnimux_catalog_search',
  'omnimux_models_list',
  'omnimux_page_fetch',
  'omnimux_text_complete',
  'omnimux_jev_decision',
  'omnimux_speech_to_text',
])

function createCoordinatorHostHarness({ initialTools = [] } = {}) {
  const registeredTools = new Map()
  const promptSections = []
  const listeners = new Map()
  const liveAgents = new Map()
  const presetByAgentCtx = new WeakMap()

  for (const name of initialTools) {
    registeredTools.set(name, { name, description: `${name} mock`, parameters: { type: 'object', properties: {} } })
  }

  function emit(eventName, ...args) {
    for (const fn of [...(listeners.get(eventName) ?? [])]) {
      fn(...args)
    }
  }

  async function completeToolCall(exec, initialResult, { downstreamDecision = { kind: 'accept' }, onAfterPostExecute = undefined } = {}) {
    const chain = [...(listeners.get('tools/post-execute') ?? [])]
    const run = chain.reduceRight(
      (next, listener) => () => listener(exec, initialResult, next),
      async () => downstreamDecision,
    )
    const decision = await run()
    onAfterPostExecute?.(decision)
    if (decision.kind === 'accept') {
      assert.equal(
        Object.hasOwn(decision, 'content') && Object.hasOwn(decision, 'value'),
        false,
        'tools/post-execute accept decision must never set both content and value',
      )
    }
    const decisionContexts = decision.additionalContexts ?? []
    let finalResult
    if (decision.kind === 'block') {
      finalResult = {
        isError: true,
        content: decision.feedback,
        error: { message: 'blocked by policy' },
        ...(decisionContexts.length > 0 ? { additionalContexts: decisionContexts } : {}),
      }
    } else {
      const mergedContexts = [...(initialResult.additionalContexts ?? []), ...decisionContexts]
      if (Object.hasOwn(decision, 'value')) {
        if (initialResult.isError) {
          throw new TypeError('tools/post-execute cannot replace the value of a failed result')
        }
        finalResult = {
          isError: false,
          value: decision.value,
          ...(mergedContexts.length > 0 ? { additionalContexts: mergedContexts } : {}),
        }
      } else {
        finalResult = {
          ...initialResult,
          ...(decision.content !== undefined ? { content: decision.content } : {}),
          ...(mergedContexts.length > 0 ? { additionalContexts: mergedContexts } : {}),
        }
      }
    }
    if (exec.signal?.aborted && !finalResult.isError) {
      finalResult = {
        isError: true,
        content: [{ type: 'text', text: 'Error: tool aborted' }],
        error: { message: 'tool aborted', info: { name: 'AbortError', code: 'ABORTED' } },
        ...(finalResult.additionalContexts ? { additionalContexts: finalResult.additionalContexts } : {}),
      }
    }
    emit('tools/result', exec, finalResult)
    return { decision, finalResult }
  }

  function registerTool(def) {
    registeredTools.set(def.name, def)
    emit('tools/change')
    return () => {
      if (registeredTools.get(def.name) === def) {
        registeredTools.delete(def.name)
        emit('tools/change')
      }
    }
  }

  const bus = createHubEventBus()
  const sseEvents = []
  const unsubBus = bus.subscribe((ev) => sseEvents.push(ev))
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })

  const hostDisposers = [unsubBus]
  const ctx = {
    logger: { warn: () => {} },
    tools: {
      register: registerTool,
      definitions: () => [...registeredTools.values()],
    },
    systemPrompt: {
      section(spec) {
        promptSections.push(spec)
        return () => {
          const idx = promptSections.indexOf(spec)
          if (idx >= 0) promptSections.splice(idx, 1)
        }
      },
    },
    agents: {
      get: (id) => liveAgents.get(id),
      list: () => [...liveAgents.values()],
    },
    get(service) {
      if (service === 'agentPresets') {
        return {
          composedPreset(agentCtx) {
            return presetByAgentCtx.get(agentCtx)
          },
        }
      }
      return undefined
    },
    on(eventName, listener) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set())
      listeners.get(eventName).add(listener)
      return () => listeners.get(eventName)?.delete(listener)
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') hostDisposers.push(dispose)
      return () => dispose?.()
    },
  }

  function createAgent({ sessionId, presetId = 'omni-agent', parentSession = undefined, declaredTools = undefined } = {}) {
    const restrictions = []
    let restrictionCalls = 0
    const agentEffects = []

    const agentCtx = {
      tools: {
        restrict(filter) {
          restrictionCalls += 1
          const entry = {
            allow: filter.allow ? new Set(filter.allow) : null,
            deny: filter.deny ? new Set(filter.deny) : null,
          }
          restrictions.push(entry)
          emit('tools/change')
          return () => {
            const idx = restrictions.indexOf(entry)
            if (idx >= 0) {
              restrictions.splice(idx, 1)
              emit('tools/change')
            }
          }
        },
      },
      effect(factory) {
        const dispose = factory()
        if (typeof dispose === 'function') agentEffects.push(dispose)
        return () => {
          const idx = agentEffects.indexOf(dispose)
          if (idx >= 0) agentEffects.splice(idx, 1)
          dispose?.()
        }
      },
    }

    if (presetId !== undefined) presetByAgentCtx.set(agentCtx, presetId)

    const session = {
      id: sessionId,
      header: {
        agentPreset: presetId,
        ...(parentSession ? { parentSession } : {}),
      },
      requestHeader: () => (declaredTools ? { tools: declaredTools } : undefined),
    }

    const agent = {
      id: sessionId,
      ctx: agentCtx,
      session,
      setPreset(nextPreset) {
        presetByAgentCtx.set(agentCtx, nextPreset)
        session.header.agentPreset = nextPreset
        emit('session/event', session, { type: 'agent-preset/selected', data: { agentPreset: nextPreset } })
      },
      visibleToolNames() {
        return [...registeredTools.keys()]
          .filter((name) => restrictions.every((r) => (!r.allow || r.allow.has(name)) && (!r.deny || !r.deny.has(name))))
          .sort()
      },
      deniedToolNames() {
        const denied = new Set()
        for (const r of restrictions) {
          if (r.deny) {
            for (const name of r.deny) denied.add(name)
          }
        }
        return [...denied].sort()
      },
      getRestrictionCount: () => restrictionCalls,
      getActiveRestrictionsCount: () => restrictions.length,
    }

    liveAgents.set(sessionId, agent)
    emit('agent/created', { agent })
    return agent
  }

  function disposeAgent(agent) {
    liveAgents.delete(agent.id)
    emit('agent/disposed', { agent })
  }

  function disposeAll() {
    for (const d of hostDisposers.splice(0).reverse()) d()
  }

  return {
    ctx,
    mailbox,
    sseEvents,
    registeredTools,
    promptSections,
    listeners,
    registerTool,
    createAgent,
    disposeAgent,
    emit,
    completeToolCall,
    disposeAll,
  }
}

describe('OmniMux Tool Domain Taxonomy & Pure Helpers', () => {
  it('stays 1:1 aligned with omnimux-market expert-tool-domains.ts and classifies all shipped manifest tools', async () => {
    const marketSource = readFileSync(MARKET_DOMAINS_TS, 'utf8')
    const match = marketSource.match(/export const ALL_EXPERT_TOOL_DOMAINS[^=]*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/)
    assert.ok(match, 'ALL_EXPERT_TOOL_DOMAINS must exist in expert-tool-domains.ts')
    const marketDomainsFromTs = [...match[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1])
    assert.deepEqual([...ALL_OMNIMUX_TOOL_DOMAINS], marketDomainsFromTs)
    assert.equal(ALL_OMNIMUX_TOOL_DOMAINS.length, 18)
    assert.deepEqual([...ALWAYS_ON_OMNI_AGENT_DOMAINS], ['workbench', 'viewer', 'bots'])
    assert.equal(LAZY_OMNI_AGENT_DOMAINS.length, 15)
    for (const domain of LAZY_OMNI_AGENT_DOMAINS) {
      assert.ok(DOMAIN_CATALOG_SUMMARIES[domain], `DOMAIN_CATALOG_SUMMARIES must describe "${domain}"`)
    }

    const escaping = []
    const allManifestTools = []
    for (const dir of readdirSync(PLUGINS_ROOT).sort()) {
      const manifestPath = join(PLUGINS_ROOT, dir, 'dsh.manifest.json')
      if (!existsSync(manifestPath)) continue
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      for (const entry of manifest.capabilities?.tools ?? []) {
        const name = typeof entry === 'string' ? entry : entry?.name
        if (!name) continue
        allManifestTools.push(name)
        const domain = resolveManagedToolDomain(name)
        if (domain === null && !INTENTIONALLY_UNMANAGED_HUB_UTILITIES.has(name)) {
          escaping.push(`${dir}:${name}`)
        }
      }
    }
    assert.deepEqual(escaping, [], `Managed plugin tools escaping resolveManagedToolDomain: ${escaping.join(', ')}`)

    if (existsSync(MARKET_DOMAINS_LIB)) {
      const marketMod = await import(pathToFileURL(MARKET_DOMAINS_LIB).href)
      assert.deepEqual([...ALL_OMNIMUX_TOOL_DOMAINS], [...marketMod.ALL_EXPERT_TOOL_DOMAINS])
      assert.deepEqual(Object.keys(MANAGED_DOMAIN_RULES), Object.keys(marketMod.MANAGED_DOMAIN_RULES))
      for (const toolName of [
        ...allManifestTools,
        'mcp__pibrowse__navigate',
        'mcp__omnimux-social-browser__fury_click',
        'mcp__user_erp__query_inventory',
        'browser_playwright_eval',
        'video_ffmpeg_trim',
        'analytics_ga4_report',
        'custom_third_party_tool',
      ]) {
        assert.equal(
          resolveManagedToolDomain(toolName),
          marketMod.resolveManagedToolDomain(toolName),
          `domain mismatch for ${toolName}`,
        )
      }
    }
  })

  it('keeps formatToolDomainsPromptSection compact, deterministic, and free of middle-dot characters', () => {
    const first = formatToolDomainsPromptSection()
    const second = formatToolDomainsPromptSection()
    assert.equal(first, second)
    assert.equal(first.includes('\u00b7'), false, 'prompt section must never contain middle-dot')
    assert.ok(first.length <= 2000, `prompt section too large: ${first.length} chars`)
    for (const domain of LAZY_OMNI_AGENT_DOMAINS) {
      assert.ok(first.includes(`\`${domain}\``), `prompt section must list lazy domain ${domain}`)
    }
  })

  it('computes denied tools only for inactive lazy domains while preserving core, bots, viewer, workbench, and third-party tools', () => {
    const universe = [
      'omnimux_activate_tools',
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
      'browser_playwright_eval',
      'clip_edit',
      'clip_export',
      'products_list',
      'publish_submit',
      'mcp__omnimux-social-browser__fury_click',
    ]

    assert.deepEqual(computeOmniAgentDeniedTools(universe, []), [
      'clip_edit',
      'clip_export',
      'mcp__omnimux-social-browser__fury_click',
      'products_list',
      'publish_submit',
    ])

    assert.deepEqual(computeOmniAgentDeniedTools(universe, ['clip', 'pibrowse']), [
      'products_list',
      'publish_submit',
    ])

    // Always-on domain names passed directly never break computation and all-lazy removes every deny
    assert.deepEqual(computeOmniAgentDeniedTools(universe, LAZY_OMNI_AGENT_DOMAINS), [])
  })

  it('resolves workbench tabs (including canvas + active clip), virtual refs, skills, and requestHeader declared tools', () => {
    for (const tabId of WORKBENCH_OCCUPANTS) {
      const domains = resolveDomainsForTabId(tabId)
      assert.ok(domains.length > 0, `expected domain mapping for WORKBENCH_OCCUPANTS entry "${tabId}"`)
    }

    assert.deepEqual(resolveDomainsForTabId('omnimux-workflow:canvas'), ['workflow', 'media_gen', 'assets', 'products'])
    assert.deepEqual(
      resolveDomainsForTabId('omnimux-workflow:canvas', {
        surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        view: {
          extra: {
            workspaceId: 'ws_1',
            clip: { mode: 'canvas', workspaceId: 'ws_1', nodeId: 'node_clip', projectId: 'proj_1' },
          },
        },
      }),
      ['workflow', 'media_gen', 'assets', 'products', 'clip'],
    )
    assert.deepEqual(resolveDomainsForTabId('omnimux:media-viewer'), ['media_gen'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-products:library'), ['products'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-influencer:workbench'), ['influencer', 'media_gen', 'assets'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-tiktok-selection:workbench'), ['tiktok_selection', 'products', 'social_data'])
    assert.deepEqual(resolveDomainsForTabId('omnimux:asset-hub'), ['assets', 'products', 'inspiration', 'media_gen'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-workflow:app'), ['workflow', 'media_gen', 'assets', 'products'])
    assert.deepEqual(resolveDomainsForTabId('unknown:tab'), [])

    assert.deepEqual(resolveDomainsForVirtualReferences('Compare @inspiration/v_1.mp4 with @asset/hero_2 and @product/sku_3.'), [
      'inspiration',
      'media_gen',
      'assets',
      'products',
    ])
    assert.deepEqual(resolveDomainsForVirtualReferences('Check @产品/降噪耳机 and @角色/林晓 and @assets/a_1 and @products/p_1.json and @materials/trending/t_1.mp4'), [
      'products',
      'media_gen',
      'assets',
      'inspiration',
    ])
    assert.deepEqual(resolveDomainsForVirtualReferences('Review @"/Users/demo/clip 01.mp4"'), ['media_gen'])
    assert.deepEqual(resolveDomainsForVirtualReferences('Use @materials/templates/tpl-123.tpl'), ['inspiration'])
    assert.deepEqual(resolveDomainsForVirtualReferences('plain text without unified refs'), [])

    assert.deepEqual(resolveDomainsForSkill('  Clip-Craft '), ['clip', 'media_gen'])
    assert.deepEqual(resolveDomainsForSkill('app-social-video'), ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen', 'social_data', 'analytics'])
    assert.deepEqual(resolveDomainsForSkill('narrative-film-director'), ['assets', 'workflow', 'clip', 'media_gen'])
    assert.deepEqual(resolveDomainsForSkill('talking-head-video'), ['assets', 'workflow', 'clip', 'media_gen'])
    assert.deepEqual(resolveDomainsForSkill('global-ad-localizer'), ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen', 'social_data'])
    assert.deepEqual(resolveDomainsForSkill('ugc-ad-en'), ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen'])
    assert.deepEqual(resolveDomainsForSkill('viral-slideshow-v2'), ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen'])
    assert.deepEqual(resolveDomainsForSkill('omnimux-ecom-custom'), ['products', 'social_data'])
    assert.deepEqual(resolveDomainsForSkill('totally-unrelated-skill'), [])

    // Every skill declared in plugins/presets/omni-agent/skills.json maps to non-empty lazy domains
    const presetSkillsPath = resolve(PLUGINS_ROOT, '..', 'presets', 'omni-agent', 'skills.json')
    const presetSkills = JSON.parse(readFileSync(presetSkillsPath, 'utf8')).skills
    assert.ok(Array.isArray(presetSkills) && presetSkills.length >= 30)
    for (const entry of presetSkills) {
      const domains = resolveDomainsForSkill(entry.slug)
      assert.ok(domains.length > 0, `preset skill "${entry.slug}" must map to at least one lazy domain`)
    }

    assert.deepEqual(
      extractDomainsFromDeclaredTools([
        'workbench_open_tab',
        { name: 'display_file' },
        { name: 'omnimux_bot_delegate' },
        { name: 'omnimux_activate_tools' },
        { name: 'clip_edit' },
        'clip_export',
        { name: 'omnimux_tiktok_video' },
      ]),
      ['clip', 'social_data'],
    )
  })
})

describe('OmniMux Tool Activation Coordinator', () => {
  it('registers compact omnimux_activate_tools tool and validates empty/invalid args per execution-guard', async () => {
    const h = createCoordinatorHostHarness({ initialTools: ['products_list', 'clip_edit'] })
    const dispose = mountToolActivationCoordinator(h.ctx, { mailbox: h.mailbox })

    const activateTool = h.registeredTools.get(ACTIVATE_TOOLS_NAME)
    assert.ok(activateTool, 'omnimux_activate_tools must be registered')
    assert.ok(
      JSON.stringify(activateTool.parameters).length <= 1500,
      `omnimux_activate_tools parameter schema too large: ${JSON.stringify(activateTool.parameters).length}`,
    )
    assert.equal(typeof activateTool.output?.render, 'function')

    const emptyRes = await activateTool.execute({ domains: [] }, {})
    assert.equal(emptyRes.ok, false)
    assert.equal(emptyRes.error, 'domains-required')
    assert.deepEqual(emptyRes.availableDomains, [...LAZY_OMNI_AGENT_DOMAINS])

    const unscopedRes = await activateTool.execute({ domains: ['clip'] }, {})
    assert.equal(unscopedRes.ok, true)
    assert.equal(unscopedRes.mode, 'unscoped')

    dispose()
    h.disposeAll()
    assert.equal(h.registeredTools.has(ACTIVATE_TOOLS_NAME), false)
  })

  it('activates domains on demand across all 4 triggers, isolates concurrent sessions, preserves monotonicity, and leaves non-omni-agent presets untouched', async () => {
    const h = createCoordinatorHostHarness({
      initialTools: [
        'workbench_get_active_view',
        'workbench_open_tab',
        'display_file',
        'omnimux_bot_start_task',
        'omnimux_models_list',
        'skill',
        'mcp__user_erp__query_inventory',
        'products_list',
        'assets_list',
        'inspiration_list',
        'workflow_run',
        'clip_edit',
        'clip_export',
        'omnimux_image_submit',
        'publish_submit',
        'social_accounts_list',
        'analytics_get_summary',
        'omnimux_tiktok_video',
      ],
    })
    const dispose = mountToolActivationCoordinator(h.ctx, { mailbox: h.mailbox })
    const activateTool = h.registeredTools.get(ACTIVATE_TOOLS_NAME)

    // 1. Create two concurrent omni-agent sessions + one cordis session + one market expert session
    const agentA = h.createAgent({ sessionId: 'ses_a', presetId: 'omni-agent' })
    const agentB = h.createAgent({ sessionId: 'ses_b', presetId: 'omni-agent' })
    const cordisAgent = h.createAgent({ sessionId: 'ses_cordis', presetId: 'cordis' })
    const marketAgent = h.createAgent({ sessionId: 'ses_market', presetId: 'ecom-visual-studio' })

    // Turn 1: agentA and agentB hide lazy domains while keeping core + bots + viewer + workbench + third-party MCP
    for (const kept of [
      'omnimux_activate_tools',
      'workbench_get_active_view',
      'workbench_open_tab',
      'display_file',
      'omnimux_bot_start_task',
      'omnimux_models_list',
      'skill',
      'mcp__user_erp__query_inventory',
    ]) {
      assert.ok(agentA.visibleToolNames().includes(kept), `expected ${kept} to remain visible on omni-agent`)
    }
    assert.equal(agentA.visibleToolNames().includes('clip_edit'), false)
    assert.equal(agentA.visibleToolNames().includes('products_list'), false)
    assert.equal(cordisAgent.getActiveRestrictionsCount(), 0)
    assert.equal(marketAgent.getActiveRestrictionsCount(), 0)
    assert.ok(cordisAgent.visibleToolNames().includes('clip_edit'))

    // Prompt section visibility: shown for budget probe (scope undefined) & omni-agent, empty for cordis & market expert
    const section = h.promptSections.find((s) => s.name === TOOL_DOMAINS_PROMPT_SECTION.name)
    assert.ok(section)
    assert.equal(section.order, 35)
    assert.ok(section.text(undefined).includes('omnimux_activate_tools'))
    assert.ok(section.text({ scope: agentA }).includes('`clip`'))
    assert.equal(section.text({ scope: cordisAgent }), '')
    assert.equal(section.text({ scope: marketAgent }), '')

    // Non-omni-agent calls to omnimux_activate_tools return passthrough without modifying scope restrictions
    const passRes = await activateTool.execute({ domains: ['clip'] }, { agent: cordisAgent })
    assert.equal(passRes.ok, true)
    assert.equal(passRes.mode, 'passthrough')
    assert.equal(cordisAgent.getActiveRestrictionsCount(), 0)

    // 2. Trigger A (Explicit omnimux_activate_tools) unlocks clip on agentA ONLY
    const actClipRes = await activateTool.execute({ domains: ['clip', 'not_a_domain'] }, { agent: agentA })
    assert.equal(actClipRes.ok, true)
    assert.equal(actClipRes.mode, 'activated')
    assert.deepEqual(actClipRes.newlyActivated, ['clip'])
    assert.deepEqual(actClipRes.alreadyActive, [])
    assert.deepEqual(actClipRes.unknownDomains, ['not_a_domain'])
    assert.deepEqual(actClipRes.addedTools, ['clip_edit', 'clip_export'])
    assert.equal(actClipRes.nextStepReady, true)
    assert.ok(agentA.visibleToolNames().includes('clip_edit'))
    assert.equal(agentB.visibleToolNames().includes('clip_edit'), false, 'concurrent session B must stay isolated')

    // 3. Trigger B (Live mailbox viewport + panelOpen false vs true + zero SSE emissions)
    const sseBefore = h.sseEvents.length
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_a',
      surface: { tabId: 'omnimux-analytics:library', panelOpen: false },
      attachedContextText: 'Inspect @inspiration/ref_9.mp4',
    })
    assert.equal(h.sseEvents.length, sseBefore, 'updateViewport must not emit hubEvents SSE traffic')
    assert.equal(agentA.visibleToolNames().includes('analytics_get_summary'), false, 'collapsed tab must not activate analytics')
    assert.equal(agentA.visibleToolNames().includes('inspiration_list'), true, 'virtual ref still activates inspiration')
    assert.equal(agentA.visibleToolNames().includes('omnimux_image_submit'), true, 'virtual ref activates media_gen')
    assert.equal(agentA.visibleToolNames().includes('clip_edit'), true, 'monotonic-add retains clip')

    // Opening panel with omnimux-assets:library keeps earlier clip + inspiration and adds assets
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_a',
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })
    assert.equal(agentA.visibleToolNames().includes('assets_list'), true)
    assert.equal(agentA.visibleToolNames().includes('clip_edit'), true)

    // 4. Trigger C (tools/result for skill + workbench_open_tab respecting applied !== false, plus session/event)
    h.emit('tools/result', { agent: agentB, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-clip:studio' } }, { isError: false, value: { applied: false, code: 'user-denied' } })
    assert.equal(agentB.visibleToolNames().includes('clip_edit'), false, 'rejected workbench_open_tab must not activate domain')

    h.emit('tools/result', { agent: agentB, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-social:workbench' } }, { isError: false, value: { applied: true, code: 'opened' } })
    assert.equal(agentB.visibleToolNames().includes('social_accounts_list'), true)
    assert.equal(agentB.visibleToolNames().includes('publish_submit'), true)

    h.emit('tools/result', { agent: agentB, name: 'skill', arguments: { name: 'products-physical-import' } }, { isError: false, value: {} })
    assert.equal(agentB.visibleToolNames().includes('products_list'), true)

    // session/event user/message with skill-invocation and @asset ref (string and text block array)
    h.emit('session/event', agentB.session, {
      type: 'user/message',
      data: {
        source: { kind: 'skill-invocation', name: 'workflow-video-deconstruct' },
        content: [{ type: 'text', text: 'Use @asset/char_5 on this' }],
      },
    })
    assert.equal(agentB.visibleToolNames().includes('workflow_run'), true)
    assert.equal(agentB.visibleToolNames().includes('assets_list'), true)

    // 5. Late tool registration reconciles automatically; re-entrant restrict does not loop
    const unregisterLate = h.registerTool({ name: 'omnimux_publish_draft_v2', description: 'late', parameters: { type: 'object', properties: {} } })
    const unregisterThirdParty = h.registerTool({ name: 'custom_third_party_tool', description: 'third-party', parameters: { type: 'object', properties: {} } })
    assert.equal(agentA.visibleToolNames().includes('omnimux_publish_draft_v2'), false)
    assert.equal(agentA.visibleToolNames().includes('custom_third_party_tool'), true)
    assert.equal(agentB.visibleToolNames().includes('omnimux_publish_draft_v2'), true)
    unregisterThirdParty()
    unregisterLate()

    // 6. Trigger D (Session resume via requestHeader().tools + live subagent parentSession inheritance)
    const resumedAgent = h.createAgent({
      sessionId: 'ses_resumed',
      presetId: 'omni-agent',
      declaredTools: [{ name: 'publish_submit' }, 'display_file'],
    })
    assert.equal(resumedAgent.visibleToolNames().includes('publish_submit'), true)
    assert.equal(resumedAgent.visibleToolNames().includes('clip_edit'), false)

    const childAgent = h.createAgent({
      sessionId: 'ses_child',
      presetId: 'omni-agent',
      parentSession: 'ses_a',
    })
    assert.equal(childAgent.visibleToolNames().includes('clip_edit'), true, 'subagent inherits parent active domains')
    assert.equal(childAgent.visibleToolNames().includes('assets_list'), true)
    assert.equal(childAgent.visibleToolNames().includes('publish_submit'), false)

    // 7. Activating 'all' unlocks all 15 lazy domains and lifts restrictions cleanly
    const allRes = await activateTool.execute({ domains: ['all'] }, { agent: childAgent })
    assert.equal(allRes.ok, true)
    assert.equal(childAgent.getActiveRestrictionsCount(), 0)
    assert.equal(childAgent.visibleToolNames().includes('publish_submit'), true)

    // 8. agent-preset/selected on session detaches restrictions cleanly and re-attaches when returning
    agentA.setPreset('ecom-visual-studio')
    assert.equal(agentA.getActiveRestrictionsCount(), 0)
    assert.equal(section.text({ scope: agentA }), '')
    agentA.setPreset('omni-agent')
    assert.ok(agentA.getActiveRestrictionsCount() > 0)
    assert.equal(agentA.visibleToolNames().includes('publish_submit'), false)

    // 9. Clean disposal tears down restrictions and prompt section
    h.disposeAgent(agentB)
    assert.equal(agentB.getActiveRestrictionsCount(), 0)
    dispose()
    h.disposeAll()
    assert.equal(agentA.getActiveRestrictionsCount(), 0)
    assert.equal(h.registeredTools.has(ACTIVATE_TOOLS_NAME), false)
    assert.equal(h.promptSections.length, 0)
  })

  it('attaches collapsed activation notice on implicit skill and workbench_open_tab unlocks without duplicates', async () => {
    const sampleTools = [
      'display_file',
      'workbench_get_active_view',
      'workbench_open_tab',
      'products_list',
      'products_get',
      'assets_list',
      'assets_create',
      'clip_list',
      'clip_edit',
      'workflow_list',
      'workflow_run',
      'omnimux_image_submit',
      'omnimux_social_data',
      'omnimux_tiktok_posts',
      'social_accounts_list',
      'publish_submit',
      'analytics_get_summary',
      'skillhub_search',
      'inspiration_search',
    ]
    const h = createCoordinatorHostHarness({ initialTools: sampleTools })
    const dispose = mountToolActivationCoordinator(h.ctx, { mailbox: h.mailbox })

    // System prompt documents implicit auto-activation clearly.
    const catalog = formatToolDomainsPromptSection()
    assert.ok(catalog.includes('workbench_open_tab'))
    assert.ok(catalog.includes('skill'))
    assert.ok(catalog.includes('activation notice'))
    assert.equal(catalog.includes('·'), false)

    // Helper checks DSH UserMessage / ui-chat NoticeBody contract (form: 'notice' requires bounded summary).
    const assertNoticeMessage = (msg, { trigger, expectedDomains, expectedCount }) => {
      assert.equal(Object.isFrozen(msg), true)
      assert.equal(Object.isFrozen(msg.source), true)
      assert.equal(Object.isFrozen(msg.source.domains), true)
      assert.equal(Object.isFrozen(msg.content), true)
      assert.equal(Object.isFrozen(msg.content[0]), true)
      assert.equal(msg.role, 'user')
      assert.match(msg.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      assert.equal(msg.source.kind, IMPLICIT_ACTIVATION_CONTEXT_KIND)
      assert.notEqual(msg.source.kind, 'user')
      assert.equal(msg.source.form, IMPLICIT_ACTIVATION_CONTEXT_FORM)
      assert.equal(typeof msg.source.summary, 'string')
      assert.ok(msg.source.summary.length > 0 && msg.source.summary.length <= 120, `summary out of bounds: ${msg.source.summary.length}`)
      assert.equal(msg.source.summary.includes('·'), false)
      assert.equal(msg.source.trigger, trigger)
      assert.deepEqual([...msg.source.domains], [...expectedDomains])
      assert.equal(msg.content.length, 1)
      assert.equal(msg.content[0].type, 'text')
      assert.equal(
        msg.content[0].text,
        formatImplicitActivationNotice({ trigger, domains: expectedDomains, addedToolsCount: expectedCount }),
      )
      assert.ok(msg.content[0].text.startsWith('<system-reminder>\n'))
      assert.ok(msg.content[0].text.includes(`+${expectedCount} tools`))
      assert.equal(msg.content[0].text.includes('·'), false)
    }

    // Direct helper sanity check including >120 char summary truncation.
    const direct = createImplicitActivationContext({ trigger: 'skill', domains: ['social_data'], addedToolsCount: 2 })
    assertNoticeMessage(direct, { trigger: 'skill', expectedDomains: ['social_data'], expectedCount: 2 })
    assert.equal(direct.source.summary, 'auto-activated [social_data] via skill (+2 tools)')
    const longNotice = createImplicitActivationContext({
      trigger: 'skill',
      domains: [...LAZY_OMNI_AGENT_DOMAINS],
      addedToolsCount: 180,
    })
    assert.equal(longNotice.source.summary.length, 120)
    assert.ok(longNotice.source.summary.endsWith('…'))

    // Property across representative skills: first call emits exact notice & unlocks; repeat call emits 0 notices.
    const skillCases = [
      { name: 'omnimux-social-data', domains: ['social_data'], count: 2, sentinel: 'omnimux_social_data' },
      { name: 'products-physical-import', domains: ['products'], count: 2, sentinel: 'products_list' },
      { name: 'clip-craft', domains: ['clip', 'media_gen'], count: 3, sentinel: 'clip_list' },
      { name: 'workflow-director-analyze', domains: ['workflow', 'media_gen', 'assets'], count: 5, sentinel: 'workflow_list' },
      { name: 'ad-creative', domains: ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen'], count: 10, sentinel: 'inspiration_search' },
    ]
    for (const tc of skillCases) {
      const ag = h.createAgent({ sessionId: `ses_skill_${tc.name}`, presetId: 'omni-agent' })
      assert.equal(ag.visibleToolNames().includes(tc.sentinel), false)
      const exec = { agent: ag, name: 'skill', arguments: { name: tc.name } }
      const first = await h.completeToolCall(exec, { isError: false, value: {} }, {
        onAfterPostExecute: () => {
          assert.equal(
            ag.visibleToolNames().includes(tc.sentinel),
            false,
            `post-execute must not lift restrict before tools/result for skill(${tc.name})`,
          )
        },
      })
      assert.equal(first.finalResult.additionalContexts?.length, 1, `first skill(${tc.name}) must attach 1 notice`)
      assertNoticeMessage(first.finalResult.additionalContexts[0], {
        trigger: 'skill',
        expectedDomains: tc.domains,
        expectedCount: tc.count,
      })
      assert.equal(ag.visibleToolNames().includes(tc.sentinel), true)

      const repeat = await h.completeToolCall(exec, { isError: false, value: {} })
      assert.equal(repeat.finalResult.additionalContexts, undefined, `repeat skill(${tc.name}) must not duplicate notice`)
      h.disposeAgent(ag)
    }

    // Property across workbench tabs + overlapping delta calculation.
    const tabCases = [
      { tabId: 'omnimux-assets:library', domains: ['assets', 'products', 'media_gen'], count: 5, sentinel: 'assets_list' },
      { tabId: 'omnimux-social:workbench', domains: ['social_ops', 'publish_accounts', 'analytics', 'social_data'], count: 5, sentinel: 'social_accounts_list' },
      { tabId: 'omnimux-workflow:library', domains: ['workflow', 'products'], count: 4, sentinel: 'workflow_list' },
      { tabId: 'omnimux-market:plaza', domains: ['market'], count: 1, sentinel: 'skillhub_search' },
    ]
    for (const tc of tabCases) {
      const ag = h.createAgent({ sessionId: `ses_tab_${tc.tabId}`, presetId: 'omni-agent' })
      const exec = { agent: ag, name: 'workbench_open_tab', arguments: { tabId: tc.tabId } }
      const first = await h.completeToolCall(exec, { isError: false, value: { ok: true, applied: true, code: 'opened' } })
      assert.equal(first.finalResult.additionalContexts?.length, 1)
      assertNoticeMessage(first.finalResult.additionalContexts[0], {
        trigger: 'workbench_open_tab',
        expectedDomains: tc.domains,
        expectedCount: tc.count,
      })
      assert.equal(ag.visibleToolNames().includes(tc.sentinel), true)

      const repeat = await h.completeToolCall(exec, { isError: false, value: { ok: true, applied: true, code: 'opened' } })
      assert.equal(repeat.finalResult.additionalContexts, undefined)
      h.disposeAgent(ag)
    }

    // Overlapping sequential tabs announce only newly unlocked delta domains.
    const overlapAgent = h.createAgent({ sessionId: 'ses_overlap', presetId: 'omni-agent' })
    const openAssets = await h.completeToolCall(
      { agent: overlapAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-assets:library' } },
      { isError: false, value: { ok: true, applied: true, code: 'opened' } },
    )
    assertNoticeMessage(openAssets.finalResult.additionalContexts[0], {
      trigger: 'workbench_open_tab',
      expectedDomains: ['assets', 'products', 'media_gen'],
      expectedCount: 5,
    })
    const openClip = await h.completeToolCall(
      { agent: overlapAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-clip:studio' } },
      { isError: false, value: { ok: true, applied: true, code: 'opened' } },
    )
    assertNoticeMessage(openClip.finalResult.additionalContexts[0], {
      trigger: 'workbench_open_tab',
      expectedDomains: ['clip'],
      expectedCount: 2,
    })

    // Guard boundaries: block, isError, applied:false (original and post-execute replaced), non-omni-agent, omnimux_activate_tools, zero registered tools.
    const guardAgent = h.createAgent({ sessionId: 'ses_guard', presetId: 'omni-agent' })
    const blocked = await h.completeToolCall(
      { agent: guardAgent, name: 'skill', arguments: { name: 'omnimux-social-data' } },
      { isError: false, value: {} },
      { downstreamDecision: { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] } },
    )
    assert.equal(blocked.finalResult.isError, true)
    assert.equal(blocked.finalResult.additionalContexts, undefined)
    assert.equal(guardAgent.visibleToolNames().includes('omnimux_social_data'), false, 'post-execute block must not unlock')

    const failed = await h.completeToolCall(
      { agent: guardAgent, name: 'skill', arguments: { name: 'omnimux-social-data' } },
      { isError: true, content: [{ type: 'text', text: 'not available' }] },
    )
    assert.equal(failed.finalResult.additionalContexts, undefined)
    assert.equal(guardAgent.visibleToolNames().includes('omnimux_social_data'), false)

    const collapsed = await h.completeToolCall(
      { agent: guardAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-assets:library' } },
      { isError: false, value: { ok: true, applied: false, code: 'panel-collapsed' } },
      { downstreamDecision: { kind: 'accept', content: [{ type: 'text', text: 'collapsed' }] } },
    )
    assert.equal(collapsed.finalResult.additionalContexts, undefined)
    assert.equal(guardAgent.visibleToolNames().includes('assets_list'), false)

    // Caller abort settling during post-execute must not attach a misleading unlock notice.
    const abortController = new AbortController()
    abortController.abort()
    const aborted = await h.completeToolCall(
      { agent: guardAgent, name: 'skill', arguments: { name: 'omnimux-social-data' }, signal: abortController.signal },
      { isError: false, value: {} },
    )
    assert.equal(aborted.finalResult.isError, true)
    assert.equal(aborted.finalResult.additionalContexts, undefined)
    assert.equal(guardAgent.visibleToolNames().includes('omnimux_social_data'), false)

    // Uppercase/padded skill name still resolves cleanly.
    const paddedAgent = h.createAgent({ sessionId: 'ses_padded_skill', presetId: 'omni-agent' })
    const padded = await h.completeToolCall(
      { agent: paddedAgent, name: 'skill', arguments: { name: '  OMNIMUX-SOCIAL-DATA  ' } },
      { isError: false, value: {} },
    )
    assert.equal(padded.finalResult.additionalContexts?.length, 1)
    assertNoticeMessage(padded.finalResult.additionalContexts[0], {
      trigger: 'skill',
      expectedDomains: ['social_data'],
      expectedCount: 2,
    })
    h.disposeAgent(paddedAgent)

    // Partial tool registration lists only domains that actually added registered tools.
    const partialHost = createCoordinatorHostHarness({ initialTools: ['display_file', 'workbench_open_tab', 'assets_list'] })
    const disposePartial = mountToolActivationCoordinator(partialHost.ctx, { mailbox: partialHost.mailbox })
    const partialAgent = partialHost.createAgent({ sessionId: 'ses_partial', presetId: 'omni-agent' })
    const partialRes = await partialHost.completeToolCall(
      { agent: partialAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-assets:library' } },
      { isError: false, value: { ok: true, applied: true, code: 'opened' } },
    )
    assert.equal(partialRes.finalResult.additionalContexts?.length, 1)
    assertNoticeMessage(partialRes.finalResult.additionalContexts[0], {
      trigger: 'workbench_open_tab',
      expectedDomains: ['assets'],
      expectedCount: 1,
    })
    disposePartial()
    partialHost.disposeAll()

    const replacedFalse = await h.completeToolCall(
      { agent: guardAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-assets:library' } },
      { isError: false, value: { ok: true, applied: true, code: 'opened' } },
      { downstreamDecision: { kind: 'accept', value: { ok: true, applied: false, code: 'denied-by-policy' } } },
    )
    assert.equal(replacedFalse.finalResult.additionalContexts, undefined)
    assert.equal(guardAgent.visibleToolNames().includes('assets_list'), false)

    // Preserves downstream content + prior additionalContexts without setting value.
    const existingCtx = { id: 'prior-1', role: 'user', source: { kind: 'prior' }, content: [{ type: 'text', text: 'prior' }] }
    const withContent = await h.completeToolCall(
      { agent: guardAgent, name: 'skill', arguments: { name: 'omnimux-social-data' } },
      { isError: false, value: {} },
      { downstreamDecision: { kind: 'accept', content: [{ type: 'text', text: 'kept' }], additionalContexts: [existingCtx] } },
    )
    assert.equal(Object.hasOwn(withContent.decision, 'value'), false)
    assert.deepEqual(withContent.decision.content, [{ type: 'text', text: 'kept' }])
    assert.equal(withContent.finalResult.additionalContexts.length, 2)
    assert.equal(withContent.finalResult.additionalContexts[0], existingCtx)
    assertNoticeMessage(withContent.finalResult.additionalContexts[1], {
      trigger: 'skill',
      expectedDomains: ['social_data'],
      expectedCount: 2,
    })

    // Preserves downstream value replacement without setting content.
    const withValue = await h.completeToolCall(
      { agent: guardAgent, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-workflow:library' } },
      { isError: false, value: { ok: true, applied: false, code: 'stale' } },
      { downstreamDecision: { kind: 'accept', value: { ok: true, applied: true, code: 'opened' } } },
    )
    assert.equal(Object.hasOwn(withValue.decision, 'content'), false)
    assert.deepEqual(withValue.decision.value, { ok: true, applied: true, code: 'opened' })
    assert.equal(withValue.finalResult.additionalContexts.length, 1)
    assertNoticeMessage(withValue.finalResult.additionalContexts[0], {
      trigger: 'workbench_open_tab',
      expectedDomains: ['workflow', 'products'],
      expectedCount: 4,
    })

    // Explicit omnimux_activate_tools does not emit duplicate implicit context notice.
    const explicit = await h.completeToolCall(
      { agent: guardAgent, name: ACTIVATE_TOOLS_NAME, arguments: { domains: ['analytics'] } },
      { isError: false, value: { ok: true } },
    )
    assert.equal(explicit.finalResult.additionalContexts, undefined)

    // Non-omni-agent preset receives zero implicit notices.
    const otherAgent = h.createAgent({ sessionId: 'ses_other', presetId: 'ecom-visual-studio' })
    const otherCall = await h.completeToolCall(
      { agent: otherAgent, name: 'skill', arguments: { name: 'omnimux-social-data' } },
      { isError: false, value: {} },
    )
    assert.equal(otherCall.finalResult.additionalContexts, undefined)

    // Mapped domain with zero globally registered tools emits zero notices.
    const emptyHost = createCoordinatorHostHarness({ initialTools: ['display_file', 'workbench_open_tab'] })
    const disposeEmpty = mountToolActivationCoordinator(emptyHost.ctx, { mailbox: emptyHost.mailbox })
    const emptyAgent = emptyHost.createAgent({ sessionId: 'ses_empty', presetId: 'omni-agent' })
    const emptyRes = await emptyHost.completeToolCall(
      { agent: emptyAgent, name: 'skill', arguments: { name: 'omnimux-social-data' } },
      { isError: false, value: {} },
    )
    assert.equal(emptyRes.finalResult.additionalContexts, undefined)

    disposeEmpty()
    emptyHost.disposeAll()
    dispose()
    h.disposeAll()
  })

  it('exposes omnimuxToolDomains read-only service to gate vertical prompt sections for omni-agent', () => {
    const h = createCoordinatorHostHarness({
      initialTools: ['omnimux_activate_tools', 'assets_list', 'clip_edit', 'display_file'],
    })
    const services = new Map()
    h.ctx.provide = (name, value) => {
      services.set(name, value)
      return () => services.delete(name)
    }
    const dispose = mountToolActivationCoordinator(h.ctx, { mailbox: h.mailbox })
    const svc = services.get('omnimuxToolDomains')
    assert.ok(svc, 'expected omnimuxToolDomains service to be provided')

    const omni = h.createAgent({ sessionId: 'ses_omni_gate', presetId: 'omni-agent' })
    const other = h.createAgent({ sessionId: 'ses_cordis_gate', presetId: 'cordis' })

    // Lazy domain starts inactive for omni-agent, always active for always-on and non-omni presets.
    assert.equal(svc.isManagedOmniAgent(omni), true)
    assert.equal(svc.isManagedOmniAgent(other), false)
    assert.equal(svc.isDomainActive(omni, 'assets'), false)
    assert.equal(svc.isDomainActive(omni.ctx, 'assets'), false)
    assert.equal(svc.isDomainActive(omni, 'viewer'), true)
    assert.equal(svc.isDomainActive(other, 'assets'), true)
    assert.equal(svc.isDomainActive(undefined, 'assets'), true)
    assert.deepEqual(svc.getActivatedDomains(omni), [])

    // Activating via virtual ref unlocks domain queries via both agent and agent.ctx.
    h.emit('session/event', omni.session, {
      type: 'user/message',
      data: { content: [{ type: 'text', text: 'inspect @asset/hero' }] },
    })
    assert.equal(svc.isDomainActive(omni, 'assets'), true)
    assert.equal(svc.isDomainActive(omni.ctx, 'assets'), true)
    assert.equal(svc.isDomainActive(omni, 'clip'), false)
    assert.deepEqual(svc.getActivatedDomains(omni), ['assets', 'media_gen'])

    dispose()
    assert.equal(services.has('omnimuxToolDomains'), false)
    h.disposeAll()
  })

  it('keeps workflow domain unactivated on empty or loading default canvas shell, unlocks on populated/selection/portal/explicit tab, and strips workflow from clip-recreate', () => {
    assert.deepEqual(resolveDomainsForSkill('clip-recreate'), ['clip', 'media_gen', 'assets', 'products', 'inspiration'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-workflow:canvas'), ['workflow', 'media_gen', 'assets', 'products'])
    assert.deepEqual(
      resolveDomainsForTabId('omnimux-workflow:canvas', {
        surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'empty', canvasNodeCount: 0 } },
        selection: [],
      }),
      [],
    )
    assert.deepEqual(
      resolveDomainsForTabId('omnimux-workflow:canvas', {
        surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        view: { kind: 'canvas', extra: { workspaceId: 'ws_loading', canvasState: 'loading' } },
        selection: [],
      }),
      [],
    )
    assert.deepEqual(
      resolveDomainsForTabId('omnimux-workflow:canvas', {
        surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        view: { kind: 'canvas', extra: { workspaceId: 'ws_empty_sel', canvasState: 'empty', canvasNodeCount: 0 } },
        selection: [{ id: 'node_1' }],
      }),
      ['workflow', 'media_gen', 'assets', 'products'],
    )
    assert.deepEqual(
      resolveDomainsForTabId('omnimux-workflow:canvas', {
        surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        view: {
          kind: 'canvas',
          extra: {
            workspaceId: 'ws_portal',
            canvasState: 'empty',
            canvasNodeCount: 0,
            clip: { mode: 'canvas', workspaceId: 'ws_portal', nodeId: 'n_clip', projectId: 'proj_1' },
          },
        },
        selection: [],
      }),
      ['workflow', 'media_gen', 'assets', 'products', 'clip'],
    )

    const h = createCoordinatorHostHarness({
      initialTools: [
        'omnimux_activate_tools',
        'workbench_open_tab',
        'workflow_create',
        'workflow_list',
        'omnimux_image_submit',
        'assets_list',
        'products_list',
        'clip_list',
        'clip_edit',
        'inspiration_search',
      ],
    })
    const dispose = mountToolActivationCoordinator(h.ctx, { mailbox: h.mailbox })

    // Seed with empty default canvas shell before agent creation
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_empty_canvas',
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'loading' } },
      selection: [],
    })
    const agent = h.createAgent({ sessionId: 'ses_empty_canvas', presetId: 'omni-agent' })
    assert.equal(agent.visibleToolNames().includes('workflow_create'), false)
    assert.equal(agent.visibleToolNames().includes('assets_list'), false)
    assert.equal(agent.visibleToolNames().includes('clip_edit'), false)

    // Transition loading -> empty stays neutral
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_empty_canvas',
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'empty', canvasNodeCount: 0 } },
      selection: [],
    })
    assert.equal(agent.visibleToolNames().includes('workflow_create'), false)

    // Loading clip-recreate unlocks clip/media_gen/assets/products/inspiration without leaking workflow
    h.emit('tools/result', { agent, name: 'skill', arguments: { name: 'clip-recreate' } }, { isError: false, value: {} })
    assert.equal(agent.visibleToolNames().includes('clip_edit'), true)
    assert.equal(agent.visibleToolNames().includes('inspiration_search'), true)
    assert.equal(agent.visibleToolNames().includes('products_list'), true)
    assert.equal(agent.visibleToolNames().includes('workflow_create'), false)

    // Transition empty -> populated immediately unlocks workflow
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_empty_canvas',
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'populated', canvasNodeCount: 1 } },
      selection: [],
    })
    assert.equal(agent.visibleToolNames().includes('workflow_create'), true)

    // Separate agent: explicit workbench_open_tab still unlocks workflow even without envelope
    const agentExplicit = h.createAgent({ sessionId: 'ses_explicit_canvas', presetId: 'omni-agent' })
    h.emit(
      'tools/result',
      { agent: agentExplicit, name: 'workbench_open_tab', arguments: { tabId: 'omnimux-workflow:canvas' } },
      { isError: false, value: { applied: true, code: 'opened' } },
    )
    assert.equal(agentExplicit.visibleToolNames().includes('workflow_create'), true)

    // Legacy canvas envelope omitting canvasState/canvasNodeCount stays backward compatible
    h.mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_legacy_canvas',
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_legacy' } },
      selection: [],
    })
    const agentLegacy = h.createAgent({ sessionId: 'ses_legacy_canvas', presetId: 'omni-agent' })
    assert.equal(agentLegacy.visibleToolNames().includes('workflow_create'), true)

    dispose()
    h.disposeAll()
  })

  it('keeps product tools hidden until the products domain is activated', () => {
    const universe = ['workbench_get_active_view', 'products_list', 'products_import_from_link', 'products_topics', 'clip_edit']
    assert.deepEqual(computeOmniAgentDeniedTools(universe, []), ['clip_edit', 'products_import_from_link', 'products_list', 'products_topics'])
    assert.deepEqual(computeOmniAgentDeniedTools(universe, ['products']), ['clip_edit'])
  })
})
