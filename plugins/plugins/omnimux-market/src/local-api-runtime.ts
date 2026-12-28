import type { ActiveProfileContext } from './builtin-plugins.js'
import type { DiscoveredPresetRef } from './expert-market.js'
import type { ExpertPresetRuntime } from './expert-runtime.js'

/**
 * 官方 `@deepseek-ai/dsh-client-ui-agent-preset` 的 seat 控制器在收到
 * `settings/document-updated`（命名空间 `agent-preset-registry`）时重读列表，
 * 市场安装/禁用/启动恢复后由 host 注入此钩子广播一次，免重启即时可见。
 */
let agentPresetsNotify: (() => void) | null = null

export function setAgentPresetsNotify(fn: (() => void) | null): void {
  agentPresetsNotify = typeof fn === 'function' ? fn : null
}

export function notifyAgentPresetsChanged(): void {
  try {
    agentPresetsNotify?.()
  } catch (err) {
    console.warn(`[omnimux-market] agentPresetsNotify failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * 官方 `ctx.agentPresets.list()` 发现服务注入点。
 * 专家市场以官方动态注册表为唯一运行态权威数据源。
 */
let agentPresetsProvider: (() => Promise<DiscoveredPresetRef[] | unknown[]>) | null = null

export function setAgentPresetsProvider(fn: (() => Promise<DiscoveredPresetRef[] | unknown[]>) | null): void {
  agentPresetsProvider = typeof fn === 'function' ? fn : null
}

export function getAgentPresetsProvider(): (() => Promise<DiscoveredPresetRef[] | unknown[]>) | null {
  return agentPresetsProvider
}

/**
 * 动态专家注册运行时注入点（host 侧注入 `ExpertPresetRuntime`）。
 */
let expertPresetRuntime: ExpertPresetRuntime | null = null

export function setExpertPresetRuntime(runtime: ExpertPresetRuntime | null): void {
  expertPresetRuntime = runtime ?? null
}

export function getExpertPresetRuntime(): ExpertPresetRuntime | null {
  return expertPresetRuntime
}

export interface SkillsRuntimeProvider {
  list?: () => Promise<Array<{ name?: string; provider?: string }>>
  get?: (slug: string) => Promise<{ content?: string } | undefined>
}

/**
 * DSH 原生 `ctx.skills` 运行时只读注入点（host 侧注入），用于：
 * 1. `handleSkillList` 汇报真实运行态 Provider 可用技能（排除远端目录占位 `omnimux-catalog`）；
 * 2. `handleTryAttach` 在本地包未命中时向运行态 `ctx.skills.get(slug)` 解析正文。
 */
let skillsRuntimeProvider: SkillsRuntimeProvider | null = null

export function setSkillsRuntimeProvider(provider: SkillsRuntimeProvider | null): void {
  skillsRuntimeProvider = provider ?? null
}

export function getSkillsRuntimeProvider(): SkillsRuntimeProvider | null {
  return skillsRuntimeProvider
}

let activeProfileContextProvider: (() => ActiveProfileContext) | null = null

export function setActiveProfileContextProvider(fn: (() => ActiveProfileContext) | null): void {
  activeProfileContextProvider = typeof fn === 'function' ? fn : null
}

export function getActiveProfileContextProvider(): (() => ActiveProfileContext) | null {
  return activeProfileContextProvider
}

export async function listLiveRuntimeProviderSlugs(): Promise<string[]> {
  if (!skillsRuntimeProvider || typeof skillsRuntimeProvider.list !== 'function') return []
  try {
    const entries = await skillsRuntimeProvider.list()
    if (!Array.isArray(entries)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const entry of entries) {
      const slug = String(entry?.name || '').trim()
      if (!slug || seen.has(slug)) continue
      // `omnimux-catalog` 暴露全量目录（含未安装远端 git 项），不代表已安装/已注册的运行态技能
      if (String(entry?.provider || '') === 'omnimux-catalog') continue
      seen.add(slug)
      out.push(slug)
    }
    return out
  } catch (err) {
    console.warn(`[omnimux-market] skillsRuntimeProvider.list failed: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}
