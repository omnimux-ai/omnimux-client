/**
 * @file plugins/omnimux-market/src/expert-tool-scope-plugin.ts
 * Scoped Agent-plane plugin mounted inside hired Market Expert presets.
 *
 * Uses official DSH `ctx.tools.restrict({ deny })` to hide unrelated OmniMux
 * managed Host-plane tools for each specialized SOP expert while keeping:
 * - all Agent-plane core tools (`read`, `write`, `bash`, `skill`, `subagent`, etc.),
 * - all domains declared in `allowedDomains`, and
 * - all external / user-installed third-party MCP tools untouched.
 *
 * Reconciles dynamically on `tools/change` so late-loading Host plugins (e.g.
 * MCP servers) are also scoped cleanly, using a sorted signature guard +
 * re-entrancy lock to prevent recursive `tools/change` loops.
 */

import {
  ALL_EXPERT_TOOL_DOMAINS,
  computeDeniedTools,
  resolveManagedToolDomain,
  type ExpertToolDomain,
} from './expert-tool-domains.js'

export const name = 'omnimux-market-expert-tool-scope'
export const inject = ['tools']

export interface ExpertToolScopePluginConfig {
  presetId?: string
  allowedDomains?: readonly ExpertToolDomain[]
}

interface ToolsServiceLike {
  definitions?: () => ReadonlyArray<{ name: string }>
  getAll?: () => ReadonlyArray<{ name: string }>
  guard?: (guard: (execution: { name: string }) => string | undefined) => () => void
  restrict?: (filter: { allow?: readonly string[], deny?: readonly string[] }) => () => void
}

interface ScopedContextLike {
  tools?: ToolsServiceLike
  on?: (event: string, listener: () => void) => () => void
  effect?: (callback: () => (() => void) | void) => () => void
}

const VALID_DOMAIN_SET = new Set<string>(ALL_EXPERT_TOOL_DOMAINS)

function normalizeAllowedDomains(raw: readonly unknown[] | undefined): ExpertToolDomain[] {
  if (!Array.isArray(raw)) return []
  const out: ExpertToolDomain[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : ''
    if (!val || seen.has(val) || !VALID_DOMAIN_SET.has(val)) continue
    seen.add(val)
    out.push(val as ExpertToolDomain)
  }
  return out
}

export function apply(ctx: unknown, config: ExpertToolScopePluginConfig = {}): () => void {
  const allowedDomains = normalizeAllowedDomains(config?.allowedDomains)
  if (!allowedDomains.length || !ctx || typeof ctx !== 'object') return () => {}

  const scopedCtx = ctx as ScopedContextLike
  let tools: ToolsServiceLike | undefined
  try {
    tools = scopedCtx.tools
  } catch (err) {
    console.warn('[omnimux-market] expert-tool-scope ctx.tools unavailable:', err instanceof Error ? err.message : String(err))
    return () => {}
  }

  const readGlobalTools = tools?.definitions ?? tools?.getAll
  if (!tools || typeof readGlobalTools !== 'function' || typeof tools.restrict !== 'function') {
    console.warn(`[omnimux-market] expert-tool-scope(${config.presetId || 'preset'}): tool registry or restrict unavailable; skipping tool scoping`)
    return () => {}
  }

  let disposed = false
  let reconciling = false
  let appliedKey = ''
  let releaseRestriction: (() => void) | null = null
  let releaseGuard: (() => void) | undefined

  const clearRestriction = () => {
    const prev = releaseRestriction
    releaseRestriction = null
    appliedKey = ''
    if (prev) {
      try {
        prev()
      } catch (err) {
        console.warn('[omnimux-market] expert-tool-scope release failed:', err instanceof Error ? err.message : String(err))
      }
    }
  }

  const reconcile = () => {
    if (disposed || reconciling) return
    reconciling = true
    try {
      // Read the unscoped entries. The native registry lists Host tools;
      // a program registry lists its entry point, so execution is also guarded.
      let globalNames: string[]
      try {
        globalNames = readGlobalTools!.call(tools).map(({ name }) => name)
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'TOOL_REGISTRY_UNAVAILABLE') return
        throw error
      }
      const deny = computeDeniedTools(globalNames, allowedDomains)
      const nextKey = deny.join('\0')
      if (nextKey === appliedKey) return

      clearRestriction()
      if (deny.length === 0) return

      try {
        releaseRestriction = tools!.restrict!({ deny })
        appliedKey = nextKey
      } catch (err) {
        console.warn(
          `[omnimux-market] expert-tool-scope(${config.presetId || 'preset'}) restrict failed:`,
          err instanceof Error ? err.message : String(err),
        )
        releaseRestriction = null
        appliedKey = ''
      }
    } finally {
      reconciling = false
    }
  }

  if (typeof tools.guard === 'function') {
    releaseGuard = tools.guard(({ name }) => {
      const domain = resolveManagedToolDomain(name)
      return domain && !allowedDomains.includes(domain) ? `Tool "${name}" is outside this expert's configured domains.` : undefined
    })
  }
  reconcile()

  let unsubscribe: (() => void) | null = null
  if (typeof scopedCtx.on === 'function') {
    try {
      unsubscribe = scopedCtx.on('tools/change', () => {
        if (!reconciling && !disposed) reconcile()
      })
    } catch (err) {
      console.warn('[omnimux-market] expert-tool-scope tools/change subscribe failed:', err instanceof Error ? err.message : String(err))
    }
  }

  const cleanup = () => {
    if (disposed) return
    disposed = true
    if (unsubscribe) {
      try {
        unsubscribe()
      } catch (err) {
        console.warn('[omnimux-market] expert-tool-scope unsubscribe failed:', err instanceof Error ? err.message : String(err))
      }
      unsubscribe = null
    }
    clearRestriction()
    releaseGuard?.()
    releaseGuard = undefined
  }

  if (typeof scopedCtx.effect === 'function') {
    try {
      scopedCtx.effect(() => cleanup)
    } catch (err) {
      console.warn('[omnimux-market] expert-tool-scope effect registration failed:', err instanceof Error ? err.message : String(err))
    }
  } else if (typeof scopedCtx.on === 'function') {
    try {
      scopedCtx.on('dispose', cleanup)
    } catch (err) {
      console.warn('[omnimux-market] expert-tool-scope dispose hook failed:', err instanceof Error ? err.message : String(err))
    }
  }

  return cleanup
}
