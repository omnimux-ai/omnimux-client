import { extractUrlFromShareText, toContentPlatformId } from 'dsh-ui-kit/social-platforms'
import { DEFAULT_SITE } from '../auth/omnimux-auth.js'
import { OmnimuxError, clientVersionTooOldError } from '../errors/omnimux-error.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'

/**
 * Platforms supported by upstream `POST /api/research/v1/video` (in `content` dialect).
 */
export const RESEARCH_VIDEO_PLATFORMS = Object.freeze(
  new Set([
    'wechat-channels',
    'douyin',
    'xiaohongshu',
    'kuaishou',
    'bilibili',
    'tiktok',
    'instagram',
    'x',
  ]),
)

/**
 * Platforms that route straight to `POST /api/research/v1/video` instead of
 * the `/v1/chat/completions` social-data relay.
 */
export const RESEARCH_PRIMARY_PLATFORMS = Object.freeze(
  new Set([
    'wechat-channels',
    'douyin',
    'xiaohongshu',
    'kuaishou',
    'bilibili',
  ]),
)

const H264_CODEC_RE = /^(?:h264|avc1?|avc3)/i
const RESEARCH_MEDIA_PATHNAME = '/api/research/v1/media'
export const RESEARCH_VIDEO_CHANNEL_UNAVAILABLE_MESSAGE = '社媒视频解析通道暂不可用，请稍后重试'

/**
 * Resolve a signed `/api/research/v1/media?...` path against `siteBaseUrl` with
 * fail-closed same-origin and exact-path verification.
 * @param {unknown} rawPath
 * @param {string} [siteBaseUrl]
 * @returns {string}
 */
export function resolveResearchMediaUrl(rawPath, siteBaseUrl = DEFAULT_SITE) {
  const raw = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!raw || raw.startsWith('//')) return ''
  let base
  try {
    base = new URL(String(siteBaseUrl || DEFAULT_SITE).trim() || DEFAULT_SITE)
  } catch {
    return ''
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return ''
  let resolved
  try {
    resolved = new URL(raw, `${base.origin}/`)
  } catch {
    return ''
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return ''
  if (resolved.username || resolved.password) return ''
  if (resolved.origin !== base.origin) return ''
  if (resolved.pathname !== RESEARCH_MEDIA_PATHNAME) return ''
  return resolved.toString()
}

function asFiniteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return undefined
  const num = Number(value)
  if (!Number.isFinite(num)) return undefined
  return Object.is(num, -0) ? 0 : num
}

function buildNumericVideoMetadata(entry) {
  const width = asFiniteNumber(entry?.width)
  const height = asFiniteNumber(entry?.height)
  const bitrateKbps = asFiniteNumber(entry?.bitrate_kbps)
  const rawBitrate = bitrateKbps !== undefined ? Math.round(bitrateKbps * 1000) : undefined
  const bitrate = rawBitrate !== undefined && Number.isFinite(rawBitrate)
    ? (Object.is(rawBitrate, -0) ? 0 : rawBitrate)
    : undefined
  const fileSizeBytes = asFiniteNumber(entry?.file_size_bytes)
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(bitrateKbps !== undefined ? { bitrate_kbps: bitrateKbps } : {}),
    ...(bitrate !== undefined ? { bitrate } : {}),
    ...(fileSizeBytes !== undefined ? { file_size_bytes: fileSizeBytes } : {}),
  }
}

function pickCleanStats(dto) {
  const stats = {}
  for (const key of ['likes', 'comments', 'shares', 'collects']) {
    const val = asFiniteNumber(dto?.[key])
    if (val !== undefined && val >= 0) stats[key] = val
  }
  return stats
}

function variantRank(variant) {
  const codec = String(variant?.codec || '').trim()
  const h264Bonus = H264_CODEC_RE.test(codec) ? 1000 : 0
  const height = asFiniteNumber(variant?.height) || 0
  const bitrate = asFiniteNumber(variant?.bitrate_kbps) || 0
  return h264Bonus * 1_000_000 + height * 10_000 + bitrate
}

/**
 * Normalize an upstream `POST /api/research/v1/video` DTO into a metadata +
 * media envelope compatible with both `omnimux-inspiration` (`parseSocialMeta`)
 * and `omnimux-workflow` (`extractVideoMetaFromLayers`).
 * @param {unknown} rawDto
 * @param {{ siteBaseUrl?: string, requestedUrl?: string, platform?: string }} [options]
 * @returns {Record<string, any>}
 */
export function normalizeResearchVideoPayload(rawDto, options = {}) {
  const row = rawDto && typeof rawDto === 'object' && !Array.isArray(rawDto)
    ? /** @type {Record<string, any>} */ (rawDto)
    : {}
  const siteBaseUrl = options.siteBaseUrl || DEFAULT_SITE
  const platform = toContentPlatformId(row.platform || options.platform || '') || 'unknown'

  const rawVariants = Array.isArray(row.variants) ? row.variants : []
  const variants = []
  for (const entry of rawVariants) {
    if (!entry || typeof entry !== 'object') continue
    const downloadUrl = resolveResearchMediaUrl(entry.download_url, siteBaseUrl)
    const streamUrl = resolveResearchMediaUrl(entry.stream_url, siteBaseUrl)
    const chosenUrl = downloadUrl || streamUrl
    if (!chosenUrl) continue
    variants.push({
      quality: typeof entry.quality === 'string' ? entry.quality : '',
      label: typeof entry.label === 'string' ? entry.label : '',
      url: chosenUrl,
      download_url: downloadUrl || chosenUrl,
      stream_url: streamUrl || chosenUrl,
      content_type: 'video/mp4',
      codec: typeof entry.codec === 'string' ? entry.codec : '',
      ...buildNumericVideoMetadata(entry),
    })
  }

  let primaryDownload = resolveResearchMediaUrl(row.download_url, siteBaseUrl)
  let primaryStream = resolveResearchMediaUrl(row.stream_url, siteBaseUrl)
  if (!primaryDownload && !primaryStream && variants.length > 0) {
    const ranked = variants.slice().sort((a, b) => variantRank(b) - variantRank(a))
    primaryDownload = ranked[0].download_url
    primaryStream = ranked[0].stream_url
  }
  const primaryVideoUrl = primaryDownload || primaryStream

  const videoVersions = variants.length > 0
    ? variants
    : (primaryVideoUrl
        ? [{
            url: primaryVideoUrl,
            download_url: primaryDownload || primaryVideoUrl,
            stream_url: primaryStream || primaryVideoUrl,
            content_type: 'video/mp4',
            codec: typeof row.codec === 'string' ? row.codec : '',
            ...buildNumericVideoMetadata(row),
          }]
        : [])

  const coverUrl = resolveResearchMediaUrl(row.cover_url, siteBaseUrl)
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  const description = typeof row.description === 'string' ? row.description.trim() : ''
  const text = description || title
  const authorName = typeof row.author_name === 'string' ? row.author_name.trim() : ''
  const authorHandle = typeof row.author_handle === 'string'
    ? row.author_handle.trim().replace(/^@+/, '')
    : ''
  const author = authorName || authorHandle
    ? {
        ...(authorName ? { name: authorName, nickname: authorName } : {}),
        ...(authorHandle ? { handle: authorHandle, username: authorHandle, screen_name: authorHandle } : {}),
      }
    : undefined
  const stats = pickCleanStats(row)
  const duration = asFiniteNumber(row.duration_sec)
  const publishedAt = typeof row.published_at === 'string' ? row.published_at.trim() : ''

  let canonicalUrl = typeof row.url === 'string' ? row.url.trim() : ''
  if (!/^https?:\/\//i.test(canonicalUrl)) {
    canonicalUrl = typeof options.requestedUrl === 'string' ? options.requestedUrl.trim() : ''
  }

  return {
    platform,
    id: typeof row.id === 'string' || typeof row.id === 'number' ? String(row.id) : '',
    url: canonicalUrl,
    ...(title || text ? { title: title || text } : {}),
    ...(text ? { text, desc: text } : {}),
    ...(coverUrl ? { cover_url: coverUrl } : {}),
    ...(primaryVideoUrl ? { video_url: primaryVideoUrl } : {}),
    ...(primaryDownload ? { download_url: primaryDownload } : {}),
    ...(primaryStream ? { stream_url: primaryStream } : {}),
    ...(videoVersions.length > 0 ? { video_versions: videoVersions } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(publishedAt ? { published_at: publishedAt } : {}),
    ...(author ? { author } : {}),
    ...(Object.keys(stats).length > 0 ? { stats } : {}),
    ...(typeof row.selected_quality === 'string' && row.selected_quality ? { selected_quality: row.selected_quality } : {}),
    ...(asFiniteNumber(row.width) !== undefined ? { width: asFiniteNumber(row.width) } : {}),
    ...(asFiniteNumber(row.height) !== undefined ? { height: asFiniteNumber(row.height) } : {}),
    ...(typeof row.codec === 'string' && row.codec ? { codec: row.codec } : {}),
    ...(asFiniteNumber(row.bitrate_kbps) !== undefined ? { bitrate_kbps: asFiniteNumber(row.bitrate_kbps) } : {}),
    ...(asFiniteNumber(row.file_size_bytes) !== undefined ? { file_size_bytes: asFiniteNumber(row.file_size_bytes) } : {}),
    ...(typeof row.expires_at === 'string' && row.expires_at ? { expires_at: row.expires_at } : {}),
    ...(Array.isArray(row.warnings) ? { warnings: row.warnings } : {}),
    ...(typeof row.import_id === 'string' && row.import_id ? { import_id: row.import_id } : {}),
  }
}

/**
 * Call upstream `POST /api/research/v1/video` using the signed-in PAT lane.
 * @param {{ withPat?: Function, siteBaseUrl?: string }} client
 * @param {{ platform?: string, capability?: string, url?: string, id?: string, quality?: string }} args
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function fetchResearchVideo(client, args, options = {}) {
  options.signal?.throwIfAborted()
  const rawInput = String(args?.url || args?.id || '').trim()
  const url = extractUrlFromShareText(rawInput)
  let validHttpUrl = false
  if (url) {
    try {
      const parsed = new URL(url)
      validHttpUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      validHttpUrl = false
    }
  }
  if (!validHttpUrl) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      'valid http(s) url is required for research video extraction',
    )
  }
  if (typeof client?.withPat !== 'function') {
    throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
  }

  const normalizedPlatform = toContentPlatformId(args?.platform || '')
  const quality = typeof args?.quality === 'string' && args.quality.trim()
    ? args.quality.trim()
    : 'highest'

  let json
  try {
    json = await client.withPat('/api/research/v1/video', {
      method: 'POST',
      ...(options.signal ? { signal: options.signal } : {}),
      body: { url, quality },
    })
  } catch (error) {
    if (options.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      throw error
    }
    if (error?.code === 'CHANNEL_UNAVAILABLE') {
      throw new OmnimuxError('CHANNEL_UNAVAILABLE', RESEARCH_VIDEO_CHANNEL_UNAVAILABLE_MESSAGE, {
        status: typeof error.status === 'number' ? error.status : 503,
        retryable: true,
      })
    }
    throw error
  }

  const row = json && typeof json === 'object' ? /** @type {Record<string, unknown>} */ (json) : {}
  const hasError = row.error && typeof row.error === 'object'
    ? Object.keys(row.error).length > 0
    : Boolean(row.error)
  if (row.success === false || row.ok === false || hasError || !row.data || typeof row.data !== 'object') {
    const failure = classifyQuotaFailure({ body: row })
    if (failure.kind === 'client-version-too-old') {
      throw clientVersionTooOldError(failure)
    }
    if (failure.kind === 'channel-unavailable') {
      throw new OmnimuxError(failure.code, RESEARCH_VIDEO_CHANNEL_UNAVAILABLE_MESSAGE, {
        status: failure.status || 503,
        retryable: true,
      })
    }
    const code = failure.kind === 'other' ? 'omnimux-request-failed' : failure.code
    throw new OmnimuxError(code, failure.message || '社媒视频解析失败，请稍后重试', {
      ...(failure.status ? { status: failure.status } : {}),
      retryable: Boolean(failure.retryable),
    })
  }

  const data = normalizeResearchVideoPayload(row.data, {
    siteBaseUrl: client.siteBaseUrl,
    requestedUrl: url,
    platform: normalizedPlatform,
  })
  const hasUsableContent = Boolean(
    data.video_url || data.download_url || data.stream_url || data.cover_url || data.title || data.text,
  )
  if (!hasUsableContent) {
    throw new OmnimuxError('omnimux-invalid-response', 'research video endpoint returned empty payload')
  }

  return {
    platform: data.platform || normalizedPlatform,
    capability: String(args?.capability || '').trim() || 'video',
    model: 'research-video',
    field: 'url',
    value: url,
    extras: {},
    source: 'research-video',
    data,
  }
}
