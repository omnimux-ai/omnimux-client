/**
 * Canonical model brand display formatter shared across maintenance & inspection scripts.
 * Delegates brand resolution and base display names to `dsh-ui-kit/model-brands`.
 */
import {
  getCanonicalBrandName,
  resolveModelBrand,
} from '../../packages/dsh-ui-kit/src/model-brands.js'

/** Vendor display labels that expand/localize canonical `brand_id` names in console HTML. */
export const CONSOLE_BRAND_LABELS = Object.freeze({
  alibaba: '阿里通义',
  bytedance: '字节跳动',
  jina: 'Jina AI',
  kuaishou: '快手',
  moonshot: '月之暗面',
  xai: 'xAI',
  zhipu: '智谱 AI',
})

/** Format a human-readable vendor/family display label for console & interface reports. */
export function formatModelBrandLabel(modelId, explicitBrand) {
  const id = typeof modelId === 'string' ? modelId.trim() : ''
  const rawDeclared = typeof explicitBrand === 'string' ? explicitBrand.trim() : ''
  const declared = rawDeclared.toLowerCase()
  if (!id && !declared) return 'other'

  const lower = id.toLowerCase()
  const key = declared || resolveModelBrand(id) || 'other'

  if (key === 'grok' || ((key === 'xai' || !declared) && lower.startsWith('grok-'))) return 'xAI (Grok)'
  if (key === 'kling' || ((key === 'kuaishou' || !declared) && lower.startsWith('kling-'))) return '快手 (Kling)'
  if (key === 'veo' || ((key === 'google' || !declared) && lower.startsWith('veo-'))) return 'Google (Veo)'
  if ((key === 'alibaba' || !declared) && (lower.startsWith('wan') || lower.startsWith('happywan'))) return '阿里通义 (Wan)'
  if ((key === 'google' || !declared) && /^nano[-_]?banana/.test(lower)) return 'Google (NanoBanana)'
  if ((key === 'bytedance' || !declared) && /^(seedance|seedream|seed-|doubao)/.test(lower)) return '字节跳动 (Seed)'
  if ((key === 'minimax' || !declared) && (/^minimax/.test(lower) || lower.startsWith('h3-'))) return 'MiniMax (海螺)'
  if ((key === 'zhipu' || !declared) && lower.startsWith('glm-')) return '智谱 AI (GLM)'
  if (key === 'kimi' || ((key === 'moonshot' || !declared) && lower.startsWith('kimi-'))) return '月之暗面 (Kimi)'
  if (key === 'jina' || (!declared && lower === 'jina-reader-v1')) return CONSOLE_BRAND_LABELS.jina
  if ((key === 'openai' || !declared) && lower === 'whisper-1') return 'OpenAI (Whisper)'

  const consoleLabel = Object.prototype.hasOwnProperty.call(CONSOLE_BRAND_LABELS, key)
    ? CONSOLE_BRAND_LABELS[key]
    : undefined
  return consoleLabel || getCanonicalBrandName(key) || rawDeclared || key
}
