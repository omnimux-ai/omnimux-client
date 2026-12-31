/**
 * Pure agent/model catalog mapping, cross-channel search, effort normalization,
 * ACP caveat detection, and auth-method chip projection for the composer switcher.
 */

export const AGENT_RAIL_ORDER = Object.freeze([
  'cloud',
  'codex',
  'antigravity',
  'claude',
  'kimi',
  'cursor',
  'grok',
  'qwen',
  'byok',
])

export const LOCAL_AGENT_IDS = Object.freeze([
  'codex',
  'antigravity',
  'claude',
  'kimi',
  'cursor',
  'grok',
  'qwen',
])

export const ACP_STATELESS_AGENT_IDS = new Set(['antigravity', 'cursor', 'grok', 'qwen'])

export const CLOUD_PROVIDER_IDS = new Set(['omnimux', 'deepseek-account', 'deepseek-official'])

export const OFF_HIDDEN_PROVIDERS = new Set(['deepseek-account', 'deepseek-official'])

export const PROVIDER_TO_TAB = Object.freeze({
  omnimux: 'cloud',
  'deepseek-account': 'cloud',
  'deepseek-official': 'cloud',
  'openai-codex': 'codex',
  'antigravity-cli': 'antigravity',
  anthropic: 'claude',
  'kimi-coding': 'kimi',
  'cursor-cli': 'cursor',
  'grok-cli': 'grok',
  'qwen-cli': 'qwen',
})

export const TAB_DISPLAY_NAMES = Object.freeze({
  cloud: 'OmniMux',
  codex: 'Codex',
  antigravity: 'Antigravity',
  claude: 'Claude',
  kimi: 'Kimi',
  cursor: 'Cursor',
  grok: 'Grok',
  qwen: 'Qwen',
  byok: 'BYOK',
})

export const TAB_TO_AGENT_ID = Object.freeze({
  codex: 'codex',
  antigravity: 'antigravity',
  claude: 'claude',
  kimi: 'kimi',
  cursor: 'cursor',
  grok: 'grok',
  qwen: 'qwen',
})

const EFFORT_LABEL_KEYS = Object.freeze({
  off: 'composerSwitcher.effort.off',
  minimal: 'composerSwitcher.effort.minimal',
  low: 'composerSwitcher.effort.low',
  medium: 'composerSwitcher.effort.medium',
  high: 'composerSwitcher.effort.high',
  xhigh: 'composerSwitcher.effort.xhigh',
  max: 'composerSwitcher.effort.max',
})

const AUTH_CHIP_PROVIDERS = new Set(['antigravity-cli', 'openai-codex', 'anthropic'])

const SEMVER_DISPLAY_RE = /(\d+\.\d+\.\d+)/

export function formatShortVersion(rawVersion) {
  const match = SEMVER_DISPLAY_RE.exec(String(rawVersion || ''))
  return match ? `v${match[1]}` : ''
}

/**
 * Map a DSH catalog provider id to a composer rail tab id.
 * Unknown custom providers fall into `byok`.
 * @param {string | null | undefined} providerId
 * @returns {string}
 */
export function tabForProvider(providerId) {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!id) return 'cloud'
  if (Object.hasOwn(PROVIDER_TO_TAB, id)) return PROVIDER_TO_TAB[id]
  return 'byok'
}

export function isLocalAgentTab(tabId) {
  return Object.hasOwn(TAB_TO_AGENT_ID, tabId)
}

export function isAcpStatelessTab(tabId) {
  return ACP_STATELESS_AGENT_IDS.has(tabId)
}

export function agentDisplayName(tabId, t, agentRow) {
  if (tabId === 'cloud') return t ? t('composerSwitcher.tab.cloud') : '官方云端'
  if (tabId === 'byok') return t ? t('composerSwitcher.tab.byok') : '自有接口'
  if (typeof agentRow?.name === 'string' && agentRow.name.trim()) return agentRow.name.trim()
  return TAB_DISPLAY_NAMES[tabId] || tabId
}

export function hasByokEntries(groups = [], byokConfig = null) {
  for (const group of Array.isArray(groups) ? groups : []) {
    if (group?.id && tabForProvider(group.id) === 'byok' && Array.isArray(group.models) && group.models.length > 0) {
      return true
    }
  }
  const providers = byokConfig?.providers
  if (Array.isArray(providers)) {
    return providers.some((p) => p?.configured === true || p?.enabled === true)
  }
  if (providers && typeof providers === 'object') {
    return Object.values(providers).some((p) => p?.configured === true || p?.enabled === true)
  }
  return false
}

/**
 * Build ordered agent rail tabs with live catalog models and agent scan metadata.
 * @param {{
 *   groups?: readonly any[],
 *   agents?: readonly any[],
 *   byokConfig?: any,
 *   t?: (key: string, params?: Record<string, any>) => string,
 * }} input
 */
export function buildAgentTabs({ groups = [], agents = [], byokConfig = null, t } = {}) {
  const agentMap = new Map()
  for (const row of Array.isArray(agents) ? agents : []) {
    if (row?.id) agentMap.set(row.id, row)
  }

  const modelsByTab = new Map()
  const groupsByTab = new Map()
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!group?.id) continue
    const tabId = tabForProvider(group.id)
    if (!groupsByTab.has(tabId)) groupsByTab.set(tabId, [])
    groupsByTab.get(tabId).push(group)
    if (!modelsByTab.has(tabId)) modelsByTab.set(tabId, [])
    for (const model of Array.isArray(group.models) ? group.models : []) {
      modelsByTab.get(tabId).push({
        provider: group.id,
        providerName: group.name || group.id,
        id: model.id,
        name: model.name || model.id,
        description: model.description || '',
        reasoning: model.reasoning,
        tabId,
      })
    }
  }

  const showByok = hasByokEntries(groups, byokConfig)
  const tabs = []
  for (const tabId of AGENT_RAIL_ORDER) {
    if (tabId === 'byok' && !showByok) continue
    const agent = agentMap.get(tabId) || null
    const models = modelsByTab.get(tabId) || []
    const lockedModels = tabId === 'codex' || tabId === 'claude'
      ? (Array.isArray(agent?.cliUpdatePrompt?.lockedModels) ? agent.cliUpdatePrompt.lockedModels : [])
      : []
    const isConnected = models.length > 0
      || (tabId === 'cloud' && (groupsByTab.get('cloud')?.length || 0) > 0)
    const status = isConnected
      ? 'ready'
      : (agent?.installed === true ? 'needs-auth' : (isLocalAgentTab(tabId) ? 'not-installed' : 'empty'))

    tabs.push({
      id: tabId,
      name: agentDisplayName(tabId, t, agent),
      shortName: TAB_DISPLAY_NAMES[tabId] || tabId,
      agent,
      groups: groupsByTab.get(tabId) || [],
      models,
      lockedModels,
      cliUpdatePrompt: (tabId === 'codex' || tabId === 'claude') ? (agent?.cliUpdatePrompt || null) : null,
      isLocal: isLocalAgentTab(tabId),
      isAcpStateless: isAcpStatelessTab(tabId),
      isConnected,
      status,
    })
  }
  return tabs
}

/**
 * Filter models across all tabs (search mode) or return active tab entries.
 * Supports case-insensitive substring and whitespace-separated token matching.
 * @param {readonly any[]} tabs
 * @param {string} activeTabId
 * @param {string} rawQuery
 */
export function filterTabModels(tabs, activeTabId, rawQuery) {
  const query = String(rawQuery || '').trim().toLowerCase()
  if (!query) {
    const active = tabs.find((tab) => tab.id === activeTabId) || tabs[0] || null
    return {
      searching: false,
      activeTab: active,
      models: active ? active.models : [],
      lockedModels: active ? active.lockedModels : [],
    }
  }
  const tokens = query.split(/\s+/).filter(Boolean)
  const matches = []
  for (const tab of tabs) {
    for (const model of tab.models) {
      const haystack = `${tab.name} ${tab.shortName} ${model.providerName} ${model.name} ${model.id} ${model.description}`.toLowerCase()
      if (tokens.every((token) => haystack.includes(token))) {
        matches.push({ ...model, tabName: tab.name })
      }
    }
  }
  return {
    searching: true,
    activeTab: null,
    models: matches,
    lockedModels: [],
  }
}

export function formatEffortLabel(effortId, fallbackName, t) {
  if (!effortId) return t ? t('composerSwitcher.effort.default') : '默认'
  const key = Object.hasOwn(EFFORT_LABEL_KEYS, effortId) ? EFFORT_LABEL_KEYS[effortId] : ''
  if (key && t) return t(key)
  if (fallbackName && String(fallbackName).trim()) return String(fallbackName).trim()
  return String(effortId)
}

/**
 * Build discrete horizontal effort slider stops honoring DSH's `OFF_HIDDEN_PROVIDERS` rule.
 * @param {string | null | undefined} providerId
 * @param {{ efforts?: readonly any[], defaultEffort?: string } | null | undefined} reasoning
 * @param {(key: string) => string} [t]
 */
export function buildEffortChoices(providerId, reasoning, t) {
  if (!reasoning || !Array.isArray(reasoning.efforts) || reasoning.efforts.length === 0) {
    return []
  }
  const hidesOff = providerId ? OFF_HIDDEN_PROVIDERS.has(providerId) : false
  const offered = hidesOff
    ? reasoning.efforts.filter((effort) => effort.id !== 'off' || effort.id === reasoning.defaultEffort)
    : reasoning.efforts
  const choices = []
  if (reasoning.defaultEffort === undefined) {
    choices.push({
      key: 'provider-default',
      effort: undefined,
      label: formatEffortLabel(undefined, '', t),
    })
  }
  for (const effort of offered) {
    choices.push({
      key: `effort:${effort.id}`,
      effort: effort.id,
      label: formatEffortLabel(effort.id, effort.name, t),
    })
  }
  return choices
}

export function findSelectedModel(tabs, current) {
  if (!current?.provider || !current?.model) return null
  for (const tab of tabs) {
    const model = tab.models.find((item) => item.provider === current.provider && item.id === current.model)
    if (model) return { tab, model }
  }
  return null
}

/**
 * Resolve the bottom composer auth-method chip for `antigravity-cli`, `openai-codex`,
 * and `anthropic`. Returns `null` for all other providers.
 * @param {{
 *   providerId?: string | null,
 *   agents?: readonly any[],
 *   byokConfig?: any,
 *   t?: (key: string, params?: Record<string, any>) => string,
 * }} input
 */
export function resolveAuthChipModel({ providerId, agents = [], byokConfig = null, t } = {}) {
  const pid = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!AUTH_CHIP_PROVIDERS.has(pid)) return null

  const tr = (key, params, fallback) => {
    if (typeof t !== 'function') return fallback
    const val = t(key, params)
    return typeof val === 'string' && val && val !== key ? val : fallback
  }
  const byId = new Map((Array.isArray(agents) ? agents : []).map((row) => [row.id, row]))
  const hasByokProvider = (names) => {
    const list = Array.isArray(byokConfig?.providers)
      ? byokConfig.providers
      : (byokConfig?.providers && typeof byokConfig.providers === 'object' ? Object.values(byokConfig.providers) : [])
    return list.some((entry) => {
      const id = String(entry?.provider || entry?.providerId || entry?.id || '').toLowerCase()
      return names.includes(id) && (entry?.configured === true || entry?.enabled === true)
    })
  }

  if (pid === 'antigravity-cli') {
    const agent = byId.get('antigravity') || null
    const probe = agent?.authMethods || null
    const detectedMap = new Map((Array.isArray(probe?.methods) ? probe.methods : []).map((m) => [m.id, m.detected === true]))
    const versionText = probe?.version || formatShortVersion(agent?.version)
    const runtimeLabel = tr(
      'composerSwitcher.auth.runtimeVersion',
      { bin: probe?.binaryName || 'agy', version: versionText ? ` ${versionText}` : '' },
      `运行于：你的 ${probe?.binaryName || 'agy'}${versionText ? ` ${versionText}` : ''}`,
    )
    const methods = [
      {
        id: 'google-account',
        label: tr('composerSwitcher.auth.agyGoogleAccount', undefined, 'Google 账户'),
        badge: detectedMap.get('google-account') || agent?.auth?.state === 'signed-in'
          ? tr('composerSwitcher.auth.badgeDetected', undefined, '已检测')
          : '',
        active: (probe?.activeMethod || 'google-account') === 'google-account',
        action: 'login',
      },
      {
        id: 'gemini-enterprise',
        label: tr('composerSwitcher.auth.agyEnterprise', undefined, 'Gemini Enterprise…'),
        badge: detectedMap.get('gemini-enterprise') ? tr('composerSwitcher.auth.badgeDetected', undefined, '已检测') : '',
        active: probe?.activeMethod === 'gemini-enterprise',
        action: 'settings',
      },
      {
        id: 'gemini-api-key',
        label: tr('composerSwitcher.auth.agyApiKey', undefined, 'Gemini API 密钥…'),
        badge: detectedMap.get('gemini-api-key') || hasByokProvider(['google', 'gemini'])
          ? tr('composerSwitcher.auth.badgeDetected', undefined, '已检测')
          : '',
        active: probe?.activeMethod === 'gemini-api-key',
        action: 'settings',
      },
      {
        id: 'google-agent-platform',
        label: tr('composerSwitcher.auth.agyAgentPlatform', undefined, 'Google Agent Platform'),
        badge: detectedMap.get('google-agent-platform') ? tr('composerSwitcher.auth.badgeDetected', undefined, '已检测') : '',
        active: probe?.activeMethod === 'google-agent-platform',
        action: 'settings',
      },
    ]
    const active = methods.find((m) => m.active) || methods[0]
    return {
      agentId: 'antigravity',
      providerId: pid,
      title: tr('composerSwitcher.auth.agyTitle', undefined, 'Antigravity 登录方式'),
      activeLabel: active.label.replace(/…$/, ''),
      runtimeLabel,
      methods,
    }
  }

  const isCodex = pid === 'openai-codex'
  const agentId = isCodex ? 'codex' : 'claude'
  const agent = byId.get(agentId) || null
  const binName = isCodex ? 'codex' : 'claude'
  const versionText = formatShortVersion(agent?.version)
  const runtimeLabel = agent?.installed
    ? tr(
        'composerSwitcher.auth.runtimeVersion',
        { bin: binName, version: versionText ? ` ${versionText}` : '' },
        `运行于：你的 ${binName}${versionText ? ` ${versionText}` : ''}`,
      )
    : tr('composerSwitcher.auth.cliNotInstalled', { bin: binName }, `未检测到本地 ${binName}`)
  const subscriptionConnected = agent?.subscription?.connected === true
  const importable = agent?.subscription?.cliImport?.importable === true
  const apiKeyConfigured = hasByokProvider(isCodex ? ['openai', 'codex'] : ['anthropic', 'claude'])
  const activeId = subscriptionConnected
    ? 'subscription'
    : (importable ? 'cli-import' : (apiKeyConfigured ? 'api-key' : 'subscription'))

  const methods = [
    {
      id: 'subscription',
      label: isCodex
        ? tr('composerSwitcher.auth.codexSubscription', undefined, 'ChatGPT 订阅')
        : tr('composerSwitcher.auth.claudeSubscription', undefined, 'Claude 订阅'),
      badge: subscriptionConnected ? tr('composerSwitcher.auth.badgeConnected', undefined, '已连接') : '',
      active: activeId === 'subscription',
      action: 'oauth',
      oauthMode: agent?.subscription?.oauthMethods?.[0] || 'browser',
      disabled: !(agent?.subscription?.oauthMethods?.length > 0),
    },
    {
      id: 'cli-import',
      label: tr('composerSwitcher.auth.importLocal', undefined, '导入本地凭据'),
      badge: importable ? tr('composerSwitcher.auth.badgeDetected', undefined, '已检测') : '',
      active: activeId === 'cli-import',
      action: 'import-auth',
      disabled: !importable,
    },
    {
      id: 'api-key',
      label: isCodex
        ? tr('composerSwitcher.auth.codexApiKey', undefined, 'OpenAI API 密钥…')
        : tr('composerSwitcher.auth.claudeApiKey', undefined, 'Anthropic API 密钥…'),
      badge: apiKeyConfigured ? tr('composerSwitcher.auth.badgeConfigured', undefined, '已配置') : '',
      active: activeId === 'api-key',
      action: 'settings',
    },
  ]
  const active = methods.find((m) => m.active) || methods[0]
  return {
    agentId,
    providerId: pid,
    title: isCodex
      ? tr('composerSwitcher.auth.codexTitle', undefined, 'Codex 登录方式')
      : tr('composerSwitcher.auth.claudeTitle', undefined, 'Claude 登录方式'),
    activeLabel: active.label.replace(/…$/, ''),
    runtimeLabel,
    methods,
  }
}
