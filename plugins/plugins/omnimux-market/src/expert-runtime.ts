/**
 * @file plugins/omnimux-market/src/expert-runtime.ts
 * Dynamic runtime manager that registers/unregisters built-in market experts
 * directly through official DSH `ctx.agentPresets.register()`.
 *
 * Guarantees:
 * - Full Agent-plane plugin stack aligned with `presets/omni-agent/agent.cordis.yml`
 *   (including `skill-filesystem`, `tool-skill`, `planning`, `compaction`, `delegation`,
 *   shell/fs/web tools) so hired experts have real capabilities, not empty shells.
 * - Optional package resolvability filter mirrors `dsh-plugin-desktop/src/agent-preset-rows.ts`
 *   so missing optional packages never break an otherwise healthy preset mount.
 * - Post-register health check via `registry.list()`: if `broken` is reported,
 *   immediately calls `unregister()`, rolls back state, and returns a concrete error.
 * - Restores ONLY user-installed experts recorded in `installed-experts.json` on startup.
 */

import { markExpertDisabled, markExpertInstalled, readExpertLedger } from './expert-ledger.js'
import type { ExpertToolDomain } from './expert-tool-domains.js'
import {
  DEFAULT_MARKET_EXPERTS,
  findMarketExpertById,
  resolveExpertPersonaText,
  type DiscoveredPresetRef,
  type MarketExpertItem,
} from './expert-market.js'

export interface DynamicPresetRow {
  id?: string
  name: string
  group?: boolean
  disabled?: boolean
  isolate?: Record<string, boolean>
  config?: Record<string, unknown> | DynamicPresetRow[]
}

export interface DynamicPresetDefinition {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  readonly plugins: readonly DynamicPresetRow[]
}

export interface AgentPresetRegistryLike {
  list: () => Promise<DiscoveredPresetRef[]>
  register?: (definition: DynamicPresetDefinition) => Promise<() => Promise<void>>
}

const PLAN_MODE_SECTION = [
  'You are in plan mode. Stay in plan mode until exit_plan_mode succeeds or the user switches the session mode. Imperative language to implement changes means plan the implementation, not execute it.',
  'Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual workspace. Do not edit or write files or execute destructive mutations while in plan mode.',
  'Make the plan decision-complete and submit it via exit_plan_mode as the final tool call.',
].join('\n\n')

export interface BuildPresetOptions {
  platform?: NodeJS.Platform
  isPackageResolvable?: (packageName: string) => boolean
  /** Whether a full module specifier (including a package subpath) resolves in this host. */
  resolvesSpecifier?: (specifier: string) => boolean
  presetId?: string
  skills?: readonly string[]
  toolDomains?: readonly ExpertToolDomain[]
}

/**
 * DSH 0.2.1-rc.3 exports `./list-agents` and registers `list_agents` only from
 * that entry; 0.2.2-rc.5 folds the registration into the main entry and drops
 * the subpath. The row is kept only where the subpath really resolves, so the
 * same expert stack works on both lines.
 */
const LIST_AGENTS_SUBPATH = '@deepseek-ai/dsh-tool-subagent-control/list-agents'

function pruneUnresolvableRows(
  rows: readonly DynamicPresetRow[],
  isPackageResolvable: (packageName: string) => boolean,
): DynamicPresetRow[] {
  const out: DynamicPresetRow[] = []
  for (const row of rows) {
    if (row.group === true && Array.isArray(row.config)) {
      const nested = pruneUnresolvableRows(row.config, isPackageResolvable)
      if (nested.length > 0) {
        out.push({ ...row, config: nested })
      }
      continue
    }
    if (row.name.startsWith('cordis:') || row.id === 'persona' || isPackageResolvable(row.name)) {
      out.push({ ...row })
    }
  }
  return out
}

/**
 * Build a complete Agent-plane plugin stack for a hired market expert,
 * mirroring `presets/omni-agent/agent.cordis.yml`.
 */
export function buildMarketExpertPluginRows(
  persona: string,
  opts: BuildPresetOptions = {},
): DynamicPresetRow[] {
  const platform = opts.platform ?? process.platform
  const isWin = platform === 'win32'
  const rawRows: DynamicPresetRow[] = [
    {
      id: 'persona',
      name: '@deepseek-ai/dsh-persona',
      config: { prefix: persona },
    },
    {
      id: 'agent-instructions',
      name: '@deepseek-ai/dsh-agent-instructions',
      config: { maxBytes: 65536 },
    },
    {
      id: 'tool-bash',
      name: '@deepseek-ai/dsh-tool-bash',
      disabled: isWin,
    },
    {
      id: 'tool-pwsh',
      name: '@deepseek-ai/dsh-tool-pwsh',
      disabled: !isWin,
    },
    {
      id: 'tool-fs',
      name: '@deepseek-ai/dsh-tool-fs',
    },
    {
      id: 'tool-fs-search',
      name: '@deepseek-ai/dsh-tool-fs-search',
      config: { sampleOverCapGlobResults: false },
    },
    {
      id: 'tool-jobs',
      name: '@deepseek-ai/dsh-tool-jobs',
    },
    {
      id: 'skill-filesystem',
      name: '@deepseek-ai/dsh-skill-filesystem',
    },
    {
      id: 'tool-skill',
      name: '@deepseek-ai/dsh-tool-skill',
    },
    {
      id: 'tool-goal',
      name: '@deepseek-ai/dsh-tool-goal',
    },
    {
      id: 'planning',
      name: 'cordis:group',
      group: true,
      isolate: { planMode: true },
      config: [
        {
          id: 'plan-mode',
          name: '@deepseek-ai/dsh-plan-mode',
          config: { section: PLAN_MODE_SECTION },
        },
      ],
    },
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        {
          id: 'compaction-basic',
          name: '@deepseek-ai/dsh-compaction-basic',
          config: { compactionRetries: 0, headroomTokens: 24576, maxTokens: 24576 },
        },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
    {
      id: 'delegation',
      name: 'cordis:group',
      group: true,
      isolate: { workflowEngine: true },
      config: [
        { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' },
        ...(opts.resolvesSpecifier === undefined || opts.resolvesSpecifier(LIST_AGENTS_SUBPATH)
          ? [{ id: 'tool-subagent-list-agents', name: LIST_AGENTS_SUBPATH }]
          : []),
        {
          id: 'tool-subagent',
          name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'spawn', toolName: 'subagent', backgroundMode: 'continuable' },
        },
        {
          id: 'tool-subagent-fork',
          name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'fork', toolName: 'subagent_fork', backgroundMode: 'continuable' },
        },
        {
          id: 'workflow-ptc',
          name: '@deepseek-ai/dsh-workflow-ptc',
          config: { provider: 'spawn' },
        },
        { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow' },
        {
          id: 'tool-ralph',
          name: '@deepseek-ai/dsh-tool-ralph',
          config: { subagentProvider: 'spawn', maxRounds: 64 },
        },
      ],
    },
    {
      id: 'tool-ask-user',
      name: '@deepseek-ai/dsh-tool-ask-user',
    },
    {
      id: 'tool-todo',
      name: '@deepseek-ai/dsh-tool-todo',
      config: { allowParallelInProgress: true },
    },
    {
      id: 'tool-web',
      name: '@deepseek-ai/dsh-tool-web',
      config: { fetch: true, searchTimeoutMs: 60000 },
    },
    ...(Array.isArray(opts.skills) && opts.skills.length > 0
      ? [{
          id: 'expert-skills',
          name: 'omnimux-market/expert-skills',
          config: {
            ...(opts.presetId ? { presetId: opts.presetId } : {}),
            skills: [...opts.skills],
          },
        }]
      : []),
    ...(Array.isArray(opts.toolDomains) && opts.toolDomains.length > 0
      ? [{
          id: 'expert-tool-scope',
          name: 'omnimux-market/expert-tool-scope',
          config: {
            ...(opts.presetId ? { presetId: opts.presetId } : {}),
            allowedDomains: [...opts.toolDomains],
          },
        }]
      : []),
  ]

  return typeof opts.isPackageResolvable === 'function'
    ? pruneUnresolvableRows(rawRows, opts.isPackageResolvable)
    : rawRows
}

export function buildMarketExpertPresetDefinition(
  exp: Pick<MarketExpertItem, 'id' | 'name' | 'description' | 'order'> & {
    skills?: readonly string[]
    toolDomains?: readonly ExpertToolDomain[]
  },
  opts: BuildPresetOptions = {},
): DynamicPresetDefinition {
  return {
    id: exp.id,
    name: exp.name,
    description: exp.description,
    order: exp.order,
    plugins: buildMarketExpertPluginRows(resolveExpertPersonaText(exp), {
      ...opts,
      presetId: opts.presetId ?? exp.id,
      skills: opts.skills ?? exp.skills,
      toolDomains: opts.toolDomains ?? exp.toolDomains,
    }),
  }
}

export interface ExpertPresetRuntimeOptions {
  home: () => string
  registry: AgentPresetRegistryLike
  isPackageResolvable?: (packageName: string) => boolean
  resolvesSpecifier?: (specifier: string) => boolean
  onChanged?: () => void
}

export interface ExpertInstallOutcome {
  ok: true
  id: string
  status: 'enabled'
  already?: boolean
}

export interface ExpertDisableOutcome {
  ok: true
  id: string
  status: 'disabled'
}

export interface ExpertRestoreOutcome {
  restored: string[]
  failed: Array<{ id: string, error: string }>
}

export class ExpertPresetRuntime {
  private readonly home: () => string
  private readonly registry: AgentPresetRegistryLike
  private readonly isPackageResolvable?: (packageName: string) => boolean
  private readonly resolvesSpecifier?: (specifier: string) => boolean
  private readonly onChanged?: () => void
  private readonly disposers = new Map<string, () => Promise<void>>()
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(options: ExpertPresetRuntimeOptions) {
    this.home = options.home
    this.registry = options.registry
    this.isPackageResolvable = options.isPackageResolvable
    this.resolvesSpecifier = options.resolvesSpecifier
    this.onChanged = options.onChanged
  }

  private serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(id) ?? Promise.resolve()
    const run = prev.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    this.queues.set(id, settled)
    return run.finally(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id)
    })
  }

  async listOfficial(): Promise<DiscoveredPresetRef[]> {
    const rows = await this.registry.list()
    return Array.isArray(rows) ? rows : []
  }

  hasActiveRegistration(id: string): boolean {
    return this.disposers.has(id)
  }

  async install(exp: MarketExpertItem, opts: { notify?: boolean, persist?: boolean } = {}): Promise<ExpertInstallOutcome> {
    const notify = opts.notify !== false
    const persist = opts.persist !== false
    return this.serialize(exp.id, async () => {
      const existingList = await this.listOfficial()
      const existing = existingList.find((row) => row.id === exp.id)
      if (existing && !existing.broken) {
        if (persist) markExpertInstalled(this.home(), exp.id)
        if (notify) this.onChanged?.()
        return { ok: true, id: exp.id, status: 'enabled', already: true }
      }
      // Clean up stale broken registration owned by us before retrying
      const staleDisposer = this.disposers.get(exp.id)
      if (staleDisposer) {
        this.disposers.delete(exp.id)
        await staleDisposer()
      }
      if (typeof this.registry.register !== 'function') {
        throw new Error('当前运行环境不支持动态注册 Agent 预设（agentPresets.register 不可用）')
      }
      const definition = buildMarketExpertPresetDefinition(exp, {
        isPackageResolvable: this.isPackageResolvable,
        resolvesSpecifier: this.resolvesSpecifier,
      })
      const unregister = await this.registry.register(definition)
      this.disposers.set(exp.id, unregister)

      const auditedList = await this.listOfficial()
      const mounted = auditedList.find((row) => row.id === exp.id)
      if (!mounted || mounted.broken) {
        this.disposers.delete(exp.id)
        try {
          await unregister()
        } catch (rollbackErr) {
          console.warn(`[omnimux-market] rollback unregister failed for ${exp.id}: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`)
        }
        const detail = mounted?.broken || 'registered preset not visible in registry.list()'
        throw new Error(`专家「${exp.name}」挂载失败，已回滚：${detail}`)
      }

      if (persist) markExpertInstalled(this.home(), exp.id)
      if (notify) this.onChanged?.()
      return { ok: true, id: exp.id, status: 'enabled' }
    })
  }

  async disable(id: string, opts: { notify?: boolean } = {}): Promise<ExpertDisableOutcome> {
    const notify = opts.notify !== false
    const exp = findMarketExpertById(id)
    if (!exp) {
      throw new Error(`预设「${id}」不是可卸载的市场专家（系统预置或用户自建预设不可在此禁用）`)
    }
    return this.serialize(id, async () => {
      const dispose = this.disposers.get(id)
      if (dispose) {
        this.disposers.delete(id)
        await dispose()
      }
      markExpertDisabled(this.home(), id)
      if (notify) this.onChanged?.()
      return { ok: true, id, status: 'disabled' }
    })
  }

  async restoreInstalled(experts: readonly MarketExpertItem[] = DEFAULT_MARKET_EXPERTS): Promise<ExpertRestoreOutcome> {
    const ledger = readExpertLedger(this.home())
    const restored: string[] = []
    const failed: Array<{ id: string, error: string }> = []
    const expertById = new Map(experts.map((exp) => [exp.id, exp]))

    for (const id of ledger.installed) {
      const exp = expertById.get(id)
      if (!exp) continue
      try {
        await this.install(exp, { notify: false, persist: false })
        restored.push(id)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.warn(`[omnimux-market] failed to restore installed expert ${id}: ${message}`)
        failed.push({ id, error: message })
      }
    }

    if (restored.length > 0) {
      this.onChanged?.()
    }
    return { restored, failed }
  }

  async disposeAll(): Promise<void> {
    const entries = [...this.disposers.entries()]
    this.disposers.clear()
    for (const [id, dispose] of entries) {
      try {
        await dispose()
      } catch (err) {
        console.warn(`[omnimux-market] failed to dispose dynamic expert ${id}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
}
