import { VideoError } from '../errors.js'

const MODEL_MODALITY_UNSUPPORTED_REASON = 'model-modality-unsupported'
const VIDEO_UNSUPPORTED_EN_RE = /\b(?:does not (?:accept|support)\s+(?:(?:text|image|audio|document)(?:\s*,\s*|\s+(?:and|or)\s+|\s+))*video\s+input|video\s+input\s+is\s+not\s+supported)\b/i
const MODALITY_TOKEN_ZH = '(?:图片|音频|文档|文本|image|audio|document|text)'
const VIDEO_UNSUPPORTED_ZH_RE = new RegExp(
  `(?:当前|所选|默认|可用|目标)?模型(?:（[^）]*）|\\([^)]*\\)|'[^']*'|"[^"]*"|\\s+[A-Za-z0-9._:@-]+)?(?:均)?不支持\\s*(?:${MODALITY_TOKEN_ZH}(?:[、/\\s]+|[和与或])\\s*)*(?:视频|video)(?:[（(](?:video|视频)[）)])?(?:\\s*(?:[、/\\s]+|[和与或])\\s*${MODALITY_TOKEN_ZH})*(?:[（(](?:video|视频)[）)])?\\s*输入`,
  'i',
)

function isVideoUnsupportedError(error, code, message) {
  if (code !== 'omnimux-invalid-request' && code !== MODEL_MODALITY_UNSUPPORTED_REASON) {
    return false
  }
  const details = error && typeof error === 'object' && 'details' in error
    ? /** @type {{ details?: unknown }} */ (error).details
    : undefined
  if (details && typeof details === 'object' && 'reason' in details) {
    const reason = String(/** @type {{ reason?: unknown }} */ (details).reason || '')
    if (reason === MODEL_MODALITY_UNSUPPORTED_REASON) {
      const mods = /** @type {{ unsupportedModalities?: unknown }} */ (details).unsupportedModalities
      return !Array.isArray(mods) || mods.length === 0 || mods.includes('video')
    }
  }
  return VIDEO_UNSUPPORTED_EN_RE.test(message) || VIDEO_UNSUPPORTED_ZH_RE.test(message)
}

/**
 * Map hub / OmnimuxError-like failures onto VideoError codes.
 *
 * A re-mapped code keeps the original one on `upstreamCode`; without it the
 * hub-side cause (unknown-model / omnimux-invalid-request) would only survive
 * as prose in the message and no longer be machine-readable downstream.
 *
 * @param {unknown} error
 * @param {string} [fallbackCode]
 */
export function mapHubError(error, fallbackCode = 'video-analyze-failed') {
  if (error instanceof VideoError) return error
  const code = error && typeof error === 'object' && 'code' in error
    ? String(/** @type {{ code?: unknown }} */ (error).code || '')
    : ''
  const message = error instanceof Error ? error.message : String(error)
  const remediation = error && typeof error === 'object' && 'remediation' in error
    && typeof /** @type {{ remediation?: unknown }} */ (error).remediation === 'string'
    ? String(/** @type {{ remediation: string }} */ (error).remediation).trim()
    : ''
  if (code === 'needs-provider' || code === 'needs-omnimux' || code === 'omnimux-unconfigured') {
    const mapped = code === 'omnimux-unconfigured' ? 'needs-omnimux' : code
    return new VideoError(mapped, message, {
      ...(mapped === code ? {} : { upstreamCode: code }),
      ...(remediation ? { hint: remediation } : {}),
    })
  }
  if (isVideoUnsupportedError(error, code, message)) {
    return new VideoError('video-understand-unsupported', message, {
      upstreamCode: code,
      ...(remediation ? { hint: remediation } : {}),
    })
  }
  if (code === 'unknown-model' || code === 'omnimux-invalid-request' || code === MODEL_MODALITY_UNSUPPORTED_REASON) {
    return new VideoError('video-invalid-input', message, {
      upstreamCode: code,
      ...(remediation ? { hint: remediation } : {}),
    })
  }
  // Headless-skill failures stay machine-readable: the caller must be able to
  // distinguish a schema repair failure from a transport or cancellation error.
  if (code.startsWith('headless-skill-')) {
    return new VideoError(code, message, {
      upstreamCode: code,
      ...(remediation ? { hint: remediation } : {}),
    })
  }
  return new VideoError(fallbackCode, message, {
    ...(code && code !== fallbackCode ? { upstreamCode: code } : {}),
    ...(remediation ? { hint: remediation } : {}),
  })
}
