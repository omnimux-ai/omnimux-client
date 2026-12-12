import { DEFAULT_SCENARIO_BINDINGS, resolveScenarioBindings } from './runtime-mode.js'

/**
 * Compact settings namespace for canvas default models.
 *
 * Official `settings.register` requires a callable schemastery-shaped schema
 * (`schema(value)` + `schema.toJSON()` + `type`/`dict` for redaction). Hub
 * composition Config stays Standard Schema in `src/config.js`; this object is
 * only the top-level fields the settings write path can write.
 */

import { parseReferenceStorageConfig } from '../reference-storage/config.js'
import { normalizeConfiguredPath } from '../ffmpeg/resolver.js'

/** Sentinel meaning "follow the catalog recommendation" for a generation mode. */
export const DEFAULT_OPERATION_AUTO = 'auto'

export const SETTINGS_DEFAULTS = Object.freeze({
  /**
   * Empty means "auto (gateway recommendation)". Only an explicit user choice
   * is stored here; the catalog resolves the effective model from the gateway
   * snapshot at request time.
   */
  defaultTextModel: '',
  /**
   * Multimodal analysis tasks (素材理解 / 图片理解 / 视频理解). Empty means
   * "follow the hub's compatible default" — the hub picks a catalog.text row
   * whose `input` covers the reference asset types at resolve time.
   */
  defaultAnalysisModel: '',
  defaultImageModel: '',
  defaultVideoModel: '',
  defaultAudioModel: '',
  defaultImageOperation: DEFAULT_OPERATION_AUTO,
  defaultVideoOperation: DEFAULT_OPERATION_AUTO,
  /** Deprecated UI field retained only for backward-compatible parsing of existing configs. */
  defaultTextReasoning: 'max',
  /**
   * One-shot tool completions (Twitter copilot, canvas text nodes, the
   * omnimux_text_complete tool) ride the session LLM stack when set:
   * 'provider:modelId' picked from the llm-pi-ai provider list — the exact
   * models the session composer offers. Empty keeps the runtimeMode routing.
   */
  toolModel: '',
  allowAgentSwitchTab: true,
  allowAutoSurfaceFollow: true,
  /**
   * Model ids the user keeps out of the composer's text-model list. Empty means
   * "show every model the hub lists". This list can only ever subtract: the
   * hub's listed set is the membership authority, so a hidden id the hub still
   * serves stays hidden, and an id the hub dropped stays gone whatever this
   * list says.
   */
  composerHiddenModels: Object.freeze([]),
  /**
   * Per-kind model ids the user keeps out of the canvas pickers. Same subtract-
   * only rule as composerHiddenModels: the hub's listed set is the membership
   * authority, so an id the hub drops stays gone whatever this map says.
   */
  canvasHiddenModels: Object.freeze({ text: [], image: [], video: [], audio: [] }),
  /**
   * Which way this install runs models: 'official' | 'agent' | 'key'.
   * Empty means the user has not chosen yet, which stays on the official route
   * so an existing install is never blocked.
   */
  runtimeMode: '',
  /** Local agent: the program id the user picked and whether it tested OK. */
  runtimeAgentId: '',
  /** Local agent specific model or reasoning override if configured */
  runtimeAgentModel: '',
  runtimeAgentReasoning: 'default',
  runtimeAgentVerified: false,
  runtimeAgentUseCli: false,
  runtimeAgentSetupPending: false,
  qwenCliConnected: false,
  localCliChatAgents: Object.freeze([]),
  cliCatalogSources: Object.freeze({}),
  /** Custom key / Media generation provider: 'fal' | 'openai' | 'openrouter' | 'custom' */
  runtimeMediaProvider: 'fal',
  runtimeKeyEndpoint: '',
  runtimeKeyModel: '',
  runtimeKeyVerified: false,
  /** Which media kinds this media provider covers. */
  runtimeMediaImage: true,
  runtimeMediaVideo: true,
  runtimeMediaAudio: true,
  runtimeMediaImageModel: '',
  runtimeMediaVideoModel: '',
  runtimeMediaAudioModel: '',
  allowOfficialMediaFallback: false,
  ffmpegPath: '',
  byokProviders: Object.freeze([]),
  referenceStorage: Object.freeze(parseReferenceStorageConfig(undefined)),
  scenarioBindings: DEFAULT_SCENARIO_BINDINGS,
})

const FIELD_META = Object.freeze({
  defaultTextModel: '文本任务默认模型',
  defaultAnalysisModel: '多模态理解任务默认模型（素材/图片/视频理解）',
  defaultImageModel: '图片默认模型',
  defaultVideoModel: '视频默认模型',
  defaultAudioModel: '音频默认模型',
  defaultImageOperation: '图片节点默认生成模式（auto 表示按目录推荐自动选择）',
  defaultVideoOperation: '视频节点默认生成模式（auto 表示按目录推荐自动选择）',
  allowAgentSwitchTab: '允许 Agent 控制右侧工作台切换选项卡',
  allowAutoSurfaceFollow: '自动跟随 Agent 处理的工作面切换右侧工作台',
  composerHiddenModels: '输入框模型列表中隐藏的模型',
  canvasHiddenModels: '已废弃：画布不再使用隐藏模型过滤（仅保留旧配置兼容）',
  runtimeMode: '运行方式（官方、本机助手、媒体生成提供商）',
  runtimeAgentId: '本机助手',
  runtimeAgentModel: '本机助手模型',
  toolModel: '工具模型（会话同款通道执行文本补全）',
  runtimeAgentReasoning: '本机助手推理等级',
  runtimeAgentVerified: '本机助手是否已测试通过',
  runtimeAgentUseCli: '使用已安装的 CLI 执行本机助手文字任务',
  runtimeAgentSetupPending: '本机助手首次接入尚待完成',
  qwenCliConnected: '是否将 Qwen Code 接入对话',
  localCliChatAgents: '已启用的本机聊天助手',
  runtimeMediaProvider: '媒体生成提供商',
  runtimeKeyEndpoint: '媒体生成提供商的接口地址',
  runtimeKeyModel: '媒体生成提供商默认模型',
  runtimeKeyVerified: '媒体生成提供商是否已测试通过',
  runtimeMediaImage: '媒体提供商是否用于图片',
  runtimeMediaVideo: '媒体提供商是否用于视频',
  runtimeMediaAudio: '媒体提供商是否用于音频',
  runtimeMediaImageModel: '图片生成模型',
  runtimeMediaVideoModel: '视频生成模型',
  runtimeMediaAudioModel: '音频生成模型',
  allowOfficialMediaFallback: '允许官方通道兜底媒体生成',
  ffmpegPath: '自定义 FFmpeg 可执行文件或目录路径，留空时自动查找',
  byokProviders: '自备 API Key 多渠道提供商配置列表',
  scenarioBindings: '文字、素材理解和媒体生成的独立服务选择',
})

function stringNode(key) {
  return {
    type: 'string',
    default: SETTINGS_DEFAULTS[key],
    meta: { description: FIELD_META[key] },
  }
}

function boolNode(key) {
  return {
    type: 'boolean',
    default: SETTINGS_DEFAULTS[key],
    meta: { description: FIELD_META[key] },
  }
}

const RUNTIME_DICT = Object.freeze({
  referenceStorage: { type: 'object', default: SETTINGS_DEFAULTS.referenceStorage, meta: { description: '参考素材云存储，访问凭据单独安全保存' } },
  runtimeMode: stringNode('runtimeMode'),
  runtimeAgentId: stringNode('runtimeAgentId'),
  runtimeAgentModel: stringNode('runtimeAgentModel'),
  toolModel: stringNode('toolModel'),
  runtimeAgentReasoning: stringNode('runtimeAgentReasoning'),
  runtimeAgentVerified: boolNode('runtimeAgentVerified'),
  runtimeAgentUseCli: boolNode('runtimeAgentUseCli'),
  runtimeAgentSetupPending: boolNode('runtimeAgentSetupPending'),
  qwenCliConnected: boolNode('qwenCliConnected'),
  localCliChatAgents: {
    type: 'array',
    default: SETTINGS_DEFAULTS.localCliChatAgents,
    items: { type: 'string' },
    meta: { description: FIELD_META.localCliChatAgents },
  },
  cliCatalogSources: { type: 'object', default: SETTINGS_DEFAULTS.cliCatalogSources, meta: { description: '订阅模型清单的接入来源' } },
  runtimeMediaProvider: stringNode('runtimeMediaProvider'),
  runtimeKeyEndpoint: stringNode('runtimeKeyEndpoint'),
  runtimeKeyModel: stringNode('runtimeKeyModel'),
  runtimeKeyVerified: boolNode('runtimeKeyVerified'),
  runtimeMediaImage: boolNode('runtimeMediaImage'),
  runtimeMediaVideo: boolNode('runtimeMediaVideo'),
  runtimeMediaAudio: boolNode('runtimeMediaAudio'),
  runtimeMediaImageModel: stringNode('runtimeMediaImageModel'),
  runtimeMediaVideoModel: stringNode('runtimeMediaVideoModel'),
  runtimeMediaAudioModel: stringNode('runtimeMediaAudioModel'),
  allowOfficialMediaFallback: boolNode('allowOfficialMediaFallback'),
  ffmpegPath: stringNode('ffmpegPath'),
  scenarioBindings: {
    type: 'object',
    default: DEFAULT_SCENARIO_BINDINGS,
    meta: { description: FIELD_META.scenarioBindings },
  },
  byokProviders: {
    type: 'array',
    default: SETTINGS_DEFAULTS.byokProviders,
    meta: { description: FIELD_META.byokProviders },
  },
})

function sanitizeByokProvider(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return null
  }
  const provider = typeof item.provider === 'string' ? item.provider.toLowerCase().trim() : ''
  if (!provider || !/^[a-z0-9_-]+$/.test(provider)) {
    return null
  }
  const sanitized = {
    provider,
    verified: Boolean(item.verified),
  }
  if (typeof item.endpoint === 'string' && item.endpoint.trim()) {
    sanitized.endpoint = item.endpoint.trim()
  }
  if (typeof item.credentialRef === 'string' && /^OMNIMUX_MEDIA_KEY_[A-Z0-9_]+$/.test(item.credentialRef)) sanitized.credentialRef = item.credentialRef
  if (Number.isSafeInteger(item.revision) && item.revision >= 0) sanitized.revision = item.revision
  if (item.saveState === 'pending') sanitized.saveState = 'pending'
  if (typeof item.protocol === 'string') sanitized.protocol = item.protocol.trim()
  // 密钥由 credentials 独立安全持久化，严禁明文污染公开 settings 命名空间
  if (Array.isArray(item.capabilities)) {
    sanitized.capabilities = item.capabilities.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
  }
  if (item.models && typeof item.models === 'object' && !Array.isArray(item.models)) {
    sanitized.models = {}
    for (const [k, v] of Object.entries(item.models)) {
      if (typeof v === 'string' && v.trim()) {
        sanitized.models[k] = v.trim()
      }
    }
  }
  // Optional per-model profiles power the canvas model catalog without
  // changing the legacy scenario->model map. Never accept secrets here.
  if (Array.isArray(item.modelProfiles)) {
    sanitized.modelProfiles = item.modelProfiles.flatMap((profile) => {
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return []
      const model = typeof profile.model === 'string' ? profile.model.trim() : ''
      const capability = typeof profile.capability === 'string' ? profile.capability.trim().toLowerCase() : ''
      if (!model || !['text', 'image', 'video', 'audio'].includes(capability)) return []
      const row = { model, capability }
      if (typeof profile.displayName === 'string' && profile.displayName.trim()) row.displayName = profile.displayName.trim()
      if (typeof profile.protocol === 'string' && profile.protocol.trim()) row.protocol = profile.protocol.trim()
      if (profile.parameters && typeof profile.parameters === 'object' && !Array.isArray(profile.parameters)) row.parameters = structuredClone(profile.parameters)
      if (profile.constraints && typeof profile.constraints === 'object' && !Array.isArray(profile.constraints)) row.constraints = structuredClone(profile.constraints)
      return [row]
    })
  }
  for (const m of ['imageModel', 'videoModel', 'audioModel', 'model']) {
    if (typeof item[m] === 'string' && item[m].trim()) {
      sanitized[m] = item[m].trim()
    }
  }
  for (const c of ['image', 'video', 'audio', 'runtimeMediaImage', 'runtimeMediaVideo', 'runtimeMediaAudio']) {
    if (typeof item[c] === 'boolean') {
      sanitized[c] = item[c]
    }
  }
  if (item.constraints && typeof item.constraints === 'object' && !Array.isArray(item.constraints)) {
    sanitized.constraints = structuredClone(item.constraints)
  }
  return sanitized
}

const CANVAS_HIDDEN_KINDS = ['text', 'image', 'video', 'audio']

/**
 * Per-kind hidden-id map for the canvas pickers. Each kind keeps only usable
 * string ids; a missing or malformed kind falls back to its default (empty).
 * A malformed top-level value falls back to the whole default map.
 */
function parseCanvasHiddenModels(raw, fallback) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = {}
  for (const kind of CANVAS_HIDDEN_KINDS) {
    const ids = input[kind]
    const base = Array.isArray(fallback?.[kind]) ? fallback[kind] : []
    out[kind] = Array.isArray(ids)
      ? ids.filter((entry) => typeof entry === 'string' && entry.trim()).map((entry) => entry.trim())
      : [...base]
  }
  return out
}

function parseSettingsSection(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    const raw = input[key]
    const fallback = SETTINGS_DEFAULTS[key]
    if (key === 'referenceStorage') {
      out.referenceStorage = parseReferenceStorageConfig(raw)
    } else if (key === 'cliCatalogSources') {
      out.cliCatalogSources = Object.fromEntries(Object.entries(raw ?? {})
        .filter(([, source]) => source === 'cli' || source === 'oauth'))
    } else if (key === 'scenarioBindings') {
      out.scenarioBindings = resolveScenarioBindings(input)
    } else if (key === 'canvasHiddenModels') {
      out.canvasHiddenModels = parseCanvasHiddenModels(raw, fallback)
    } else if (key === 'byokProviders') {
      out.byokProviders = Array.isArray(raw)
        ? raw.map(sanitizeByokProvider).filter(Boolean)
        : [...fallback]
    } else if (Array.isArray(fallback)) {
      // A list field keeps only usable entries; a malformed stored value falls
      // back to the default instead of failing the whole namespace.
      out[key] = Array.isArray(raw)
        ? raw.filter((entry) => typeof entry === 'string' && entry.trim()).map((entry) => entry.trim())
        : [...fallback]
    } else if (typeof fallback === 'boolean') {
      out[key] = typeof raw === 'boolean' ? raw : fallback
    } else if (key === 'ffmpegPath') {
      const normalized = normalizeConfiguredPath(raw)
      out[key] = normalized.ok ? normalized.value : fallback
    } else {
      out[key] = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback
    }
  }
  return out
}

/**
 * @param {unknown} value
 * @returns {{ defaultTextModel: string, defaultImageModel: string, defaultVideoModel: string, defaultAudioModel: string, defaultImageOperation: string, defaultVideoOperation: string, defaultTextReasoning: string, allowAgentSwitchTab: boolean, allowAutoSurfaceFollow: boolean, composerHiddenModels: string[], canvasHiddenModels: { text: string[], image: string[], video: string[], audio: string[] } }}
 */
function SettingsConfig(value) {
  return parseSettingsSection(value)
}

SettingsConfig.type = 'object'
SettingsConfig.dict = {
  defaultTextModel: stringNode('defaultTextModel'),
  defaultAnalysisModel: stringNode('defaultAnalysisModel'),
  defaultImageModel: stringNode('defaultImageModel'),
  defaultVideoModel: stringNode('defaultVideoModel'),
  defaultAudioModel: stringNode('defaultAudioModel'),
  defaultImageOperation: stringNode('defaultImageOperation'),
  defaultVideoOperation: stringNode('defaultVideoOperation'),
  defaultTextReasoning: stringNode('defaultTextReasoning'),
  ...RUNTIME_DICT,
}
SettingsConfig.toJSON = function toJSON() {
  return {
    type: 'object',
    properties: {
      defaultTextModel: stringNode('defaultTextModel'),
      defaultAnalysisModel: stringNode('defaultAnalysisModel'),
      defaultImageModel: stringNode('defaultImageModel'),
      defaultVideoModel: stringNode('defaultVideoModel'),
      defaultAudioModel: stringNode('defaultAudioModel'),
      defaultImageOperation: stringNode('defaultImageOperation'),
      defaultVideoOperation: stringNode('defaultVideoOperation'),
      defaultTextReasoning: stringNode('defaultTextReasoning'),
      ...RUNTIME_DICT,
    },
  }
}

export { SettingsConfig, parseSettingsSection }
