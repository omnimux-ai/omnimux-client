import { isDownloadableHttpUrl, isPublicHttpUrl } from './url-policy.js'
import { parseDurationSeconds, parsePublishedAt } from './structure-script.js'

export const HTTP_URL_RE = /^https?:\/\//i
/** Directly playable containers a bare `video_url`-style field may point at. */
const MEDIA_CONTAINER_RE = /\.(mp4|m4v|webm|mov)$/i
/** Manifest and page containers that are never a downloadable video file. */
const NON_MEDIA_CONTAINER_RE = /\.(m3u8|mpd|html?)$/i
/** Video CDNs whose stream URL carries no media file extension. */
const VIDEO_CDN_HOST_RE = /(^|\.)(googlevideo\.com|tiktokcdn(-[a-z0-9]+)?\.com|tiktokv\.com|muscdn\.com|byteoversea\.com|ibytedtos\.com|musical\.ly|snssdk\.com|douyinvod\.com|douyincdn\.com|xhscdn\.com|bilivideo\.com|bilivideo\.cn|kwaicdn\.com|yximgs\.com|wxapp\.tc\.qq\.com|finder\.video\.qq\.com|cdninstagram\.com|fbcdn\.net|twimg\.com)$/i

/** Cloud `capability` pair per platform (`omnimux_social_data` contract). */
export const CAPABILITY = {
  x: 'tweet',
  instagram: 'post',
  youtube: 'video',
  tiktok: 'video',
  douyin: 'video',
  xiaohongshu: 'video',
  kuaishou: 'video',
  bilibili: 'video',
  'wechat-channels': 'video',
}

/**
 * Resolve the cloud capability pair for a platform (defaults to `video`).
 * @param {string} platform
 * @returns {string}
 */
export function capabilityOf(platform) {
  return CAPABILITY[platform] || 'video'
}

function firstHttpUrl(values) {
  for (const value of values) {
    if (typeof value === 'string' && HTTP_URL_RE.test(value)) return value
  }
  return ''
}

/**
 * First candidate that is a public http(s) URL.
 *
 * The structural extractor reads fields that deliberately carry no file
 * extension — TikTok `play_addr.url_list`, Instagram `video_versions[]`, X
 * `variants[]`, YouTube `formats[]` — so the downloadability rule (which needs a
 * recognizable media path or a known CDN host) must NOT be applied here: it would
 * drop those real streams. Only the private/protocol refusal applies, which is
 * what keeps `http://169.254.169.254/x.mp4` out of `video_url` without breaking
 * the extension-less CDN paths.
 * @param {unknown[]} values
 * @returns {string}
 */
export function firstPublicHttpUrl(values) {
  for (const value of values) {
    const url = httpText(value)
    if (url && isPublicHttpUrl(url)) return url
  }
  return ''
}

/* -------------------------------------------------------------------------- *
 * Structural social envelope extraction
 *
 * Every platform returns a different envelope: X nests the stream in
 * `media.video[].variants[]`, YouTube in `formats[]`/`adaptive_formats[]`,
 * Instagram in `video_versions[]`. Each field is therefore resolved through an
 * ordered candidate list over a bounded set of wrapper layers. A field that
 * cannot be resolved stays empty; a direct url is never guessed from an
 * unrelated `*.url` (avatars, covers, tracking pixels).
 * -------------------------------------------------------------------------- */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asObject(value) {
  return isPlainObject(value) ? value : {}
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

export function asText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function httpText(value) {
  const text = asText(value)
  return HTTP_URL_RE.test(text) ? text : ''
}

export function firstText(values) {
  for (const value of values) {
    const text = asText(value)
    if (text) return text
  }
  return ''
}

function firstNumber(values) {
  for (const value of values) {
    const num = typeof value === 'string' ? Number(value) : value
    if (typeof num === 'number' && Number.isFinite(num)) return num
  }
  return null
}

function urlPathname(url) {
  if (typeof url !== 'string' || !URL.canParse(url)) return url
  return new URL(url).pathname
}

function assignMissing(target, key, value) {
  const current = target[key]
  const hasCurrent = current !== undefined && current !== null && current !== ''
  if (!hasCurrent && value !== undefined && value !== null && value !== '') target[key] = value
}

/**
 * A variant is usable when it is a directly playable mp4. A declared content
 * type wins; otherwise the url suffix decides.
 */
function isMp4Variant(url, contentType) {
  const type = contentType.toLowerCase()
  if (type) return type.includes('mp4')
  return /\.mp4$/i.test(urlPathname(url))
}

/**
 * Best mp4 among `variants[]` (X tweet video variants, Instagram versions).
 *
 * Ranking is by a single scalar read per variant in the order
 * `bitrate` → `bit_rate` → `height`, first present wins. The ladder therefore
 * compares bitrates for envelopes that publish bitrates (X) and pixel heights
 * for envelopes that publish only sizes (Instagram). Variants from the two
 * families are never compared with each other, because no envelope mixes them.
 */
function bestVariantUrl(variants) {
  let bestUrl = ''
  let bestBitrate = -1
  for (const raw of asArray(variants)) {
    const variant = isPlainObject(raw) ? raw : {}
    const url = httpText(variant.url) || httpText(variant.src) || httpText(raw)
    if (!url) continue
    if (!isMp4Variant(url, firstText([variant.content_type, variant.contentType, typeof variant.type === 'string' ? variant.type : '']))) continue
    const bitrate = firstNumber([variant.bitrate, variant.bit_rate, variant.height]) ?? videoUrlResolution(url)
    if (bitrate > bestBitrate) {
      bestUrl = url
      bestBitrate = bitrate
    }
  }
  return bestUrl
}

/** Resolution encoded in X's bitrate-free public video variants. */
function videoUrlResolution(url) {
  const dimensions = urlPathname(url).match(/\/(\d+)x(\d+)\//)
  return dimensions ? Number(dimensions[1]) * Number(dimensions[2]) : 0
}

/**
 * mp4 stream inside `media.video[]`, `entities.media[].video_info` or Instagram
 * `video_versions[]`.
 *
 * The chosen url still has to pass the policy: the variant ranking only looks at
 * the container type, so it would happily return a link-local or loopback URL
 * that the envelope put in `variants[]`.
 * @param {unknown} list
 * @returns {string}
 */
function videoFromMediaList(list) {
  for (const item of asArray(list)) {
    const media = asObject(item)
    const url = bestVariantUrl(media.variants)
      || bestVariantUrl(asObject(media.video_info).variants)
      || bestVariantUrl([item])
    if (url) return firstPublicHttpUrl([url])
  }
  return ''
}

/**
 * Poster image inside `media[].media_url_https` / `display_url`. A cover is
 * fetched by the cover downloader too, so it gets the same private-target
 * refusal as a stream.
 * @param {unknown} list
 * @returns {string}
 */
function coverFromMediaList(list) {
  for (const item of asArray(list)) {
    const media = asObject(item)
    const url = httpText(media.media_url_https)
      || httpText(media.media_url)
      || httpText(media.display_url)
      || httpText(media.url)
    if (url) return firstPublicHttpUrl([url])
  }
  return ''
}

/**
 * YouTube `formats[]` / `adaptive_formats[]`: highest quality mp4 that carries a
 * usable `url`. Entries with `signatureCipher`/`cipher` need a signature this
 * plugin cannot compute, so they are skipped instead of guessed.
 */
function videoFromFormatList(layer) {
  let bestUrl = ''
  let bestQuality = -1
  for (const raw of [...asArray(layer.formats), ...asArray(layer.adaptive_formats)]) {
    if (!isPlainObject(raw)) continue
    if (asText(raw.signatureCipher) || asText(raw.cipher)) continue
    const url = firstPublicHttpUrl([raw.url])
    if (!url) continue
    const mime = firstText([raw.mimeType, raw.mime_type]).toLowerCase()
    if (mime ? !mime.includes('video/mp4') : !/\.mp4$/i.test(urlPathname(url))) continue
    const quality = firstNumber([raw.height, raw.bitrate]) ?? 0
    if (quality > bestQuality) {
      bestUrl = url
      bestQuality = quality
    }
  }
  return bestUrl
}

/** Instagram `image_versions2.candidates[].url`. */
function instagramCandidateUrl(versions) {
  return firstPublicHttpUrl(asArray(asObject(versions).candidates).map((item) => asObject(item).url))
}

/** YouTube `thumbnails[]` — the last entry is the largest. */
function lastThumbnailUrl(thumbnails) {
  const items = asArray(thumbnails)
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const url = firstPublicHttpUrl([asObject(items[index]).url])
    if (url) return url
  }
  return ''
}

/**
 * A bare `url`-style field only counts as the video stream when it points at a
 * downloadable public media file or a known video CDN — never at a page, an HLS
 * manifest, a local-network host or the cloud metadata service.
 * @param {unknown} value
 * @returns {string} the url when it may be downloaded, otherwise ''
 */
function mediaLikeUrl(value) {
  const url = httpText(value)
  if (!url) return ''
  if (!isDownloadableHttpUrl(url)) return ''
  const pathname = urlPathname(url)
  if (NON_MEDIA_CONTAINER_RE.test(pathname)) return ''
  if (MEDIA_CONTAINER_RE.test(pathname)) return url
  if (!URL.canParse(url)) return ''
  const parsed = new URL(url)
  if (parsed.pathname === '/api/research/v1/media' && parsed.searchParams.get('t') === 'video') {
    return url
  }
  if (VIDEO_CDN_HOST_RE.test(parsed.hostname)) return url
  const mime = parsed.searchParams.get('mime_type')
  if (mime && /^video[/_](mp4|webm|quicktime)/i.test(mime)) return url
  return ''
}

function edgeCaptionText(layer) {
  const edges = asArray(asObject(layer.edge_media_to_caption).edges)
  return firstText([asObject(asObject(edges[0]).node).text])
}

function videoUrlFromLayer(layer) {
  return firstHttpUrl([
    videoFromMediaList(asObject(layer.media).video),
    videoFromMediaList(asObject(layer.entities).media),
    videoFromMediaList(asObject(layer.extended_entities).media),
    // `video_versions[]` is one clip's quality ladder (ascending), not a list of
    // clips: rank it so the highest quality wins instead of the first entry.
    firstPublicHttpUrl([bestVariantUrl(layer.video_versions)]),
    firstPublicHttpUrl(asArray(layer.video_versions).map((item) => asObject(item).url || item)),
    videoFromFormatList(layer),
    // Bare direct-link fields are attacker-influenced envelope data, so each one
    // must pass the media-url policy before it can become the download target.
    mediaLikeUrl(layer.video_url),
    mediaLikeUrl(layer.video),
    mediaLikeUrl(layer.play_url),
    mediaLikeUrl(layer.play),
    mediaLikeUrl(layer.download_url),
    mediaLikeUrl(layer.stream_url),
    // Nested `url_list` streams carry no file extension on TikTok/Instagram, so
    // only the private/protocol layer applies here — the download entry point
    // still enforces the full policy.
    firstPublicHttpUrl(asArray(asObject(layer.play_addr).url_list)),
    firstPublicHttpUrl(asArray(asObject(asObject(layer.video).play_addr).url_list)),
    mediaLikeUrl(layer.url),
  ])
}

function articleFromLayer(layer) {
  const raw = isPlainObject(layer.article) ? layer.article : null
  const resultNode = isPlainObject(layer.article_results?.result)
    ? layer.article_results.result
    : (raw && isPlainObject(raw.article_results?.result) ? raw.article_results.result : null)
  const node = resultNode || raw
  if (!node && layer.content_shape !== 'article') return null
  const title = firstText([node?.title, raw?.title, layer.title])
  const excerpt = firstText([node?.preview_text, node?.excerpt, node?.description, raw?.preview_text, layer.excerpt])
  const cover_url = firstPublicHttpUrl([
    node?.cover_media?.media_info?.original_img_url,
    node?.cover_media?.original_img_url,
    node?.cover_image_url,
    node?.cover_url,
    raw?.cover_media?.media_info?.original_img_url,
    raw?.cover_image_url,
    raw?.cover_url,
  ])
  const text = firstText([node?.plain_text, node?.body, node?.text, raw?.plain_text, raw?.body])
  return { isArticle: Boolean(node || layer.content_shape === 'article'), title, excerpt, cover_url, text }
}

function isStandardRasterPath(url) {
  return /\.(?:jpe?g|png|webp|gif|avif)$/i.test(urlPathname(url))
}

function isHeicImagePath(url) {
  return /\.(?:heic|heif)\b/i.test(urlPathname(url))
}

/** Prefer browser-renderable raster URLs (JPEG/PNG/WebP) over HEIC entries in TikTok `url_list`s. */
function pickRenderableImageUrl(values) {
  const candidates = []
  for (const value of values) {
    const url = httpText(value)
    if (url && isPublicHttpUrl(url)) candidates.push(url)
  }
  if (candidates.length === 0) return ''
  return candidates.find(isStandardRasterPath)
    || candidates.find((url) => !isHeicImagePath(url))
    || candidates[0]
}

function imagePostUrlsFromLayer(layer) {
  const out = []
  for (const raw of asArray(asObject(layer.image_post_info).images)) {
    if (!isPlainObject(raw)) continue
    const url = pickRenderableImageUrl([
      ...asArray(asObject(raw.display_image).url_list),
      ...asArray(asObject(raw.owner_watermark_image).url_list),
      ...asArray(asObject(raw.user_watermark_image).url_list),
      ...asArray(asObject(raw.image_URL).url_list),
      ...asArray(asObject(raw.thumbnail).url_list),
      raw.url,
      raw.src,
    ])
    if (url) out.push(url)
  }
  return out
}

function coverUrlFromLayer(layer) {
  const articleCover = articleFromLayer(layer)?.cover_url || ''
  const imagePostFirst = imagePostUrlsFromLayer(layer)[0] || ''
  const rawCoverCandidates = [
    layer.cover_url,
    articleCover,
    layer.cover,
    layer.thumbnail_url,
    layer.thumbnail,
    layer.origin_cover,
    layer.dynamic_cover,
    asObject(layer.video).poster,
    coverFromMediaList(layer.mediaDetails),
    coverFromMediaList(asObject(layer.media).video),
    coverFromMediaList(asObject(layer.entities).media),
    coverFromMediaList(asObject(layer.extended_entities).media),
    layer.display_url,
    layer.thumbnail_src,
    layer.display_src,
    layer.image_url,
    instagramCandidateUrl(layer.image_versions2),
    lastThumbnailUrl(layer.thumbnails),
    pickRenderableImageUrl(asArray(asObject(layer.cover).url_list)),
    pickRenderableImageUrl(asArray(asObject(asObject(layer.video).cover).url_list)),
    pickRenderableImageUrl(asArray(asObject(asObject(layer.video).origin_cover).url_list)),
  ]
  const primaryCover = firstHttpUrl(rawCoverCandidates)
  if (primaryCover && (!imagePostFirst || !isHeicImagePath(primaryCover))) return primaryCover
  return imagePostFirst || primaryCover
}

function textFromLayer(layer) {
  return firstText([
    asObject(asObject(asObject(layer.note_tweet).note_tweet_results).result).text,
    layer.full_text,
    asObject(layer.legacy).full_text,
    layer.text,
    layer.display_text,
    asObject(layer.caption).text,
    typeof layer.caption === 'string' ? layer.caption : '',
    edgeCaptionText(layer),
    layer.desc,
    layer.description,
    layer.content,
    articleFromLayer(layer)?.text,
  ])
}

function titleFromLayer(layer) {
  return firstText([articleFromLayer(layer)?.title, layer.title, layer.desc, layer.description, layer.name]) || textFromLayer(layer)
}

function excerptFromLayer(layer) {
  return firstText([articleFromLayer(layer)?.excerpt, layer.excerpt, layer.preview_text, layer.summary]).slice(0, 600)
}

function contentShapeFromLayer(layer) {
  if (layer.content_shape === 'article' || articleFromLayer(layer)?.isArticle) return 'article'
  return asText(layer.content_shape)
}

function faviconFromLayer(layer) {
  return firstPublicHttpUrl([layer.favicon_url, layer.favicon, layer.icon])
}

export function authorFromLayer(layer) {
  const author = isPlainObject(layer.author) ? { ...layer.author } : {}
  for (const candidate of [layer.author, layer.user, layer.owner, layer.channel, layer.uploader]) {
    if (typeof candidate === 'string') {
      assignMissing(author, 'name', asText(candidate))
      continue
    }
    if (!isPlainObject(candidate)) continue
    assignMissing(author, 'name', firstText([
      candidate.name,
      candidate.nickname,
      candidate.full_name,
      candidate.screen_name,
      candidate.username,
    ]))
    assignMissing(author, 'handle', firstText([
      candidate.handle,
      candidate.screen_name,
      candidate.unique_id,
      candidate.username,
    ]))
    assignMissing(author, 'avatar', firstHttpUrl([
      candidate.avatar,
      candidate.image,
      candidate.profile_image_url_https,
      candidate.profile_image_url,
      candidate.profile_pic_url,
      candidate.avatar_url,
    ]))
  }
  assignMissing(author, 'name', firstText([layer.author_name]))
  assignMissing(author, 'handle', firstText([layer.author_handle]))
  return author
}

export function statsFromLayer(layer) {
  const stats = isPlainObject(layer.stats) ? { ...layer.stats } : {}
  const engagement = asObject(layer.engagement)
  const statistics = asObject(layer.statistics)
  assignMissing(stats, 'likes', firstNumber([engagement.likes, statistics.digg_count, layer.favorite_count, layer.like_count, layer.digg_count, layer.likes]))
  assignMissing(stats, 'comments', firstNumber([engagement.replies, statistics.comment_count, layer.reply_count, layer.comment_count, layer.comments]))
  assignMissing(stats, 'shares', firstNumber([engagement.retweets, statistics.share_count, layer.retweet_count, layer.share_count, layer.shares]))
  assignMissing(stats, 'views', firstNumber([engagement.views, statistics.play_count, layer.view_count, layer.play_count, layer.views]))
  assignMissing(stats, 'bookmarks', firstNumber([engagement.bookmarks, statistics.collect_count, layer.bookmark_count, layer.collect_count]))
  return stats
}

export function durationFromLayer(layer) {
  return parseDurationSeconds(layer.duration)
    ?? parseDurationSeconds(layer.video_duration)
    ?? parseDurationSeconds(layer.lengthSeconds)
    ?? parseDurationSeconds(asObject(layer.stats).duration)
    ?? parseDurationSeconds(asObject(layer.stats).video_duration)
}

/** `upload_date` style `YYYYMMDD` needs normalizing before Date parsing. */
function normalizeDateValue(value) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00.000Z`
  }
  return text
}

export function publishedAtFromLayer(layer) {
  return parsePublishedAt(normalizeDateValue(layer.create_time))
    || parsePublishedAt(normalizeDateValue(layer.createTime))
    || parsePublishedAt(normalizeDateValue(layer.published_at))
    || parsePublishedAt(normalizeDateValue(layer.posted_at))
    || parsePublishedAt(normalizeDateValue(layer.upload_date))
    || parsePublishedAt(normalizeDateValue(layer.publishDate))
    || parsePublishedAt(normalizeDateValue(layer.timestamp))
    || parsePublishedAt(normalizeDateValue(layer.created_at))
    || parsePublishedAt(normalizeDateValue(layer.taken_at))
}

/**
 * Image urls may arrive as plain strings or as `{ url }` / `{ src }` objects
 * (`images: [{ url: '…jpg' }]` is the common gateway shape), so both are read
 * instead of silently dropping the entry and degrading the post to `link`.
 * @param {Record<string, any>} layer
 * @returns {string[]}
 */
function imagesFromLayer(layer) {
  return [...asArray(layer.images), ...asArray(layer.image_urls), layer.image_url]
    .map((value) => httpText(value) || httpText(value?.url) || httpText(value?.src))
    .filter(Boolean)
}

/** @typedef {{ type: 'video' | 'image', url: string }} SocialMediaItem */
/** @typedef {{ type: 'video' | 'image', id: string, poster: string, asset: string }} MediaReference */

/** @param {unknown} raw @param {'video' | 'image'} type @param {string} [url] @returns {MediaReference} */
function mediaReference(raw, type, url = '') {
  const media = asObject(raw)
  const asset = url ? mediaIdentity({ type, url }) : ''
  const id = firstText([media.id_str, typeof media.id === 'number' ? String(media.id) : media.id])
    || (type === 'video' ? asset.match(/^video:(?:amplify_video|ext_tw_video|tweet_video):(.+)$/)?.[1] : '') || ''
  const posterUrl = type === 'video' ? firstPublicHttpUrl([media.media_url_https, media.media_url, media.poster]) : ''
  return { type, id, asset, poster: posterUrl ? mediaIdentity({ type: 'image', url: posterUrl }) : '' }
}

/**
 * Matching ids are strongest; when absent, a shared poster or asset identifies a mirror.
 * @param {MediaReference} left
 * @param {MediaReference} right
 * @returns {boolean}
 */
function sameMediaReference(left, right) {
  if (left.type !== right.type) return false
  if (left.id && right.id) return left.id === right.id
  return Boolean((left.asset && left.asset === right.asset) || (left.poster && left.poster === right.poster))
}

/**
 * Read post-owned media in the order provided by the richest list. The other
 * supported fields are mirrors, not another set of attachments.
 * @param {Record<string, any>} layer
 * @param {{ suppressVideo?: boolean }} [options]
 * @returns {{ items: SocialMediaItem[], available: MediaReference[], missing: MediaReference[], posters: string[] }}
 */
function mediaItemsFromLayer(layer, { suppressVideo = false } = {}) {
  /** @type {SocialMediaItem[]} */
  const items = []
  const posters = []
  /** @type {MediaReference[]} */
  const available = []
  /** @type {MediaReference[]} */
  const missing = []
  const append = (raw, assumedType = '') => {
    const media = asObject(raw)
    const video = firstPublicHttpUrl([
      bestVariantUrl(media.variants),
      bestVariantUrl(asObject(media.video_info).variants),
      (assumedType === 'video' || media.type === 'video') ? mediaLikeUrl(media.url || media.src || raw) : '',
    ])
    if (video) {
      items.push({ type: 'video', url: video })
      available.push(mediaReference(media, 'video', video))
      const poster = firstPublicHttpUrl([media.media_url_https, media.media_url, media.poster])
      if (poster) posters.push(poster)
      return
    }
    const type = firstText([media.type, assumedType])
    if (type === 'video' || type === 'animated_gif') {
      missing.push(mediaReference(media, 'video'))
      return
    }
    const image = firstPublicHttpUrl([media.media_url_https, media.media_url, media.url, media.src, typeof raw === 'string' ? raw : ''])
    if (type === 'photo' || type === 'image') {
      if (image) {
        items.push({ type: 'image', url: image })
        available.push(mediaReference(media, 'image', image))
      } else missing.push(mediaReference(media, 'image'))
    }
  }
  const imagePostUrls = imagePostUrlsFromLayer(layer)
  for (const url of imagePostUrls) {
    items.push({ type: 'image', url })
    available.push(mediaReference({}, 'image', url))
  }
  for (const list of [layer.mediaDetails, asObject(layer.extended_entities).media, asObject(layer.entities).media]) {
    for (const raw of asArray(list)) append(raw)
  }
  for (const raw of asArray(asObject(layer.media).video)) append(raw, 'video')
  for (const raw of [...asArray(asObject(layer.media).photo), ...asArray(asObject(layer.media).photos), ...asArray(layer.photos)]) append(raw, 'image')
  if (!suppressVideo && imagePostUrls.length === 0) {
    const singleVideo = videoUrlFromLayer(layer) || firstPublicHttpUrl([bestVariantUrl(asObject(layer.video).variants)])
    if (singleVideo) {
      items.push({ type: 'video', url: singleVideo })
      available.push(mediaReference(layer.video, 'video', singleVideo))
      const poster = firstPublicHttpUrl([
        asObject(layer.video).poster,
        layer.cover_url,
        layer.cover,
        layer.thumbnail_url,
        layer.thumbnail,
      ])
      if (poster) posters.push(poster)
    }
  }
  for (const url of imagesFromLayer(layer)) {
    if (isPublicHttpUrl(url)) {
      items.push({ type: 'image', url })
      available.push(mediaReference({}, 'image', url))
    }
  }
  return { items, available, missing, posters }
}

/** Treat quality ladders and image-size aliases as one asset, never its poster. */
function mediaIdentity(item) {
  const url = new URL(item.url)
  if (/(^|\.)twimg\.com$/i.test(url.hostname)) {
    const video = url.pathname.match(/^\/(amplify_video|ext_tw_video|tweet_video)\/([^/]+)/)
    if (item.type === 'video' && video) return `${item.type}:${video[1]}:${video[2]}`
    if (item.type === 'image') {
      const pathname = url.pathname.replace(/:\w+$/, '').replace(/\.(jpe?g|png|webp|gif)$/i, '')
      return `${item.type}:${url.hostname}${pathname}`
    }
  }
  return `${item.type}:${item.url}`
}

/** Rich ordered post lists take precedence over flat wrapper mirrors. */
function mediaListPriority(layer) {
  if (asArray(layer.mediaDetails).length) return 3
  if (asArray(asObject(layer.extended_entities).media).length) return 2
  if (asArray(asObject(layer.entities).media).length) return 1
  return 0
}

/** @param {Array<Record<string, any>>} layers @returns {{ items: SocialMediaItem[], unavailable: boolean }} */
function collectMediaItems(layers) {
  /** @type {SocialMediaItem[]} */
  const items = []
  const indices = new Map()
  const posters = new Set()
  const orderedLayers = [...layers].sort((left, right) => mediaListPriority(right) - mediaListPriority(left))
  // TikTok photo/carousel posts put background music (often `.mp3`) in `video.play_addr`.
  // Suppress `singleVideo` across all layers whenever any layer carries `image_post_info` slides.
  const hasTikTokImagePost = orderedLayers.some((layer) => imagePostUrlsFromLayer(layer).length > 0)
  /** @type {MediaReference[]} */
  const available = []
  /** @type {MediaReference[]} */
  const missing = []
  for (const layer of orderedLayers) {
    const collection = mediaItemsFromLayer(layer, { suppressVideo: hasTikTokImagePost })
    for (const url of collection.posters) posters.add(mediaIdentity({ type: 'image', url }))
    available.push(...collection.available)
    missing.push(...collection.missing)
    for (const item of collection.items) {
      const key = mediaIdentity(item)
      const existing = indices.get(key)
      if (existing === undefined) {
        indices.set(key, items.length)
        items.push(item)
      } else if (item.type === 'video' && videoUrlResolution(item.url) > videoUrlResolution(items[existing].url)) {
        items[existing] = item
      }
    }
  }
  const unavailable = missing.some((reference) => !available.some((resolved) => sameMediaReference(reference, resolved)))
  return { items: items.filter((item) => item.type !== 'image' || !posters.has(mediaIdentity(item))), unavailable }
}

export function resolvedUrlFromLayer(layer) {
  return firstHttpUrl([layer.url, layer.canonical_url, layer.permalink])
}

/** The object held by `container[key]` when that field is a list of layers. */
function firstLayerItem(container, key) {
  const first = asArray(asObject(container)[key])[0]
  return isPlainObject(first) ? first : null
}

/** `wrapper.data` when the field is itself a wrapper layer. */
function wrappedData(wrapper) {
  return isPlainObject(wrapper) && isPlainObject(wrapper.data) ? wrapper.data : null
}

/**
 * Bounded one-level unwrap of the common gateway envelopes. Only these known
 * containers are inspected — never a recursive search — so unrelated urls can
 * never be mistaken for the video stream.
 * @param {unknown} data
 * @returns {Array<Record<string, any>>}
 */
export function socialPayloadLayers(data) {
  const root = asObject(data)
  const nested = isPlainObject(root.data) ? root.data : null
  const rootFirstItem = firstLayerItem(root, 'items')
  const nestedFirstItem = firstLayerItem(nested, 'items')
  const candidates = [
    rootFirstItem,
    wrappedData(rootFirstItem),
    nested,
    nestedFirstItem,
    wrappedData(nestedFirstItem),
    isPlainObject(root.result) ? root.result : null,
    wrappedData(root.result),
    nested ? nested.result : null,
    firstLayerItem(nested, 'aweme_list'),
    firstLayerItem(nested, 'contents'),
    isPlainObject(nested?.aweme_detail) ? nested.aweme_detail : null,
    root.aweme_detail,
    firstLayerItem(root, 'aweme_list'),
    firstLayerItem(root, 'item_list'),
  ]
  const layers = [root]
  for (const candidate of candidates) {
    if (isPlainObject(candidate) && !layers.includes(candidate)) layers.push(candidate)
  }
  return layers
}

function pickLayerValue(layers, read, isBlank) {
  for (const layer of layers) {
    const value = read(layer)
    if (!isBlank(value)) return value
  }
  return read({})
}

const isBlankText = (value) => !value
const isBlankNumber = (value) => value === null || value === undefined
const isBlankObject = (value) => Object.keys(value).length === 0

/** X text fields contain one layer of HTML entities, not HTML markup. */
function decodeXPostText(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()]
    const value = /^#x/i.test(code) ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : entity
  })
}

/**
 * Map any supported platform envelope onto the flat metadata contract used by
 * the import pipeline.
 *
 * Supported shapes: X/Twitter `media.video[].variants[]` + `entities.media[]`,
 * Instagram `video_versions[]` / `image_versions2` / `caption`,
 * YouTube `formats[]` / `adaptive_formats[]` / `thumbnails[]`, plus the flat
 * TikTok shape and a bounded one-level unwrap of `items[0]` / `data.items[0]` /
 * `data.result` / `result.data` / `data.aweme_list[0]` / `data.contents[0]` /
 * `aweme_detail` / `item_list[0]`.
 *
 * @param {unknown} data raw `data` envelope from the cloud tool or the fallback resolver
 * @param {{platform?: string}} [options] Source encoding is normalized only for known X text.
 * @returns {{
 *   title: string, text: string, cover_url: string, video_url: string,
 *   images: string[], media_items: SocialMediaItem[], author: Record<string, any>, stats: Record<string, any>,
 *   duration: number | null, published_at: string, resolvedUrl: string,
 *   has_metadata: boolean, unavailable_media: boolean,
 * }}
 */
export function parseSocialMeta(data, { platform } = {}) {
  const layers = socialPayloadLayers(data)
  const decode = platform === 'x' || platform === 'twitter' ? decodeXPostText : (text) => text
  const text = decode(pickLayerValue(layers, textFromLayer, isBlankText))
  const title = decode(pickLayerValue(layers, titleFromLayer, isBlankText))
  const excerpt = decode(pickLayerValue(layers, excerptFromLayer, isBlankText)).slice(0, 600)
  const content_shape = pickLayerValue(layers, contentShapeFromLayer, isBlankText)
  const favicon_url = pickLayerValue(layers, faviconFromLayer, isBlankText)
  const cover_url = pickLayerValue(layers, coverUrlFromLayer, isBlankText)
  const { items: media_items, unavailable: unavailable_media } = collectMediaItems(layers)
  const video_url = media_items.find((item) => item.type === 'video')?.url || ''
  const images = media_items.filter((item) => item.type === 'image').map((item) => item.url)
  const author = pickLayerValue(layers, authorFromLayer, isBlankObject)
  const stats = pickLayerValue(layers, statsFromLayer, isBlankObject)
  const duration = pickLayerValue(layers, durationFromLayer, isBlankNumber)
  const published_at = pickLayerValue(layers, publishedAtFromLayer, isBlankText)
  const resolvedUrl = pickLayerValue(layers, resolvedUrlFromLayer, isBlankText)
  // Only *substantive* content counts as metadata: a title, body text, cover,
  // image list or video stream. Author, stats, duration and publication time are
  // attached metadata — an envelope that carries nothing but
  // `{ author: { id } }`, `{ stats: { likes: 0 } }`, `{ duration: 0 }` or
  // `{ create_time: 0 }` has no content, and counting it here would skip the
  // local fallback resolver and end up persisting an empty `link` row.
  const has_metadata = Boolean(
    video_url
    || cover_url
    || text
    || title
    || images.length > 0,
  )
  return {
    title,
    excerpt,
    content_shape,
    favicon_url,
    text,
    cover_url,
    video_url,
    images,
    media_items,
    author,
    stats,
    duration,
    published_at,
    resolvedUrl,
    has_metadata,
    unavailable_media,
  }
}
