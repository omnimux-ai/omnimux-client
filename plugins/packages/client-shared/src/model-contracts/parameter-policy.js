/**
 * Curated media parameter policy and display label formatting shared across
 * Hub, Infinite Canvas (`omnimux-workflow`), Media Viewer (`omnimux-viewer`),
 * and cross-plugin alignment gates.
 *
 * Pure neutral ESM: zero external dependencies.
 */

/**
 * Parameters exposed in basic media generation popovers across both surfaces.
 * Adding a parameter here requires wiring both Canvas and Media Viewer (plus
 * `direct-submit.js`), verified by `verify-cross-plugin-model-alignment.mjs`.
 */
export const CORE_CURATED_MEDIA_PARAMS = Object.freeze({
  image: Object.freeze(['aspectRatio', 'resolution', 'quality', 'background', 'outputFormat']),
  video: Object.freeze(['aspectRatio', 'resolution', 'sound', 'duration', 'outputFormat']),
})

/**
 * Known upstream/engineering parameters intentionally deferred from basic
 * media generation popovers. Any declared parameter key absent from both
 * `CORE_CURATED_MEDIA_PARAMS` and this registry fails CI alignment verification.
 */
export const KNOWN_DEFERRED_ADVANCED_PARAMS = Object.freeze({
  image: Object.freeze(['prompt', 'seed', 'n', 'size', 'version', 'complexity']),
  video: Object.freeze([
    'prompt', 'seed', 'watermark', 'fps', 'bitrate', 'bitrateLevel', 'resolutionLimit',
    'scene', 'enhanceStyle', 'returnLastFrame', 'webSearch', 'nsfwCheck',
    'referenceTaskType', 'generationType', 'fileUrl', 'linkUrl',
  ]),
})

export const IMAGE_QUALITY_POPOVER_LABELS = Object.freeze({
  auto: '自动',
  low: '低',
  medium: '中',
  standard: '标准',
  high: '高',
  hd: '高清',
  xhigh: '超高',
  ultra: '超高',
  max: '极致',
})

export const IMAGE_QUALITY_SUMMARY_LABELS = Object.freeze({
  ...IMAGE_QUALITY_POPOVER_LABELS,
  hd: '高',
})

/**
 * Map an image quality enum value to concise Chinese display copy while
 * preserving custom non-raw labels and unknown values unchanged.
 * @param {string} value
 * @param {string} [rawLabel]
 * @param {'popover' | 'summary'} [mode]
 * @returns {string}
 */
export function formatImageQualityLabel(value, rawLabel, mode = 'popover') {
  const val = String(value ?? '').trim()
  const valKey = val.toLowerCase()
  const lbl = String(rawLabel ?? '').trim()
  const lblKey = lbl.toLowerCase()
  const dict = mode === 'summary' ? IMAGE_QUALITY_SUMMARY_LABELS : IMAGE_QUALITY_POPOVER_LABELS

  if (!lbl || lblKey === valKey) {
    return dict[valKey] ?? (lbl || val)
  }
  if (dict[lblKey]) {
    return dict[lblKey]
  }
  if (mode === 'summary') {
    if (dict[valKey]) return dict[valKey]
    if (/高清|hd/i.test(lbl)) return '高'
    if (/标准|standard/i.test(lbl)) return '标准'
  }
  return lbl
}

export const IMAGE_BACKGROUND_LABELS = Object.freeze({
  opaque: '不透明',
  transparent: '透明',
})

/**
 * Map an image background enum value to concise Chinese display copy.
 * @param {string} value
 * @param {string} [rawLabel]
 * @returns {string}
 */
export function formatImageBackgroundLabel(value, rawLabel) {
  const val = String(value ?? '').trim()
  const valKey = val.toLowerCase()
  const lbl = String(rawLabel ?? '').trim()
  const lblKey = lbl.toLowerCase()
  if (!lbl || lblKey === valKey) {
    return IMAGE_BACKGROUND_LABELS[valKey] ?? (lbl || val)
  }
  return IMAGE_BACKGROUND_LABELS[lblKey] ?? lbl
}

/**
 * Format an output image/video container format token for UI display.
 * @param {unknown} value
 * @returns {string}
 */
export function formatOutputFormatLabel(value) {
  const trimmed = String(value ?? '').trim()
  return trimmed ? trimmed.toUpperCase() : ''
}
