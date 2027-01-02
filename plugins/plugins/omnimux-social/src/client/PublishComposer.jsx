import { useEffect, useMemo, useRef, useState } from 'react'
import { Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Badge,
  Button,
  DropdownSelect,
  IconChevronDownOutline14,
  IconCloseOutline16,
  IconPlayOutline16,
  IconPlusOutline16,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'
import { deriveHeatmapModel } from './calendar-utils.js'
import { OfficialTikTokOptions } from './OfficialTikTokOptions.jsx'
import {
  TIKTOK_CAPTION_MAX,
  TIKTOK_PHOTO_DESC_MAX,
  TIKTOK_PHOTO_TITLE_MAX,
  normalizeOfficialTikTokOptions,
  validateOfficialTikTokPublish,
} from '../official/tiktok-options.js'
import { resolvePlatformInfo } from './platforms.js'
import { PublishLivePreview } from './PublishLivePreview.jsx'
import { formatFileSize, filterMediaForMode, normalizeTagInput, resolvePlatformCapabilitiesForMode, withVideoThumbnailTimeHint } from './publish-capabilities.js'
import { PublishAccountAvatar, resolveAccountDisplayName, resolveAccountLoginStatus } from './PublishAccountPicker.jsx'
import {
  isAuthAlertAccount,
  resolveAccountEffectiveDraft,
  resolveBatchCapabilities,
  resolveUnsupportedCoverPlatforms,
  resolveUnsupportedDraftPlatforms,
  validateAccountDraft,
} from './publish-draft-state.js'

const MODE_LABEL_KEY = {
  video: 'pubModeVideo',
  image: 'pubModeImage',
  text: 'pubModeText',
}

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

function UploadCloudGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 10V3m0 0L5.3 5.7M8 3l2.7 2.7" />
      <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
    </svg>
  )
}

function LayersGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="4.2" rx="1" />
      <rect x="2" y="9.3" width="12" height="4.2" rx="1" />
    </svg>
  )
}

function AlertCircleGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 5v3.5M8 11.2v.1" />
    </svg>
  )
}

function ArrowGlyph({ direction = 'left' }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {direction === 'left'
        ? <path d="M9.5 6H2.5m0 0L5 3.5M2.5 6 5 8.5" />
        : <path d="M2.5 6h7m0 0L7 3.5M9.5 6 7 8.5" />}
    </svg>
  )
}

function FolderLibraryGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 4.2A1.4 1.4 0 0 1 3.4 2.8h3.1l1.4 1.6h4.7A1.4 1.4 0 0 1 14 5.8v6.1a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 11.9V4.2Z" />
    </svg>
  )
}

function CloudLibraryGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.6 12.5h7.2a2.5 2.5 0 0 0 .4-4.97 3.7 3.7 0 0 0-7.18-.94A2.9 2.9 0 0 0 4.6 12.5Z" />
    </svg>
  )
}

function CropGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 2v9.5H14" />
      <path d="M2 4.5h9.5V14" />
    </svg>
  )
}

function CameraFrameGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 5.2A1.5 1.5 0 0 1 4 3.7h1.4l1-1.3h3.2l1 1.3H12a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V5.2Z" />
      <circle cx="8" cy="8.4" r="2.1" />
    </svg>
  )
}

function ImageEmptyGlyph() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" />
      <circle cx="5.8" cy="6.2" r="1.1" />
      <path d="m2.6 11.4 3.5-3.2 2.3 2.1 2-1.8 3 2.9" />
    </svg>
  )
}

function AccountsEmptyGlyph() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5c.9-3.2 3.3-4.8 6.5-4.8s5.6 1.6 6.5 4.8" />
      <path d="M18.5 8v5M16 10.5h5" />
    </svg>
  )
}

/**
 * Left-right split publish workspace:
 * - Left: publish account rail with `+ 选择账号`, `批量设置`, search, and per-account selection/status.
 * - Right: conditional login-health alert banner, batch/account-scoped publish fields, and sticky submission footer.
 */
export function PublishComposer({
  active = true,
  selectedAccounts = [],
  activeEditorTarget = 'batch',
  onSelectEditorTarget,
  onOpenAccountDrawer,
  onRemoveAccount,
  batchDraft,
  accountOverrides = {},
  onUpdateActiveDraft,
  onSyncBatchToAll,
  onResetAccountOverride,
  onStageLocalPaths,
  onUploadWebFiles,
  onOpenAssetLibrary,
  onStageCoverLocalPath,
  onUploadCoverFile,
  onRemoveCover,
  onOpenCoverCrop,
  onOpenVideoFrameCapture,
  onRetryAutoCover,
  onRemoveMediaItem,
  onMoveMediaItem,
  uploadingMedia = false,
  uploadingCover = false,
  autoCoverState = null,
  onNotify,
  onOpenAccounts,
  onLaunchAccount,
  onCancel,
  onSaveDraft,
  onPublishNow,
  onSchedulePublish,
  onFilterChannelAccounts,
  onPublishOfficial,
  officialState = null,
  analyticsHeatmap = null,
  totalActiveAccounts = 0,
  allActiveAccounts = [],
  onQuickSelectGroup,
  canSubmit = false,
  busyKey = null,
  t,
}) {
  const fileInputRef = useRef(null)
  const coverFileInputRef = useRef(null)
  const addMediaTriggerRef = useRef(null)
  const tagInputRef = useRef(null)
  const composingRef = useRef(false)
  const dragDepthRef = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [mediaMenuOpen, setMediaMenuOpen] = useState(false)
  const [previewVideo, setPreviewVideo] = useState(null)
  const [tagDraft, setTagDraft] = useState('')
  const [railQuery, setRailQuery] = useState('')
  const [selectedRailGroup, setSelectedRailGroup] = useState('all')

  const activeAccount = useMemo(
    () => (activeEditorTarget && activeEditorTarget !== 'batch'
      ? selectedAccounts.find((a) => a.id === activeEditorTarget) || null
      : null),
    [selectedAccounts, activeEditorTarget],
  )

  const targetScope = activeAccount ? activeAccount.id : 'batch'

  const activeDraft = useMemo(
    () => (activeAccount
      ? resolveAccountEffectiveDraft(activeAccount, batchDraft, accountOverrides)
      : batchDraft),
    [activeAccount, batchDraft, accountOverrides],
  )

  const batchCap = useMemo(
    () => resolveBatchCapabilities(selectedAccounts, activeDraft.mode, accountOverrides),
    [selectedAccounts, activeDraft.mode, accountOverrides],
  )

  const activeAccountCap = useMemo(
    () => (activeAccount
      ? resolvePlatformCapabilitiesForMode(activeAccount.platform, activeDraft.mode)
      : null),
    [activeAccount, activeDraft.mode],
  )

  const visibleModes = activeAccountCap ? activeAccountCap.modes : batchCap.modes
  const isActiveAccountModeIncompatible = Boolean(
    activeAccount && visibleModes.length > 0 && !visibleModes.includes(activeDraft.mode),
  )
  const effectiveEditorMode = isActiveAccountModeIncompatible ? visibleModes[0] : activeDraft.mode

  const isSingleAccountMode = totalActiveAccounts === 1 && selectedAccounts.length === 1
  const hasOfficialAccount = selectedAccounts.some((a) => a?.runtimeKind === 'official_api')
  const hasLocalAccount = selectedAccounts.some((a) => a?.runtimeKind !== 'official_api')
  const hasMixedChannels = hasOfficialAccount && hasLocalAccount
  const isOfficialTikTokMode = hasOfficialAccount && !hasLocalAccount
  const primaryOfficialAccount = isOfficialTikTokMode ? (activeAccount || selectedAccounts[0] || null) : null
  const officialDirectPost = primaryOfficialAccount?.capabilities?.publish_direct === true
  const officialOpts = useMemo(
    () => normalizeOfficialTikTokOptions(officialState?.tiktokOptions),
    [officialState?.tiktokOptions],
  )
  const officialPhotoCoverIndex = Number.isInteger(officialState?.photoCoverIndex) ? officialState.photoCoverIndex : 0
  const officialValidation = useMemo(() => {
    if (!isOfficialTikTokMode) return { valid: true, issues: [] }
    return validateOfficialTikTokPublish({
      mode: activeDraft?.mode === 'image' ? 'image' : 'video',
      capabilities: { publish_direct: officialDirectPost },
      creatorInfo: officialState?.creatorInfo || null,
      caption: activeDraft?.caption || '',
      title: activeDraft?.title || '',
      description: activeDraft?.caption || '',
      mediaItems: activeDraft?.mediaItems || [],
      videoDurationSec: officialState?.videoDurationSec ?? null,
      tiktokOptions: { ...officialOpts, ...(officialDirectPost ? { music_usage_confirmed: true } : {}) },
      photoCoverIndex: activeDraft?.mode === 'image' ? officialPhotoCoverIndex : null,
    })
  }, [isOfficialTikTokMode, activeDraft?.mode, activeDraft?.caption, activeDraft?.title, activeDraft?.mediaItems, officialDirectPost, officialState?.creatorInfo, officialState?.videoDurationSec, officialOpts, officialPhotoCoverIndex])
  const officialCommercialIncomplete = officialDirectPost && officialOpts.commercial_content && !officialOpts.your_brand && !officialOpts.branded_content
  const officialCanSubmit = Boolean(isOfficialTikTokMode && !hasMixedChannels && !uploadingMedia && officialValidation.valid && !officialState?.submitting)
  const officialSuggestAigc = Boolean(
    isOfficialTikTokMode &&
    Array.isArray(activeDraft?.mediaItems) &&
    activeDraft.mediaItems.some((m) => Boolean(m?.cloudAssetId) || /ai|gen|flux|sora|veo|kling|seedance/i.test(String(m?.fileName || ''))),
  )
  const railGroups = useMemo(() => {
    const counts = new Map()
    for (const acc of allActiveAccounts || []) {
      const g = String(acc?.group ?? acc?.groupName ?? '').trim()
      if (!g || g === 'default') continue
      counts.set(g, (counts.get(g) || 0) + 1)
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count }))
  }, [allActiveAccounts])
  const heatModel = useMemo(
    () => deriveHeatmapModel(analyticsHeatmap, { english: t('calViewWeek') === 'Week' }),
    [analyticsHeatmap, t],
  )
  const compatibleEditorCaps = useMemo(
    () => (activeAccount && isActiveAccountModeIncompatible
      ? resolvePlatformCapabilitiesForMode(activeAccount.platform, effectiveEditorMode)
      : activeAccountCap),
    [activeAccount, isActiveAccountModeIncompatible, effectiveEditorMode, activeAccountCap],
  )
  const allowedVisibilities = compatibleEditorCaps ? compatibleEditorCaps.visibilities : batchCap.visibilities
  const effectiveVisibility = allowedVisibilities.includes(activeDraft.visibility)
    ? activeDraft.visibility
    : (allowedVisibilities[0] || 'public')

  const visibilityOptions = useMemo(
    () => allowedVisibilities.map((v) => ({ value: v, label: t(VISIBILITY_LABEL_KEY[v] || 'pubVisPublic') })),
    [allowedVisibilities, t],
  )

  const titleMax = compatibleEditorCaps ? compatibleEditorCaps.titleMax : batchCap.strictestTitleMax
  const titleText = String(activeDraft.title || '')
  const captionText = String(activeDraft.caption || '')
  const tagsList = Array.isArray(activeDraft.tags) ? activeDraft.tags : []
  const mediaList = Array.isArray(activeDraft.mediaItems) ? activeDraft.mediaItems : []
  const headless = activeDraft.headless !== false
  const scheduleEnabled = Boolean(batchDraft?.scheduleEnabled)
  const scheduledAt = String(batchDraft?.scheduledAt || '')
  const staggerMinutes = Number.isFinite(Number(batchDraft?.staggerMinutes)) ? Number(batchDraft.staggerMinutes) : 15
  const jitterMinutes = Number.isFinite(Number(batchDraft?.jitterMinutes)) ? Number(batchDraft.jitterMinutes) : 5
  const schedulePreviewItems = useMemo(() => {
    if (!scheduleEnabled || !scheduledAt) return []
    const baseMs = Date.parse(scheduledAt)
    if (!Number.isFinite(baseMs)) return []
    return selectedAccounts.slice(0, 6).map((acc, idx) => {
      const slotMs = baseMs + idx * Math.max(0, Math.min(240, staggerMinutes)) * 60_000
      const dt = new Date(slotMs)
      const label = `${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
      const maxLabel = jitterMinutes > 0 ? `+0~${jitterMinutes}m` : ''
      return { id: acc.id, handle: resolveAccountDisplayName(acc, t), label, maxLabel }
    })
  }, [scheduleEnabled, scheduledAt, staggerMinutes, jitterMinutes, selectedAccounts, t])
  const isScheduleInputValid = !scheduleEnabled || Boolean(scheduledAt && Number.isFinite(Date.parse(scheduledAt)))

  const titleCountText = titleMax
    ? `${titleText.length} / ${titleMax}`
    : `${titleText.length} ${t('pubCharsUnit')}`
  const titleOverLimit = Boolean(titleMax && titleText.length > titleMax)
  const titleNearLimit = Boolean(titleMax && !titleOverLimit && titleText.length >= titleMax - 2)

  const filteredRailAccounts = useMemo(() => {
    const q = railQuery.trim().toLowerCase()
    if (!q) return selectedAccounts
    return selectedAccounts.filter((acc) => {
      const name = resolveAccountDisplayName(acc, t).toLowerCase()
      const handle = String(acc.handle || '').toLowerCase()
      const plat = resolvePlatformInfo(acc.platform).label.toLowerCase()
      return name.includes(q) || handle.includes(q) || plat.includes(q)
    })
  }, [selectedAccounts, railQuery, t])

  const accountValidations = useMemo(() => {
    const map = new Map()
    for (const acc of selectedAccounts) {
      const eff = resolveAccountEffectiveDraft(acc, batchDraft, accountOverrides)
      map.set(acc.id, { effective: eff, validation: validateAccountDraft(acc, eff) })
    }
    return map
  }, [selectedAccounts, batchDraft, accountOverrides])

  const invalidConstraintAccount = useMemo(
    () => selectedAccounts.find((acc) => {
      const entry = accountValidations.get(acc.id)
      return entry && (
        entry.validation.issues.includes('mode_incompatible') ||
        entry.validation.issues.includes('platform_draft_unsupported') ||
        entry.validation.issues.includes('title_over_limit')
      )
    }) || null,
    [selectedAccounts, accountValidations],
  )

  const missingContentEverywhere = useMemo(
    () => selectedAccounts.some((acc) => accountValidations.get(acc.id)?.validation.issues.includes('missing_content')),
    [selectedAccounts, accountValidations],
  )

  const missingVideoAccount = useMemo(
    () => selectedAccounts.some((acc) => accountValidations.get(acc.id)?.validation.issues.includes('missing_video')),
    [selectedAccounts, accountValidations],
  )

  const missingImageAccount = useMemo(
    () => selectedAccounts.some((acc) => accountValidations.get(acc.id)?.validation.issues.includes('missing_image')),
    [selectedAccounts, accountValidations],
  )

  const compatibleMediaForActive = useMemo(
    () => (effectiveEditorMode === 'text' ? [] : filterMediaForMode(mediaList, effectiveEditorMode)),
    [mediaList, effectiveEditorMode],
  )
  const displayedMediaList = isActiveAccountModeIncompatible ? compatibleMediaForActive : mediaList

  const activeMediaRequirementHint = effectiveEditorMode === 'video' && compatibleMediaForActive.length === 0
    ? t('pubMediaRequiredVideo')
    : effectiveEditorMode === 'image' && compatibleMediaForActive.length === 0
      ? t('pubMediaRequiredImage')
      : ''

  const hasAnyOverrides = useMemo(
    () => Object.keys(accountOverrides || {}).some((id) => selectedAccounts.some((a) => a.id === id) && Object.keys(accountOverrides[id] || {}).length > 0),
    [accountOverrides, selectedAccounts],
  )

  const authWarnAccounts = useMemo(
    () => selectedAccounts.filter(isAuthAlertAccount),
    [selectedAccounts],
  )

  const singleLaunchableWarnAccount = authWarnAccounts.length === 1 && (
    authWarnAccounts[0]?.profileId ||
    (authWarnAccounts[0]?.runtimeKind === 'device' && authWarnAccounts[0]?.deviceId)
  )
    ? authWarnAccounts[0]
    : null

  const acceptAttr = effectiveEditorMode === 'video'
    ? 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v'
    : 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp'

  useEffect(() => {
    if (active) return
    setPreviewVideo(null)
    setMediaMenuOpen(false)
  }, [active])

  useEffect(() => {
    dragDepthRef.current = 0
    setDragging(false)
  }, [effectiveEditorMode, targetScope])

  useEffect(() => {
    setPreviewVideo((prev) => {
      if (!prev) return null
      if (effectiveEditorMode !== 'video') return null
      if (prev.scope !== targetScope) return null
      const stillPresent = displayedMediaList.some((item) => {
        const u = item.previewUrl || (item.sha256 ? api.publishMediaUrl(item.sha256) : '')
        return item.kind === 'video' && u === prev.url
      })
      return stillPresent ? prev : null
    })
  }, [effectiveEditorMode, targetScope, displayedMediaList])

  const isFileDragEvent = (e) => {
    const types = e?.dataTransfer?.types
    if (!types || types.length === 0) return true
    return Array.from(types).includes('Files')
  }

  const coverMode = activeDraft.coverMode === 'custom' ? 'custom' : 'default'
  const activeVideo = effectiveEditorMode === 'video' ? (compatibleMediaForActive[0] || null) : null
  const activeVideoUrl = activeVideo ? (activeVideo.previewUrl || (activeVideo.sha256 ? api.publishMediaUrl(activeVideo.sha256) : '')) : ''
  const autoCover = activeDraft.autoCover && (!activeVideo?.sha256 || !activeDraft.autoCover.videoSha256 || activeDraft.autoCover.videoSha256 === activeVideo.sha256)
    ? activeDraft.autoCover
    : null
  const customCover = activeDraft.customCover || null
  const autoCoverUrl = autoCover ? (autoCover.previewUrl || (autoCover.sha256 ? api.publishMediaUrl(autoCover.sha256) : '')) : ''
  const customCoverUrl = customCover ? (customCover.previewUrl || (customCover.sha256 ? api.publishMediaUrl(customCover.sha256) : '')) : ''
  const isExtractingAutoCover = Boolean(
    activeVideo?.sha256
    && autoCoverState?.status === 'extracting'
    && autoCoverState.videoSha256 === activeVideo.sha256
    && autoCoverState.scope === targetScope,
  )
  const autoCoverFailed = Boolean(
    activeVideo?.sha256
    && !autoCover
    && autoCoverState?.status === 'failed'
    && autoCoverState.videoSha256 === activeVideo.sha256
    && autoCoverState.scope === targetScope,
  )
  const unsupportedCoverPlatforms = useMemo(
    () => resolveUnsupportedCoverPlatforms(selectedAccounts, activeAccount, effectiveEditorMode, coverMode),
    [selectedAccounts, activeAccount, effectiveEditorMode, coverMode],
  )
  const publishAction = activeDraft.publishAction === 'platform_draft' ? 'platform_draft' : 'publish'
  const unsupportedDraftPlatforms = useMemo(
    () => resolveUnsupportedDraftPlatforms(selectedAccounts, activeAccount, publishAction, effectiveEditorMode),
    [selectedAccounts, activeAccount, publishAction, effectiveEditorMode],
  )
  const nonDefaultAdvancedTags = useMemo(() => {
    const tags = []
    if (effectiveEditorMode === 'video' && (coverMode === 'custom' || Boolean(customCover))) {
      tags.push(t('pubAdvancedTagCover'))
    }
    if (effectiveVisibility !== 'public') {
      tags.push(t(VISIBILITY_LABEL_KEY[effectiveVisibility] || 'pubVisPublic'))
    }
    if (publishAction === 'platform_draft') {
      tags.push(t('pubActionPlatformDraft'))
    }
    if (scheduleEnabled) {
      tags.push(t('pubAdvancedTagSchedule'))
    }
    if (!headless) {
      tags.push(t('pubAdvancedTagHeadlessOff'))
    }
    return tags
  }, [effectiveEditorMode, coverMode, customCover, effectiveVisibility, publishAction, scheduleEnabled, headless, t])
  const hasAdvancedOverrides = nonDefaultAdvancedTags.length > 0
    || unsupportedDraftPlatforms.length > 0
    || uploadingCover
    || autoCoverFailed
  const [advancedOpen, setAdvancedOpen] = useState(hasAdvancedOverrides)
  useEffect(() => {
    if (hasAdvancedOverrides) {
      setAdvancedOpen(true)
    }
  }, [hasAdvancedOverrides])

  const triggerMediaPicker = async () => {
    if (hasDesktopFilePicker()) {
      const extensions = effectiveEditorMode === 'video' ? ['mp4', 'mov', 'webm', 'm4v'] : ['jpg', 'jpeg', 'png', 'webp']
      const res = await requestFilePicker(
        {
          kind: 'file',
          multiple: effectiveEditorMode !== 'video',
          extensions,
          prompt: t('pubSourceLocal'),
        },
        async () => ({ ok: false, status: 503, body: { path: null, paths: [] } }),
      )
      if (!res?.ok) {
        if (res?.body?.message) onNotify?.(res.body.message, true)
        return
      }
      const paths = Array.isArray(res.body?.paths) && res.body.paths.length > 0
        ? res.body.paths
        : res.body?.path
          ? [res.body.path]
          : []
      if (paths.length > 0 && typeof onStageLocalPaths === 'function') {
        if (isActiveAccountModeIncompatible) {
          onUpdateActiveDraft({ mode: effectiveEditorMode }, targetScope)
        }
        await onStageLocalPaths(paths, targetScope, effectiveEditorMode)
      }
      return
    }
    fileInputRef.current?.click()
  }

  const triggerCoverLocalPicker = async () => {
    if (hasDesktopFilePicker()) {
      const res = await requestFilePicker(
        {
          kind: 'file',
          multiple: false,
          extensions: ['jpg', 'jpeg', 'png', 'webp'],
          prompt: t('pubSourceLocal'),
        },
        async () => ({ ok: false, status: 503, body: { path: null, paths: [] } }),
      )
      if (!res?.ok) {
        if (res?.body?.message) onNotify?.(res.body.message, true)
        return
      }
      const path = (Array.isArray(res.body?.paths) && res.body.paths[0]) || res.body?.path || ''
      if (path && typeof onStageCoverLocalPath === 'function') {
        await onStageCoverLocalPath(path, targetScope)
      }
      return
    }
    coverFileInputRef.current?.click()
  }

  const mediaSourceMenuItems = useMemo(
    () => [
      { id: 'local', label: t('pubSourceLocalFile'), icon: <UploadCloudGlyph /> },
      { id: 'library_local', label: t('pubSourceLocalLibrary'), icon: <FolderLibraryGlyph /> },
      { id: 'library_cloud', label: t('pubSourceCloudLibrary'), icon: <CloudLibraryGlyph /> },
    ],
    [t],
  )

  const handleMediaMenuSelect = (sourceId) => {
    setMediaMenuOpen(false)
    if (sourceId === 'local') {
      void triggerMediaPicker()
      return
    }
    if (sourceId === 'library_local' || sourceId === 'library_cloud') {
      if (isActiveAccountModeIncompatible) {
        onUpdateActiveDraft({ mode: effectiveEditorMode }, targetScope)
      }
      const mediaKind = effectiveEditorMode === 'video' ? 'video' : 'image'
      const libraryScope = sourceId === 'library_cloud' ? 'cloud' : 'local'
      onOpenAssetLibrary?.('media', mediaKind, targetScope, libraryScope)
    }
  }

  const commitTagDraft = (rawText) => {
    const next = normalizeTagInput(rawText, tagsList)
    if (next.length !== tagsList.length) onUpdateActiveDraft({ tags: next }, targetScope)
    setTagDraft('')
  }

  const readinessHint = uploadingMedia
    ? t('pubUploadingHint')
    : selectedAccounts.length === 0
      ? t('pubNeedAccountHint')
      : titleOverLimit
        ? t('pubTitleTooLongHint')
        : invalidConstraintAccount
          ? t('pubNeedFixAccountsHint')
          : missingVideoAccount
            ? t('pubMediaRequiredVideo')
            : missingImageAccount
              ? t('pubMediaRequiredImage')
              : missingContentEverywhere
                ? t('pubNeedContentHint')
                : t('pubSubmitReadyCount').replace('{n}', String(selectedAccounts.length))

  const isSavingDraft = busyKey === 'create-draft'
  const isPublishingNow = Boolean(busyKey && busyKey.startsWith('publish-now:'))

  return (
    <div className="omnimux-social-pub-workbench" data-single-account={isSingleAccountMode ? 'true' : undefined}>
      {/* Left Rail: Selected Publish Accounts (hidden in adaptive single-account mode) */}
      {!isSingleAccountMode && (
      <aside className="omnimux-social-card omnimux-social-pub-accounts-rail" aria-label={t('pubRailTitle')}>
        <div className="omnimux-social-pub-rail-head">
          <div className="omnimux-social-pub-rail-meta">
            <h2 className="omnimux-social-pub-rail-title">{t('pubRailTitle')}</h2>
            {selectedAccounts.length > 0 && (
              <span
                className="omnimux-social-pub-rail-count"
                aria-label={t('pubRailCount').replace('{n}', String(selectedAccounts.length))}
              >
                {selectedAccounts.length}
              </span>
            )}
          </div>
          {selectedAccounts.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<IconPlusOutline16 size={14} />}
              data-open-account-drawer="true"
              onClick={onOpenAccountDrawer}
            >
              {t('pubOpenAccountDrawer')}
            </Button>
          )}
        </div>

        <Button
          variant="ghost"
          staticScale
          className="omnimux-social-pub-batch-btn"
          data-editor-target="batch"
          data-active={activeEditorTarget === 'batch' ? 'true' : 'false'}
          aria-pressed={activeEditorTarget === 'batch'}
          onClick={() => onSelectEditorTarget?.('batch')}
        >
          <LayersGlyph />
          <span>{t('pubBatchSetup')}</span>
        </Button>

        {railGroups.length > 0 && (
          <div className="omnimux-social-rail-group-chips" role="group" aria-label={t('colGroup')}>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-rail-group-chip"
              data-active={selectedRailGroup === 'all' ? 'true' : 'false'}
              aria-pressed={selectedRailGroup === 'all'}
              onClick={() => {
                setSelectedRailGroup('all')
                onQuickSelectGroup?.('all')
              }}
            >
              {t('pubRailGroupAll')}
            </Button>
            {railGroups.map((g) => (
              <Button
                key={g.name}
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-rail-group-chip"
                data-active={selectedRailGroup === g.name ? 'true' : 'false'}
                data-rail-group={g.name}
                aria-pressed={selectedRailGroup === g.name}
                onClick={() => {
                  setSelectedRailGroup(g.name)
                  onQuickSelectGroup?.(g.name)
                }}
              >
                {`${g.name} ${g.count}`}
              </Button>
            ))}
          </div>
        )}

        <div className="omnimux-social-pub-rail-divider" aria-hidden="true" />

        {selectedAccounts.length > 0 && (
          <SearchField
            value={railQuery}
            onValueChange={setRailQuery}
            placeholder={t('pubRailSearchPlaceholder')}
            aria-label={t('pubRailSearchPlaceholder')}
            className="omnimux-social-search-full"
          />
        )}

        <div className="omnimux-social-pub-rail-list">
          {selectedAccounts.length === 0 ? (
            <div className="omnimux-social-pub-rail-empty">
              <span className="omnimux-social-pub-rail-empty-icon" aria-hidden="true">
                <AccountsEmptyGlyph />
              </span>
              <div className="omnimux-social-pub-rail-empty-title">{t('pubRailEmptyTitle')}</div>
              <div className="omnimux-social-pub-rail-empty-desc">{t('pubRailEmptyDesc')}</div>
              <Button
                variant="primary"
                size="sm"
                leadingIcon={<IconPlusOutline16 size={14} />}
                className="omnimux-social-pub-rail-empty-action"
                data-open-account-drawer="true"
                onClick={onOpenAccountDrawer}
              >
                {t('pubOpenAccountDrawer')}
              </Button>
            </div>
          ) : filteredRailAccounts.length === 0 ? (
            <div className="omnimux-social-pub-rail-empty">
              <div className="omnimux-social-pub-rail-empty-desc">{t('pubDrawerEmptyTitle')}</div>
              <Button variant="ghost" size="xs" onClick={() => setRailQuery('')}>
                {t('pubDrawerClearFilter')}
              </Button>
            </div>
          ) : (
            filteredRailAccounts.map((acc) => {
              const displayLabel = resolveAccountDisplayName(acc, t)
              const entry = accountValidations.get(acc.id)
              const loginMeta = resolveAccountLoginStatus(acc.loginState, t)
              let dotTone = loginMeta.tone
              let dotLabel = loginMeta.label
              if (entry?.validation.issues.includes('mode_incompatible')) {
                dotTone = 'error'
                dotLabel = t('pubIssueModeIncompatible')
              } else if (entry?.validation.issues.includes('platform_draft_unsupported')) {
                dotTone = 'error'
                dotLabel = t('pubIssueDraftUnsupported')
              } else if (entry?.validation.issues.includes('title_over_limit')) {
                dotTone = 'error'
                dotLabel = t('pubIssueTitleTooLong')
              }
              const isActive = activeEditorTarget === acc.id
              return (
                <div
                  key={acc.id}
                  className="omnimux-social-pub-rail-item"
                  data-rail-account-id={acc.id}
                  data-active={isActive ? 'true' : 'false'}
                >
                  <Button
                    variant="ghost"
                    staticScale
                    className="omnimux-social-pub-rail-select"
                    aria-pressed={isActive}
                    onClick={() => onSelectEditorTarget?.(acc.id)}
                  >
                    <PublishAccountAvatar account={acc} label={displayLabel} />
                    <span className="omnimux-social-account-info">
                      <span className="omnimux-social-pub-rail-name-row">
                        <span className="omnimux-social-account-name" title={displayLabel}>
                          {displayLabel}
                        </span>
                        {entry?.effective.hasOverride && (
                          <span className="omnimux-social-pub-custom-tag">{t('pubCustomTag')}</span>
                        )}
                      </span>
                      <span
                        className="omnimux-social-status-dot omnimux-social-account-status"
                        data-tone={dotTone}
                      >
                        <span className="omnimux-social-dot" aria-hidden="true" />
                        <span>{dotLabel}</span>
                      </span>
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    staticScale
                    className="omnimux-social-pub-rail-remove"
                    data-remove-rail-account={acc.id}
                    aria-label={`${t('pubRemoveAccount')} ${displayLabel}`}
                    onClick={() => onRemoveAccount?.(acc.id)}
                  >
                    <IconCloseOutline16 size={12} />
                  </Button>
                </div>
              )
            })
          )}
        </div>
      </aside>
      )}

      {/* Middle Column: Conditional Auth Alert Banner + Publish Form */}
      <div className="omnimux-social-pub-form-col">
        {hasMixedChannels && (
          <div className="omnimux-social-notice" data-tone="error" role="alert" data-official-mix-banner="true">
            <div className="omnimux-social-notice-col">
              <span>{t('officialMixError')}</span>
            </div>
            <div className="omnimux-social-row">
              <Button variant="secondary" size="xs" onClick={() => onFilterChannelAccounts?.('official_api')}>
                {t('officialKeepOnlyBtn')}
              </Button>
              <Button variant="outline" size="xs" onClick={() => onFilterChannelAccounts?.('local')}>
                {t('officialKeepLocalBtn')}
              </Button>
            </div>
          </div>
        )}

        {authWarnAccounts.length > 0 && !isOfficialTikTokMode && (
          <div className="omnimux-social-pub-auth-alert" role="alert">
            <div className="omnimux-social-pub-auth-copy">
              <span className="omnimux-social-pub-auth-icon" aria-hidden="true">
                <AlertCircleGlyph />
              </span>
              <div className="omnimux-social-pub-auth-text">
                <div className="omnimux-social-pub-auth-title">
                  {t('pubAuthAlertTitle').replace('{n}', String(authWarnAccounts.length))}
                </div>
                <div className="omnimux-social-subline">{t('pubAuthAlertDesc')}</div>
              </div>
            </div>
            {singleLaunchableWarnAccount ? (
              <Button
                variant="outline"
                size="sm"
                loading={busyKey === `launch-acc:${singleLaunchableWarnAccount.id}`}
                onClick={() => onLaunchAccount?.(singleLaunchableWarnAccount.id)}
              >
                {singleLaunchableWarnAccount.runtimeKind === 'device'
                  ? t('deviceOpenScreenBtn')
                  : t('openBrowser')}
              </Button>
            ) : typeof onOpenAccounts === 'function' ? (
              <Button variant="outline" size="sm" onClick={onOpenAccounts}>
                {t('pubGoAccounts')}
              </Button>
            ) : null}
          </div>
        )}

        <div className="omnimux-social-card omnimux-social-pub-form" data-official-mode={isOfficialTikTokMode ? 'true' : undefined}>
          <div className="omnimux-social-pub-context-bar">
            <div className="omnimux-social-row">
              {isOfficialTikTokMode && primaryOfficialAccount ? (
                <>
                  <PublishAccountAvatar account={primaryOfficialAccount} label={resolveAccountDisplayName(primaryOfficialAccount, t)} />
                  <span className="omnimux-social-card-title">
                    {resolveAccountDisplayName(primaryOfficialAccount, t)}
                  </span>
                  <span className="omnimux-social-subline">{primaryOfficialAccount.handle}</span>
                  <Badge variant="info">{t('runtimeOfficialApi')}</Badge>
                </>
              ) : (
                <>
                  <span className="omnimux-social-card-title">
                    {activeAccount
                      ? t('pubContextAccountTitle').replace('{name}', resolveAccountDisplayName(activeAccount, t))
                      : t('pubBatchSetup')}
                  </span>
                  {activeAccount ? (
                    <span className="omnimux-social-subline">
                      {resolvePlatformInfo(activeAccount.platform).label}
                    </span>
                  ) : selectedAccounts.length > 0 ? (
                    <span className="omnimux-social-subline">
                      {t('pubContextBatchDesc').replace('{n}', String(selectedAccounts.length))}
                    </span>
                  ) : null}
                </>
              )}
            </div>
            <div className="omnimux-social-row">
              {!activeAccount && hasAnyOverrides && (
                <Button variant="ghost" size="xs" onClick={onSyncBatchToAll}>
                  {t('pubSyncBatchToAll')}
                </Button>
              )}
              {activeAccount && activeDraft.hasOverride && (
                <Button variant="ghost" size="xs" onClick={() => onResetAccountOverride?.(activeAccount.id)}>
                  {t('pubRestoreBatch')}
                </Button>
              )}
              {activeAccount && (
                <Button variant="ghost" size="xs" onClick={() => onSelectEditorTarget?.('batch')}>
                  {t('pubBackToBatch')}
                </Button>
              )}
            </div>
          </div>

          {/* Content Type Segmented Switch */}
          {visibleModes.length > 0 && (
            <div className="omnimux-social-field-group">
              <div className="omnimux-social-field-head">
                <span className="omnimux-social-field-label">{t('pubFieldMode')}</span>
              </div>
              {visibleModes.length > 1 ? (
                <div className="omnimux-social-seg-group" role="group" aria-label={t('pubFieldMode')}>
                  {visibleModes.map((m) => (
                    <Button
                      key={m}
                      variant="ghost"
                      size="xs"
                      staticScale
                      className="omnimux-social-seg-btn"
                      data-mode-option={m}
                      data-active={m === activeDraft.mode ? 'true' : 'false'}
                      aria-pressed={m === activeDraft.mode}
                      onClick={() => onUpdateActiveDraft({ mode: m }, targetScope)}
                    >
                      {t(MODE_LABEL_KEY[m] || 'pubModeVideo')}
                    </Button>
                  ))}
                </div>
              ) : (
                <span className="omnimux-social-subline" data-mode-option={visibleModes[0]} data-active="true">
                  {t(MODE_LABEL_KEY[visibleModes[0]] || 'pubModeVideo')}
                </span>
              )}
              {!activeAccount && batchCap.incompatibleModeAccounts.length > 0 && (
                <span className="omnimux-social-pub-field-hint">
                  {t('pubModeMismatchBatchHint').replace(
                    '{platforms}',
                    [...new Set(batchCap.incompatibleModeAccounts.map((a) => resolvePlatformInfo(a.platform).label))].join(t('pubListSeparator')),
                  )}
                </span>
              )}
              {isActiveAccountModeIncompatible && (
                <div
                  className="omnimux-social-notice"
                  data-tone="error"
                  role="status"
                  data-mode-incompatible-notice="true"
                >
                  <span>
                    {t('pubAccountModeIncompatibleHint')
                      .replace('{current}', t(MODE_LABEL_KEY[activeDraft.mode] || 'pubModeVideo'))
                      .replace('{platform}', resolvePlatformInfo(activeAccount.platform).label)
                      .replace('{supported}', visibleModes.map((m) => t(MODE_LABEL_KEY[m] || 'pubModeVideo')).join(' / '))}
                  </span>
                  <div className="omnimux-social-row">
                    <Button
                      variant="primary"
                      size="xs"
                      data-switch-account-mode={effectiveEditorMode}
                      onClick={() => onUpdateActiveDraft({ mode: effectiveEditorMode }, targetScope)}
                    >
                      {t('pubSwitchAccountModeAction').replace('{mode}', t(MODE_LABEL_KEY[effectiveEditorMode] || 'pubModeVideo'))}
                    </Button>
                    {typeof onRemoveAccount === 'function' && (
                      <Button
                        variant="outline"
                        size="xs"
                        data-remove-incompatible-account={activeAccount.id}
                        onClick={() => onRemoveAccount(activeAccount.id)}
                      >
                        {t('pubRemoveIncompatibleAccount')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Media Upload Tray & Thumbnail Grid */}
          {effectiveEditorMode !== 'text' && (
            <div className="omnimux-social-field-group">
              <div className="omnimux-social-field-head">
                <span className="omnimux-social-field-label">{t('pubFieldMedia')}</span>
                <div className="omnimux-social-media-head-actions">
                  <span className="omnimux-social-char-count" data-media-count="true">
                    {t(effectiveEditorMode === 'video' ? 'pubMediaCountVideo' : 'pubMediaCountImage').replace(
                      '{n}',
                      String(displayedMediaList.length),
                    )}
                  </span>
                  <Menu
                    open={mediaMenuOpen}
                    portal
                    dense
                    align="end"
                    anchorRef={addMediaTriggerRef}
                    returnFocus={() => addMediaTriggerRef.current}
                    items={mediaSourceMenuItems}
                    onSelect={handleMediaMenuSelect}
                    onClose={() => setMediaMenuOpen(false)}
                    anchor={(
                      <Button
                        ref={addMediaTriggerRef}
                        variant={displayedMediaList.length === 0 ? 'primary' : 'outline'}
                        size="sm"
                        loading={uploadingMedia}
                        data-add-media-trigger="true"
                        aria-haspopup="menu"
                        aria-expanded={mediaMenuOpen}
                        trailingIcon={<IconChevronDownOutline14 size={12} />}
                        onClick={() => setMediaMenuOpen((prev) => !prev)}
                        onKeyDown={(e) => {
                          if (!mediaMenuOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                            e.preventDefault()
                            setMediaMenuOpen(true)
                          }
                        }}
                      >
                        {t('pubPickMedia')}
                      </Button>
                    )}
                  />
                </div>
              </div>
              <div
                className="omnimux-social-dropzone"
                data-dragging={dragging ? 'true' : 'false'}
                data-filled={displayedMediaList.length > 0 ? 'true' : 'false'}
                data-uploading={uploadingMedia ? 'true' : 'false'}
                aria-label={t('pubFieldMedia')}
                onDragEnter={(e) => {
                  if (!isFileDragEvent(e)) return
                  e.preventDefault()
                  dragDepthRef.current += 1
                  setDragging(true)
                }}
                onDragOver={(e) => {
                  if (!isFileDragEvent(e)) return
                  e.preventDefault()
                  if (!dragging) setDragging(true)
                }}
                onDragLeave={(e) => {
                  if (!isFileDragEvent(e)) return
                  dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
                  if (dragDepthRef.current === 0) setDragging(false)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  dragDepthRef.current = 0
                  setDragging(false)
                  if (e.dataTransfer?.files?.length && typeof onUploadWebFiles === 'function') {
                    if (isActiveAccountModeIncompatible) {
                      onUpdateActiveDraft({ mode: effectiveEditorMode }, targetScope)
                    }
                    void onUploadWebFiles(e.dataTransfer.files, targetScope, effectiveEditorMode)
                  }
                }}
              >
                <input
                  ref={fileInputRef}
                  data-media-file-input="true"
                  type="file"
                  hidden
                  multiple={effectiveEditorMode !== 'video'}
                  accept={acceptAttr}
                  aria-label={t('pubPickMedia')}
                  onChange={(e) => {
                    const list = e.target.files
                    if (list?.length && typeof onUploadWebFiles === 'function') {
                      if (isActiveAccountModeIncompatible) {
                        onUpdateActiveDraft({ mode: effectiveEditorMode }, targetScope)
                      }
                      void onUploadWebFiles(list, targetScope, effectiveEditorMode)
                    }
                    e.target.value = ''
                  }}
                />
                {displayedMediaList.length === 0 ? (
                  <div className="omnimux-social-dropzone-empty">
                    <div className="omnimux-social-dropzone-title">
                      {uploadingMedia
                        ? t('pubUploadingMedia')
                        : dragging
                          ? t(effectiveEditorMode === 'video' ? 'pubDropActiveAddVideo' : 'pubDropActiveAddImage')
                          : t('pubDropTitle')}
                    </div>
                    <div className="omnimux-social-subline">
                      {effectiveEditorMode === 'video' ? t('pubDropHintVideo') : t('pubDropHintImage')}
                    </div>
                  </div>
                ) : (
                  <div className="omnimux-social-media-strip">
                    {displayedMediaList.map((item, idx) => {
                      const rawIdx = mediaList.indexOf(item)
                      const mediaIndex = rawIdx >= 0 ? rawIdx : idx
                      const thumbUrl = item.previewUrl || (item.sha256 ? api.publishMediaUrl(item.sha256) : '')
                      const isVideoItem = item.kind === 'video'
                      const displayFileName = item.fileName || item.sha256?.slice(0, 12)
                      return (
                        <div
                          key={item.sha256 || `${item.fileName}-${idx}`}
                          className="omnimux-social-media-thumb"
                          data-media-kind={isVideoItem ? 'video' : 'image'}
                        >
                          <div className="omnimux-social-media-thumb-stage">
                            {isVideoItem ? (
                              <>
                                <video
                                  src={withVideoThumbnailTimeHint(thumbUrl)}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  className="omnimux-social-media-thumb-el"
                                  onLoadedMetadata={(e) => {
                                    const dur = e.currentTarget?.duration
                                    if (isOfficialTikTokMode && typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
                                      officialState?.onVideoDuration?.(dur)
                                    }
                                  }}
                                />
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  staticScale
                                  className="omnimux-social-media-play-btn"
                                  data-video-preview-trigger="true"
                                  aria-label={t('pubPreviewVideo')}
                                  onClick={() => setPreviewVideo({ url: thumbUrl, fileName: displayFileName, bytes: item.bytes, scope: targetScope })}
                                >
                                  <IconPlayOutline16 size={18} />
                                </Button>
                                <div className="omnimux-social-media-video-caption">
                                  <span className="omnimux-social-media-thumb-name" title={item.fileName || item.sha256}>
                                    {displayFileName}
                                  </span>
                                  <span className="omnimux-social-media-video-size">{formatFileSize(item.bytes)}</span>
                                </div>
                              </>
                            ) : (
                              <img src={thumbUrl} alt={item.fileName || item.sha256} className="omnimux-social-media-thumb-el" />
                            )}
                            <Button
                              variant="ghost"
                              size="xs"
                              staticScale
                              className="omnimux-social-media-thumb-remove"
                              aria-label={t('pubRemoveMedia')}
                              onClick={(e) => {
                                e.stopPropagation()
                                onRemoveMediaItem?.(mediaIndex, targetScope)
                              }}
                            >
                              <IconCloseOutline16 size={10} />
                            </Button>
                          </div>
                          {!isVideoItem && (
                            <div className="omnimux-social-media-thumb-meta">
                              <span className="omnimux-social-media-thumb-name" title={item.fileName || item.sha256}>
                                {displayFileName}
                              </span>
                              <div className="omnimux-social-media-thumb-sub">
                                <span>{formatFileSize(item.bytes)}</span>
                                {isOfficialTikTokMode && effectiveEditorMode === 'image' && (
                                  <Button
                                    variant={officialPhotoCoverIndex === idx ? 'primary' : 'ghost'}
                                    size="xs"
                                    staticScale
                                    className="omnimux-social-cover-pick-btn"
                                    data-tt-cover-pick={idx}
                                    onClick={() => officialState?.onSelectPhotoCover?.(idx)}
                                  >
                                    {officialPhotoCoverIndex === idx ? t('officialCoverSelectedBadge') : t('officialCoverPickBtn')}
                                  </Button>
                                )}
                                {displayedMediaList.length > 1 && (
                                  <span className="omnimux-social-media-arrows">
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      staticScale
                                      className="omnimux-social-mini-arrow"
                                      disabled={idx === 0}
                                      aria-label={t('pubMoveMediaLeft')}
                                      onClick={() => onMoveMediaItem?.(mediaIndex, -1, targetScope)}
                                    >
                                      <ArrowGlyph direction="left" />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      staticScale
                                      className="omnimux-social-mini-arrow"
                                      disabled={idx === displayedMediaList.length - 1}
                                      aria-label={t('pubMoveMediaRight')}
                                      onClick={() => onMoveMediaItem?.(mediaIndex, 1, targetScope)}
                                    >
                                      <ArrowGlyph direction="right" />
                                    </Button>
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
                {dragging && displayedMediaList.length > 0 && (
                  <div className="omnimux-social-dropzone-drag-overlay" data-media-drag-overlay="true">
                    <span className="omnimux-social-dropzone-drag-pill">
                      {t(effectiveEditorMode === 'video' ? 'pubDropActiveReplaceVideo' : 'pubDropActiveAddImage')}
                    </span>
                  </div>
                )}
              </div>

              {selectedAccounts.length > 0 && activeMediaRequirementHint && !uploadingMedia && (
                <span className="omnimux-social-pub-field-hint" data-media-requirement="true">
                  {activeMediaRequirementHint}
                </span>
              )}
            </div>
          )}

          {/* Title with live counter (hidden in Official TikTok video mode) */}
          {(!isOfficialTikTokMode || effectiveEditorMode === 'image') && (
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-field-head">
              <label className="omnimux-social-field-label" htmlFor="omx-pub-title">
                {isOfficialTikTokMode ? t('officialPhotoTitleLabel') : t('pubFieldTitle')}
              </label>
              <span
                className="omnimux-social-char-count"
                data-warn={isOfficialTikTokMode ? (titleText.length >= TIKTOK_PHOTO_TITLE_MAX - 8 && titleText.length <= TIKTOK_PHOTO_TITLE_MAX ? 'true' : 'false') : (titleNearLimit ? 'true' : 'false')}
                data-over={isOfficialTikTokMode ? (titleText.length > TIKTOK_PHOTO_TITLE_MAX ? 'true' : 'false') : (titleOverLimit ? 'true' : 'false')}
              >
                {isOfficialTikTokMode ? `${titleText.length} / ${TIKTOK_PHOTO_TITLE_MAX}` : titleCountText}
              </span>
            </div>
            <InputField
              id="omx-pub-title"
              value={titleText}
              placeholder={t('pubTitlePlaceholder')}
              data-error={(isOfficialTikTokMode ? titleText.length > TIKTOK_PHOTO_TITLE_MAX : titleOverLimit) ? 'true' : undefined}
              error={(isOfficialTikTokMode ? titleText.length > TIKTOK_PHOTO_TITLE_MAX : titleOverLimit) ? t('pubTitleTooLongHint') : undefined}
              onChange={(e) => onUpdateActiveDraft({ title: e.target.value }, targetScope)}
              aria-label={isOfficialTikTokMode ? t('officialPhotoTitleLabel') : t('pubFieldTitle')}
            />
          </div>
          )}

          {/* Caption / Description with live counter */}
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-field-head">
              <label className="omnimux-social-field-label" htmlFor="omx-pub-caption">
                {isOfficialTikTokMode && effectiveEditorMode === 'image' ? t('officialPhotoDescLabel') : t('pubFieldCaption')}
              </label>
              <span
                className="omnimux-social-char-count"
                data-over={isOfficialTikTokMode && captionText.length > (effectiveEditorMode === 'image' ? TIKTOK_PHOTO_DESC_MAX : TIKTOK_CAPTION_MAX) ? 'true' : 'false'}
              >
                {isOfficialTikTokMode
                  ? `${captionText.length} / ${effectiveEditorMode === 'image' ? TIKTOK_PHOTO_DESC_MAX : TIKTOK_CAPTION_MAX}`
                  : `${captionText.length} ${t('pubCharsUnit')}`}
              </span>
            </div>
            <textarea
              id="omx-pub-caption"
              className="omnimux-social-textarea"
              rows={isOfficialTikTokMode ? 2 : 4}
              placeholder={t('pubCaptionPlaceholder')}
              value={captionText}
              onChange={(e) => onUpdateActiveDraft({ caption: e.target.value }, targetScope)}
            />
          </div>

          {/* Official TikTok Compliance Controls */}
          {isOfficialTikTokMode && primaryOfficialAccount && (
            <OfficialTikTokOptions
              account={primaryOfficialAccount}
              mode={effectiveEditorMode === 'image' ? 'image' : 'video'}
              creatorInfo={officialState?.creatorInfo || null}
              creatorLoading={Boolean(officialState?.creatorLoading)}
              creatorError={officialState?.creatorError || ''}
              creatorRequiresReconnect={Boolean(officialState?.creatorRequiresReconnect)}
              onRefreshCreatorInfo={officialState?.onRefreshCreatorInfo}
              onReconnectAccount={officialState?.onReconnectAccount}
              tiktokOptions={officialOpts}
              onPatchOptions={officialState?.onPatchOptions}
              isAigc={Boolean(officialState?.isAigc)}
              onToggleAigc={officialState?.onToggleAigc}
              suggestAigc={officialSuggestAigc}
              videoDurationSec={officialState?.videoDurationSec ?? null}
              activeOfficialTask={officialState?.activeTask || null}
              onPublishAnother={officialState?.onPublishAnother}
              t={t}
            />
          )}

          {/* Interactive Tag Chips (hidden in Official TikTok mode) */}
          {!isOfficialTikTokMode && (
          <div className="omnimux-social-field-group">
            <div className="omnimux-social-field-head">
              <label className="omnimux-social-field-label" htmlFor="omx-pub-tags-input">{t('pubFieldTags')}</label>
              <span className="omnimux-social-char-count">{`${tagsList.length} ${t('pubTagsCountUnit')}`}</span>
            </div>
            <div
              className="omnimux-social-tag-box"
              onClick={() => tagInputRef.current?.focus()}
            >
              {tagsList.map((tag, idx) => (
                <span key={tag} className="omnimux-social-tag-chip">
                  <span>{`#${tag}`}</span>
                  <Button
                    variant="ghost"
                    size="xs"
                    staticScale
                    className="omnimux-social-tag-chip-del"
                    aria-label={`${t('pubRemoveTag')} ${tag}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onUpdateActiveDraft({ tags: tagsList.filter((_, i) => i !== idx) }, targetScope)
                    }}
                  >
                    <IconCloseOutline16 size={10} />
                  </Button>
                </span>
              ))}
              <input
                ref={tagInputRef}
                id="omx-pub-tags-input"
                className="omnimux-social-tag-input"
                placeholder={t('pubTagsPlaceholder')}
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onCompositionStart={() => { composingRef.current = true }}
                onCompositionEnd={() => { composingRef.current = false }}
                onKeyDown={(e) => {
                  if (composingRef.current || e.nativeEvent?.isComposing) return
                  if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                    e.preventDefault()
                    commitTagDraft(tagDraft)
                  } else if (e.key === 'Backspace' && !tagDraft && tagsList.length > 0) {
                    onUpdateActiveDraft({ tags: tagsList.slice(0, -1) }, targetScope)
                  }
                }}
                onBlur={() => {
                  if (!composingRef.current && tagDraft.trim()) commitTagDraft(tagDraft)
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text') || ''
                  if (/[,，\n\r]/.test(pasted)) {
                    e.preventDefault()
                    commitTagDraft(`${tagDraft},${pasted}`)
                  }
                }}
              />
            </div>
          </div>
          )}

          {/* Collapsible Advanced Publish Settings (hidden in Official TikTok mode) */}
          {!isOfficialTikTokMode && (
          <details
            className="omnimux-social-disclosure"
            data-publish-advanced="true"
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
          >
            <summary>
              <span className="omnimux-social-row">
                <span>{t('pubAdvancedTitle')}</span>
                <span className="omnimux-social-pub-advanced-summary" data-publish-advanced-summary="true">
                  {nonDefaultAdvancedTags.length > 0 ? (
                    nonDefaultAdvancedTags.map((tag) => (
                      <Badge key={tag} variant="info">{tag}</Badge>
                    ))
                  ) : (
                    <span className="omnimux-social-muted-tag">{t('pubAdvancedDefaultSummary')}</span>
                  )}
                </span>
              </span>
            </summary>
            <div className="omnimux-social-disclosure-body">
              {/* Video Cover Section (video mode only) */}
              {effectiveEditorMode === 'video' && (
                <div className="omnimux-social-field-group" data-cover-section="true">
                  <div className="omnimux-social-field-head">
                    <span className="omnimux-social-field-label">{t('pubFieldCover')}</span>
                    {uploadingCover && (
                      <span className="omnimux-social-char-count">{t('pubCoverUploading')}</span>
                    )}
                  </div>

                  <div className="omnimux-social-seg-group" role="group" aria-label={t('pubFieldCover')}>
                    {['default', 'custom'].map((modeId) => (
                      <Button
                        key={modeId}
                        variant="ghost"
                        size="xs"
                        staticScale
                        className="omnimux-social-seg-btn"
                        data-cover-mode-option={modeId}
                        data-active={coverMode === modeId ? 'true' : 'false'}
                        aria-pressed={coverMode === modeId}
                        onClick={() => onUpdateActiveDraft({ coverMode: modeId }, targetScope)}
                      >
                        {t(modeId === 'default' ? 'pubCoverModeDefault' : 'pubCoverModeCustom')}
                      </Button>
                    ))}
                  </div>

                  {coverMode === 'default' ? (
                    !activeVideo ? (
                      <div className="omnimux-social-cover-empty" data-cover-auto-empty="true">
                        {t('pubCoverAutoEmpty')}
                      </div>
                    ) : (
                      <div className="omnimux-social-cover-panel" data-cover-auto-panel="true">
                        <div className="omnimux-social-cover-card" data-filled="true">
                          {autoCoverUrl ? (
                            <img src={autoCoverUrl} alt={t('pubCoverAutoBadge')} className="omnimux-social-cover-img" />
                          ) : isExtractingAutoCover ? (
                            <div className="omnimux-social-cover-placeholder">
                              <ImageEmptyGlyph />
                              <span>{t('pubCoverExtracting')}</span>
                            </div>
                          ) : activeVideoUrl ? (
                            <video
                              src={withVideoThumbnailTimeHint(activeVideoUrl)}
                              muted
                              playsInline
                              preload="metadata"
                              className="omnimux-social-cover-img"
                            />
                          ) : (
                            <div className="omnimux-social-cover-placeholder">
                              <ImageEmptyGlyph />
                            </div>
                          )}
                        </div>

                        <div className="omnimux-social-cover-meta-col">
                          {autoCover ? (
                            <>
                              {(autoCover.width > 0 && autoCover.height > 0) || autoCover.bytes > 0 ? (
                                <span className="omnimux-social-subline">
                                  {autoCover.width > 0 && autoCover.height > 0
                                    ? `${autoCover.width} × ${autoCover.height}`
                                    : formatFileSize(autoCover.bytes)}
                                </span>
                              ) : null}
                              <Button
                                variant="outline"
                                size="sm"
                                data-cover-action="crop-auto"
                                disabled={uploadingCover}
                                leadingIcon={<CropGlyph />}
                                onClick={() => onOpenCoverCrop?.({ cover: autoCover, source: 'auto' }, targetScope)}
                              >
                                {t('pubCoverCrop')}
                              </Button>
                            </>
                          ) : autoCoverFailed ? (
                            <>
                              <span className="omnimux-social-pub-field-hint" data-cover-extract-failed="true">
                                {t('pubCoverExtractFailed')}
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                data-cover-action="retry-auto"
                                onClick={() => onRetryAutoCover?.(activeVideo, targetScope)}
                              >
                                {t('pubCoverRetryExtract')}
                              </Button>
                            </>
                          ) : (
                            <span className="omnimux-social-subline">{t('pubCoverExtracting')}</span>
                          )}
                        </div>
                      </div>
                    )
                  ) : (
                    <>
                      <div className="omnimux-social-cover-panel" data-cover-custom-panel="true">
                        <input
                          ref={coverFileInputRef}
                          data-cover-file-input="true"
                          type="file"
                          hidden
                          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                          aria-label={t('pubSourceLocal')}
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            if (file && typeof onUploadCoverFile === 'function') {
                              void onUploadCoverFile(file, targetScope)
                            }
                            e.target.value = ''
                          }}
                        />

                        <div
                          className="omnimux-social-cover-card"
                          data-cover-custom-preview="true"
                          data-filled={customCoverUrl ? 'true' : 'false'}
                        >
                          {customCoverUrl ? (
                            <>
                              <img src={customCoverUrl} alt={customCover.fileName || t('pubFieldCover')} className="omnimux-social-cover-img" />
                              <Button
                                variant="ghost"
                                size="xs"
                                staticScale
                                className="omnimux-social-media-thumb-remove"
                                data-remove-cover="true"
                                aria-label={t('pubCoverRemove')}
                                onClick={() => onRemoveCover?.(targetScope)}
                              >
                                <IconCloseOutline16 size={10} />
                              </Button>
                            </>
                          ) : (
                            <div className="omnimux-social-cover-placeholder">
                              <ImageEmptyGlyph />
                              <span>{t('pubCoverEmpty')}</span>
                            </div>
                          )}
                        </div>

                        <div className="omnimux-social-cover-actions">
                          {customCoverUrl && ((customCover.width > 0 && customCover.height > 0) || customCover.bytes > 0) ? (
                            <span className="omnimux-social-subline">
                              {customCover.width > 0 && customCover.height > 0
                                ? `${customCover.width} × ${customCover.height}`
                                : formatFileSize(customCover.bytes)}
                            </span>
                          ) : null}
                          <Button
                            variant="outline"
                            size="sm"
                            data-cover-action="crop"
                            disabled={!customCoverUrl || uploadingCover}
                            leadingIcon={<CropGlyph />}
                            onClick={() => onOpenCoverCrop?.({ cover: customCover, source: 'custom' }, targetScope)}
                          >
                            {t('pubCoverCrop')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            data-cover-action="local"
                            disabled={uploadingCover}
                            leadingIcon={<UploadCloudGlyph />}
                            onClick={() => void triggerCoverLocalPicker()}
                          >
                            {t('pubSourceLocal')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            data-cover-action="library"
                            disabled={uploadingCover}
                            leadingIcon={<FolderLibraryGlyph />}
                            onClick={() => onOpenAssetLibrary?.('cover', 'image', targetScope, 'local')}
                          >
                            {t('pubSourceLibrary')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            data-cover-action="frame"
                            disabled={!activeVideoUrl || uploadingCover}
                            leadingIcon={<CameraFrameGlyph />}
                            onClick={() => onOpenVideoFrameCapture?.(activeVideo, targetScope)}
                          >
                            {t('pubCoverCaptureFromVideo')}
                          </Button>
                        </div>
                      </div>

                      {unsupportedCoverPlatforms.length > 0 && (
                        <span className="omnimux-social-pub-field-hint" data-cover-unsupported-hint="true">
                          {t('pubCoverUnsupportedBatchHint').replace(
                            '{platforms}',
                            unsupportedCoverPlatforms.map((p) => resolvePlatformInfo(p).label).join(t('pubListSeparator')),
                          )}
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Publish Settings (flat two-column row) */}
              <div className="omnimux-social-pub-settings-grid">
            <div className="omnimux-social-field-group">
              <div className="omnimux-social-field-head">
                <span className="omnimux-social-field-label">{t('pubFieldVisibility')}</span>
              </div>
              {visibilityOptions.length > 1 ? (
                <DropdownSelect
                  value={effectiveVisibility}
                  options={visibilityOptions}
                  onChange={(nextVis) => onUpdateActiveDraft({ visibility: nextVis }, targetScope)}
                  aria-label={t('pubFieldVisibility')}
                />
              ) : (
                <span className="omnimux-social-subline" data-visibility-readonly={effectiveVisibility}>
                  {visibilityOptions[0]?.label || t('pubVisPublic')}
                </span>
              )}
            </div>

            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubFieldDeliveryAction')}</span>
              <div className="omnimux-social-seg-group" role="group" aria-label={t('pubFieldDeliveryAction')}>
                {['publish', 'platform_draft'].map((actionId) => (
                  <Button
                    key={actionId}
                    variant="ghost"
                    size="xs"
                    staticScale
                    className="omnimux-social-seg-btn"
                    data-publish-action-option={actionId}
                    data-active={publishAction === actionId ? 'true' : 'false'}
                    aria-pressed={publishAction === actionId}
                    onClick={() => onUpdateActiveDraft({ publishAction: actionId }, targetScope)}
                  >
                    {t(actionId === 'platform_draft' ? 'pubActionPlatformDraft' : 'pubActionDirect')}
                  </Button>
                ))}
              </div>
              {!activeAccount && unsupportedDraftPlatforms.length > 0 && (
                <span className="omnimux-social-pub-field-hint" data-draft-unsupported-hint="true">
                  {t('pubDraftUnsupportedBatchHint').replace(
                    '{platforms}',
                    unsupportedDraftPlatforms.map((p) => resolvePlatformInfo(p).label).join('、'),
                  )}
                </span>
              )}
              {activeAccount && unsupportedDraftPlatforms.length > 0 && (
                <div
                  className="omnimux-social-notice"
                  data-tone="error"
                  role="status"
                  data-draft-incompatible-notice="true"
                >
                  <span>
                    {t('pubDraftUnsupportedAccountHint').replace('{platform}', resolvePlatformInfo(activeAccount.platform).label)}
                  </span>
                  <div className="omnimux-social-row">
                    <Button
                      variant="primary"
                      size="xs"
                      data-switch-account-action="publish"
                      onClick={() => onUpdateActiveDraft({ publishAction: 'publish' }, targetScope)}
                    >
                      {t('pubSwitchAccountPublishAction')}
                    </Button>
                    {typeof onRemoveAccount === 'function' && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => onRemoveAccount(activeAccount.id)}
                      >
                        {t('pubRemoveIncompatibleAccount')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubFieldHeadless')}</span>
              <div className="omnimux-social-switch-row">
                <span className="omnimux-social-switch-label">
                  {headless ? t('pubHeadlessOn') : t('pubHeadlessOff')}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-switch"
                  role="switch"
                  aria-checked={headless}
                  aria-label={t('pubFieldHeadless')}
                  onClick={() => onUpdateActiveDraft({ headless: !headless }, targetScope)}
                >
                  <span className="omnimux-social-switch-thumb" />
                </Button>
              </div>
            </div>

            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubScheduleModeLabel')}</span>
              <div className="omnimux-social-seg-group" role="group" aria-label={t('pubScheduleModeLabel')}>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-seg-btn"
                  data-schedule-mode="now"
                  data-active={!scheduleEnabled ? 'true' : 'false'}
                  aria-pressed={!scheduleEnabled}
                  onClick={() => onUpdateActiveDraft({ scheduleEnabled: false }, 'batch')}
                >
                  {t('pubScheduleNow')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-seg-btn"
                  data-schedule-mode="scheduled"
                  data-active={scheduleEnabled ? 'true' : 'false'}
                  aria-pressed={scheduleEnabled}
                  onClick={() => {
                    let fallbackDt = scheduledAt
                    if (!fallbackDt) {
                      const d = new Date(Date.now() + 30 * 60_000)
                      const pad = (n) => String(n).padStart(2, '0')
                      fallbackDt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
                    }
                    onUpdateActiveDraft({ scheduleEnabled: true, scheduledAt: fallbackDt }, 'batch')
                  }}
                >
                  {t('pubScheduleLater')}
                </Button>
              </div>
            </div>
          </div>

          {scheduleEnabled && (
            <div className="omnimux-social-sched-panel" data-schedule-panel="true">
              {heatModel.recommendedSlots.length > 0 && (
                <div className="omnimux-social-sched-rec" data-recommended-slots="true" data-source={heatModel.source}>
                  <div className="omnimux-social-field-head">
                    <span className="omnimux-social-subline">{t('pubRecommendSlotsTitle')}</span>
                    <span className="omnimux-social-muted-tag">
                      {heatModel.source === 'measured' ? t('pubRecommendMeasured') : t('pubRecommendReference')}
                    </span>
                  </div>
                  <div className="omnimux-social-sched-rec-chips">
                    {heatModel.recommendedSlots.map((slot) => (
                      <Button
                        key={slot.value}
                        variant={scheduledAt === slot.value ? 'primary' : 'secondary'}
                        size="xs"
                        data-recommended-slot={slot.value}
                        onClick={() => onUpdateActiveDraft({ scheduledAt: slot.value }, 'batch')}
                      >
                        {slot.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="omnimux-social-sched-grid">
                <InputField
                  label={t('pubScheduleStartLabel')}
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => onUpdateActiveDraft({ scheduledAt: e.target.value }, 'batch')}
                />
                {!isSingleAccountMode && (
                  <>
                    <InputField
                      label={t('pubScheduleStaggerLabel')}
                      type="number"
                      min={0}
                      max={240}
                      value={String(staggerMinutes)}
                      onChange={(e) => onUpdateActiveDraft({ staggerMinutes: Math.max(0, Math.min(240, Number(e.target.value) || 0)) }, 'batch')}
                    />
                    <InputField
                      label={t('pubScheduleJitterLabel')}
                      type="number"
                      min={0}
                      max={60}
                      value={String(jitterMinutes)}
                      onChange={(e) => onUpdateActiveDraft({ jitterMinutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)) }, 'batch')}
                    />
                  </>
                )}
              </div>
              {schedulePreviewItems.length > 0 && (
                <div className="omnimux-social-sched-preview" data-schedule-preview="true">
                  {schedulePreviewItems.map((item) => (
                    <div key={item.id} className="omnimux-social-sched-preview-row">
                      <span>{item.handle}</span>
                      <span className="omnimux-social-muted-tag">
                        {`${item.label}${item.maxLabel ? ` (${item.maxLabel})` : ''}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
            </div>
          </details>
          )}

          {/* Sticky Bottom Footer */}
          <div className="omnimux-social-pub-footer">
            <span className="omnimux-social-subline">
              {isOfficialTikTokMode
                ? (officialValidation.valid
                  ? t('pubSubmitReadyCount').replace('{n}', String(selectedAccounts.length))
                  : (officialValidation.issues[0]?.message || ''))
                : readinessHint}
            </span>
            <div className="omnimux-social-row omnimux-social-row-end">
              {isOfficialTikTokMode ? (
                officialCommercialIncomplete ? (
                  <Tooltip
                    label={t('ttCommercialRequiredHint')}
                    side="top"
                    portal
                  >
                    <span data-tt-submit-wrap="true">
                      <Button
                        variant="primary"
                        loading={Boolean(officialState?.submitting)}
                        disabled={!officialCanSubmit}
                        data-tt-publish-btn="true"
                        onClick={() => onPublishOfficial?.()}
                      >
                        {officialDirectPost ? t('officialPublishDirectBtn') : t('officialUploadDraftBtn')}
                      </Button>
                    </span>
                  </Tooltip>
                ) : (
                  <span data-tt-submit-wrap="true">
                    <Button
                      variant="primary"
                      loading={Boolean(officialState?.submitting)}
                      disabled={!officialCanSubmit}
                      data-tt-publish-btn="true"
                      onClick={() => onPublishOfficial?.()}
                    >
                      {officialDirectPost ? t('officialPublishDirectBtn') : t('officialUploadDraftBtn')}
                    </Button>
                  </span>
                )
              ) : (
                <>
                  <Button variant="ghost" disabled={isSavingDraft || isPublishingNow} onClick={onCancel}>
                    {t('cancel')}
                  </Button>
                  <Button
                    variant="secondary"
                    loading={isSavingDraft}
                    disabled={!canSubmit || isPublishingNow || hasMixedChannels}
                    onClick={onSaveDraft}
                  >
                    {t('pubSubmitCreate')}
                  </Button>
                  <Button
                    variant="primary"
                    loading={isPublishingNow}
                    disabled={!canSubmit || isSavingDraft || !isScheduleInputValid || hasMixedChannels}
                    data-publish-primary-cta={scheduleEnabled ? 'schedule' : 'now'}
                    onClick={() => (scheduleEnabled && typeof onSchedulePublish === 'function' ? onSchedulePublish() : onPublishNow?.())}
                  >
                    {scheduleEnabled
                      ? t('pubScheduleSubmitBtn')
                      : (publishAction === 'platform_draft' ? t('pubActionPlatformDraft') : t('pubNowBtn'))}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Right Column: Live Mobile Preview & Safe-Zone Overlay */}
      <PublishLivePreview
        draft={activeDraft}
        activeAccount={activeAccount}
        selectedAccounts={selectedAccounts}
        officialOnly={isOfficialTikTokMode}
        t={t}
      />

      <ModalDialog
        open={Boolean(active && previewVideo)}
        onClose={() => setPreviewVideo(null)}
        title={previewVideo?.fileName || t('pubPreviewVideo')}
        closeLabel={t('close')}
        size="md"
        footer={(
          <Button variant="outline" size="sm" onClick={() => setPreviewVideo(null)}>
            {t('close')}
          </Button>
        )}
      >
        {previewVideo && (
          <div className="omnimux-social-video-preview-wrap" data-video-preview-modal="true">
            <video
              key={previewVideo.url}
              src={previewVideo.url}
              controls
              autoPlay
              playsInline
              className="omnimux-social-video-preview-player"
              data-video-preview-player="true"
            />
          </div>
        )}
      </ModalDialog>
    </div>
  )
}
