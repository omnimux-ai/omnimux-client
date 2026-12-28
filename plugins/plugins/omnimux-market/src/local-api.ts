import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError } from './http.js'
import {
  handleCatalogInstall,
  handleCatalogSummon,
  handleCatalogUninstall,
  handleConnectors,
  handleExpertMarketDisable,
  handleExpertMarketInstall,
  handleExpertMarketList,
  handleExperts,
  handleSuiteInstall,
  handleSuiteUninstall,
} from './local-api-catalog.js'
import { handleHomeCustomOrder } from './local-api-home-order.js'
import { MAX_API_BODY_BYTES, readBody, sendJson, type ApiMethodHandler } from './local-api-http.js'
import {
  handleConfigRoute,
  handleInstalledPluginsRoute,
  handlePluginCategoriesRoute,
  handlePluginInstallCancelRoute,
  handlePluginInstallRoute,
  handlePluginInstallStatusRoute,
  handlePluginRestartRoute,
  handlePluginsRoute,
  handleUpdate,
  handleUpdateCheck,
} from './local-api-plugins.js'
import {
  handleRatings,
  handleSearch,
  handleSkillContent,
  handleSkillDetail,
  handleSkillInstall,
  handleSkillList,
  handleSkillTab,
  handleSkillUninstall,
  handleTryAttach,
  handleTryDetach,
} from './local-api-skills.js'
import { trustedRestartRequest } from './restart.js'
import type { PluginConfig } from './types.js'

export { MAX_API_BODY_BYTES }
export { handleWorkshopApi, type WorkshopApiHost } from './local-api-workshop.js'
export {
  setActiveProfileContextProvider,
  setAgentPresetsNotify,
  setAgentPresetsProvider,
  setExpertPresetRuntime,
  setSkillsRuntimeProvider,
  type SkillsRuntimeProvider,
} from './local-api-runtime.js'
export {
  clearHomeOrderState,
  homeOrderStatePath,
  setHomeOrderPathsForTests,
  writeHomeOrderState,
} from './local-api-home-order.js'
export {
  MARKET_ASSET_CDN,
  catalogAssetUrl,
  handleIcon,
  saveAvatarDiskCache,
  type HandleIconDeps,
} from './local-api-icon.js'

export {
  DEFAULT_MARKET_EXPERTS,
  SYSTEM_PRESET_METADATA,
  disableMarketExpertPreset,
  findMarketExpertById,
  getMarketExpertStatus,
  installMarketExpertPreset,
  isMarketExpertId,
  materializeEnabledMarketExperts,
  reconcileMarketExperts,
  resolveExpertPersonaText,
  type DiscoveredPresetRef,
  type ExpertBootstrapStarter,
  type ExpertStage,
  type ExpertStatus,
  type MarketExpertItem,
} from './expert-market.js'
export {
  ALL_EXPERT_TOOL_DOMAINS,
  MANAGED_DOMAIN_RULES,
  computeDeniedTools,
  resolveManagedToolDomain,
  type ExpertToolDomain,
} from './expert-tool-domains.js'
export {
  expertLedgerPath,
  markExpertDisabled,
  markExpertInstalled,
  readExpertLedger,
  writeExpertLedger,
  type ExpertInstallLedger,
} from './expert-ledger.js'
export {
  ExpertPresetRuntime,
  buildMarketExpertPluginRows,
  buildMarketExpertPresetDefinition,
  type AgentPresetRegistryLike,
  type DynamicPresetDefinition,
  type DynamicPresetRow,
} from './expert-runtime.js'
export {
  agentPresetCordis,
  healAgentPresetCordis,
  healInstalledAgentPresets,
  writeAgentPreset,
} from './expert-presets.js'

export const MUTATING_METHODS = new Set([
  'install',
  'uninstall',
  'pluginInstall',
  'pluginInstallCancel',
  'pluginUninstall',
  'pluginRestart',
  'catalogInstall',
  'catalogSummon',
  'catalogUninstall',
  'suiteInstall',
  'suiteUninstall',
  'expertMarketInstall',
  'expertMarketDisable',
  'tryAttach',
  'tryDetach',
])

const API_ROUTE_TABLE: Record<string, ApiMethodHandler> = {
  search: handleSearch,
  ratings: handleRatings,
  install: handleSkillInstall,
  list: handleSkillList,
  uninstall: handleSkillUninstall,
  config: handleConfigRoute,
  updateCheck: handleUpdateCheck,
  update: handleUpdate,
  pluginCategories: handlePluginCategoriesRoute,
  plugins: handlePluginsRoute,
  installedPlugins: handleInstalledPluginsRoute,
  pluginInstall: handlePluginInstallRoute,
  pluginInstallCancel: handlePluginInstallCancelRoute,
  pluginInstallStatus: handlePluginInstallStatusRoute,
  pluginRestart: handlePluginRestartRoute,
  detail: handleSkillDetail,
  skillTab: handleSkillTab,
  skillContent: handleSkillContent,
  exploreFile: handleSkillContent,
  homeCustomOrder: handleHomeCustomOrder,
  expertMarketList: handleExpertMarketList,
  expertMarketInstall: handleExpertMarketInstall,
  expertMarketDisable: handleExpertMarketDisable,
  experts: handleExperts,
  connectors: handleConnectors,
  catalogInstall: handleCatalogInstall,
  catalogSummon: handleCatalogSummon,
  catalogUninstall: handleCatalogUninstall,
  suiteInstall: handleSuiteInstall,
  suiteUninstall: handleSuiteUninstall,
  tryAttach: handleTryAttach,
  tryDetach: handleTryDetach,
}

export async function handleApi(req: IncomingMessage, res: ServerResponse, cfg: PluginConfig): Promise<void> {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const body = req.method === 'POST' ? await readBody(req) : {}
    const method = String(body.method || url.searchParams.get('method') || 'search')

    const isMutating = MUTATING_METHODS.has(method) || (method === 'config' && Boolean(body.save))
    if (isMutating) {
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed: mutating operations require POST' })
      }
      if (!trustedRestartRequest(req)) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden: mutating operations are limited to same-origin requests' })
      }
    }

    const handler = Object.prototype.hasOwnProperty.call(API_ROUTE_TABLE, method) ? API_ROUTE_TABLE[method] : undefined
    if (handler) {
      return await handler({ req, res, cfg, url, body, method })
    }

    return sendJson(res, 400, { ok: false, error: 'unknown method' })
  } catch (err) {
    const status = err instanceof HttpError && err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    return sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
