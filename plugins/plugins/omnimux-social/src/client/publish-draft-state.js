import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import {
  filterMediaForMode,
  getPlatformPublishCapability,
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
    title: '',
    caption: '',
    tags: [],
    visibility: cap.visibilities[0] || 'public',
    headless: true,
    mediaItems: [],
  }
}

/**
 * Resolves the effective editable draft for one account by overlaying any per-account overrides on top of batchDraft.
 */
export function resolveAccountEffectiveDraft(account, batchDraft, accountOverrides = {}) {
  const ov = account?.id && accountOverrides ? accountOverrides[account.id] : null
  const base = batchDraft || createEmptyBatchDraft(account?.platform)
  const hasOverride = Boolean(ov && Object.keys(ov).length > 0)
  return {
    mode: ov?.mode !== undefined ? ov.mode : base.mode,
    title: ov?.title !== undefined ? ov.title : (base.title || ''),
    caption: ov?.caption !== undefined ? ov.caption : (base.caption || ''),
    tags: Array.isArray(ov?.tags) ? ov.tags : (Array.isArray(base.tags) ? base.tags : []),
    visibility: ov?.visibility !== undefined ? ov.visibility : (base.visibility || 'public'),
    headless: ov?.headless !== undefined ? ov.headless : (base.headless !== false),
    mediaItems: Array.isArray(ov?.mediaItems) ? ov.mediaItems : (Array.isArray(base.mediaItems) ? base.mediaItems : []),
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

  const issues = []
  if (!modeSupported) issues.push('mode_incompatible')
  if (titleOverLimit) issues.push('title_over_limit')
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
    effectiveVisibility,
    compatibleMedia,
  }
}

/**
 * Computes combined batch capability bounds across all selected accounts.
 */
export function resolveBatchCapabilities(selectedAccounts = [], batchMode = 'video') {
  if (!Array.isArray(selectedAccounts) || selectedAccounts.length === 0) {
    const cap = resolvePlatformCapabilitiesForMode('tiktok', batchMode)
    return {
      modes: cap.modes,
      visibilities: cap.visibilities,
      strictestTitleMax: cap.titleMax,
      strictestTitlePlatform: cap.titleMax ? 'tiktok' : null,
      incompatibleModeAccounts: [],
    }
  }

  const modeSet = new Set()
  const visLists = []
  let strictestTitleMax = null
  let strictestTitlePlatform = null
  const incompatibleModeAccounts = []

  for (const acc of selectedAccounts) {
    const base = getPlatformPublishCapability(acc.platform)
    for (const m of base.modes) modeSet.add(m)
    const modeSupported = base.modes.includes(batchMode)
    if (!modeSupported) incompatibleModeAccounts.push(acc)

    const effectiveMode = modeSupported ? batchMode : base.defaultMode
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
  }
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
    const payload = {
      platform,
      mode: validation.effectiveMode,
      title: String(effective.title || '').trim(),
      caption: String(effective.caption || '').trim(),
      tags: (effective.tags || []).map((tag) => String(tag).trim()).filter(Boolean),
      visibility: validation.effectiveVisibility,
      headless: effective.headless !== false,
      autoClose: true,
      mediaHashes: validation.effectiveMode === 'text'
        ? []
        : validation.compatibleMedia.map((m) => m.sha256).filter(Boolean),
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
