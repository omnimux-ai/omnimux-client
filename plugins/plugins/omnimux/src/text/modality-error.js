import { OmnimuxError } from '../errors/omnimux-error.js'

export const MODEL_MODALITY_UNSUPPORTED_REASON = 'model-modality-unsupported'

export const MEDIA_TYPE_LABELS = Object.freeze({
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
})

/**
 * Format reference media modalities for error messages without `/`,
 * so downstream path redactors preserve the text intact.
 * @param {Array<{ type?: string } | string>} references
 * @returns {string}
 */
export function describeMediaTypes(references) {
  const labels = [...new Set(references.map((item) => {
    const type = typeof item === 'string' ? item : item?.type
    return MEDIA_TYPE_LABELS[type] || String(type || '')
  }).filter(Boolean))]
  return labels.join('、') || '多模态'
}

/**
 * Build the structured error thrown when a pinned or default model cannot accept
 * one or more requested media modalities. Never triggers implicit model switching.
 *
 * @param {{
 *   model?: string,
 *   types: string[],
 *   scope?: 'model' | 'defaults',
 * }} params
 * @returns {OmnimuxError}
 */
export function createUnsupportedMediaError({ model, types, scope = 'model' }) {
  const unsupportedModalities = [...new Set(types.filter((t) => typeof t === 'string' && t))]
  const includesVideo = unsupportedModalities.includes('video')
  const rawLabel = describeMediaTypes(unsupportedModalities)
  const label = scope === 'defaults' && includesVideo
    ? (unsupportedModalities.length === 1 ? '视频（video）' : `${rawLabel}（video）`)
    : rawLabel
  const guidance = includesVideo
    ? '不会自动切换模型；请先调用 omnimux_models_list 查看支持视频的模型后显式传入 model 参数，或在插件设置中指定工具模型（toolModel）后重试，请勿退回命令行拼帧绕行。'
    : '不会自动切换模型；请先调用 omnimux_models_list 查看支持该模态的模型后显式传入 model 参数，或在插件设置中指定工具模型（toolModel）后重试。'
  const safeModelLabel = typeof model === 'string' ? model.replaceAll('/', ' ') : model
  const prefix = scope === 'defaults'
    ? `当前可用默认模型均不支持${label}输入`
    : `当前模型（${safeModelLabel}）不支持${label}输入`
  return new OmnimuxError(
    'omnimux-invalid-request',
    `${prefix}，${guidance}`,
    {
      details: {
        reason: MODEL_MODALITY_UNSUPPORTED_REASON,
        ...(model ? { model } : {}),
        unsupportedModalities,
      },
      remediation: guidance,
      nextAction: 'omnimux_models_list',
    },
  )
}
