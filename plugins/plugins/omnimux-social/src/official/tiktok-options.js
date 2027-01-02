/**
 * Pure TikTok Official API (Direct Post / Inbox Draft) option normalization,
 * compliance validation, creator_info normalization, and error classification.
 */

export const TIKTOK_MUSIC_USAGE_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en'
export const TIKTOK_BRANDED_CONTENT_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en'

export const TIKTOK_CAPTION_MAX = 2200
export const TIKTOK_PHOTO_TITLE_MAX = 90
export const TIKTOK_PHOTO_DESC_MAX = 4000

export const TIKTOK_PRIVACY_VALUES = Object.freeze([
  'PUBLIC_TO_EVERYONE',
  'MUTUAL_FOLLOW_FRIENDS',
  'FOLLOWER_OF_CREATOR',
  'SELF_ONLY',
])

export const DEFAULT_OFFICIAL_TIKTOK_OPTIONS = Object.freeze({
  privacy_level: '',
  allow_comment: false,
  allow_duet: false,
  allow_stitch: false,
  commercial_content: false,
  your_brand: false,
  branded_content: false,
  music_usage_confirmed: false,
})

const UPSTREAM_CODE_PATTERNS = [
  ['rate_limit_exceeded', 'rate_limited'],
  ['spam_risk_too_many_posts', 'publish_restricted'],
  ['spam_risk_too_many_pending_share', 'publish_restricted'],
  ['spam_risk_user_banned_from_posting', 'posting_banned'],
  ['reached_active_user_cap', 'publish_restricted'],
  ['unaudited_client_can_only_post_to_private_accounts', 'publish_restricted'],
  ['url_ownership_unverified', 'publish_restricted'],
  ['access_token_invalid', 'token_invalid'],
  ['scope_not_authorized', 'scope_missing'],
]

function asObj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function asBool(value) {
  return value === true
}

function firstNonEmptyString(...values) {
  for (const val of values) {
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

/**
 * Unwrap `{ success, data }` or raw payload returned from creator-info route.
 */
export function normalizeCreatorInfo(raw) {
  const outer = asObj(raw)
  if (!outer) return null
  const data = asObj(outer.data) ?? outer
  const rawPrivacy = Array.isArray(data.privacy_level_options) ? data.privacy_level_options : []
  const privacyOptions = [...new Set(
    rawPrivacy
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim().toUpperCase())
      .filter((item) => TIKTOK_PRIVACY_VALUES.includes(item)),
  )]
  const maxDuration = Number(data.max_video_post_duration_sec)
  const canPost = data.can_post !== false
  return {
    creator_nickname: firstNonEmptyString(data.creator_nickname, data.creator_username),
    creator_username: firstNonEmptyString(data.creator_username, data.creator_nickname),
    creator_avatar_url: typeof data.creator_avatar_url === 'string' && /^https:\/\//i.test(data.creator_avatar_url)
      ? data.creator_avatar_url
      : '',
    privacy_level_options: privacyOptions,
    comment_disabled: asBool(data.comment_disabled),
    duet_disabled: asBool(data.duet_disabled),
    stitch_disabled: asBool(data.stitch_disabled),
    max_video_post_duration_sec: Number.isFinite(maxDuration) && maxDuration > 0 ? Math.floor(maxDuration) : null,
    can_post: canPost,
    cannot_post_reason: firstNonEmptyString(data.cannot_post_reason, data.error_message),
  }
}

/**
 * Normalize user-supplied options. Never defaults `privacy_level` to SELF_ONLY
 * and clears disclosure checkboxes when `commercial_content` is turned off.
 */
export function normalizeOfficialTikTokOptions(raw) {
  const input = asObj(raw) ?? {}
  const privacy = typeof input.privacy_level === 'string' ? input.privacy_level.trim().toUpperCase() : ''
  const commercialContent = asBool(input.commercial_content)
  return {
    privacy_level: TIKTOK_PRIVACY_VALUES.includes(privacy) ? privacy : '',
    allow_comment: asBool(input.allow_comment),
    allow_duet: asBool(input.allow_duet),
    allow_stitch: asBool(input.allow_stitch),
    commercial_content: commercialContent,
    your_brand: commercialContent ? asBool(input.your_brand) : false,
    branded_content: commercialContent ? asBool(input.branded_content) : false,
    music_usage_confirmed: asBool(input.music_usage_confirmed),
  }
}

/**
 * Classify TikTok / gateway errors into stable retry/reconnect guidance.
 */
export function classifyTikTokApiError(err) {
  const obj = asObj(err) ?? {}
  const details = asObj(obj.details) ?? {}
  const rawMessage = firstNonEmptyString(
    err instanceof Error ? err.message : '',
    obj.message,
    obj.error,
  )
  const rawCode = firstNonEmptyString(details.upstream_code, obj.upstream_code, obj.code)
  const lower = `${rawCode} ${rawMessage}`.toLowerCase()

  let category = ''
  let matchedToken = ''
  if (obj.code === 'needs-omnimux' || obj.status === 401) {
    category = 'needs_omnimux'
  } else {
    for (const [token, cat] of UPSTREAM_CODE_PATTERNS) {
      if (lower.includes(token)) {
        category = cat
        matchedToken = token
        break
      }
    }
  }
  if (!category && /rate.?limit|too many requests|\bhttp\s*429\b/i.test(lower)) {
    category = 'rate_limited'
  } else if (!category && /access_token_invalid|token expired|invalid access token/i.test(lower)) {
    category = 'token_invalid'
  } else if (!category && /scope_not_authorized/i.test(lower)) {
    category = 'scope_missing'
  } else if (!category && /banned_from_posting/i.test(lower)) {
    category = 'posting_banned'
  } else if (!category && /too_many_posts|active_user_cap|too_many_pending|unaudited_client|cannot_post/i.test(lower)) {
    category = 'publish_restricted'
  }
  const code = matchedToken || category || rawCode || 'tiktok_api_error'
  const requiresReconnect = category === 'token_invalid' || category === 'scope_missing'
  const retryable = category === 'rate_limited'
  return {
    code,
    category: category || 'upstream_error',
    retryable,
    requiresReconnect,
    message: rawMessage || 'TikTok official API request failed',
  }
}

/**
 * Validate an official TikTok Direct Post or Inbox Draft publish request.
 * Returns `{ valid, issues }` where each issue has `{ code, message }`.
 */
export function validateOfficialTikTokPublish({
  mode = 'video',
  capabilities = null,
  creatorInfo = null,
  caption = '',
  title = '',
  description = '',
  mediaItems = [],
  videoDurationSec = null,
  tiktokOptions = null,
  photoCoverIndex = null,
} = {}) {
  const issues = []
  const isDirectPost = capabilities?.publish_direct === true
  const media = Array.isArray(mediaItems) ? mediaItems : []

  if (mode === 'video') {
    const videos = media.filter((item) => item?.kind === 'video')
    if (videos.length === 0) {
      issues.push({ code: 'missing_video', message: 'Upload a video before publishing to TikTok.' })
    }
    if (String(caption || '').length > TIKTOK_CAPTION_MAX) {
      issues.push({
        code: 'caption_too_long',
        message: `Caption exceeds TikTok maximum of ${TIKTOK_CAPTION_MAX} characters.`,
      })
    }
    if (
      creatorInfo?.max_video_post_duration_sec &&
      typeof videoDurationSec === 'number' &&
      Number.isFinite(videoDurationSec) &&
      videoDurationSec > creatorInfo.max_video_post_duration_sec
    ) {
      issues.push({
        code: 'video_exceeds_max_duration',
        message: `Video duration (${Math.ceil(videoDurationSec)}s) exceeds creator maximum of ${creatorInfo.max_video_post_duration_sec}s.`,
      })
    }
  } else if (mode === 'image') {
    const images = media.filter((item) => item?.kind === 'image')
    if (images.length === 0) {
      issues.push({ code: 'missing_image', message: 'Upload at least one image before publishing to TikTok.' })
    }
    if (String(title || '').length > TIKTOK_PHOTO_TITLE_MAX) {
      issues.push({
        code: 'title_too_long',
        message: `Photo title exceeds TikTok maximum of ${TIKTOK_PHOTO_TITLE_MAX} characters.`,
      })
    }
    if (String(description || '').length > TIKTOK_PHOTO_DESC_MAX) {
      issues.push({
        code: 'description_too_long',
        message: `Photo description exceeds TikTok maximum of ${TIKTOK_PHOTO_DESC_MAX} characters.`,
      })
    }
    if (
      photoCoverIndex !== null &&
      photoCoverIndex !== undefined &&
      (!Number.isInteger(photoCoverIndex) || photoCoverIndex < 0 || (images.length > 0 && photoCoverIndex >= images.length))
    ) {
      issues.push({
        code: 'invalid_photo_cover_index',
        message: 'Selected cover photo index is out of range.',
      })
    }
  } else {
    issues.push({ code: 'mode_unsupported', message: 'TikTok official API supports video and photo posts only.' })
  }

  if (isDirectPost) {
    if (!creatorInfo) {
      issues.push({ code: 'creator_info_required', message: 'Load creator info before publishing directly to TikTok.' })
    } else if (creatorInfo.can_post === false) {
      issues.push({
        code: 'creator_cannot_post',
        message: creatorInfo.cannot_post_reason || 'This TikTok account cannot post right now.',
      })
    }
    const opts = normalizeOfficialTikTokOptions(tiktokOptions)
    if (!opts.privacy_level) {
      issues.push({ code: 'privacy_level_required', message: 'Select who can view this post.' })
    } else if (
      Array.isArray(creatorInfo?.privacy_level_options) &&
      !creatorInfo.privacy_level_options.includes(opts.privacy_level)
    ) {
      issues.push({ code: 'privacy_level_disallowed', message: 'Selected privacy level is not allowed for this account.' })
    }
    if (opts.commercial_content && !opts.your_brand && !opts.branded_content) {
      issues.push({
        code: 'commercial_brand_required',
        message: 'You need to indicate if your content promotes yourself, a third party, or both.',
      })
    }
    if (opts.branded_content && opts.privacy_level === 'SELF_ONLY') {
      issues.push({
        code: 'branded_content_private_conflict',
        message: 'Branded content visibility cannot be set to private.',
      })
    }
    if (creatorInfo?.comment_disabled && opts.allow_comment) {
      issues.push({ code: 'comment_disabled_by_creator', message: 'Comments are disabled in this creator account settings.' })
    }
    if (mode !== 'image') {
      if (creatorInfo?.duet_disabled && opts.allow_duet) {
        issues.push({ code: 'duet_disabled_by_creator', message: 'Duet is disabled in this creator account settings.' })
      }
      if (creatorInfo?.stitch_disabled && opts.allow_stitch) {
        issues.push({ code: 'stitch_disabled_by_creator', message: 'Stitch is disabled in this creator account settings.' })
      }
    }
    if (!opts.music_usage_confirmed) {
      issues.push({
        code: 'music_usage_required',
        message: 'Confirm TikTok Music Usage terms before posting.',
      })
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  }
}

/**
 * Build the gateway `tiktok_options` wire object matching `service/social.TikTokPostOptions`.
 */
export function buildGatewayTikTokOptions({
  mode = 'video',
  tiktokOptions = null,
  creatorInfo = null,
  title = '',
  description = '',
  photoCoverIndex = null,
  isAigc = false,
} = {}) {
  const opts = normalizeOfficialTikTokOptions(tiktokOptions)
  const payload = {}
  if (opts.privacy_level) payload.privacy_level = opts.privacy_level
  payload.allow_comment = creatorInfo?.comment_disabled === true ? false : opts.allow_comment
  if (mode !== 'image') {
    payload.allow_duet = creatorInfo?.duet_disabled === true ? false : opts.allow_duet
    payload.allow_stitch = creatorInfo?.stitch_disabled === true ? false : opts.allow_stitch
  }
  if (opts.commercial_content) {
    payload.commercial_content = true
    payload.your_brand = opts.your_brand
    payload.branded_content = opts.branded_content
  }
  if (opts.music_usage_confirmed) {
    payload.music_usage_confirmed = true
  }
  if (mode === 'image') {
    if (String(title || '').trim()) payload.title = String(title).trim()
    if (String(description || '').trim()) payload.description = String(description).trim()
    if (Number.isInteger(photoCoverIndex) && photoCoverIndex >= 0) {
      payload.photo_cover_index = photoCoverIndex
    }
  }
  if (typeof isAigc === 'boolean') {
    payload.is_aigc = isAigc
  }
  return payload
}
