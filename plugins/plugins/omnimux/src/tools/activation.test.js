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
    assert.deepEqual(resolveDomainsForTabId('omnimux-influencer:studio'), ['influencer', 'media_gen', 'assets'])
    assert.deepEqual(resolveDomainsForTabId('omnimux-tiktok-selection:workbench'), ['tiktok_selection', 'products', 'social_data'])
    assert.deepEqual(resolveDomainsForTabId('unknown:tab'), [])

    assert.deepEqual(resolveDomainsForVirtualReferences('Compare @inspiration/v_1.mp4 with @asset/hero_2 and @product/sku_3.'), [
      'inspiration',
      'media_gen',
      'assets',
      'products',
    ])
    assert.deepEqual(resolveDomainsForVirtualReferences('plain text without unified refs'), [])

    assert.deepEqual(resolveDomainsForSkill('  Clip-Craft '), ['clip', 'media_gen'])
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
})
