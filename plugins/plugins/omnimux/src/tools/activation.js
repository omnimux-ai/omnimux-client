/**
 * Per-Agent on-demand tool domain activation coordinator for `omni-agent`.
 *
 * Uses official DSH `agent.ctx.tools.restrict({ deny })` on each `omni-agent`
 * scope to hide inactive OmniMux vertical domain tools at session start while
 * keeping Hub core utilities, `workbench_*`, `display_file`, `omnimux_bot_*`,
 * Agent built-ins, and third-party/external MCP tools visible. Domains activate
 * monotonically via:
 *   1. Workbench active tab & virtual references (initial seed + live updates)
 *   2. Loaded or slash-invoked Skill name
 *   3. Explicit model call to `omnimux_activate_tools`
 *   4. Persisted session `requestHeader().tools` restore & parent subagent inheritance
 */

import { randomUUID } from 'node:crypto'
import {
  computeOmniAgentDeniedTools,
  extractDomainsFromDeclaredTools,
  formatToolDomainsPromptSection,
  LAZY_OMNI_AGENT_DOMAINS,
  resolveDomainsForSkill,
  resolveDomainsForTabId,
  resolveDomainsForVirtualReferences,
  resolveManagedToolDomain,
} from './domains.js'
import { JSON_TOOL_OUTPUT, objectParams } from './schema.js'

export const ACTIVATE_TOOLS_NAME = 'omnimux_activate_tools'

export const IMPLICIT_ACTIVATION_CONTEXT_KIND = 'omnimux-tool-activation'
export const IMPLICIT_ACTIVATION_CONTEXT_FORM = 'notice'
const CONTEXT_SUMMARY_MAX_CHARS = 120

export const TOOL_DOMAINS_PROMPT_SECTION = Object.freeze({
  name: 'omnimux:tool-domains',
  order: 35,
})

const LAZY_DOMAIN_SET = new Set(LAZY_OMNI_AGENT_DOMAINS)

function boundContextSummary(summary) {
  return summary.length <= CONTEXT_SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, CONTEXT_SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * Format the single-line reminder injected when `skill` or `workbench_open_tab`
 * unlocks one or more OmniMux lazy tool domains.
 * @param {{ trigger: string, domains: readonly string[], addedToolsCount: number }} params
 * @returns {string}
 */
export function formatImplicitActivationNotice({ trigger, domains, addedToolsCount }) {
  return `<system-reminder>\nOmniMux auto-activated domain(s) [${domains.join(', ')}] via ${trigger} (+${addedToolsCount} tools now callable on the next step).\n</system-reminder>`
}

/**
 * Build a deeply frozen non-user `UserMessage` accepted by DSH `additionalContexts`
 * and classified by `ui-chat` as a collapsed `NoticeBody` row (`form: 'notice'` + `summary`).
 * @param {{ trigger: string, domains: readonly string[], addedToolsCount: number }} params
 */
export function createImplicitActivationContext({ trigger, domains, addedToolsCount }) {
  const domainList = Object.freeze([...domains])
  const summary = boundContextSummary(
    `auto-activated [${domainList.join(', ')}] via ${trigger} (+${addedToolsCount} tools)`,
  )
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    source: Object.freeze({
      kind: IMPLICIT_ACTIVATION_CONTEXT_KIND,
      form: IMPLICIT_ACTIVATION_CONTEXT_FORM,
      summary,
      trigger,
      domains: domainList,
    }),
    content: Object.freeze([
      Object.freeze({
        type: 'text',
        text: formatImplicitActivationNotice({ trigger, domains: domainList, addedToolsCount }),
      }),
    ]),
  })
}

function readService(targetCtx, name) {
  if (!targetCtx || typeof targetCtx !== 'object') return undefined
  if (typeof targetCtx.get === 'function') {
    if (targetCtx.reflect) return targetCtx.get(name)
    const resolved = targetCtx.get(name)
    if (resolved !== undefined) return resolved
  }
  return targetCtx[name]
}

function extractUserMessageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
}

/**
 * Mount the per-Agent domain activation coordinator, register `omnimux_activate_tools`,
 * and contribute the `omni-agent`-scoped `omnimux:tool-domains` catalog section.
 *
 * @param {object} ctx Cordis Host context
 * @param {{ mailbox?: { getActiveView?: Function, onViewportUpdate?: Function }, jsonOut?: object }} [deps]
 * @returns {() => void}
 */
export function mountToolActivationCoordinator(ctx, deps = {}) {
  if (!ctx || typeof ctx !== 'object') return () => {}

  const output =
    deps.jsonOut &&
    typeof deps.jsonOut === 'object' &&
    typeof deps.jsonOut.render === 'function'
      ? deps.jsonOut
      : JSON_TOOL_OUTPUT

  /** @type {Map<object, { activated: Set<string>, appliedKey: string, releaseRestriction: (() => void) | null, releaseAgentEffect: (() => void) | null }>} */
  const agentStates = new Map()
  /** @type {WeakMap<object, object>} */
  const agentCtxToAgent = new WeakMap()
  const disposers = []
  let reconciling = false
  let disposed = false

  function warn(message, err) {
    ctx.logger?.warn?.(message, err instanceof Error ? err.message : String(err))
  }

  function isManagedOmniAgent(agent) {
    if (!agent || typeof agent !== 'object') return false
    const presetService = readService(ctx, 'agentPresets')
    if (presetService && typeof presetService.composedPreset === 'function' && agent.ctx) {
      try {
        return presetService.composedPreset(agent.ctx) === 'omni-agent'
      } catch (err) {
        warn('[omnimux] composedPreset lookup failed:', err)
        return false
      }
    }
    return agent.session?.header?.agentPreset === 'omni-agent'
  }

  function readGlobalToolNames() {
    const tools = readService(ctx, 'tools')
    if (!tools) return []
    const reader = typeof tools.definitions === 'function'
      ? tools.definitions
      : (typeof tools.getAll === 'function' ? tools.getAll : null)
    if (!reader) return []
    try {
      const list = reader.call(tools)
      if (!Array.isArray(list)) return []
      return list.map((item) => item?.name).filter((name) => typeof name === 'string' && name.length > 0)
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'TOOL_REGISTRY_UNAVAILABLE') {
        return []
      }
      throw error
    }
  }

  function ensureState(agent) {
    if (agent?.ctx && typeof agent.ctx === 'object') {
      agentCtxToAgent.set(agent.ctx, agent)
    }
    let state = agentStates.get(agent)
    if (!state) {
      state = {
        activated: new Set(),
        appliedKey: '',
        releaseRestriction: null,
        releaseAgentEffect: null,
      }
      agentStates.set(agent, state)
      if (typeof agent.ctx?.effect === 'function') {
        try {
          state.releaseAgentEffect = agent.ctx.effect(() => () => detachAgent(agent), 'omnimux:tool-activation')
        } catch (err) {
          warn('[omnimux] agent effect registration failed:', err)
          state.releaseAgentEffect = null
        }
      }
    }
    return state
  }

  function releaseRestrictionForState(state) {
    const prev = state.releaseRestriction
    state.releaseRestriction = null
    state.appliedKey = ''
    if (typeof prev === 'function') {
      try {
        prev()
      } catch (err) {
        warn('[omnimux] release restriction teardown failed:', err)
      }
    }
  }

  function detachAgent(agent) {
    const state = agentStates.get(agent)
    if (!state) return
    agentStates.delete(agent)
    reconciling = true
    try {
      releaseRestrictionForState(state)
    } finally {
      reconciling = false
    }
    const releaseEffect = state.releaseAgentEffect
    state.releaseAgentEffect = null
    if (typeof releaseEffect === 'function') {
      try {
        releaseEffect()
      } catch (err) {
        warn('[omnimux] agent effect disposal failed:', err)
      }
    }
  }

  function reconcileAgent(agent) {
    if (disposed || !agent) return
    if (!isManagedOmniAgent(agent)) {
      detachAgent(agent)
      return
    }
    const state = ensureState(agent)
    const agentTools = readService(agent.ctx, 'tools')
    if (typeof agentTools?.restrict !== 'function') return

    const globalNames = readGlobalToolNames()
    const deny = computeOmniAgentDeniedTools(globalNames, state.activated)
    const nextKey = deny.join('\0')
    if (nextKey === state.appliedKey) return

    reconciling = true
    try {
      releaseRestrictionForState(state)
      if (deny.length === 0) return
      try {
        state.releaseRestriction = agentTools.restrict({ deny })
        state.appliedKey = nextKey
      } catch (err) {
        warn('[omnimux] tool activation restrict failed:', err)
        state.releaseRestriction = null
        state.appliedKey = ''
      }
    } finally {
      reconciling = false
    }
  }

  function normalizeRequestedDomains(rawDomains) {
    const candidates = Array.isArray(rawDomains) ? rawDomains : []
    const expanded = []
    const unknown = []
    const seenRequested = new Set()

    for (const raw of candidates) {
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (!value || seenRequested.has(value)) continue
      seenRequested.add(value)
      if (value === 'all') {
        for (const domain of LAZY_OMNI_AGENT_DOMAINS) expanded.push(domain)
      } else if (LAZY_DOMAIN_SET.has(value)) {
        expanded.push(value)
      } else {
        unknown.push(value)
      }
    }
    return {
      valid: [...new Set(expanded)],
      unknown,
    }
  }

  function listManagedToolsForDomains(domains) {
    const domainSet = new Set(domains)
    if (domainSet.size === 0) return []
    return readGlobalToolNames().filter((name) => {
      const domain = resolveManagedToolDomain(name)
      return domain !== null && domainSet.has(domain)
    }).sort()
  }

  function resolveImplicitToolDomains(exec, value) {
    if (exec?.name === 'skill' && typeof exec.arguments?.name === 'string') {
      return resolveDomainsForSkill(exec.arguments.name)
    }
    if (exec?.name === 'workbench_open_tab' && typeof exec.arguments?.tabId === 'string') {
      if (value && typeof value === 'object' && value.applied === false) return []
      return resolveDomainsForTabId(exec.arguments.tabId)
    }
    return []
  }

  function activateDomainsForAgent(agent, rawDomains) {
    const state = ensureState(agent)
    const { valid, unknown } = normalizeRequestedDomains(rawDomains)
    const newlyActivated = []
    const alreadyActive = []

    for (const domain of valid) {
      if (state.activated.has(domain)) {
        alreadyActive.push(domain)
      } else {
        state.activated.add(domain)
        newlyActivated.push(domain)
      }
    }

    reconcileAgent(agent)

    const addedTools = listManagedToolsForDomains(newlyActivated)

    return {
      newlyActivated,
      alreadyActive,
      activeDomains: [...state.activated].sort(),
      unknownDomains: unknown,
      addedTools,
    }
  }

  function getAssetRefOptions() {
    const lib = readService(ctx, 'assetLibrary')
    const categories = typeof lib?.listCategories === 'function' ? lib.listCategories() : []
    return Array.isArray(categories) && categories.length > 0 ? { categories } : undefined
  }

  function seedFromViewport(state, uiContext) {
    if (!uiContext || typeof uiContext !== 'object') return
    if (uiContext.surface?.panelOpen !== false && uiContext.surface?.tabId) {
      for (const domain of resolveDomainsForTabId(uiContext.surface.tabId, uiContext)) {
        if (LAZY_DOMAIN_SET.has(domain)) state.activated.add(domain)
      }
    }
    if (uiContext.attachedContextText) {
      for (const domain of resolveDomainsForVirtualReferences(uiContext.attachedContextText, getAssetRefOptions())) {
        if (LAZY_DOMAIN_SET.has(domain)) state.activated.add(domain)
      }
    }
  }

  function attachAgent(agent) {
    if (disposed || !isManagedOmniAgent(agent)) return
    const state = ensureState(agent)

    // 1. Restore domains whose tools were already declared in prior session steps.
    const declaredTools = agent.session?.requestHeader?.()?.tools
    for (const domain of extractDomainsFromDeclaredTools(declaredTools)) {
      state.activated.add(domain)
    }

    // 2. Inherit live parent domains for spawned/forked subagents created by an omni-agent.
    const parentSessionId = agent.session?.header?.parentSession
    if (typeof parentSessionId === 'string' && parentSessionId) {
      const parentAgent = readService(ctx, 'agents')?.get?.(parentSessionId)
      const parentState = parentAgent ? agentStates.get(parentAgent) : undefined
      if (parentState) {
        for (const domain of parentState.activated) {
          state.activated.add(domain)
        }
      }
    }

    // 3. Seed from current workbench tab and attached virtual references for this session.
    const sessionId = agent.session?.id ?? agent.id
    if (typeof deps.mailbox?.getActiveView === 'function' && sessionId) {
      const view = deps.mailbox.getActiveView(sessionId)
      if (view?.uiContext && (!view.uiContext.sessionId || view.uiContext.sessionId === sessionId)) {
        seedFromViewport(state, view.uiContext)
      }
    }

    reconcileAgent(agent)
  }

  function resolveAgentRef(scope) {
    if (!scope || typeof scope !== 'object') return undefined
    if (agentStates.has(scope)) return scope
    const fromCtx = agentCtxToAgent.get(scope)
    if (fromCtx) return fromCtx
    return scope
  }

  function isDomainActive(scope, domain) {
    if (typeof domain !== 'string' || !domain) return true
    if (!LAZY_DOMAIN_SET.has(domain)) return true
    const agent = resolveAgentRef(scope)
    if (!agent || !isManagedOmniAgent(agent)) return true
    const state = agentStates.get(agent)
    if (!state) return false
    return state.activated.has(domain)
  }

  function getActivatedDomains(scope) {
    const agent = resolveAgentRef(scope)
    const state = agent ? agentStates.get(agent) : undefined
    return state ? [...state.activated].sort() : []
  }

  if (typeof ctx.provide === 'function') {
    const offService = ctx.provide('omnimuxToolDomains', {
      isDomainActive,
      isManagedOmniAgent: (scope) => isManagedOmniAgent(resolveAgentRef(scope)),
      getActivatedDomains,
    })
    if (typeof offService === 'function') disposers.push(offService)
  }

  const tools = readService(ctx, 'tools')
  if (typeof tools?.register === 'function') {
    const offTool = tools.register({
      name: ACTIVATE_TOOLS_NAME,
      description:
        'Activate OmniMux domain tool groups for this session on demand when not yet visible. Newly unlocked tools become callable on the next step.',
      parameters: objectParams({
        domains: {
          type: 'array',
          required: true,
          items: {
            type: 'string',
            enum: [...LAZY_OMNI_AGENT_DOMAINS, 'all'],
          },
          description: 'OmniMux domain IDs to unlock (or "all").',
        },
      }),
      output: output,
      async execute(args, exec) {
        if (!Array.isArray(args?.domains) || args.domains.length === 0) {
          return {
            ok: false,
            error: 'domains-required',
            retryable: true,
            remediation: `Pass one or more valid domain IDs: ${LAZY_OMNI_AGENT_DOMAINS.join(', ')} (or "all").`,
            nextAction: ACTIVATE_TOOLS_NAME,
            missingPrerequisite: 'valid-domain-id',
            availableDomains: [...LAZY_OMNI_AGENT_DOMAINS],
          }
        }
        const agent = exec?.agent
        if (!agent) {
          return {
            ok: true,
            mode: 'unscoped',
            requested: args.domains.filter((item) => typeof item === 'string'),
            availableDomains: [...LAZY_OMNI_AGENT_DOMAINS],
          }
        }
        if (!isManagedOmniAgent(agent)) {
          return {
            ok: true,
            mode: 'passthrough',
            message: 'All configured tools for this agent preset are already active.',
            requested: args.domains.filter((item) => typeof item === 'string'),
          }
        }
        const result = activateDomainsForAgent(agent, args.domains)
        const hasUnknown = result.unknownDomains.length > 0
        return {
          ok: true,
          mode: 'activated',
          ...result,
          ...(hasUnknown
            ? {
                retryable: true,
                remediation: `Unknown domain(s): ${result.unknownDomains.join(', ')}. Valid IDs: ${LAZY_OMNI_AGENT_DOMAINS.join(', ')} (or "all").`,
                nextAction: ACTIVATE_TOOLS_NAME,
                missingPrerequisite: 'valid-domain-id',
              }
            : {}),
          nextStepReady: true,
        }
      },
    })
    if (typeof offTool === 'function') disposers.push(offTool)
  }

  const hostSystemPrompt = readService(ctx, 'systemPrompt')
  if (typeof hostSystemPrompt?.section === 'function') {
    const offSection = hostSystemPrompt.section({
      name: TOOL_DOMAINS_PROMPT_SECTION.name,
      order: TOOL_DOMAINS_PROMPT_SECTION.order,
      interpolate: false,
      text: (context) => {
        if (context?.scope !== undefined && !isManagedOmniAgent(context.scope)) return ''
        return formatToolDomainsPromptSection()
      },
    })
    if (typeof offSection === 'function') disposers.push(offSection)
  }

  if (typeof ctx.on === 'function') {
    const on = (event, listener) => {
      try {
        const off = ctx.on(event, listener)
        if (typeof off === 'function') disposers.push(off)
      } catch (err) {
        warn(`[omnimux] event subscription skipped (${event}):`, err)
      }
    }

    on('agent/created', ({ agent }) => {
      attachAgent(agent)
    })

    on('agent/disposed', ({ agent }) => {
      detachAgent(agent)
    })

    on('tools/change', () => {
      if (reconciling || disposed) return
      for (const agent of [...agentStates.keys()]) {
        reconcileAgent(agent)
      }
    })

    // Attach a collapsed context receipt only for newly unlocked domains;
    // actual restriction lift waits for authoritative `tools/result` so a
    // downstream `block` or caller abort cannot unlock domains prematurely.
    on('tools/post-execute', async (exec, result, next) => {
      const decision = typeof next === 'function' ? await next() : { kind: 'accept' }
      if (
        disposed
        || !exec?.agent
        || result?.isError
        || exec.signal?.aborted
        || !decision
        || decision.kind !== 'accept'
      ) {
        return decision
      }
      if (!isManagedOmniAgent(exec.agent)) return decision

      const effectiveValue = Object.hasOwn(decision, 'value') ? decision.value : result?.value
      const candidateDomains = resolveImplicitToolDomains(exec, effectiveValue)
      if (candidateDomains.length === 0) return decision

      const state = ensureState(exec.agent)
      const pendingDomains = normalizeRequestedDomains(candidateDomains).valid
        .filter((domain) => !state.activated.has(domain))
      if (pendingDomains.length === 0) return decision

      const addedTools = listManagedToolsForDomains(pendingDomains)
      if (addedTools.length === 0) return decision

      const activeDomainsWithTools = pendingDomains.filter((domain) =>
        addedTools.some((name) => resolveManagedToolDomain(name) === domain))
      const notice = createImplicitActivationContext({
        trigger: exec.name,
        domains: activeDomainsWithTools,
        addedToolsCount: addedTools.length,
      })
      const existingContexts = Array.isArray(decision.additionalContexts) ? decision.additionalContexts : []
      return {
        ...decision,
        additionalContexts: [...existingContexts, notice],
      }
    })

    on('tools/result', (exec, result) => {
      if (disposed || !exec?.agent || result?.isError) return
      if (!isManagedOmniAgent(exec.agent)) return
      const domains = resolveImplicitToolDomains(exec, result?.value)
      if (domains.length > 0) activateDomainsForAgent(exec.agent, domains)
    })

    on('session/event', (session, event) => {
      if (disposed || !session || !event || typeof event !== 'object') return
      const agent = readService(ctx, 'agents')?.get?.(session.id)
      if (!agent || (agent.session && agent.session !== session)) return

      if (event.type === 'agent-preset/selected') {
        if (isManagedOmniAgent(agent)) attachAgent(agent)
        else detachAgent(agent)
        return
      }

      if (event.type !== 'user/message' || !isManagedOmniAgent(agent)) return

      const domains = new Set()
      if (event.data?.source?.kind === 'skill-invocation') {
        const skillName = event.data?.source?.name
        if (typeof skillName === 'string' && skillName) {
          for (const domain of resolveDomainsForSkill(skillName)) domains.add(domain)
        }
      }
      const messageText = extractUserMessageText(event.data?.content)
      if (messageText) {
        for (const domain of resolveDomainsForVirtualReferences(messageText, getAssetRefOptions())) domains.add(domain)
      }
      if (domains.size > 0) activateDomainsForAgent(agent, [...domains])
    })
  }

  if (typeof deps.mailbox?.onViewportUpdate === 'function') {
    const offViewport = deps.mailbox.onViewportUpdate((envelope) => {
      if (disposed || !envelope || typeof envelope !== 'object') return
      const sessionId = envelope.sessionId
      if (typeof sessionId !== 'string' || !sessionId) return
      const agent = readService(ctx, 'agents')?.get?.(sessionId)
      if (!agent || !isManagedOmniAgent(agent)) return

      const candidates = new Set()
      if (envelope.surface?.panelOpen !== false && envelope.surface?.tabId) {
        for (const domain of resolveDomainsForTabId(envelope.surface.tabId, envelope)) {
          candidates.add(domain)
        }
      }
      if (envelope.attachedContextText) {
        for (const domain of resolveDomainsForVirtualReferences(envelope.attachedContextText, getAssetRefOptions())) {
          candidates.add(domain)
        }
      }
      if (candidates.size > 0) {
        activateDomainsForAgent(agent, [...candidates])
      }
    })
    if (typeof offViewport === 'function') disposers.push(offViewport)
  }

  const liveAgents = readService(ctx, 'agents')?.list?.()
  if (Array.isArray(liveAgents)) {
    for (const agent of liveAgents) attachAgent(agent)
  }

  const cleanup = () => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose()
      } catch (err) {
        warn('[omnimux] activation coordinator disposer failed:', err)
      }
    }
    for (const agent of [...agentStates.keys()]) {
      detachAgent(agent)
    }
  }

  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => cleanup, 'omnimux:tool-activation-coordinator')
    } catch (err) {
      warn('[omnimux] host effect registration failed:', err)
    }
  }

  return cleanup
}
