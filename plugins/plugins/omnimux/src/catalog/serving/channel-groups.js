/**
 * OmniMux Model Channel Groups and Routing Strategies.
 * Supports Brand -> Model ID -> Channel Group hierarchical routing,
 * with 'auto', 'stability_first', and 'cost_first' dispatching policies.
 *
 * P1b: which lines a model may use is decided by the gateway snapshot's
 * `enable_groups`. Its `group_order` and `default_group` govern the picker.
 * `group_ratio` and per-model billing determine prices. The local table supplies
 * labels, badges, SLA and compatibility constraints for lines the snapshot sells.
 */

import { formatChannelGroupDisplayLabel } from '../../../lib/model-contracts.js'
import { gatewayCandidates, parseModelAndGroup, toProductId } from './id-universe.js'
import {
  BYOK_PROVIDER_DISPLAY_MAP,
  buildByokChannelGroup,
  collectByokChannelGroups,
  extractByokConstraints,
  inferCapabilityFromModel,
  synthesizeExplicitByokGroup,
} from './byok-channels.js'
import { comparatorFor, pointsOf } from './channel-ranking.js'
import { loadDispositions, resolveDisposition } from '../contract/dispositions.js'
import { gatewayPricingBlock } from '../pricing-calculator.js'
import { resolveCurrentSnapshot } from '../cloud/current.js'
import {
  findSnapshotModel,
  gatewayEnableGroups,
  gatewayGroupDisplay,
  snapshotGroupLabels,
  snapshotGroupRatio,
} from '../cloud/view.js'

export {
  BYOK_PROVIDER_DISPLAY_MAP,
  buildByokChannelGroup,
  extractByokConstraints,
  inferCapabilityFromModel,
  parseModelAndGroup,
  pointsOf,
}

export const ROUTING_STRATEGIES = Object.freeze(['auto', 'stability_first', 'cost_first'])

/**
 * Per-model labels, badges, SLA and compatibility constraints for gateway lines.
 * Membership and pricing always come from the gateway snapshot via `snapshotChannelGroups`.
 */
export const MODEL_CHANNEL_GROUPS = Object.freeze({
  "seedance-2-0": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "官方原生",
      "sla": {
        "stability24h": 98,
        "avgWaitTimeSec": 90
      },
      "wireGroup": "default",
      "enabled": true
    }
  ],
  "seedance-2-0-fast": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "极速出片",
      "sla": {
        "stability24h": 100,
        "avgWaitTimeSec": 30
      },
      "wireGroup": "default",
      "enabled": true
    }
  ],
  "seedance-2-0-mini": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "轻量视频",
      "sla": {
        "stability24h": 100,
        "avgWaitTimeSec": 45
      },
      "wireGroup": "default",
      "enabled": true
    }
  ],
  "seedance-2-5": [
    {
      "id": "seedance-2-5-480p",
      "label": "经济版",
      "badge": "480p",
      "constraints": { "parameters": { "resolution": { "fixed": "480p" } } }
    },
    {
      "id": "seedance-2-5-480p-pro",
      "label": "优选版",
      "badge": "480p",
      "constraints": { "parameters": { "resolution": { "fixed": "480p" } } }
    },
    {
      "id": "seedance-2-5-720p",
      "label": "标准版",
      "badge": "720p",
      "constraints": { "parameters": { "resolution": { "fixed": "720p" } } }
    },
    {
      "id": "seedance-2-5-720p-pro",
      "label": "旗舰版",
      "badge": "720p",
      "constraints": { "parameters": { "resolution": { "fixed": "720p" } } }
    }
  ],
  "gpt-image-2.5": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "基础清晰度 / 异步出图",
      "wireGroup": "default",
      "constraints": {
        "parameters": {
          "resolution": {
            "fixed": "1K"
          },
          "quality": {
            "supported": false
          },
          "n": {
            "fixed": 1
          }
        }
      },
      "enabled": true
    },
    {
      "id": "economy",
      "label": "经济版",
      "badge": "独立线路",
      "wireGroup": "gpt-image-2.5-economy",
      "enabled": true
    }
  ],
  "gemini-3.8-flash": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "Google 官方",
      "sla": {
        "stability24h": 99,
        "avgWaitTimeSec": 8
      },
      "wireGroup": "default",
      "enabled": true
    }
  ],
  "seedream-5-0-pro": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "Seedream 官方",
      "wireGroup": "default",
      "enabled": true
    }
  ],
  "suno": [
    {
      "id": "standard",
      "label": "标准版",
      "badge": "Suno 官方",
      "wireGroup": "default",
      "enabled": true
    }
  ]
})

/**
 * 模块内部闭包保护：汇聚所有在 MODEL_CHANNEL_GROUPS 中声明的官方渠道 ID 与 wireGroup 集合，
 * 杜绝跨文件硬编码与维护漂移。
 */
const OFFICIAL_CHANNEL_ID_SET = (() => {
  const ids = new Set(['official', 'default', 'standard', 'fast'])
  for (const groupList of Object.values(MODEL_CHANNEL_GROUPS)) {
    if (Array.isArray(groupList)) {
      for (const group of groupList) {
        if (group && typeof group.id === 'string' && group.id.trim()) {
          ids.add(group.id.toLowerCase().trim())
        }
        if (group && typeof group.wireGroup === 'string' && group.wireGroup.trim()) {
          ids.add(group.wireGroup.toLowerCase().trim())
        }
      }
    }
  }
  return ids
})()

/** 对外仅暴露只读数组，杜绝通过引用执行外部篡改操作 */
export const OFFICIAL_CHANNEL_IDS = Object.freeze(Array.from(OFFICIAL_CHANNEL_ID_SET))

/**
 * Every line name the gateway itself publishes: its group ratios, labels, auto
 * order and the `enable_groups` of each model. P1b treats the gateway as the
 * authority for "is this an official line?", so a line the gateway sells is
 * never misread as a user-defined BYOK channel.
 *
 * @param {unknown} snapshot
 * @returns {Set<string>}
 */
function snapshotGroupIdSet(snapshot) {
  const ids = new Set()
  const add = (value) => {
    const id = typeof value === 'string' ? value.toLowerCase().trim() : ''
    if (id) ids.add(id)
  }
  for (const key of Object.keys(snapshot?.groups?.ratio ?? {})) add(key)
  for (const key of Object.keys(snapshot?.groups?.usable ?? {})) add(key)
  for (const key of Array.isArray(snapshot?.groups?.auto) ? snapshot.groups.auto : []) add(key)
  for (const model of Array.isArray(snapshot?.models) ? snapshot.models : []) {
    for (const group of Array.isArray(model?.enableGroups) ? model.enableGroups : []) add(group)
  }
  return ids
}

/**
 * 只读辅助函数：判断给定渠道 ID 是否属于官方渠道白名单。
 *
 * With a snapshot, the gateway's own group vocabulary joins the whitelist, so a
 * line that only the gateway publishes (a dedicated tier the local override
 * table never listed) still counts as an official channel.
 *
 * @param {unknown} id
 * @param {unknown} [snapshot]
 * @returns {boolean}
 */
export function isOfficialChannelId(id, snapshot) {
  if (typeof id !== 'string') return false
  const trimmed = id.toLowerCase().trim()
  if (!trimmed) return false
  if (OFFICIAL_CHANNEL_ID_SET.has(trimmed)) return true
  return snapshot ? snapshotGroupIdSet(snapshot).has(trimmed) : false
}

/** A grouped video task carries one explicit line, including through the canvas seam. */
export function effectiveVideoRequestedGroup(request) {
  const inline = parseModelAndGroup(request?.model).group
  const field = typeof request?.group === 'string' ? request.group.trim() : ''
  const allowed = request?.allowedGroups
  const singleton = Array.isArray(allowed) && allowed.length === 1 && typeof allowed[0] === 'string'
    ? allowed[0].trim() : ''
  const selected = inline || field || singleton
  if (!selected || selected.toLowerCase() === 'auto') return undefined
  if (inline && field && inline.toLowerCase() !== field.toLowerCase()) return undefined
  if (allowed != null && (!singleton || singleton.toLowerCase() !== selected.toLowerCase())) return undefined
  return selected
}

/**
 * Build one model's lines from the gateway snapshot (P1b).
 *
 * The snapshot supplies membership, order, the default and prices. Labels and
 * other display metadata may be enriched by the local table.
 *
 * @param {string} modelId canonical product id
 * @param {unknown} snapshot normalized gateway snapshot
 * @param {Set<string>} [supportedGroups] groups with a client-supported operation
 * @returns {object[]}
 */
export function snapshotChannelGroups(modelId, snapshot, supportedGroups) {
  const canonical = toProductId(modelId)
  if (!canonical || !snapshot) return []
  const snapshotModel = findSnapshotModel(snapshot, canonical)
  const enableGroups = gatewayEnableGroups(snapshotModel)
  if (!snapshotModel || enableGroups.length === 0) return []
  const ratios = snapshotGroupRatio
  const labels = snapshotGroupLabels(snapshot)
  const effective = snapshotModel.effectiveVideo
  const overrides = !effective && Array.isArray(MODEL_CHANNEL_GROUPS[canonical]) ? MODEL_CHANNEL_GROUPS[canonical] : []
  /** @type {Map<string, object>} */
  const overrideByWire = new Map()
  for (const group of overrides) {
    const key = typeof group?.wireGroup === 'string' && group.wireGroup.trim()
      ? group.wireGroup.trim()
      : (typeof group?.id === 'string' ? group.id.trim() : '')
    if (key && !overrideByWire.has(key)) overrideByWire.set(key, group)
  }

  const permitted = enableGroups.filter((group) => {
    if (supportedGroups && !supportedGroups.has(group)) return false
    if (!effective) return true
    const ratio = ratios(snapshot, group)
    return group.toLowerCase() !== 'auto'
      && Object.hasOwn(labels, group)
      && ratio !== null && ratio >= 0
      && Object.hasOwn(effective.groups ?? {}, group)
      && Array.isArray(effective.groups[group]) && effective.groups[group].length > 0
  })
  const { orderedGroups, defaultGroup } = gatewayGroupDisplay(snapshotModel, permitted, snapshot.groups?.usable)

  const modelContext = {
    modelId: canonical,
    modelName: typeof snapshotModel.displayName === 'string' && snapshotModel.displayName.trim()
      ? snapshotModel.displayName.trim()
      : canonical,
  }

  return orderedGroups.map((wireGroup) => {
    const override = overrideByWire.get(wireGroup)
    const pricing = gatewayPricingBlock(snapshotModel, ratios(snapshot, wireGroup), { wireGroup })
    const gatewayLabel = typeof labels[wireGroup] === 'string' && labels[wireGroup].trim() ? labels[wireGroup].trim() : ''
    const hasOverrideLabel = typeof override?.label === 'string' && override.label.trim()
    const normalizedGatewayLabel = !hasOverrideLabel && gatewayLabel
      ? formatChannelGroupDisplayLabel(gatewayLabel, modelContext)
      : ''
    return {
      id: typeof override?.id === 'string' && override.id.trim() ? override.id : wireGroup,
      label: hasOverrideLabel
        ? override.label
        : (normalizedGatewayLabel || wireGroup),
      ...(!hasOverrideLabel && gatewayLabel && normalizedGatewayLabel && gatewayLabel !== normalizedGatewayLabel
        ? { fullLabel: gatewayLabel }
        : {}),
      ...(typeof override?.badge === 'string' ? { badge: override.badge } : {}),
      wireGroup,
      // A line may be served by a different upstream model than the product id (the
      // MiniMax H3 fixed 15-second task edition is a separate on-sale model). The
      // gateway publishes group names, not wire models, so this stays a local
      // override and never changes which lines exist.
      ...(typeof override?.wireModel === 'string' && override.wireModel.trim()
        ? { wireModel: override.wireModel.trim() }
        : {}),
      pricing: {
        ...pricing,
        // `discountRate` / `priceRatio` are the fields existing consumers read
        // for the line multiplier; both now carry the gateway's group ratio.
        discountRate: pricing.groupRatio,
        priceRatio: pricing.groupRatio,
      },
      ...(override?.constraints && typeof override.constraints === 'object'
        ? { constraints: structuredClone(override.constraints) }
        : {}),
      ...(override?.sla && typeof override.sla === 'object' ? { sla: structuredClone(override.sla) } : {}),
      enabled: true,
      ...(wireGroup === defaultGroup ? { default: true } : {}),
    }
  })
}

/**
 * Get channel groups available for a model.
 *
 * P1b: the gateway snapshot decides. Without a snapshot argument the read-only
 * current snapshot is used (bundled floor → disk cache, never the network), and
 * a model the snapshot does not sell reports `[]` — there is no local fallback.
 *
 * @param {string} modelId
 * @param {unknown} [snapshot]
 * @param {Set<string>} [supportedGroups]
 * @returns {object[]}
 */
export function getModelChannelGroups(modelId, snapshot, supportedGroups) {
  const resolved = snapshot ?? resolveCurrentSnapshot().snapshot
  return structuredClone(snapshotChannelGroups(modelId, resolved, supportedGroups))
}

/**
 * Resolve the gateway snapshot's published default wireGroup for a model,
 * returning `undefined` when absent, explicitly cleared, or invalid.
 *
 * @param {string} modelId
 * @param {unknown} [snapshot]
 * @returns {string | undefined}
 */
export function resolveSnapshotDefaultGroup(modelId, snapshot) {
  const preferred = getModelChannelGroups(modelId, snapshot).find((entry) => entry.default === true)
  const wireGroup = typeof preferred?.wireGroup === 'string' && preferred.wireGroup.trim()
    ? preferred.wireGroup.trim()
    : (typeof preferred?.id === 'string' && preferred.id.trim() ? preferred.id.trim() : '')
  return wireGroup || undefined
}

function normalizeGroupList(allowedGroups) {
  if (!Array.isArray(allowedGroups)) return []
  return allowedGroups.map((g) => (typeof g === 'string' ? g.trim() : '')).filter(Boolean)
}

function isMixedAllowedGroupList(normalizedAllowed, requestedGroup, snapshot) {
  if (requestedGroup) return false
  const hasAllowedByok = normalizedAllowed.some((g) => g.toLowerCase().startsWith('byok-'))
  const hasAllowedOfficial = normalizedAllowed.some((g) => !g.toLowerCase().startsWith('byok-') && isOfficialChannelId(g, snapshot))
  return hasAllowedByok && hasAllowedOfficial
}

/**
 * 解析请求中的渠道意图与归属类别（BYOK / 官方 / 未指定）。
 * 统一收敛 req.group、req.allowedGroups 以及 req.model 中的内联 @group 后缀。
 *
 * @param {{ model?: unknown, group?: unknown, allowedGroups?: unknown } | null | undefined} req
 * @returns {{
 *   requestedChannel: string,
 *   effectiveChannel: string,
 *   isByokChannel: boolean,
 *   isOfficialChannel: boolean,
 *   byokProvider: string,
 * }}
 */
export function resolveRequestChannelIntent(req, snapshot) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return {
      requestedChannel: '',
      effectiveChannel: '',
      isByokChannel: false,
      isOfficialChannel: false,
      byokProvider: '',
    }
  }

  let requestedChannel = typeof req.group === 'string' ? req.group.trim() : ''
  if (!requestedChannel && typeof req.model === 'string' && req.model.includes('@')) {
    const { group: inlineGroup } = parseModelAndGroup(req.model)
    if (inlineGroup) {
      requestedChannel = inlineGroup
    }
  }

  const normalizedAllowed = normalizeGroupList(req.allowedGroups)
  const firstAllowed = normalizedAllowed[0] || ''
  const effectiveChannel = requestedChannel || firstAllowed

  const isMixedAllowedGroups = isMixedAllowedGroupList(normalizedAllowed, requestedChannel, snapshot)
  const isByokChannel = !isMixedAllowedGroups && typeof effectiveChannel === 'string' && effectiveChannel.toLowerCase().startsWith('byok-')
  const byokProvider = isByokChannel ? effectiveChannel.slice(5).toLowerCase().trim() : ''

  // 判定显式官方渠道意图：
  // 1. requestedChannel 存在且属于 OFFICIAL_CHANNEL_IDS 白名单且不是 BYOK
  // 2. 或 allowedGroups 存在非空且全部为 OFFICIAL_CHANNEL_IDS 中的官方分组（严防未知自定义渠道冒领）
  const normRequested = typeof requestedChannel === 'string' ? requestedChannel.toLowerCase().trim() : ''
  const hasOfficialRequested = Boolean(normRequested && !isByokChannel && isOfficialChannelId(normRequested, snapshot))
  const hasOfficialAllowedOnly = Array.isArray(req.allowedGroups)
    && req.allowedGroups.length > 0
    && req.allowedGroups.every((g) => typeof g === 'string' && g.trim() && !g.toLowerCase().startsWith('byok-') && isOfficialChannelId(g, snapshot))

  const isOfficialChannel = hasOfficialRequested || hasOfficialAllowedOnly

  return {
    requestedChannel,
    effectiveChannel,
    isByokChannel,
    isOfficialChannel,
    byokProvider,
  }
}

/**
 * 聚合指定逻辑模型的完整可用渠道池（官方内置专线 + 已验证的用户自备 BYOK 渠道）。
 *
 * @param {string} modelId 逻辑模型 ID（支持带 @group 后缀，内部自动归一化）
 * @param {Record<string, unknown> | null} [runtimeSettings] 当前运行时设置快照
 * @returns {Array<object>} 包含 category ('official' | 'byok')、chipLabel 等属性的渠道分组列表
 */
export function resolveModelChannelGroups(modelId, runtimeSettings, snapshot) {
  const { modelId: parsedModelId } = parseModelAndGroup(modelId)
  const canonicalId = parsedModelId || toProductId(modelId)
  const resolvedSnapshot = snapshot ?? resolveCurrentSnapshot().snapshot
  const capability = inferCapabilityFromModel(canonicalId || modelId, resolvedSnapshot)
  const officialGroups = getModelChannelGroups(canonicalId, resolvedSnapshot).map((group) => ({
    ...group,
    category: 'official',
    sourceType: 'official',
    isAvailable: group.enabled !== false,
  }))

  if (!runtimeSettings || typeof runtimeSettings !== 'object' || Array.isArray(runtimeSettings)) {
    return officialGroups
  }

  const byokGroups = collectByokChannelGroups(
    capability,
    runtimeSettings,
    officialGroups.map((group) => group.id),
  )

  return [...officialGroups, ...byokGroups]
}

/**
 * @param {unknown} allowedGroups
 * @returns {Set<string> | null}
 */
function normalizeAllowed(allowedGroups) {
  if (allowedGroups == null || (Array.isArray(allowedGroups) && allowedGroups.length === 0)) return null
  if (!Array.isArray(allowedGroups)
    || allowedGroups.some((id) => typeof id !== 'string' || !id.trim())) return new Set()
  return new Set(allowedGroups.map((id) => id.trim().toLowerCase()))
}

/**
 * Resolve the ordered channel plan for a model.
 *
 * Routing intent (`group`, `allowedGroups`, or `strategy`) makes the plan
 * fail-closed: only configured groups are tried, the caller's pool is never
 * silently widened, and an exhausted pool surfaces as an error instead of
 * falling back to an unbounded channel. Without intent only registered official
 * canonical models retain their legacy gateway candidates.
 *
 * @param {string} modelId
 * @param {{
 *   strategy?: 'auto' | 'stability_first' | 'cost_first' | string,
 *   group?: string,
 *   allowedGroups?: unknown,
 *   runtimeSettings?: Record<string, unknown>,
 *   snapshot?: object,
 * }} [options]
 * @returns {{ candidates: string[], unresolvedGroups: string[] }}
 */
export function resolveChannelPlan(modelId, options = {}) {
  const { modelId: canonicalModel, group: inlineGroup } = parseModelAndGroup(modelId)
  if (!canonicalModel) return { candidates: [], unresolvedGroups: [] }

  const snapshot = options.snapshot ?? resolveCurrentSnapshot().snapshot
  const fieldGroup = typeof options.group === 'string' ? options.group.trim() : ''
  const requestedGroup = inlineGroup || fieldGroup
  const strategy = ROUTING_STRATEGIES.includes(options.strategy) ? options.strategy : 'auto'
  const allowed = normalizeAllowed(options.allowedGroups)
  const hasIntent = Boolean(requestedGroup || allowed || ROUTING_STRATEGIES.includes(options.strategy))

  if (allowed?.size === 0) {
    return {
      candidates: [],
      unresolvedGroups: Array.isArray(options.allowedGroups)
        ? options.allowedGroups.filter((id) => typeof id === 'string')
        : [],
    }
  }
  if (!hasIntent) {
    const registered = resolveDisposition(loadDispositions(), canonicalModel)?.disposition === 'canonical'
    return { candidates: registered ? gatewayCandidates(canonicalModel) : [], unresolvedGroups: [] }
  }

  const normalizedAllowed = normalizeGroupList(options.allowedGroups)
  const isMixedAllowedGroups = isMixedAllowedGroupList(normalizedAllowed, requestedGroup, snapshot)

  if (isMixedAllowedGroups) {
    return {
      candidates: [],
      unresolvedGroups: Array.isArray(options.allowedGroups) ? [...options.allowedGroups] : [],
    }
  }

  let groups = resolveModelChannelGroups(canonicalModel, options.runtimeSettings, snapshot)

  const isByok = (id) => typeof id === 'string' && id.toLowerCase().startsWith('byok-')
  const ensureByokGroup = (byokId) => {
    const group = synthesizeExplicitByokGroup(byokId, canonicalModel || modelId, options.runtimeSettings, groups, snapshot)
    if (group) {
      groups = [...groups, group]
    }
  }

  if (requestedGroup && isByok(requestedGroup)) {
    ensureByokGroup(requestedGroup.toLowerCase())
  }
  if (allowed) {
    for (const id of allowed) {
      if (isByok(id)) {
        ensureByokGroup(id)
      }
    }
  }

  if (groups.length === 0) {
    // No pool is configured for this model, so the intent cannot be honored.
    // Report the ids that could not be resolved instead of pretending they applied.
    const unresolvedGroups = allowed ? [...allowed] : (requestedGroup ? [requestedGroup] : [])
    return { candidates: [], unresolvedGroups }
  }

  const isAllowed = (group) => !allowed
    || allowed.has(String(group.id).toLowerCase())
    || (group.wireGroup ? allowed.has(String(group.wireGroup).toLowerCase()) : false)
  // A line may be served by a different upstream model than the product id
  // (MiniMax H3 的固定 15 秒任务版是独立在售型号，不是同名分组）。The candidate's
  // model part is what the execution layer sends as the request body model, so a
  // group that names `wireModel` routes to that upstream model while still being
  // selected as a group. Groups without `wireModel` keep the product id verbatim.
  const wireOf = (group) => `${group.wireModel || canonicalModel}@${group.wireGroup || group.id}`
  const enabled = groups.filter((group) => group.enabled)

  if (requestedGroup) {
    const matchingRows = (reference) => {
      const target = reference.toLowerCase().trim()
      const byId = groups.filter((group) => group.id.toLowerCase() === target)
      // Distinct ids may share a wire group but select different upstream models.
      return byId.length > 0 ? byId : groups.filter((group) => group.wireGroup?.toLowerCase() === target)
    }
    let matches = matchingRows(requestedGroup)
    if (inlineGroup && fieldGroup) {
      const fieldMatches = matchingRows(fieldGroup)
      matches = matches.filter((group) => fieldMatches.includes(group))
      if (matches.length === 0) {
        return { candidates: [], unresolvedGroups: [...new Set([inlineGroup, fieldGroup])] }
      }
    }
    const matched = matches.find((group) => group.enabled && isAllowed(group))
    if (!matched) return { candidates: [], unresolvedGroups: [requestedGroup] }
    // Only an explicit allowed pool authorizes backup lines; a selection alone
    // locks to the one resolved row, including its wire model and constraints.
    const orderedTail = allowed
      ? enabled.filter((group) => group !== matched && isAllowed(group)).sort(comparatorFor(strategy, snapshot))
      : []
    return {
      candidates: [...new Set([wireOf(matched), ...orderedTail.map(wireOf)])],
      unresolvedGroups: [],
    }
  }

  const pool = enabled.filter(isAllowed)
  if (pool.length === 0) {
    const unresolvedGroups = allowed
      ? [...allowed]
      : []
    // Fail closed: an unmatched pool must not widen into the full channel set.
    return { candidates: [], unresolvedGroups }
  }

  return { candidates: pool.sort(comparatorFor(strategy, snapshot)).map(wireOf), unresolvedGroups: [] }
}

/**
 * Ordered gateway candidates for a request. Kept as the array-shaped API for
 * callers that do not need the unresolved-pool report.
 * @param {string} modelId
 * @param {{ strategy?: string, group?: string, allowedGroups?: string[] }} [options]
 * @returns {string[]}
 */
export function resolveChannelCandidates(modelId, options = {}) {
  return resolveChannelPlan(modelId, options).candidates
}
