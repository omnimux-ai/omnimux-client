import { parseModelAndGroup } from './id-universe.js'
import { findSnapshotModel } from '../cloud/view.js'
import { BYOK_DEFAULT_BADGE, BYOK_PROVIDER_DISPLAY_MAP } from '../../../lib/model-contracts.js'

export { BYOK_PROVIDER_DISPLAY_MAP }

// 模块顶层常量：已知标准模型能力映射表，提升至顶层杜绝运行时重复分配开销
const INFERRED_IMAGE_MODELS = Object.freeze(new Set([
  'gpt-image-2.5',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst',
  'nano-banana-2',
]))
const INFERRED_VIDEO_MODELS = Object.freeze(new Set([
  'seedance-2-0',
  'seedance-2-0-fast',
  'seedance-2-5',
  'seedance-2-0-mini',
  'kling',
  'minimax-h3',
  'wan-3.0',
  'grok-imagine-video-1-5',
]))
const INFERRED_AUDIO_MODELS = Object.freeze(new Set([
  'seed-audio-1.0',
  'suno',
]))

const WAN_VIDEO_RE = /(?:^|[-_])wan(?:[-_]?(?:[0-9]|i2v|t2v)|x|$)/
const MAGI_VIDEO_RE = /(?:^|[-_])magi(?:[-_0-9]|$)/
const ASR_AUDIO_RE = /(?:^|[-_])asr(?:[-_0-9]|$)/
const SOUND_AUDIO_RE = /(?:^|[-_])sound(?:[-_0-9]|fx|effect|$)/
const SOCIAL_DATA_PREFIX_RE = /^(?:tiktok|youtube|instagram|x)-/
const SNAPSHOT_FAMILY_MAP = Object.freeze({
  image: 'image',
  video: 'video',
  audio: 'audio',
  llm: 'text',
  text: 'text',
  data: 'data',
})

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function capabilityFlagFor(capability) {
  if (capability === 'image') return 'runtimeMediaImage'
  if (capability === 'video') return 'runtimeMediaVideo'
  if (capability === 'audio') return 'runtimeMediaAudio'
  return ''
}

function hasValidHttpEndpoint(endpoint) {
  return typeof endpoint === 'string' && /^https?:\/\//i.test(endpoint.trim())
}

function resolveLegacyPrimaryProvider(runtimeSettings) {
  const rawProvider = runtimeSettings.runtimeMediaProvider
  if (typeof rawProvider === 'string') {
    const trimmed = rawProvider.trim()
    return trimmed.length > 0 ? trimmed.toLowerCase() : ''
  }
  return rawProvider === undefined ? 'fal' : ''
}

function isLegacyCapabilityEnabled(runtimeSettings, capability) {
  if (capability === 'text' || capability === 'data') return false
  const capFlag = capabilityFlagFor(capability)
  if (capFlag) return runtimeSettings[capFlag] === true
  const allFalse =
    runtimeSettings.runtimeMediaImage === false &&
    runtimeSettings.runtimeMediaVideo === false &&
    runtimeSettings.runtimeMediaAudio === false
  return !allFalse
}

/**
 * 校验 `byokProviders` 中的单条记录是否已验证、端点合法且具备指定模态能力。
 * 作为 `resolveModelChannelGroups` 与 `isByokProviderVerifiedAndCapReady` 的单一判定真源。
 */
function isByokProviderItemReady(item, capability) {
  if (!item || typeof item !== 'object') return false
  if (item.verified !== true || item.saveState === 'pending') return false

  const itemProvider = typeof item.provider === 'string' ? item.provider.toLowerCase().trim() : ''
  if (!itemProvider) return false

  const capFlag = capabilityFlagFor(capability)
  if (capability && (item[capability] === false || (capFlag && item[capFlag] === false))) {
    return false
  }
  // 若为 custom provider，必须校验端点 endpoint 非空且为合法 http(s) 协议才加入渠道池
  if (itemProvider === 'custom' && !hasValidHttpEndpoint(item.endpoint)) {
    return false
  }
  if (!capability) {
    return true
  }
  if (capability === 'data') {
    return Array.isArray(item.capabilities) && item.capabilities.includes('data')
  }
  // 精确模态匹配：优先对齐前端 TypeScript 检查 item.capabilities.includes(capability)
  if (Array.isArray(item.capabilities) && item.capabilities.length > 0) {
    return item.capabilities.includes(capability)
  }
  if (capability === 'text') {
    return Boolean(item.text === true || (item.models && typeof item.models === 'object' && item.models.text) || item.textModel)
  }
  // 兼容支持单独的布尔开关 (image/video/audio 或 runtimeMediaImage/Video/Audio) 与分模态模型配置
  const isCurrentCapTrue = Boolean(capFlag && (item[capFlag] === true || item[capability] === true))
  const isCurrentCapFalse = Boolean(capFlag && (item[capFlag] === false || item[capability] === false))
  const hasCapModel = Boolean(
    (item.models && typeof item.models === 'object' && item.models[capability])
    || item[`${capability}Model`],
  )
  if (isCurrentCapFalse) return false
  return isCurrentCapTrue || hasCapModel
}

/**
 * 从运行时设置中提取指定 BYOK 提供商的实际约束配置。
 *
 * @param {string} provider 提供商名称或标识
 * @param {Record<string, unknown> | null | undefined} runtimeSettings 运行时设置快照
 * @returns {object | undefined} 提取出的约束对象（若配置）
 */
export function extractByokConstraints(provider, runtimeSettings) {
  if (!isPlainObject(runtimeSettings)) return undefined
  const norm = typeof provider === 'string' && provider.trim()
    ? provider.toLowerCase().trim()
    : ''
  if (!norm) return undefined

  // 1. 优先从 byokProviders 列表中匹配提取已配置的约束
  if (Array.isArray(runtimeSettings.byokProviders)) {
    const matched = runtimeSettings.byokProviders.find((item) => (
      item && typeof item === 'object' && typeof item.provider === 'string'
      && item.provider.toLowerCase().trim() === norm
    ))
    if (matched && isPlainObject(matched.constraints)) {
      return structuredClone(matched.constraints)
    }
  }

  // 2. 检查主配置中的媒体约束（当主 provider 匹配时）
  const mainProvider = resolveLegacyPrimaryProvider(runtimeSettings)
  if (mainProvider && norm === mainProvider && isPlainObject(runtimeSettings.constraints)) {
    return structuredClone(runtimeSettings.constraints)
  }

  return undefined
}

/**
 * 根据网关快照契约或模型标识推导其能力类型（image / video / audio / text / data）。
 * @param {string} [modelId]
 * @param {object} [snapshot]
 * @returns {'image' | 'video' | 'audio' | 'text' | 'data' | ''}
 */
export function inferCapabilityFromModel(modelId, snapshot) {
  if (!modelId || typeof modelId !== 'string') return ''
  const parsed = parseModelAndGroup(modelId).modelId || modelId
  const id = parsed.toLowerCase().trim()

  // 1. 优先读取网关快照真实契约声明
  if (snapshot) {
    const snapModel = findSnapshotModel(snapshot, id)
    if (snapModel) {
      const family = typeof snapModel?.contract?.family === 'string'
        ? snapModel.contract.family.toLowerCase().trim()
        : ''
      if (family && Object.prototype.hasOwnProperty.call(SNAPSHOT_FAMILY_MAP, family)) {
        return SNAPSHOT_FAMILY_MAP[family]
      }
      const listedOutput = Array.isArray(snapModel?.contract?.operations)
        ? snapModel.contract.operations.find((op) => op && op.output && typeof op.output.type === 'string')?.output?.type?.toLowerCase().trim()
        : ''
      if (listedOutput && ['image', 'video', 'audio', 'text', 'data'].includes(listedOutput)) {
        return listedOutput
      }
    }
  }

  // 2. 精确匹配已知标准模型
  if (INFERRED_IMAGE_MODELS.has(id)) return 'image'
  if (INFERRED_VIDEO_MODELS.has(id)) return 'video'
  if (INFERRED_AUDIO_MODELS.has(id)) return 'audio'

  // 3. 社交数据模型前缀不得误判为生成式视频模型，且须标记为 data 以隔离媒体 BYOK
  if (SOCIAL_DATA_PREFIX_RE.test(id)) return 'data'

  // 4. 模式关键字推导
  if (id.includes('image') || id.includes('flux') || id.includes('midjourney') || id.startsWith('mj-') || id.includes('seedream') || id.includes('imagen') || id.includes('banana') || id.includes('dall-e') || id.includes('sd-') || id.includes('stable-diffusion')) {
    return 'image'
  }
  if (id.includes('video') || id.includes('seedance') || id.includes('kling') || id.includes('minimax-h3') || id.includes('hailuo') || id.includes('happywan') || id.includes('vidu') || id.includes('pixverse') || id.includes('veo') || MAGI_VIDEO_RE.test(id) || id.includes('sora') || id.includes('runway') || id.includes('luma') || id.includes('cogvideo') || WAN_VIDEO_RE.test(id)) {
    return 'video'
  }
  if (id.includes('audio') || id.includes('voice') || id.includes('speech') || id.includes('tts') || id.includes('seedasr') || id.includes('bigasr') || ASR_AUDIO_RE.test(id) || SOUND_AUDIO_RE.test(id) || id.includes('music') || id.includes('suno') || id.includes('whisper')) {
    return 'audio'
  }

  return ''
}

/**
 * 统一构建 BYOK 渠道对象。
 * 确保动态注入的渠道对象结构（含 constraints 与 pricing 默认值）保持一致。
 * 默认约束为能力无关的 {}，仅对图片等具体类型注入图片约束。
 *
 * @param {unknown} provider 提供商标识字符串
 * @param {object} [constraints] 限制配置
 * @param {'image' | 'video' | 'audio' | string} [capability] 媒体能力类型
 * @returns {object | null} 规范化的 BYOK 渠道对象
 */
export function buildByokChannelGroup(provider, constraints, capability) {
  const raw = typeof provider === 'string' ? provider.toLowerCase().trim() : ''
  if (!raw || !/^[a-z0-9_-]+$/.test(raw)) {
    return null
  }
  const norm = raw
  const hasMeta = Object.prototype.hasOwnProperty.call(BYOK_PROVIDER_DISPLAY_MAP, norm)
  const meta = hasMeta ? BYOK_PROVIDER_DISPLAY_MAP[norm] : {
    id: `byok-${norm}`,
    label: `我的 ${norm}`,
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: norm === 'custom' ? '内部专线' : '按需自付',
    provider: 'custom-http',
  }
  const defaultConstraints = capability === 'image'
    ? { inputs: { image: { max: 1 } } }
    : {}
  return {
    id: meta.id,
    label: meta.label,
    badge: meta.badge,
    category: 'byok',
    sourceType: 'byok',
    chipLabel: meta.chipLabel,
    wireGroup: meta.id,
    enabled: true,
    isAvailable: true,
    pricing: {
      pointsEstimate: null,
      billingMode: 'payg',
    },
    constraints: isPlainObject(constraints)
      ? structuredClone(constraints)
      : defaultConstraints,
  }
}

/**
 * 校验指定 BYOK 提供商在 runtimeSettings 中是否已验证且具备相应模态能力。
 * @param {string} provider
 * @param {string} [capability]
 * @param {Record<string, unknown>} runtimeSettings
 * @returns {boolean}
 */
export function isByokProviderVerifiedAndCapReady(provider, capability, runtimeSettings) {
  if (!isPlainObject(runtimeSettings)) return false
  const normProvider = typeof provider === 'string' ? provider.toLowerCase().trim() : ''
  if (!normProvider) return false

  // 1. 检查多 Provider 扩展列表 (byokProviders)，存在任一已验证且具备相应模态能力的记录即判定合格
  if (Array.isArray(runtimeSettings.byokProviders)) {
    const hasReadyItem = runtimeSettings.byokProviders.some((item) => (
      item && typeof item === 'object'
      && typeof item.provider === 'string'
      && item.provider.toLowerCase().trim() === normProvider
      && isByokProviderItemReady(item, capability)
    ))
    if (hasReadyItem) return true
  }

  // 2. 无场景绑定且无同名多提供商记录时，回退检查传统主配置字段
  const hasBindings = runtimeSettings.scenarioBindings && typeof runtimeSettings.scenarioBindings === 'object'
  const hasCurrentRecord = Array.isArray(runtimeSettings.byokProviders)
    && runtimeSettings.byokProviders.some((item) => (
      item && typeof item.provider === 'string'
      && item.provider.trim().toLowerCase() === normProvider
    ))
  if (!hasBindings && !hasCurrentRecord && runtimeSettings.runtimeKeyVerified === true) {
    const mainProvider = resolveLegacyPrimaryProvider(runtimeSettings)
    if (mainProvider === normProvider) {
      if (normProvider === 'custom' && !hasValidHttpEndpoint(runtimeSettings.runtimeKeyEndpoint)) {
        return false
      }
      if (!capability) return true
      return isLegacyCapabilityEnabled(runtimeSettings, capability)
    }
  }

  return false
}

/**
 * 从运行时设置收集当前模型可用的 BYOK 渠道分组列表（自动去重）。
 * @param {'image' | 'video' | 'audio' | string} capability
 * @param {Record<string, unknown> | null | undefined} runtimeSettings
 * @param {Iterable<string>} [existingIds]
 * @returns {object[]}
 */
export function collectByokChannelGroups(capability, runtimeSettings, existingIds = []) {
  if (!isPlainObject(runtimeSettings)) return []

  const byokGroups = []
  const addedIds = new Set(existingIds)

  const appendByokProvider = (providerKey, constraints) => {
    const group = buildByokChannelGroup(providerKey, constraints, capability)
    if (!group || addedIds.has(group.id)) return
    addedIds.add(group.id)
    byokGroups.push(group)
  }

  // Current provider records and explicit scenario choices outrank legacy primary fields.
  const hasBindings = runtimeSettings.scenarioBindings && typeof runtimeSettings.scenarioBindings === 'object'
  const mainProvider = resolveLegacyPrimaryProvider(runtimeSettings)
  const hasPrimaryRecord = Boolean(
    mainProvider
    && Array.isArray(runtimeSettings.byokProviders)
    && runtimeSettings.byokProviders.some((item) => (
      item && typeof item.provider === 'string'
      && item.provider.trim().toLowerCase() === mainProvider
    )),
  )
  if (
    !hasBindings
    && mainProvider
    && (!hasPrimaryRecord || isByokProviderVerifiedAndCapReady(mainProvider, capability, runtimeSettings))
    && runtimeSettings.runtimeKeyVerified === true
    && isLegacyCapabilityEnabled(runtimeSettings, capability)
    && (mainProvider !== 'custom' || hasValidHttpEndpoint(runtimeSettings.runtimeKeyEndpoint))
  ) {
    appendByokProvider(mainProvider, extractByokConstraints(mainProvider, runtimeSettings))
  }

  // 检查多 Provider 扩展列表 (byokProviders)
  if (Array.isArray(runtimeSettings.byokProviders)) {
    for (const item of runtimeSettings.byokProviders) {
      if (!isByokProviderItemReady(item, capability)) continue
      const itemConstraints = isPlainObject(item.constraints)
        ? structuredClone(item.constraints)
        : extractByokConstraints(item.provider, runtimeSettings)
      appendByokProvider(item.provider, itemConstraints)
    }
  }

  return byokGroups
}

/**
 * 针对显式 `byok-*` 路由请求，在已有渠道池缺失时按 fail-closed 规则按需合成单个 BYOK 分组。
 * @param {string} byokId
 * @param {string} modelId
 * @param {Record<string, unknown> | null | undefined} runtimeSettings
 * @param {Array<{ id?: string, wireGroup?: string }>} [existingGroups]
 * @param {object} [snapshot]
 * @returns {object | null}
 */
export function synthesizeExplicitByokGroup(byokId, modelId, runtimeSettings, existingGroups = [], snapshot) {
  if (!runtimeSettings || typeof runtimeSettings !== 'object') return null
  const normalizedId = typeof byokId === 'string'
    ? byokId.toLowerCase().trim()
    : String(byokId).toLowerCase().trim()
  if (existingGroups.some((group) => group.id === normalizedId || group.wireGroup === normalizedId)) {
    return null
  }
  const provider = normalizedId.startsWith('byok-') ? normalizedId.slice(5).trim() : normalizedId
  const capability = inferCapabilityFromModel(modelId, snapshot)
  // 显式 BYOK 请求必须在 runtimeSettings 通过验证且端点/能力就绪时才允许合成
  if (!isByokProviderVerifiedAndCapReady(provider, capability, runtimeSettings)) {
    return null
  }
  return buildByokChannelGroup(provider, extractByokConstraints(provider, runtimeSettings), capability)
}
