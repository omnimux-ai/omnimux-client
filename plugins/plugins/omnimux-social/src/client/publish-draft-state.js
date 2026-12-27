import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import {
  filterMediaForMode,
  getPlatformPublishCapability,
  isMediaCompatibleWithMode,
  resolvePlatformCapabilitiesForMode,
} from './publish-capabilities.js'

const CANONICAL_MODES = ['video', 'image', 'text']
const CANONICAL_VISIBILITIES = ['public', 'friends', 'private', 'unlisted']

export const AUTH_ERROR_LOGIN_STATES = new Set(['expired', 'needs_login', 'suspended'])

/**
 * Returns true when an account has a non-online login state that requires attention before publishing.
 * Note: `'unknown'` is treated softly unless the account has already failed/expired.
 */
export function isAuthAlertAccount(account) {
  return Boolean(account && AUTH_ERROR_LOGIN_STATES.has(account.loginState))
}

/**
 * Builds initial shared draft state matching the default platform capability.
 */
export function createEmptyBatchDraft(defaultPlatform = 'tiktok') {
  const cap = getPlatformPublishCapability(defaultPlatform)
  return {
    mode: cap.defaultMode,
    publishAction: 'publish',
    title: '',
    caption: '',
    tags: [],
    visibility: cap.visibilities[0] || 'public',
    headless: true,
    scheduleEnabled: false,
    scheduledAt: null,
    staggerMinutes: 15,
    jitterMinutes: 5,
    mediaItems: [],
    coverMode: 'default',
    autoCover: null,
    customCover: null,
  }
}

/**
 * Resolves the effective editable draft for one account by overlaying any per-account overrides on top of batchDraft.
 */
export function resolveAccountEffectiveDraft(account, batchDraft, accountOverrides = {}) {
  const ov = account?.id && accountOverrides ? accountOverrides[account.id] : null
  const base = batchDraft || createEmptyBatchDraft(account?.platform)
  const hasOverride = Boolean(ov && Object.keys(ov).length > 0)
  const effectiveMediaItems = Array.isArray(ov?.mediaItems)
    ? ov.mediaItems
    : (Array.isArray(base.mediaItems) ? base.mediaItems : [])
  const effectiveVideoSha = filterMediaForMode(effectiveMediaItems, 'video')[0]?.sha256 || null
  const rawAutoCover = ov && Object.hasOwn(ov, 'autoCover') ? ov.autoCover : (base.autoCover || null)
  const autoCover = rawAutoCover && effectiveVideoSha && (!rawAutoCover.videoSha256 || rawAutoCover.videoSha256 === effectiveVideoSha)
    ? rawAutoCover
    : null
  return {
    mode: ov?.mode !== undefined ? ov.mode : base.mode,
    publishAction: ov?.publishAction !== undefined
      ? (ov.publishAction === 'platform_draft' ? 'platform_draft' : 'publish')
      : (base.publishAction === 'platform_draft' ? 'platform_draft' : 'publish'),
    title: ov?.title !== undefined ? ov.title : (base.title || ''),
    caption: ov?.caption !== undefined ? ov.caption : (base.caption || ''),
    tags: Array.isArray(ov?.tags) ? ov.tags : (Array.isArray(base.tags) ? base.tags : []),
    visibility: ov?.visibility !== undefined ? ov.visibility : (base.visibility || 'public'),
    headless: ov?.headless !== undefined ? ov.headless : (base.headless !== false),
    scheduleEnabled: ov?.scheduleEnabled !== undefined ? Boolean(ov.scheduleEnabled) : Boolean(base.scheduleEnabled),
    scheduledAt: ov?.scheduledAt !== undefined ? ov.scheduledAt : (base.scheduledAt || null),
    staggerMinutes: ov?.staggerMinutes !== undefined ? Number(ov.staggerMinutes) : (Number(base.staggerMinutes) || 0),
    jitterMinutes: ov?.jitterMinutes !== undefined ? Number(ov.jitterMinutes) : (Number(base.jitterMinutes) || 0),
    mediaItems: effectiveMediaItems,
    coverMode: ov?.coverMode !== undefined ? ov.coverMode : (base.coverMode === 'custom' ? 'custom' : 'default'),
    autoCover,
    customCover: ov && Object.hasOwn(ov, 'customCover') ? ov.customCover : (base.customCover || null),
    hasOverride,
  }
}

/**
 * Validates one account against its resolved effective draft and platform constraints.
 */
export function validateAccountDraft(account, effectiveDraft) {
  const canonicalPlatform = normalizePlatformId(account?.platform || '') || 'tiktok'
  const capability = getPlatformPublishCapability(canonicalPlatform)
  const requestedMode = effectiveDraft?.mode || capability.defaultMode
  const modeSupported = capability.modes.includes(requestedMode)
  const effectiveMode = modeSupported ? requestedMode : capability.defaultMode
  const modeCap = resolvePlatformCapabilitiesForMode(canonicalPlatform, effectiveMode)

  const titleText = String(effectiveDraft?.title || '')
  const captionText = String(effectiveDraft?.caption || '')
  const titleOverLimit = Boolean(modeCap.titleMax && titleText.length > modeCap.titleMax)
  const hasContent = Boolean(titleText.trim() || captionText.trim())
  const effectiveVisibility = modeCap.visibilities.includes(effectiveDraft?.visibility)
    ? effectiveDraft.visibility
    : (modeCap.visibilities[0] || 'public')
  const compatibleMedia = effectiveMode === 'text' || !modeSupported
    ? []
    : filterMediaForMode(effectiveDraft?.mediaItems || [], effectiveMode)
  const requiresVideo = modeSupported && effectiveMode === 'video'
  const requiresImage = modeSupported && effectiveMode === 'image'
  const missingVideo = requiresVideo && compatibleMedia.length === 0
  const missingImage = requiresImage && compatibleMedia.length === 0
  const hasRequiredMedia = !missingVideo && !missingImage

  const draftUnsupported = effectiveDraft?.publishAction === 'platform_draft' && (
    capability.supportsPlatformDraft !== true ||
    (canonicalPlatform === 'bilibili' && effectiveMode !== 'video')
  )

  const issues = []
  if (!modeSupported) issues.push('mode_incompatible')
  if (draftUnsupported) issues.push('platform_draft_unsupported')
  if (titleOverLimit) issues.push('title_over_limit')
  if (missingVideo) issues.push('missing_video')
  if (missingImage) issues.push('missing_image')
  if (!hasContent) issues.push('missing_content')

  return {
    valid: issues.length === 0,
    issues,
    primaryIssue: issues[0] || null,
    capability,
    modeCap,
    modeSupported,
    effectiveMode,
    titleOverLimit,
    hasContent,
    hasRequiredMedia,
    effectiveVisibility,
    compatibleMedia,
  }
}

/**
 * Computes combined batch capability bounds across all selected accounts.
 * Honors valid per-account mode overrides when checking batch mode compatibility.
 */
export function resolveBatchCapabilities(selectedAccounts = [], batchMode = 'video', accountOverrides = {}) {
  if (!Array.isArray(selectedAccounts) || selectedAccounts.length === 0) {
    const cap = resolvePlatformCapabilitiesForMode('tiktok', batchMode)
    return {
      modes: cap.modes,
      visibilities: cap.visibilities,
      strictestTitleMax: cap.titleMax,
      strictestTitlePlatform: cap.titleMax ? 'tiktok' : null,
      incompatibleModeAccounts: [],
      anySupportsPlatformDraft: Boolean(cap.supportsPlatformDraft),
    }
  }

  const modeSet = new Set()
  const visLists = []
  let strictestTitleMax = null
  let strictestTitlePlatform = null
  const incompatibleModeAccounts = []

  let anySupportsPlatformDraft = false
  for (const acc of selectedAccounts) {
    const base = getPlatformPublishCapability(acc.platform)
    if (base.supportsPlatformDraft) anySupportsPlatformDraft = true
    for (const m of base.modes) modeSet.add(m)

    const overrideMode = acc?.id && accountOverrides ? accountOverrides[acc.id]?.mode : undefined
    const hasValidOverrideMode = Boolean(overrideMode && base.modes.includes(overrideMode))
    const resolvedMode = hasValidOverrideMode ? overrideMode : batchMode
    const modeSupported = base.modes.includes(resolvedMode)
    if (!modeSupported) incompatibleModeAccounts.push(acc)

    const effectiveMode = modeSupported ? resolvedMode : base.defaultMode
    const modeCap = resolvePlatformCapabilitiesForMode(acc.platform, effectiveMode)
    visLists.push(modeCap.visibilities)

    if (typeof modeCap.titleMax === 'number' && (strictestTitleMax === null || modeCap.titleMax < strictestTitleMax)) {
      strictestTitleMax = modeCap.titleMax
      strictestTitlePlatform = normalizePlatformId(acc.platform) || acc.platform
    }
  }

  const modes = CANONICAL_MODES.filter((m) => modeSet.has(m))
  const intersected = CANONICAL_VISIBILITIES.filter((v) => visLists.every((list) => list.includes(v)))
  const visibilities = intersected.length > 0 ? intersected : ['public']

  return {
    modes,
    visibilities,
    strictestTitleMax,
    strictestTitlePlatform,
    incompatibleModeAccounts,
    anySupportsPlatformDraft,
  }
}

/**
 * Reconciles batch draft & per-account overrides non-destructively when target accounts change:
 * preserves compatible staged media and valid overrides, and adjusts batch mode only when
 * no remaining selected account supports the current mode.
 */
export function reconcileDraftForAccounts(selectedAccounts = [], batchDraft = createEmptyBatchDraft(), accountOverrides = {}) {
  const base = batchDraft || createEmptyBatchDraft()
  const accountsList = Array.isArray(selectedAccounts) ? selectedAccounts.filter((acc) => acc?.id) : []
  if (accountsList.length === 0) {
    return {
      batchDraft: { ...base },
      accountOverrides: {},
      adjusted: false,
      nextMode: base.mode,
    }
  }

  const supportedModeSet = new Set()
  for (const acc of accountsList) {
    const cap = getPlatformPublishCapability(acc.platform)
    for (const m of cap.modes) supportedModeSet.add(m)
  }
  const supportedModes = CANONICAL_MODES.filter((m) => supportedModeSet.has(m))
  const existingMedia = Array.isArray(base.mediaItems) ? base.mediaItems : []

  let nextMode = base.mode
  let adjusted = false
  if (!supportedModeSet.has(base.mode)) {
    const hasCompatibleVideo = supportedModeSet.has('video') && existingMedia.some((item) => isMediaCompatibleWithMode(item, 'video'))
    const hasCompatibleImage = supportedModeSet.has('image') && existingMedia.some((item) => isMediaCompatibleWithMode(item, 'image'))
    const firstDefault = getPlatformPublishCapability(accountsList[0].platform).defaultMode
    if (hasCompatibleVideo) nextMode = 'video'
    else if (hasCompatibleImage) nextMode = 'image'
    else if (supportedModeSet.has(firstDefault)) nextMode = firstDefault
    else nextMode = supportedModes[0] || base.mode
    adjusted = nextMode !== base.mode
  }

  const nextMediaItems = nextMode === 'text' ? [] : filterMediaForMode(existingMedia, nextMode)

  const nextOverrides = {}
  for (const acc of accountsList) {
    const rawOv = accountOverrides?.[acc.id]
    if (!rawOv || typeof rawOv !== 'object') continue
    const cap = getPlatformPublishCapability(acc.platform)
    const cleaned = { ...rawOv }
    if (cleaned.mode !== undefined && !cap.modes.includes(cleaned.mode)) {
      cleaned.mode = cap.defaultMode
    }
    const effMode = cleaned.mode !== undefined ? cleaned.mode : (cap.modes.includes(nextMode) ? nextMode : cap.defaultMode)
    const modeCap = resolvePlatformCapabilitiesForMode(acc.platform, effMode)
    if (cleaned.visibility !== undefined && !modeCap.visibilities.includes(cleaned.visibility)) {
      cleaned.visibility = modeCap.visibilities[0] || 'public'
    }
    if (Array.isArray(cleaned.mediaItems)) {
      cleaned.mediaItems = effMode === 'text' ? [] : filterMediaForMode(cleaned.mediaItems, effMode)
    }
    if (effMode !== 'video') {
      if (cleaned.coverMode !== undefined) cleaned.coverMode = 'default'
      if (cleaned.autoCover !== undefined) cleaned.autoCover = null
      if (cleaned.customCover !== undefined) cleaned.customCover = null
    }
    if (Object.keys(cleaned).length > 0) {
      nextOverrides[acc.id] = cleaned
    }
  }

  const nextBatchCap = resolveBatchCapabilities(accountsList, nextMode, nextOverrides)
  const nextVisibility = nextBatchCap.visibilities.includes(base.visibility)
    ? base.visibility
    : (nextBatchCap.visibilities[0] || 'public')

  return {
    batchDraft: {
      ...base,
      mode: nextMode,
      visibility: nextVisibility,
      mediaItems: nextMediaItems,
      coverMode: nextMode === 'video' ? (base.coverMode === 'custom' ? 'custom' : 'default') : 'default',
      autoCover: nextMode === 'video' ? (base.autoCover || null) : null,
      customCover: nextMode === 'video' ? (base.customCover || null) : null,
    },
    accountOverrides: nextOverrides,
    adjusted,
    nextMode,
  }
}

function serializeMediaSignature(items = []) {
  return (Array.isArray(items) ? items : []).map((m) => m?.sha256 || m?.fileName || '').join(',')
}

function serializeDraftSnapshot({ batchDraft, accountOverrides, selectedAccountIds }) {
  return JSON.stringify({
    mode: batchDraft?.mode || 'video',
    publishAction: batchDraft?.publishAction === 'platform_draft' ? 'platform_draft' : 'publish',
    title: String(batchDraft?.title || ''),
    caption: String(batchDraft?.caption || ''),
    tags: Array.isArray(batchDraft?.tags) ? batchDraft.tags : [],
    visibility: batchDraft?.visibility || 'public',
    headless: batchDraft?.headless !== false,
    scheduleEnabled: Boolean(batchDraft?.scheduleEnabled),
    scheduledAt: batchDraft?.scheduledAt || null,
    staggerMinutes: Number(batchDraft?.staggerMinutes) || 0,
    jitterMinutes: Number(batchDraft?.jitterMinutes) || 0,
    media: serializeMediaSignature(batchDraft?.mediaItems),
    coverMode: batchDraft?.coverMode === 'custom' ? 'custom' : 'default',
    customCover: batchDraft?.customCover?.sha256 || null,
    selectedAccountIds: Array.isArray(selectedAccountIds) ? selectedAccountIds : [],
    accountOverrides: accountOverrides || {},
  })
}

/**
 * Returns true when the composer contains unsaved user edits or an edited draft differs from its loaded snapshot.
 */
export function isPublishDraftDirty({
  batchDraft,
  accountOverrides = {},
  selectedAccountIds = [],
  editingRecordId = null,
  initialSnapshot = null,
}) {
  if (editingRecordId && initialSnapshot) {
    return serializeDraftSnapshot({ batchDraft, accountOverrides, selectedAccountIds }) !== serializeDraftSnapshot(initialSnapshot)
  }
  const titleNonEmpty = String(batchDraft?.title || '').trim().length > 0
  const captionNonEmpty = String(batchDraft?.caption || '').trim().length > 0
  const tagsNonEmpty = Array.isArray(batchDraft?.tags) && batchDraft.tags.length > 0
  const mediaNonEmpty = Array.isArray(batchDraft?.mediaItems) && batchDraft.mediaItems.length > 0
  const coverCustomized = batchDraft?.coverMode === 'custom' || Boolean(batchDraft?.customCover?.sha256)
  const scheduledSet = Boolean(batchDraft?.scheduleEnabled || batchDraft?.scheduledAt)
  const hasOverrides = Boolean(
    accountOverrides &&
    Object.values(accountOverrides).some((ov) => ov && Object.keys(ov).length > 0),
  )
  return titleNonEmpty || captionNonEmpty || tagsNonEmpty || mediaNonEmpty || coverCustomized || scheduledSet || hasOverrides
}

/**
 * Returns deduplicated platform IDs among active target account(s) that do not support custom video covers.
 */
export function resolveUnsupportedCoverPlatforms(selectedAccounts = [], activeAccount = null, effectiveMode = 'video', coverMode = 'default') {
  if (effectiveMode !== 'video' || coverMode !== 'custom') return []
  const targets = activeAccount ? [activeAccount] : (Array.isArray(selectedAccounts) ? selectedAccounts : [])
  const out = []
  const seen = new Set()
  for (const acc of targets) {
    const cap = getPlatformPublishCapability(acc?.platform)
    if (cap.supportsCustomCover === false && !seen.has(cap.id)) {
      seen.add(cap.id)
      out.push(cap.id)
    }
  }
  return out
}

/**
 * Returns deduplicated platform IDs among active target account(s) that do not support saving to platform drafts.
 */
export function resolveUnsupportedDraftPlatforms(selectedAccounts = [], activeAccount = null, publishAction = 'publish', effectiveMode = 'video') {
  if (publishAction !== 'platform_draft') return []
  const targets = activeAccount ? [activeAccount] : (Array.isArray(selectedAccounts) ? selectedAccounts : [])
  const out = []
  const seen = new Set()
  for (const acc of targets) {
    const cap = getPlatformPublishCapability(acc?.platform)
    const draftUnsupported = cap.supportsPlatformDraft !== true || (cap.id === 'bilibili' && effectiveMode !== 'video')
    if (draftUnsupported && !seen.has(cap.id)) {
      seen.add(cap.id)
      out.push(cap.id)
    }
  }
  return out
}

/**
 * Groups selected accounts into API submission payloads keyed by (platform, resolved payload signature)
 * so same-platform shared accounts batch cleanly while cross-platform or customized accounts submit separately.
 */
export function buildSubmissionGroups(selectedAccounts = [], batchDraft, accountOverrides = {}) {
  const groups = new Map()
  for (const acc of selectedAccounts) {
    if (!acc?.id) continue
    const platform = normalizePlatformId(acc.platform || '') || 'tiktok'
    const effective = resolveAccountEffectiveDraft(acc, batchDraft, accountOverrides)
    const validation = validateAccountDraft(acc, effective)
    const isVideoMode = validation.effectiveMode === 'video'
    const effectivePublishAction = effective.publishAction === 'platform_draft' ? 'platform_draft' : 'publish'
    const effectiveCoverMode = isVideoMode && effective.coverMode === 'custom' ? 'custom' : 'default'
    const effectiveCover = !isVideoMode
      ? null
      : (effectiveCoverMode === 'custom' ? effective.customCover : effective.autoCover)
    const payload = {
      platform,
      mode: validation.effectiveMode,
      publishAction: effectivePublishAction,
      title: String(effective.title || '').trim(),
      caption: String(effective.caption || '').trim(),
      tags: (effective.tags || []).map((tag) => String(tag).trim()).filter(Boolean),
      visibility: validation.effectiveVisibility,
      headless: effective.headless !== false,
      autoClose: true,
      mediaHashes: validation.effectiveMode === 'text'
        ? []
        : validation.compatibleMedia.map((m) => m.sha256).filter(Boolean),
      ...(isVideoMode ? { coverMode: effectiveCoverMode } : {}),
      ...(isVideoMode && effectiveCover?.sha256 ? { coverHash: effectiveCover.sha256 } : {}),
    }
    const key = `${platform}\0${JSON.stringify(payload)}`
    let group = groups.get(key)
    if (!group) {
      group = {
        platform,
        payload,
        accountIds: [],
        accounts: [],
        validations: [],
      }
      groups.set(key, group)
    }
    group.accountIds.push(acc.id)
    group.accounts.push(acc)
    group.validations.push(validation)
  }
  return [...groups.values()]
}

export const PUBLISH_DRAFT_STORAGE_KEY = 'omnimux:social:publishDraft'
export const PUBLISH_DRAFT_MAX_BYTES = 16 * 1024
const SHA256_RE = /^[a-f0-9]{64}$/i
const SECRET_LIKE_RE = /(?:bearer\s+[a-z0-9._-]+|sk-[a-z0-9_-]{12,}|password\s*[:=])/i

function resolveStorage(storageArg) {
  if (storageArg !== undefined) return storageArg
  try {
    return typeof globalThis !== 'undefined' ? globalThis.sessionStorage : null
  } catch (err) {
    console.warn('omnimux-social: sessionStorage access denied', err instanceof Error ? err.message : String(err))
    return null
  }
}

function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).byteLength
  }
  return Buffer.byteLength(text, 'utf8')
}

export function sanitizeDraftMediaRef(item) {
  if (!item || typeof item !== 'object') return null
  const sha256 = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : ''
  if (!SHA256_RE.test(sha256)) return null
  const kind = item.kind === 'video' || item.kind === 'image' ? item.kind : 'image'
  const fileName = typeof item.fileName === 'string' ? item.fileName.trim().slice(0, 120) : ''
  const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().slice(0, 64) : ''
  return { sha256, kind, fileName, mimeType }
}

export function sanitizePublishDraftForStorage({ batchDraft, selectedAccountIds = [] } = {}) {
  const draft = batchDraft && typeof batchDraft === 'object' ? batchDraft : {}
  const rawTitle = typeof draft.title === 'string' ? draft.title.slice(0, 400) : ''
  const rawCaption = typeof draft.caption === 'string' ? draft.caption.slice(0, 4000) : ''
  const title = SECRET_LIKE_RE.test(rawTitle) ? '' : rawTitle
  const caption = SECRET_LIKE_RE.test(rawCaption) ? '' : rawCaption
  const tags = (Array.isArray(draft.tags) ? draft.tags : [])
    .map((tag) => (typeof tag === 'string' ? tag.trim().slice(0, 64) : ''))
    .filter((tag) => tag && !SECRET_LIKE_RE.test(tag))
    .slice(0, 50)
  const cleanAccountIds = [...new Set(
    (Array.isArray(selectedAccountIds) ? selectedAccountIds : [])
      .map((id) => (typeof id === 'string' ? id.trim().slice(0, 128) : ''))
      .filter(Boolean),
  )].slice(0, 100)
  const mediaItems = (Array.isArray(draft.mediaItems) ? draft.mediaItems : [])
    .map(sanitizeDraftMediaRef)
    .filter(Boolean)
    .slice(0, 32)
  const customCover = sanitizeDraftMediaRef(draft.customCover)
  const mode = CANONICAL_MODES.includes(draft.mode) ? draft.mode : 'video'
  const visibility = CANONICAL_VISIBILITIES.includes(draft.visibility) ? draft.visibility : 'public'
  const publishAction = draft.publishAction === 'platform_draft' ? 'platform_draft' : 'publish'
  const coverMode = mode === 'video' && draft.coverMode === 'custom' ? 'custom' : 'default'
  const headless = draft.headless !== false

  const isEmpty = !title.trim()
    && !caption.trim()
    && tags.length === 0
    && mediaItems.length === 0
    && !customCover
    && cleanAccountIds.length === 0

  if (isEmpty) return null

  const payload = {
    v: 1,
    mode,
    publishAction,
    visibility,
    headless,
    title,
    caption,
    tags,
    selectedAccountIds: cleanAccountIds,
    mediaItems,
    coverMode,
    customCover,
  }
  const serialized = JSON.stringify(payload)
  if (utf8ByteLength(serialized) > PUBLISH_DRAFT_MAX_BYTES) {
    return null
  }
  return { payload, serialized }
}

export function savePublishDraftToStorage(state, storageArg) {
  const storage = resolveStorage(storageArg)
  if (!storage || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
    return false
  }
  try {
    const clean = sanitizePublishDraftForStorage(state)
    if (!clean) {
      storage.removeItem(PUBLISH_DRAFT_STORAGE_KEY)
      return false
    }
    storage.setItem(PUBLISH_DRAFT_STORAGE_KEY, clean.serialized)
    return true
  } catch (err) {
    console.warn('omnimux-social: failed persisting publish draft', err instanceof Error ? err.message : String(err))
    return false
  }
}

export function loadPublishDraftFromStorage(storageArg, { validAccountIds = null, defaultPlatform = 'tiktok' } = {}) {
  const storage = resolveStorage(storageArg)
  if (!storage || typeof storage.getItem !== 'function') return null
  try {
    const raw = storage.getItem(PUBLISH_DRAFT_STORAGE_KEY)
    if (!raw || typeof raw !== 'string' || utf8ByteLength(raw) > PUBLISH_DRAFT_MAX_BYTES) {
      return null
    }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return null
    const validSet = validAccountIds ? new Set(validAccountIds) : null
    const rawIds = Array.isArray(parsed.selectedAccountIds) ? parsed.selectedAccountIds : []
    const selectedAccountIds = rawIds
      .filter((id) => typeof id === 'string' && id.trim() !== '')
      .map((id) => id.trim())
      .filter((id) => !validSet || validSet.has(id))
      .slice(0, 100)
    const mediaItems = (Array.isArray(parsed.mediaItems) ? parsed.mediaItems : [])
      .map(sanitizeDraftMediaRef)
      .filter(Boolean)
      .slice(0, 32)
    const customCover = sanitizeDraftMediaRef(parsed.customCover)
    const base = createEmptyBatchDraft(defaultPlatform)
    const mode = CANONICAL_MODES.includes(parsed.mode) ? parsed.mode : base.mode
    const visibility = CANONICAL_VISIBILITIES.includes(parsed.visibility) ? parsed.visibility : base.visibility
    const publishAction = parsed.publishAction === 'platform_draft' ? 'platform_draft' : 'publish'
    const batchDraft = {
      ...base,
      mode,
      publishAction,
      visibility,
      headless: parsed.headless !== false,
      title: typeof parsed.title === 'string' && !SECRET_LIKE_RE.test(parsed.title) ? parsed.title.slice(0, 400) : '',
      caption: typeof parsed.caption === 'string' && !SECRET_LIKE_RE.test(parsed.caption) ? parsed.caption.slice(0, 4000) : '',
      tags: (Array.isArray(parsed.tags) ? parsed.tags : [])
        .filter((tag) => typeof tag === 'string' && tag.trim() !== '' && !SECRET_LIKE_RE.test(tag))
        .map((tag) => tag.trim().slice(0, 64))
        .slice(0, 50),
      mediaItems,
      coverMode: mode === 'video' && parsed.coverMode === 'custom' ? 'custom' : 'default',
      customCover: mode === 'video' ? customCover : null,
    }
    if (
      !batchDraft.title.trim()
      && !batchDraft.caption.trim()
      && batchDraft.tags.length === 0
      && batchDraft.mediaItems.length === 0
      && !batchDraft.customCover
      && selectedAccountIds.length === 0
    ) {
      return null
    }
    return { batchDraft, selectedAccountIds }
  } catch (err) {
    console.warn('omnimux-social: failed loading persisted publish draft', err instanceof Error ? err.message : String(err))
    return null
  }
}

export function clearPublishDraftStorage(storageArg) {
  const storage = resolveStorage(storageArg)
  if (!storage || typeof storage.removeItem !== 'function') return false
  try {
    storage.removeItem(PUBLISH_DRAFT_STORAGE_KEY)
    return true
  } catch (err) {
    console.warn('omnimux-social: failed clearing persisted publish draft', err instanceof Error ? err.message : String(err))
    return false
  }
}
