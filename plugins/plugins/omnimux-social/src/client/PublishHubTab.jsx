import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconCloseOutline16,
  IconTrashOutline16,
  InputField,
  ModalDialog,
  SearchField,
  Tabs,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { AddAccountModal } from './AddAccountModal.jsx'
import { toLocalDatetimeInput } from './calendar-utils.js'
import { ContentCalendar } from './ContentCalendar.jsx'
import { CoverCropModal } from './CoverCropModal.jsx'
import { DEFAULT_OFFICIAL_TIKTOK_OPTIONS } from '../official/tiktok-options.js'
import { buildPlatformSelectOptions, resolvePlatformInfo } from './platforms.js'
import { PublishAssetLibraryModal } from './PublishAssetLibraryModal.jsx'
import { stagePickedLibraryItems } from './publish-asset-library.js'
import { filterMediaForMode, getPlatformPublishCapability, isMediaCompatibleWithMode, resolvePlatformCapabilitiesForMode } from './publish-capabilities.js'
import { SelectionCheckbox } from './AccountCard.jsx'
import { resolveAccountDisplayName } from './PublishAccountPicker.jsx'
import { PublishAccountSelectorDrawer } from './PublishAccountSelectorDrawer.jsx'
import { PublishComposer } from './PublishComposer.jsx'
import {
  buildSubmissionGroups,
  clearPublishDraftStorage,
  createEmptyBatchDraft,
  isPublishDraftDirty,
  loadPublishDraftFromStorage,
  reconcileDraftForAccounts,
  resolveAccountEffectiveDraft,
  resolveBatchCapabilities,
  savePublishDraftToStorage,
  validateAccountDraft,
} from './publish-draft-state.js'
import { PaginationBar } from './PaginationBar.jsx'
import { isRecordDeleteLocked, PublishRecordDrawer, PublishRecordList } from './PublishRecordList.jsx'
import { extractFirstFrameFromVideoUrl } from './video-frame-capture.js'
import { VideoFrameCaptureModal } from './VideoFrameCaptureModal.jsx'

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

const MODE_LABEL_KEY = {
  video: 'pubModeVideo',
  image: 'pubModeImage',
  text: 'pubModeText',
}

const INITIAL_AUTO_COVER_STATE = {
  status: 'idle',
  videoSha256: null,
  scope: 'batch',
  error: '',
  retryNonce: 0,
}

const ALLOWED_COVER_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])
const ALLOWED_COVER_EXT_RE = /\.(?:jpe?g|png|webp)$/i

function resolveInitialPlatform(accounts = []) {
  const active = accounts.filter((a) => a.status !== 'archived')
  if (active.some((a) => a.platform === 'tiktok') || active.length === 0) return 'tiktok'
  return active[0].platform || 'tiktok'
}

export function PublishHubTab({
  accounts,
  publishRecords,
  devices = [],
  localMatrixEnabled = true,
  officialSignedIn = true,
  onOpenDeviceScreen,
  onOpenAccounts,
  t,
  notify,
  reloadAll,
  active = true,
  stageVisible = true,
  subTabRequest = null,
  onSubTabRequestHandled,
  onAnalyticsSummaryChange,
  onDirtyChange,
  extractVideoFirstFrame = extractFirstFrameFromVideoUrl,
}) {
  const effectiveActive = Boolean(active && stageVisible)
  const [subTab, setSubTab] = useState(() => (localMatrixEnabled ? 'calendar' : 'compose'))
  const [onboardingModalOpen, setOnboardingModalOpen] = useState(false)
  const [officialOptions, setOfficialOptions] = useState(() => ({ ...DEFAULT_OFFICIAL_TIKTOK_OPTIONS }))
  const [officialIsAigc, setOfficialIsAigc] = useState(false)
  const [officialPhotoCoverIndex, setOfficialPhotoCoverIndex] = useState(0)
  const [officialVideoDurationSec, setOfficialVideoDurationSec] = useState(null)
  const [officialCreatorInfo, setOfficialCreatorInfo] = useState(null)
  const [officialCreatorLoading, setOfficialCreatorLoading] = useState(false)
  const [officialCreatorError, setOfficialCreatorError] = useState('')
  const [officialCreatorNeedsReconnect, setOfficialCreatorNeedsReconnect] = useState(false)
  const [officialSubmitting, setOfficialSubmitting] = useState(false)
  const [activeOfficialRecordId, setActiveOfficialRecordId] = useState(null)
  const [analyticsHeatmap, setAnalyticsHeatmap] = useState(null)
  const [rescheduleTarget, setRescheduleTarget] = useState(null)
  const [rescheduleInput, setRescheduleInput] = useState('')
  const [rescheduleError, setRescheduleError] = useState('')
  const [rescheduleSaving, setRescheduleSaving] = useState(false)
  const heatmapLoadedRef = useRef(false)
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [recordPage, setRecordPage] = useState(1)
  const [recordPageSize, setRecordPageSize] = useState(20)

  const initialPersistedRef = useRef(undefined)
  if (initialPersistedRef.current === undefined) {
    const loaded = loadPublishDraftFromStorage(undefined, { defaultPlatform: resolveInitialPlatform(accounts) })
    initialPersistedRef.current = loaded
      ? {
          selectedAccountIds: loaded.selectedAccountIds,
          batchDraft: {
            ...loaded.batchDraft,
            mediaItems: loaded.batchDraft.mediaItems.map((m) => ({
              ...m,
              previewUrl: api.publishMediaUrl(m.sha256),
            })),
            customCover: loaded.batchDraft.customCover
              ? { ...loaded.batchDraft.customCover, previewUrl: api.publishMediaUrl(loaded.batchDraft.customCover.sha256) }
              : null,
          },
        }
      : null
  }
  const [selectedAccountIds, setSelectedAccountIds] = useState(() => initialPersistedRef.current?.selectedAccountIds || [])
  const [activeEditorTarget, setActiveEditorTarget] = useState('batch')
  const [batchDraft, setBatchDraft] = useState(() => initialPersistedRef.current?.batchDraft || createEmptyBatchDraft(resolveInitialPlatform(accounts)))
  const [accountOverrides, setAccountOverrides] = useState({})
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false)
  const [editingRecordId, setEditingRecordId] = useState(null)
  const [initialEditSnapshot, setInitialEditSnapshot] = useState(null)

  const [uploadingMedia, setUploadingMedia] = useState(false)
  const [uploadingCover, setUploadingCover] = useState(false)
  const [assetPickerRequest, setAssetPickerRequest] = useState(null)
  const [coverCropTarget, setCoverCropTarget] = useState(null)
  const [frameCaptureTarget, setFrameCaptureTarget] = useState(null)
  const [autoCoverState, setAutoCoverState] = useState(INITIAL_AUTO_COVER_STATE)
  const [autoCoverRetryNonce, setAutoCoverRetryNonce] = useState(0)
  const [busyKey, setBusyKey] = useState(null)
  const [inflightKeys, setInflightKeys] = useState(() => new Set())
  const [busyRecordIds, setBusyRecordIds] = useState(() => new Set())
  const [busyTaskIds, setBusyTaskIds] = useState(() => new Set())

  const draftEpochRef = useRef(0)
  const hasAutoPromptedRef = useRef(false)
  const inflightOpKeysRef = useRef(new Set())
  const busyRecordIdsRef = useRef(new Set())
  const busyTaskIdsRef = useRef(new Set())
  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange

  const [confirmPublishTarget, setConfirmPublishTarget] = useState(null)
  const [confirmNowTarget, setConfirmNowTarget] = useState(null)
  const [verifyTarget, setVerifyTarget] = useState(null)
  const [verifyReason, setVerifyReason] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState(null)
  const [discardConfirmAction, setDiscardConfirmAction] = useState(null)
  const [syncAllConfirmOpen, setSyncAllConfirmOpen] = useState(false)
  const [selectedRecordId, setSelectedRecordId] = useState(null)
  const [batchMode, setBatchMode] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState(() => new Set())
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [deviceForceSwitchTarget, setDeviceForceSwitchTarget] = useState(null)
  const [clearModalOpen, setClearModalOpen] = useState(false)
  const [clearStats, setClearStats] = useState(null)
  const [clearScope, setClearScope] = useState('finished')
  const [clearLoading, setClearLoading] = useState(false)
  const [notifyModalOpen, setNotifyModalOpen] = useState(false)
  const [notifyConfig, setNotifyConfig] = useState({ desktopEnabled: true, notifyOnSuccess: false, hasWebhookUrl: false, webhookUrlMasked: null, hasWebhookSecret: false, recentReceipts: [] })
  const [notifyWebhookUrl, setNotifyWebhookUrl] = useState('')
  const [notifyWebhookSecret, setNotifyWebhookSecret] = useState('')
  const [notifyClearUrl, setNotifyClearUrl] = useState(false)
  const [notifyClearSecret, setNotifyClearSecret] = useState(false)
  const [notifySaving, setNotifySaving] = useState(false)
  const [notifyTesting, setNotifyTesting] = useState(false)
  const [emergencyPauseConfirmOpen, setEmergencyPauseConfirmOpen] = useState(false)
  const lastCheckedRecordIdRef = useRef(null)

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.status !== 'archived'),
    [accounts],
  )

  const selectedAccounts = useMemo(() => {
    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    return selectedAccountIds.map((id) => byId.get(id)).filter(Boolean)
  }, [activeAccounts, selectedAccountIds])

  const selectedRecord = useMemo(
    () => publishRecords.find((r) => r.id === selectedRecordId) || null,
    [publishRecords, selectedRecordId],
  )

  const isComposeDirty = useMemo(
    () => isPublishDraftDirty({
      batchDraft,
      accountOverrides,
      selectedAccountIds,
      editingRecordId,
      initialSnapshot: initialEditSnapshot,
    }),
    [batchDraft, accountOverrides, selectedAccountIds, editingRecordId, initialEditSnapshot],
  )

  useEffect(() => {
    onDirtyChangeRef.current?.(isComposeDirty)
  }, [isComposeDirty])

  useEffect(() => {
    if (editingRecordId) return
    savePublishDraftToStorage({ batchDraft, selectedAccountIds })
  }, [editingRecordId, batchDraft, selectedAccountIds])

  useEffect(() => {
    if (!subTabRequest?.tab) return
    setSubTab(subTabRequest.tab)
    onSubTabRequestHandled?.()
  }, [subTabRequest?.nonce, subTabRequest?.tab, onSubTabRequestHandled])

  useEffect(() => {
    if (!effectiveActive || heatmapLoadedRef.current) return
    if (typeof api.getAnalyticsDashboard !== 'function') return
    heatmapLoadedRef.current = true
    Promise.resolve(api.getAnalyticsDashboard({ timeRange: '30d' }))
      .then((res) => {
        const dash = res?.dashboard ?? res
        if (dash?.heatmap) setAnalyticsHeatmap(dash.heatmap)
        const posts = Array.isArray(dash?.topPosts) ? dash.topPosts : []
        const surgingCount = typeof dash?.diagnostics?.surgingCount === 'number'
          ? dash.diagnostics.surgingCount
          : posts.filter((p) => p?.health === 'surging').length
        onAnalyticsSummaryChange?.({ surgingCount })
      })
      .catch(() => {
        heatmapLoadedRef.current = false
      })
  }, [effectiveActive, onAnalyticsSummaryChange])

  useEffect(() => {
    if (effectiveActive) return
    setAccountDrawerOpen(false)
    setRescheduleTarget(null)
    setAssetPickerRequest(null)
    setCoverCropTarget(null)
    setFrameCaptureTarget(null)
    setSelectedRecordId(null)
    setConfirmPublishTarget(null)
    setConfirmNowTarget(null)
    setVerifyTarget(null)
    setDeleteTargetId(null)
    setBatchDeleteOpen(false)
    setClearModalOpen(false)
    setNotifyModalOpen(false)
    setEmergencyPauseConfirmOpen(false)
    setDiscardConfirmAction(null)
    setSyncAllConfirmOpen(false)
  }, [effectiveActive])

  const hasSeenAccountsRef = useRef(activeAccounts.length > 0)

  useEffect(() => {
    if (activeAccounts.length === 0 && !hasSeenAccountsRef.current) return
    if (activeAccounts.length > 0) hasSeenAccountsRef.current = true
    const validIds = new Set(activeAccounts.map((a) => a.id))
    const nextIds = selectedAccountIds.filter((id) => validIds.has(id))
    const hasStaleSelection = nextIds.length !== selectedAccountIds.length
    let overridesChanged = false
    const nextOverrides = {}
    for (const [id, val] of Object.entries(accountOverrides)) {
      if (validIds.has(id)) nextOverrides[id] = val
      else overridesChanged = true
    }
    if (hasStaleSelection) {
      const byId = new Map(activeAccounts.map((a) => [a.id, a]))
      const remainingAccounts = nextIds.map((id) => byId.get(id)).filter(Boolean)
      const reconciled = reconcileDraftForAccounts(remainingAccounts, batchDraft, nextOverrides)
      setSelectedAccountIds(nextIds)
      setBatchDraft(reconciled.batchDraft)
      setAccountOverrides(reconciled.accountOverrides)
      setActiveEditorTarget((cur) => (cur !== 'batch' && !validIds.has(cur) ? 'batch' : cur))
    } else if (overridesChanged) {
      setAccountOverrides(nextOverrides)
      setActiveEditorTarget((cur) => (cur !== 'batch' && !validIds.has(cur) ? 'batch' : cur))
    } else if (activeEditorTarget !== 'batch' && !validIds.has(activeEditorTarget)) {
      setActiveEditorTarget('batch')
    }
  }, [activeAccounts])

  const openAccountSelector = () => {
    hasAutoPromptedRef.current = true
    setAccountDrawerOpen(true)
  }

  const applyAccountSelection = (nextIds, { notifyAdjustment = true } = {}) => {
    const valid = new Set(activeAccounts.map((a) => a.id))
    const cleanedIds = nextIds.filter((id) => valid.has(id))
    if (cleanedIds.length === 0) return

    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    const nextAccounts = cleanedIds.map((id) => byId.get(id)).filter(Boolean)

    if (selectedAccountIds.length === 0 && !isComposeDirty && !editingRecordId) {
      const firstAcc = nextAccounts[0]
      if (firstAcc) {
        const cap = getPlatformPublishCapability(firstAcc.platform)
        const nextBatchCap = resolveBatchCapabilities(nextAccounts, cap.defaultMode, accountOverrides)
        const clampedVisibility = nextBatchCap.visibilities.includes(cap.visibilities[0])
          ? cap.visibilities[0]
          : (nextBatchCap.visibilities[0] || 'public')
        setBatchDraft((prev) => ({
          ...prev,
          mode: cap.defaultMode,
          visibility: clampedVisibility,
        }))
      }
    } else {
      const reconciled = reconcileDraftForAccounts(nextAccounts, batchDraft, accountOverrides)
      setBatchDraft(reconciled.batchDraft)
      setAccountOverrides(reconciled.accountOverrides)
    }

    setSelectedAccountIds(cleanedIds)
    const nextSet = new Set(cleanedIds)
    setActiveEditorTarget((cur) => (cur !== 'batch' && !nextSet.has(cur) ? 'batch' : cur))
    setAccountDrawerOpen(false)
    setSubTab('compose')
  }

  const handleConfirmAccountSelection = (nextIds) => {
    applyAccountSelection(nextIds, { notifyAdjustment: true })
  }

  useEffect(() => {
    if (!effectiveActive) return
    if (subTab === 'compose' && selectedAccountIds.length === 0 && activeAccounts.length > 0 && !hasAutoPromptedRef.current) {
      hasAutoPromptedRef.current = true
      if (activeAccounts.length === 1 && (!isComposeDirty || !localMatrixEnabled) && !editingRecordId) {
        applyAccountSelection([activeAccounts[0].id], { notifyAdjustment: false })
      } else {
        setAccountDrawerOpen(true)
      }
    }
  }, [effectiveActive, subTab, selectedAccountIds.length, activeAccounts.length])

  const handleRemoveAccount = (accountId) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setUploadingCover(false)
    setAssetPickerRequest(null)
    setCoverCropTarget(null)
    setFrameCaptureTarget(null)
    const nextIds = selectedAccountIds.filter((id) => id !== accountId)
    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    const remainingAccounts = nextIds.map((id) => byId.get(id)).filter(Boolean)
    setSelectedAccountIds(nextIds)
    const reconciled = reconcileDraftForAccounts(remainingAccounts, batchDraft, accountOverrides)
    setBatchDraft(reconciled.batchDraft)
    setAccountOverrides(reconciled.accountOverrides)
    setActiveEditorTarget((cur) => (cur === accountId ? 'batch' : cur))
  }

  const handleSelectEditorTarget = (target) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setUploadingCover(false)
    setAssetPickerRequest(null)
    setCoverCropTarget(null)
    setFrameCaptureTarget(null)
    setActiveEditorTarget(target)
  }

  const handleUpdateActiveDraft = (patch, targetScope = activeEditorTarget) => {
    if (patch.mode !== undefined) {
      draftEpochRef.current += 1
      setUploadingMedia(false)
      setUploadingCover(false)
    }

    if (targetScope === 'batch') {
      setBatchDraft((prev) => {
        const nextMode = patch.mode !== undefined ? patch.mode : prev.mode
        const nextMedia = patch.mode !== undefined
          ? filterMediaForMode(prev.mediaItems, nextMode)
          : patch.mediaItems !== undefined
            ? patch.mediaItems
            : prev.mediaItems
        const nextBatchCap = resolveBatchCapabilities(selectedAccounts, nextMode, accountOverrides)
        const candidateVisibility = patch.visibility !== undefined ? patch.visibility : prev.visibility
        const nextVisibility = patch.visibility !== undefined
          ? patch.visibility
          : nextBatchCap.visibilities.includes(candidateVisibility)
            ? candidateVisibility
            : (nextBatchCap.visibilities[0] || 'public')
        const coverPatch = nextMode !== 'video'
          ? { coverMode: 'default', autoCover: null, customCover: null }
          : {}
        return {
          ...prev,
          ...patch,
          ...coverPatch,
          mode: nextMode,
          visibility: nextVisibility,
          mediaItems: nextMedia,
        }
      })
      return
    }

    const account = selectedAccounts.find((a) => a.id === targetScope)
    if (!account) return
    setAccountOverrides((prev) => {
      const baseEff = resolveAccountEffectiveDraft(account, batchDraft, prev)
      const nextMode = patch.mode !== undefined ? patch.mode : baseEff.mode
      const modeCap = resolvePlatformCapabilitiesForMode(account.platform, nextMode)
      const nextVisibility = patch.visibility !== undefined
        ? patch.visibility
        : modeCap.visibilities.includes(baseEff.visibility)
          ? baseEff.visibility
          : (modeCap.visibilities[0] || 'public')
      const nextMedia = patch.mode !== undefined
        ? filterMediaForMode(baseEff.mediaItems, nextMode)
        : patch.mediaItems !== undefined
          ? patch.mediaItems
          : prev[targetScope]?.mediaItems
      const coverPatch = nextMode !== 'video'
        ? { coverMode: 'default', autoCover: null, customCover: null }
        : {}
      return {
        ...prev,
        [targetScope]: {
          ...(prev[targetScope] || {}),
          ...patch,
          ...coverPatch,
          ...(patch.mode !== undefined ? { mode: nextMode, visibility: nextVisibility } : {}),
          ...(nextMedia !== undefined ? { mediaItems: nextMedia } : {}),
        },
      }
    })
  }

  const mutateTargetMedia = (targetScope, updater) => {
    const resolveAutoCoverReset = (nextMedia, currentAutoCover) => {
      const nextVideo = filterMediaForMode(nextMedia, 'video')[0] || null
      if (!currentAutoCover) return undefined
      if (!nextVideo?.sha256 || (currentAutoCover.videoSha256 && currentAutoCover.videoSha256 !== nextVideo.sha256)) {
        return null
      }
      return undefined
    }

    if (targetScope === 'batch') {
      let nextBatchVideoSha = null
      setBatchDraft((prev) => {
        const nextMedia = updater(prev.mediaItems || [])
        nextBatchVideoSha = filterMediaForMode(nextMedia, 'video')[0]?.sha256 || null
        const autoCoverNext = resolveAutoCoverReset(nextMedia, prev.autoCover)
        return {
          ...prev,
          mediaItems: nextMedia,
          ...(autoCoverNext === null ? { autoCover: null } : {}),
        }
      })
      setAccountOverrides((prev) => {
        let changed = false
        const next = { ...prev }
        for (const [id, ov] of Object.entries(prev)) {
          if (!ov || typeof ov !== 'object') continue
          if (Array.isArray(ov.mediaItems)) continue
          if (ov.autoCover && (!nextBatchVideoSha || (ov.autoCover.videoSha256 && ov.autoCover.videoSha256 !== nextBatchVideoSha))) {
            const copy = { ...ov }
            delete copy.autoCover
            if (Object.keys(copy).length === 0) delete next[id]
            else next[id] = copy
            changed = true
          }
        }
        return changed ? next : prev
      })
      return
    }
    const account = selectedAccounts.find((a) => a.id === targetScope)
    if (!account) return
    setAccountOverrides((prev) => {
      const eff = resolveAccountEffectiveDraft(account, batchDraft, prev)
      const nextMedia = updater(eff.mediaItems || [])
      const autoCoverNext = resolveAutoCoverReset(nextMedia, eff.autoCover)
      return {
        ...prev,
        [targetScope]: {
          ...(prev[targetScope] || {}),
          mediaItems: nextMedia,
          ...(autoCoverNext === null ? { autoCover: null } : {}),
        },
      }
    })
  }

  const appendCompatibleStagedItems = (items, activeMode, targetScope) => {
    if (activeMode === 'text') return
    const mismatched = items.filter((item) => !isMediaCompatibleWithMode(item, activeMode))
    const compatible = items.filter((item) => isMediaCompatibleWithMode(item, activeMode))
    if (mismatched.length > 0) {
      notify(activeMode === 'video' ? t('pubMediaModeMismatchVideo') : t('pubMediaModeMismatchImage'), true)
    }
    if (compatible.length === 0) return
    mutateTargetMedia(targetScope, (prev) => {
      if (activeMode === 'video') {
        return [compatible[0]]
      }
      const seen = new Set(prev.map((m) => m.sha256))
      const next = [...prev]
      for (const item of compatible) {
        if (!item?.sha256 || seen.has(item.sha256)) continue
        seen.add(item.sha256)
        next.push(item)
      }
      return next
    })
  }

  const handleStageLocalPaths = async (paths = [], targetScope = activeEditorTarget, expectedMode = null) => {
    const targetAcc = targetScope === 'batch' ? null : selectedAccounts.find((a) => a.id === targetScope)
    const activeMode = expectedMode || (targetAcc ? resolveAccountEffectiveDraft(targetAcc, batchDraft, accountOverrides).mode : batchDraft.mode)
    if (activeMode === 'text') return
    const queue = activeMode === 'video' ? paths.slice(0, 1) : paths
    if (queue.length === 0) return
    const epoch = draftEpochRef.current
    setUploadingMedia(true)
    try {
      const stagedList = []
      for (const sourcePath of queue) {
        if (draftEpochRef.current !== epoch) return
        const res = await api.stagePublishMedia({ sourcePath })
        if (draftEpochRef.current !== epoch) return
        if (res?.media) {
          stagedList.push({
            ...res.media,
            previewUrl: api.publishMediaUrl(res.media.sha256),
          })
        }
      }
      if (draftEpochRef.current !== epoch) return
      appendCompatibleStagedItems(stagedList, activeMode, targetScope)
    } catch (err) {
      if (draftEpochRef.current === epoch) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingMedia(false)
      }
    }
  }

  const handleUploadWebFiles = async (fileList, targetScope = activeEditorTarget, expectedMode = null) => {
    const targetAcc = targetScope === 'batch' ? null : selectedAccounts.find((a) => a.id === targetScope)
    const activeMode = expectedMode || (targetAcc ? resolveAccountEffectiveDraft(targetAcc, batchDraft, accountOverrides).mode : batchDraft.mode)
    if (activeMode === 'text') return
    const allFiles = Array.from(fileList || [])
    const files = activeMode === 'video' ? allFiles.slice(0, 1) : allFiles
    if (files.length === 0) return
    const epoch = draftEpochRef.current
    setUploadingMedia(true)
    try {
      const uploadedList = []
      for (const file of files) {
        if (draftEpochRef.current !== epoch) return
        const res = await api.uploadPublishMedia(file)
        if (draftEpochRef.current !== epoch) return
        if (res?.media) {
          uploadedList.push({
            ...res.media,
            fileName: res.media.fileName || file.name,
            previewUrl: api.publishMediaUrl(res.media.sha256),
          })
        }
      }
      if (draftEpochRef.current !== epoch) return
      appendCompatibleStagedItems(uploadedList, activeMode, targetScope)
    } catch (err) {
      if (draftEpochRef.current === epoch) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingMedia(false)
      }
    }
  }

  const handleRemoveMediaItem = (idx, targetScope = activeEditorTarget) => {
    mutateTargetMedia(targetScope, (prev) => prev.filter((_, i) => i !== idx))
  }

  const handleMoveMediaItem = (idx, delta, targetScope = activeEditorTarget) => {
    mutateTargetMedia(targetScope, (prev) => {
      const target = idx + delta
      if (target < 0 || target >= prev.length) return prev
      const copy = [...prev]
      const temp = copy[idx]
      copy[idx] = copy[target]
      copy[target] = temp
      return copy
    })
  }

  const applyCustomCoverToScope = (coverItem, targetScope = activeEditorTarget) => {
    handleUpdateActiveDraft({ coverMode: 'custom', customCover: coverItem }, targetScope)
  }

  const handleStageCoverLocalPath = async (sourcePath, targetScope = activeEditorTarget) => {
    if (!sourcePath) return
    const epoch = draftEpochRef.current
    setUploadingCover(true)
    try {
      const res = await api.stagePublishMedia({ sourcePath })
      if (draftEpochRef.current !== epoch) return
      const staged = res?.media
      if (!staged || staged.kind !== 'image') {
        notify(t('pubCoverImageOnlyError'), true)
        return
      }
      applyCustomCoverToScope({
        ...staged,
        previewUrl: api.publishMediaUrl(staged.sha256),
      }, targetScope)
    } catch (err) {
      if (draftEpochRef.current === epoch) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingCover(false)
      }
    }
  }

  const handleUploadCoverFile = async (file, targetScope = activeEditorTarget, meta = {}) => {
    if (!file) return false
    const fileName = String(file.name || '')
    const mime = String(file.type || '').toLowerCase()
    const validMime = mime ? ALLOWED_COVER_MIMES.has(mime) : true
    const hasExtension = /\.[a-z0-9]+$/i.test(fileName)
    const validExt = ALLOWED_COVER_EXT_RE.test(fileName)
    if (!validMime || (!mime && !validExt) || (hasExtension && !validExt)) {
      notify(t('pubCoverImageOnlyError'), true)
      return false
    }
    const epoch = draftEpochRef.current
    setUploadingCover(true)
    try {
      const res = await api.uploadPublishMedia(file)
      if (draftEpochRef.current !== epoch) return false
      const uploaded = res?.media
      if (!uploaded || uploaded.kind !== 'image') {
        notify(t('pubCoverImageOnlyError'), true)
        return false
      }
      applyCustomCoverToScope({
        ...uploaded,
        fileName: uploaded.fileName || file.name,
        previewUrl: api.publishMediaUrl(uploaded.sha256),
        ...(meta.width > 0 ? { width: meta.width } : {}),
        ...(meta.height > 0 ? { height: meta.height } : {}),
      }, targetScope)
      return true
    } catch (err) {
      if (draftEpochRef.current === epoch) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      }
      return false
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingCover(false)
      }
    }
  }

  const handleConfirmAssetLibraryItems = async (pickedItems) => {
    const req = assetPickerRequest
    if (!req || !Array.isArray(pickedItems) || pickedItems.length === 0) return
    const epoch = draftEpochRef.current
    const isCover = req.purpose === 'cover'
    if (isCover) setUploadingCover(true)
    else setUploadingMedia(true)
    try {
      const staged = await stagePickedLibraryItems(pickedItems, {
        stageLocalPath: async (sourcePath) => {
          const res = await api.stagePublishMedia({ sourcePath })
          return res?.media ? { ...res.media, previewUrl: api.publishMediaUrl(res.media.sha256) } : null
        },
        stageCloudAsset: async (cloudAssetId, kind, _fileName, catalogRef) => {
          const res = await api.stagePublishMedia({ cloudAssetId, kind, ...catalogRef })
          return res?.media
            ? { ...res.media, cloudAssetId, previewUrl: api.publishMediaUrl(res.media.sha256) }
            : null
        },
        uploadWebFile: async (file) => {
          const res = await api.uploadPublishMedia(file)
          return res?.media
            ? { ...res.media, fileName: res.media.fileName || file.name, previewUrl: api.publishMediaUrl(res.media.sha256) }
            : null
        },
      })
      if (draftEpochRef.current !== epoch) return
      if (isCover) {
        const firstImage = staged.find((item) => item?.kind === 'image')
        if (!firstImage) {
          notify(t('pubCoverImageOnlyError'), true)
          return
        }
        applyCustomCoverToScope(firstImage, req.targetScope)
      } else {
        appendCompatibleStagedItems(staged, req.mediaKind, req.targetScope)
      }
    } catch (err) {
      if (draftEpochRef.current === epoch) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        if (isCover) setUploadingCover(false)
        else setUploadingMedia(false)
      }
    }
  }

  const activeScopeAccount = activeEditorTarget && activeEditorTarget !== 'batch'
    ? selectedAccounts.find((a) => a.id === activeEditorTarget) || null
    : null
  const activeScopeTarget = activeScopeAccount ? activeScopeAccount.id : 'batch'
  const activeScopeDraft = activeScopeAccount
    ? resolveAccountEffectiveDraft(activeScopeAccount, batchDraft, accountOverrides)
    : batchDraft
  const activeScopeCaps = activeScopeAccount
    ? resolvePlatformCapabilitiesForMode(activeScopeAccount.platform, activeScopeDraft.mode)
    : null
  const activeScopeMode = activeScopeCaps && !activeScopeCaps.modes.includes(activeScopeDraft.mode)
    ? activeScopeCaps.modes[0]
    : activeScopeDraft.mode
  const activeScopeVideo = activeScopeMode === 'video'
    ? (filterMediaForMode(activeScopeDraft.mediaItems, 'video')[0] || null)
    : null
  const activeScopeVideoSha = activeScopeVideo?.sha256 || ''
  const activeScopeVideoUrl = activeScopeVideo
    ? (activeScopeVideo.previewUrl || (activeScopeVideoSha ? api.publishMediaUrl(activeScopeVideoSha) : ''))
    : ''
  const activeScopeCoverMode = activeScopeDraft.coverMode === 'custom' ? 'custom' : 'default'
  const activeScopeAutoCoverSha = activeScopeDraft.autoCover?.videoSha256 || activeScopeDraft.autoCover?.sha256 || ''

  useEffect(() => {
    if (!effectiveActive || subTab !== 'compose' || activeScopeMode !== 'video' || activeScopeCoverMode !== 'default') {
      return undefined
    }
    if (!activeScopeVideoSha || !activeScopeVideoUrl) {
      return undefined
    }
    if (activeScopeDraft.autoCover?.videoSha256 === activeScopeVideoSha && activeScopeDraft.autoCover?.sha256) {
      return undefined
    }
    if (
      autoCoverState.status === 'failed'
      && autoCoverState.videoSha256 === activeScopeVideoSha
      && autoCoverState.scope === activeScopeTarget
      && autoCoverState.retryNonce === autoCoverRetryNonce
    ) {
      return undefined
    }

    const epoch = draftEpochRef.current
    const ac = new AbortController()
    setAutoCoverState({
      status: 'extracting',
      videoSha256: activeScopeVideoSha,
      scope: activeScopeTarget,
      error: '',
      retryNonce: autoCoverRetryNonce,
    })

    Promise.resolve()
      .then(() => extractVideoFirstFrame(activeScopeVideoUrl, { signal: ac.signal }))
      .then(async (captured) => {
        if (ac.signal.aborted || draftEpochRef.current !== epoch) return
        const uploadedRes = await api.uploadPublishMedia(captured.file)
        if (ac.signal.aborted || draftEpochRef.current !== epoch) return
        const media = uploadedRes?.media
        if (!media || media.kind !== 'image') {
          throw new Error('Extracted video cover is not a valid image')
        }
        const autoCoverItem = {
          ...media,
          fileName: media.fileName || captured.file?.name || 'video-first-frame.jpg',
          previewUrl: api.publishMediaUrl(media.sha256),
          width: captured.width,
          height: captured.height,
          videoSha256: activeScopeVideoSha,
        }
        handleUpdateActiveDraft({ autoCover: autoCoverItem }, activeScopeTarget)
        setAutoCoverState({
          status: 'idle',
          videoSha256: null,
          scope: activeScopeTarget,
          error: '',
          retryNonce: autoCoverRetryNonce,
        })
      })
      .catch((err) => {
        if (ac.signal.aborted || err?.name === 'AbortError' || draftEpochRef.current !== epoch) return
        setAutoCoverState({
          status: 'failed',
          videoSha256: activeScopeVideoSha,
          scope: activeScopeTarget,
          error: err instanceof Error ? err.message : String(err),
          retryNonce: autoCoverRetryNonce,
        })
      })

    return () => {
      ac.abort()
    }
  }, [
    effectiveActive,
    subTab,
    activeScopeMode,
    activeScopeCoverMode,
    activeScopeVideoSha,
    activeScopeVideoUrl,
    activeScopeTarget,
    activeScopeAutoCoverSha,
    autoCoverRetryNonce,
    extractVideoFirstFrame,
  ])

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase()
    return publishRecords.filter((rec) => {
      if (platformFilter !== 'all' && rec.platform !== platformFilter) return false
      if (statusFilter !== 'all' && rec.status !== statusFilter && !rec.tasks?.some((tk) => tk.status === statusFilter)) {
        return false
      }
      if (q) {
        const hay = `${rec.title || ''} ${rec.caption || ''} ${rec.platform}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [publishRecords, platformFilter, statusFilter, search])

  const platformOptions = useMemo(() => buildPlatformSelectOptions(t('filterAll')), [t])
  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'draft', label: t('pubStageDraft') },
    { value: 'scheduled', label: t('pubStageScheduled') },
    { value: 'paused_schedule', label: t('pubStagePausedSchedule') },
    { value: 'missed', label: t('pubStageMissed') },
    { value: 'queued', label: t('pubStageQueued') },
    { value: 'preflight', label: t('pubStagePreflight') },
    { value: 'awaiting_confirm', label: t('pubStageAwaiting') },
    { value: 'needs_human_auth', label: t('pubStageAuth') },
    { value: 'uncertain', label: t('pubStageUncertain') },
    { value: 'published', label: t('pubStagePublished') },
    { value: 'saved_to_platform_draft', label: t('pubStagePlatformDraft') },
    { value: 'failed', label: t('pubStageFailed') },
  ]

  const scheduleCounts = useMemo(() => {
    let scheduled = 0
    let paused = 0
    for (const rec of publishRecords) {
      for (const tk of rec.tasks || []) {
        if (tk.status === 'scheduled') scheduled += 1
        else if (tk.status === 'paused_schedule') paused += 1
      }
    }
    return { scheduled, paused }
  }, [publishRecords])

  const openNotifyModal = async () => {
    setNotifyModalOpen(true)
    setNotifyWebhookUrl('')
    setNotifyWebhookSecret('')
    setNotifyClearUrl(false)
    setNotifyClearSecret(false)
    try {
      const res = await api.getNotificationConfig()
      if (res) setNotifyConfig(res)
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    }
  }

  const handleSaveNotifyConfig = async () => {
    setNotifySaving(true)
    try {
      const res = await api.saveNotificationConfig({
        desktopEnabled: notifyConfig.desktopEnabled,
        notifyOnSuccess: notifyConfig.notifyOnSuccess,
        ...(notifyClearUrl ? { clearWebhookUrl: true } : notifyWebhookUrl.trim() ? { webhookUrl: notifyWebhookUrl.trim() } : {}),
        ...(notifyClearSecret ? { clearWebhookSecret: true } : notifyWebhookSecret.trim() ? { webhookSecret: notifyWebhookSecret.trim() } : {}),
      })
      if (res) setNotifyConfig(res)
      setNotifyModalOpen(false)
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setNotifySaving(false)
    }
  }

  const handleSendTestNotify = async () => {
    setNotifyTesting(true)
    try {
      await api.testNotification()
      const fresh = await api.getNotificationConfig().catch(() => null)
      if (fresh) setNotifyConfig(fresh)
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setNotifyTesting(false)
    }
  }

  const hasActiveFilters = Boolean(search.trim() || platformFilter !== 'all' || statusFilter !== 'all')

  useEffect(() => {
    setRecordPage(1)
  }, [search, platformFilter, statusFilter])

  const totalRecordPages = Math.max(1, Math.ceil(filteredRecords.length / Math.max(1, recordPageSize)))
  const safeRecordPage = Math.max(1, Math.min(totalRecordPages, recordPage))
  const pagedRecords = useMemo(() => {
    const start = (safeRecordPage - 1) * recordPageSize
    return filteredRecords.slice(start, start + recordPageSize)
  }, [filteredRecords, safeRecordPage, recordPageSize])

  const clearRecordFilters = () => {
    setSearch('')
    setPlatformFilter('all')
    setStatusFilter('all')
    setRecordPage(1)
  }

  const isBatchDeleting = busyKey === 'batch-delete-records' || inflightKeys.has('batch-delete-records')

  const selectableRecords = useMemo(
    () => pagedRecords.filter((rec) => !isRecordDeleteLocked(rec, inflightKeys, busyRecordIds)),
    [pagedRecords, inflightKeys, busyRecordIds],
  )

  const selectableRecordIdSet = useMemo(
    () => new Set(selectableRecords.map((rec) => rec.id)),
    [selectableRecords],
  )

  const visibleBatchSelectedIds = useMemo(
    () => [...batchSelectedIds].filter((id) => selectableRecordIdSet.has(id)),
    [batchSelectedIds, selectableRecordIdSet],
  )

  const allSelectableSelected =
    selectableRecords.length > 0 && visibleBatchSelectedIds.length === selectableRecords.length
  const someSelectableSelected = visibleBatchSelectedIds.length > 0 && !allSelectableSelected

  useEffect(() => {
    setBatchSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set([...prev].filter((id) => selectableRecordIdSet.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [selectableRecordIdSet])

  useEffect(() => {
    if (subTab !== 'records') {
      setBatchMode(false)
      setBatchSelectedIds(new Set())
      setBatchDeleteOpen(false)
      lastCheckedRecordIdRef.current = null
    }
  }, [subTab])

  useEffect(() => {
    if (batchMode && filteredRecords.length === 0 && !isBatchDeleting) {
      setBatchMode(false)
      setBatchSelectedIds(new Set())
      setBatchDeleteOpen(false)
      lastCheckedRecordIdRef.current = null
    }
  }, [batchMode, filteredRecords.length, isBatchDeleting])

  useEffect(() => {
    if (!effectiveActive || !batchMode || batchDeleteOpen || isBatchDeleting) return undefined
    const onKeyDown = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      const activeEl = document.activeElement
      if (
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return
      }
      setBatchMode(false)
      setBatchSelectedIds(new Set())
      lastCheckedRecordIdRef.current = null
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [effectiveActive, batchMode, batchDeleteOpen, isBatchDeleting])

  const enterBatchMode = () => {
    if (filteredRecords.length === 0) return
    setSelectedRecordId(null)
    setBatchSelectedIds(new Set())
    lastCheckedRecordIdRef.current = null
    setBatchMode(true)
  }

  const exitBatchMode = () => {
    if (isBatchDeleting) return
    setBatchDeleteOpen(false)
    setBatchSelectedIds(new Set())
    lastCheckedRecordIdRef.current = null
    setBatchMode(false)
  }

  const handleToggleRecordSelect = (rec, shiftKey) => {
    if (!rec?.id || !selectableRecordIdSet.has(rec.id) || isBatchDeleting) return
    const anchorId = lastCheckedRecordIdRef.current
    const curIdx = selectableRecords.findIndex((r) => r.id === rec.id)
    setBatchSelectedIds((prev) => {
      const next = new Set(prev)
      if (shiftKey && anchorId) {
        const anchorIdx = selectableRecords.findIndex((r) => r.id === anchorId)
        if (anchorIdx !== -1 && curIdx !== -1) {
          const lo = Math.min(anchorIdx, curIdx)
          const hi = Math.max(anchorIdx, curIdx)
          for (let i = lo; i <= hi; i += 1) {
            next.add(selectableRecords[i].id)
          }
          return next
        }
      }
      if (next.has(rec.id)) next.delete(rec.id)
      else next.add(rec.id)
      return next
    })
    lastCheckedRecordIdRef.current = rec.id
  }

  const handleToggleSelectAllRecords = () => {
    if (isBatchDeleting || selectableRecords.length === 0) return
    setBatchSelectedIds((prev) => {
      const allSel = selectableRecords.every((rec) => prev.has(rec.id))
      return allSel ? new Set() : new Set(selectableRecords.map((rec) => rec.id))
    })
    lastCheckedRecordIdRef.current = null
  }

  const reloadAllAfterMutation = async () => {
    let res = await reloadAll({ silent: true })
    for (let attempt = 0; attempt < 6 && res === null; attempt += 1) {
      await new Promise((r) => setTimeout(r, 30))
      res = await reloadAll({ silent: true })
    }
    if (res === null) {
      await reloadAll()
    }
  }

  const deriveOpLockScope = (key, recordId, taskId) => {
    let resolvedRecordId = recordId || null
    let resolvedTaskId = taskId || null
    if (!resolvedRecordId || !resolvedTaskId) {
      const parts = String(key || '').split(':')
      if (parts[0] === 'pre' && parts[1]) {
        resolvedRecordId = resolvedRecordId || parts[1]
      } else if (parts[0] === 'delete' && parts[1]) {
        resolvedRecordId = resolvedRecordId || parts[1]
      } else if (['publish-now', 'confirm-publish', 'verify'].includes(parts[0]) && parts[1] && parts[1] !== 'create') {
        resolvedRecordId = resolvedRecordId || parts[1]
        if (parts[2]) resolvedTaskId = resolvedTaskId || parts[2]
      } else if (parts[0] && parts[1] && ['pre', 'inject', 'retry', 'open'].includes(parts[2])) {
        resolvedRecordId = resolvedRecordId || parts[0]
        resolvedTaskId = resolvedTaskId || parts[1]
      }
    }
    return { recordId: resolvedRecordId, taskId: resolvedTaskId }
  }

  const runOp = async (key, fn, { recordId = null, taskId = null, onSettledSuccess } = {}) => {
    const scope = deriveOpLockScope(key, recordId, taskId)
    if (inflightOpKeysRef.current.has(key)) return false
    if (scope.taskId && busyTaskIdsRef.current.has(scope.taskId)) return false
    if (scope.recordId && !scope.taskId && busyRecordIdsRef.current.has(scope.recordId)) return false

    inflightOpKeysRef.current.add(key)
    if (scope.recordId && !scope.taskId) busyRecordIdsRef.current.add(scope.recordId)
    if (scope.taskId) busyTaskIdsRef.current.add(scope.taskId)

    setBusyKey(key)
    setInflightKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    if (scope.recordId && !scope.taskId) {
      setBusyRecordIds((prev) => {
        const next = new Set(prev)
        next.add(scope.recordId)
        return next
      })
    }
    if (scope.taskId) {
      setBusyTaskIds((prev) => {
        const next = new Set(prev)
        next.add(scope.taskId)
        return next
      })
    }

    try {
      await fn()
      await reloadAllAfterMutation()
      onSettledSuccess?.()
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      inflightOpKeysRef.current.delete(key)
      if (scope.recordId && !scope.taskId) busyRecordIdsRef.current.delete(scope.recordId)
      if (scope.taskId) busyTaskIdsRef.current.delete(scope.taskId)
      setBusyKey((cur) => (cur === key ? null : cur))
      setInflightKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      if (scope.recordId && !scope.taskId) {
        setBusyRecordIds((prev) => {
          const next = new Set(prev)
          next.delete(scope.recordId)
          return next
        })
      }
      if (scope.taskId) {
        setBusyTaskIds((prev) => {
          const next = new Set(prev)
          next.delete(scope.taskId)
          return next
        })
      }
    }
  }

  const handleOpenPublishTarget = async (accountId, opKey, recId = null, taskId = null, forceSwitch = false) => {
    const acc = accounts.find((a) => a.id === accountId) || null
    if (!acc || acc.runtimeKind !== 'device') {
      return runOp(opKey, () => api.launchAccountBrowser(accountId), { recordId: recId, taskId })
    }
    const recObj = recId ? publishRecords.find((r) => r.id === recId) || null : null
    const taskObj = recObj?.tasks?.find((tk) => tk.id === taskId) || null
    return runOp(
      opKey,
      async () => {
        try {
          const res = await api.launchAccountBrowser(accountId, forceSwitch ? { forceSwitch: true } : {})
          const resolvedDevice =
            res?.device ||
            devices.find((d) => d.id === acc.deviceId) ||
            { id: acc.deviceId, name: acc.deviceName, transport: acc.deviceTransport }
          onOpenDeviceScreen?.({
            device: resolvedDevice,
            account: acc,
            publishContext: recId
              ? {
                  recordId: recId,
                  taskId,
                  platform: recObj?.platform || acc.platform,
                  accountId: acc.id,
                  warningCode: taskObj?.reasonCode || null,
                }
              : null,
            onConfirmPublish: async ({ recordId: confirmRecId, accountId: confirmAccId, publishedUrl }) => {
              await runOp(
                `confirm-publish:${confirmRecId}:${taskId || confirmAccId || ''}`,
                () =>
                  api.confirmPublish(confirmRecId, {
                    ...(taskId ? { taskId } : {}),
                    confirm: true,
                    ...(publishedUrl ? { publishedUrl } : {}),
                  }),
                { recordId: confirmRecId, taskId },
              )
            },
          })
        } catch (err) {
          if (err?.code === 'device-busy' && err?.details?.canForceSwitch && !forceSwitch) {
            setDeviceForceSwitchTarget({ accountId, opKey, recId, taskId, details: err.details })
            return
          }
          throw err
        }
      },
      { recordId: recId, taskId },
    )
  }

  const handleConfirmBatchDelete = () => {
    const ids = [...visibleBatchSelectedIds]
    if (ids.length === 0 || isBatchDeleting) return
    void runOp(
      'batch-delete-records',
      async () => {
        const deletedIds = new Set()
        const failedIds = []
        let firstErrMsg = ''
        for (const id of ids) {
          try {
            await api.deletePublishRecord(id, true)
            deletedIds.add(id)
          } catch (err) {
            failedIds.push(id)
            if (!firstErrMsg) {
              firstErrMsg = err instanceof Error ? err.message : t('errorOperation')
            }
          }
        }
        if (selectedRecordId && deletedIds.has(selectedRecordId)) {
          setSelectedRecordId(null)
        }
        if (failedIds.length > 0) {
          setBatchSelectedIds(new Set(failedIds))
          const msg = deletedIds.size === 0 && firstErrMsg
            ? firstErrMsg
            : t('pubBatchDeletePartialErr')
                .replace('{deleted}', String(deletedIds.size))
                .replace('{failed}', String(failedIds.length))
          notify(msg, true)
        } else {
          setBatchSelectedIds(new Set())
          setBatchMode(false)
          lastCheckedRecordIdRef.current = null
        }
      },
      {
        onSettledSuccess: () => setBatchDeleteOpen(false),
      },
    )
  }

  const resetDraftForm = ({ toRecords = true } = {}) => {
    draftEpochRef.current += 1
    clearPublishDraftStorage()
    setUploadingMedia(false)
    setUploadingCover(false)
    setAssetPickerRequest(null)
    setCoverCropTarget(null)
    setFrameCaptureTarget(null)
    setAutoCoverState(INITIAL_AUTO_COVER_STATE)
    setBatchDraft(createEmptyBatchDraft(resolveInitialPlatform(accounts)))
    setAccountOverrides({})
    setActiveEditorTarget('batch')
    setSelectedAccountIds([])
    setEditingRecordId(null)
    setInitialEditSnapshot(null)
    if (toRecords && publishRecords.length > 0) {
      setSubTab('records')
    }
  }

  const removeCompletedAccountIds = (succeededIds) => {
    if (!succeededIds || succeededIds.size === 0) return
    setSelectedAccountIds((prev) => prev.filter((id) => !succeededIds.has(id)))
    setAccountOverrides((prev) => {
      const next = { ...prev }
      for (const id of succeededIds) delete next[id]
      return next
    })
    setActiveEditorTarget((cur) => (cur !== 'batch' && succeededIds.has(cur) ? 'batch' : cur))
  }

  const submitGroupsSequentially = async (groups, submitGroupFn) => {
    const succeededIds = new Set()
    const prevEditingId = editingRecordId
    try {
      for (const group of groups) {
        await submitGroupFn(group)
        for (const id of group.accountIds) succeededIds.add(id)
      }
      if (prevEditingId) {
        try {
          await api.deletePublishRecord(prevEditingId, true)
        } catch (delErr) {
          if (delErr?.code !== 'not-found' && delErr?.status !== 404) {
            notify(delErr instanceof Error ? delErr.message : t('errorOperation'), true)
          }
        }
      }
    } catch (err) {
      removeCompletedAccountIds(succeededIds)
      throw err
    }
  }

  const applyRecordToComposer = (rec, { asEdit = false } = {}) => {
    if (!rec) return
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setUploadingCover(false)
    setAssetPickerRequest(null)
    setCoverCropTarget(null)
    setFrameCaptureTarget(null)
    setAutoCoverState(INITIAL_AUTO_COVER_STATE)
    const validIds = new Set(activeAccounts.map((a) => a.id))
    let taskAccountIds = [...new Set((rec.tasks || []).map((tk) => tk.accountId).filter((id) => validIds.has(id)))]
    if (taskAccountIds.length === 0 && activeAccounts.length === 1) {
      taskAccountIds = [activeAccounts[0].id]
    }
    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    const nextAccounts = taskAccountIds.map((id) => byId.get(id)).filter(Boolean)

    const mediaItems = (Array.isArray(rec.media) ? rec.media : []).map((m) => ({
      ...m,
      previewUrl: m.previewUrl || (m.sha256 ? api.publishMediaUrl(m.sha256) : ''),
    }))
    const inferredMode = rec.mode || (
      mediaItems.some((m) => isMediaCompatibleWithMode(m, 'video'))
        ? 'video'
        : mediaItems.length > 0
          ? 'image'
          : 'text'
    )
    const restoredCover = rec.cover && typeof rec.cover === 'object'
      ? {
          ...rec.cover,
          previewUrl: rec.cover.previewUrl || (rec.cover.sha256 ? api.publishMediaUrl(rec.cover.sha256) : ''),
        }
      : null
    const restoredCoverMode = inferredMode === 'video' && rec.coverMode === 'custom' ? 'custom' : 'default'
    const firstVideoSha = mediaItems.find((m) => isMediaCompatibleWithMode(m, 'video'))?.sha256 || null
    const rawDraft = {
      mode: inferredMode,
      publishAction: rec.publishAction === 'platform_draft' ? 'platform_draft' : 'publish',
      title: String(rec.title || ''),
      caption: String(rec.caption || ''),
      tags: Array.isArray(rec.tags) ? [...rec.tags] : [],
      visibility: rec.visibility || 'public',
      headless: rec.headless !== false,
      scheduledAt: rec.scheduledAt || null,
      mediaItems,
      coverMode: restoredCoverMode,
      autoCover: restoredCover && restoredCoverMode === 'default' ? { ...restoredCover, videoSha256: firstVideoSha } : null,
      customCover: restoredCover && restoredCoverMode === 'custom' ? restoredCover : null,
    }
    const rawOverrides = {}
    if (rec.accountOverrides && typeof rec.accountOverrides === 'object') {
      for (const id of taskAccountIds) {
        if (rec.accountOverrides[id] && typeof rec.accountOverrides[id] === 'object') {
          rawOverrides[id] = { ...rec.accountOverrides[id] }
        }
      }
    }
    const reconciled = nextAccounts.length > 0
      ? reconcileDraftForAccounts(nextAccounts, rawDraft, rawOverrides)
      : { batchDraft: rawDraft, accountOverrides: rawOverrides }

    setBatchDraft(reconciled.batchDraft)
    setAccountOverrides(reconciled.accountOverrides)
    setSelectedAccountIds(taskAccountIds)
    setActiveEditorTarget('batch')
    hasAutoPromptedRef.current = true
    if (asEdit) {
      setEditingRecordId(rec.id)
      setInitialEditSnapshot({
        batchDraft: reconciled.batchDraft,
        accountOverrides: reconciled.accountOverrides,
        selectedAccountIds: taskAccountIds,
      })
    } else {
      setEditingRecordId(null)
      setInitialEditSnapshot(null)
    }
    setSelectedRecordId(null)
    setSubTab('compose')
    if (taskAccountIds.length === 0 && activeAccounts.length > 1) {
      setAccountDrawerOpen(true)
    }
  }

  const executeDiscardAction = (action) => {
    if (!action) return
    if (action.type === 'cancel') {
      resetDraftForm({ toRecords: true })
    } else if (action.type === 'switch_calendar') {
      resetDraftForm({ toRecords: false })
      setSubTab('calendar')
    } else if (action.type === 'switch_records') {
      resetDraftForm({ toRecords: false })
      setSubTab('records')
    } else if (action.type === 'open_accounts') {
      resetDraftForm({ toRecords: false })
      onOpenAccounts?.()
    } else if (action.type === 'edit') {
      applyRecordToComposer(action.record, { asEdit: true })
    } else if (action.type === 'reuse') {
      applyRecordToComposer(action.record, { asEdit: false })
    }
  }

  const requestGuardedAction = (action) => {
    if (isComposeDirty) {
      setAccountDrawerOpen(false)
      setDiscardConfirmAction(action)
      return
    }
    executeDiscardAction(action)
  }

  const canCreate = useMemo(() => {
    if (uploadingMedia || uploadingCover || selectedAccounts.length === 0) return false
    return selectedAccounts.every((acc) => {
      const eff = resolveAccountEffectiveDraft(acc, batchDraft, accountOverrides)
      return validateAccountDraft(acc, eff).valid
    })
  }, [uploadingMedia, uploadingCover, selectedAccounts, batchDraft, accountOverrides])

  const handleCreateDraft = async () => {
    const groups = buildSubmissionGroups(selectedAccounts, batchDraft, accountOverrides)
    if (groups.length === 0) return
    await runOp(
      'create-draft',
      async () => {
        await submitGroupsSequentially(
          groups,
          (group) => api.createPublishDraft({ ...group.payload, accountIds: group.accountIds }),
        )
      },
      {
        onSettledSuccess: () => {
          resetDraftForm({ toRecords: false })
          setSubTab('records')
        },
      },
    )
  }

  const handleOpenComposeEntry = () => {
    if (selectedAccountIds.length === 0 && !isComposeDirty && !editingRecordId) {
      if (activeAccounts.length === 1) {
        hasAutoPromptedRef.current = true
        applyAccountSelection([activeAccounts[0].id], { notifyAdjustment: false })
        return
      }
      if (activeAccounts.length > 1) {
        openAccountSelector()
        return
      }
    }
    setSubTab('compose')
  }

  const handleSubTabChange = (nextTab) => {
    if (nextTab === subTab) return
    if (nextTab === 'compose') {
      setSubTab('compose')
      return
    }
    if (nextTab === 'calendar') {
      if (isComposeDirty) {
        requestGuardedAction({ type: 'switch_calendar' })
        return
      }
      setSubTab('calendar')
      return
    }
    requestGuardedAction({ type: 'switch_records' })
  }

  const handleRescheduleTask = async (recordId, task, nextIso) => {
    if (!recordId || !task?.id || !nextIso) return false
    const parsedMs = Date.parse(nextIso)
    if (!Number.isFinite(parsedMs) || parsedMs < Date.now() - 60_000) {
      notify(t('calDropPastError'), true)
      return false
    }
    let ok = false
    await runOp(
      `reschedule:${recordId}:${task.id}`,
      async () => {
        await api.reschedulePublishTask(recordId, {
          taskId: task.id,
          scheduledAt: new Date(parsedMs).toISOString(),
          confirm: true,
        })
        ok = true
      },
      { recordId, taskId: task.id },
    )
    return ok
  }

  const handleQuickScheduleAt = (localDatetimeStr) => {
    setBatchDraft((prev) => ({
      ...prev,
      scheduleEnabled: true,
      scheduledAt: localDatetimeStr,
    }))
    setSubTab('compose')
  }

  const openRescheduleModal = (recordId, task) => {
    const raw = task?.effectiveRunAt || task?.scheduledAt
    const fallback = new Date(Date.now() + 60 * 60_000)
    const dt = raw && Number.isFinite(Date.parse(raw)) ? new Date(raw) : fallback
    setRescheduleInput(toLocalDatetimeInput(dt))
    setRescheduleError('')
    setRescheduleTarget({ recordId, task })
  }

  const overriddenAccountCount = useMemo(
    () => Object.keys(accountOverrides || {}).filter((id) => Object.keys(accountOverrides[id] || {}).length > 0).length,
    [accountOverrides],
  )

  const handleSyncBatchToAll = () => {
    if (overriddenAccountCount === 0) return
    setSyncAllConfirmOpen(true)
  }

  const handleOpenClearModal = async () => {
    setClearScope('finished')
    setClearModalOpen(true)
    setClearLoading(true)
    try {
      const res = await api.getPublishClearStats()
      setClearStats(res?.stats || null)
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setClearLoading(false)
    }
  }

  const handleConfirmClearRecords = () => {
    void runOp(
      'clear-publish-records',
      async () => {
        await api.clearPublishRecords({ scope: clearScope, confirm: true })
        setSelectedRecordId(null)
        setBatchSelectedIds(new Set())
        setBatchMode(false)
        setClearModalOpen(false)
      },
    )
  }

  const isClearingRecords = busyKey === 'clear-publish-records' || inflightKeys.has('clear-publish-records')

  const isConfirmPublishLoading = Boolean(
    confirmPublishTarget &&
    (inflightKeys.has(`confirm-publish:${confirmPublishTarget.recordId}:${confirmPublishTarget.task.id}`) ||
      (busyKey && busyKey.startsWith('confirm-publish:'))),
  )
  const isPublishingNowLoading = Boolean(
    confirmNowTarget &&
    (confirmNowTarget.mode === 'create'
      ? inflightKeys.has('publish-now:create') || busyKey === 'publish-now:create'
      : inflightKeys.has(`publish-now:${confirmNowTarget.recordId}:${confirmNowTarget.task.id}`) ||
        (busyKey && busyKey.startsWith('publish-now:'))),
  )
  const isDeletingDraftLoading = Boolean(
    deleteTargetId &&
    (inflightKeys.has(`delete:${deleteTargetId}`) || busyKey === `delete:${deleteTargetId}`),
  )

  useEffect(() => {
    if (!localMatrixEnabled && subTab === 'calendar') {
      setSubTab('compose')
    }
  }, [localMatrixEnabled, subTab])

  const selectedOfficialAccount = useMemo(() => {
    const officials = selectedAccounts.filter((a) => a?.runtimeKind === 'official_api')
    const locals = selectedAccounts.filter((a) => a?.runtimeKind !== 'official_api')
    if (officials.length === 0 || locals.length > 0) return null
    if (activeEditorTarget && activeEditorTarget !== 'batch') {
      return officials.find((a) => a.id === activeEditorTarget) || officials[0]
    }
    return officials[0]
  }, [selectedAccounts, activeEditorTarget])

  const creatorInfoReqIdRef = useRef(0)

  const fetchOfficialCreatorInfo = async (accountId) => {
    if (!accountId) return
    const reqId = creatorInfoReqIdRef.current + 1
    creatorInfoReqIdRef.current = reqId
    setOfficialCreatorLoading(true)
    setOfficialCreatorError('')
    setOfficialCreatorNeedsReconnect(false)
    try {
      const res = await api.getOfficialCreatorInfo(accountId)
      if (creatorInfoReqIdRef.current !== reqId) return
      setOfficialCreatorInfo(res?.creatorInfo || null)
    } catch (err) {
      if (creatorInfoReqIdRef.current !== reqId) return
      setOfficialCreatorInfo(null)
      setOfficialCreatorError(err instanceof Error ? err.message : t('errorOperation'))
      setOfficialCreatorNeedsReconnect(err?.code === 'needs-human-auth' || err?.details?.requiresReconnect === true)
    } finally {
      if (creatorInfoReqIdRef.current === reqId) {
        setOfficialCreatorLoading(false)
      }
    }
  }

  useEffect(() => {
    setOfficialOptions({ ...DEFAULT_OFFICIAL_TIKTOK_OPTIONS })
    setOfficialIsAigc(false)
    if (!effectiveActive || !selectedOfficialAccount?.id) {
      creatorInfoReqIdRef.current += 1
      setOfficialCreatorInfo(null)
      setOfficialCreatorError('')
      setOfficialCreatorNeedsReconnect(false)
      return
    }
    void fetchOfficialCreatorInfo(selectedOfficialAccount.id)
  }, [effectiveActive, selectedOfficialAccount?.id])

  useEffect(() => {
    setOfficialVideoDurationSec(null)
  }, [activeScopeVideoSha])

  const activeScopeImageCount = activeScopeMode === 'image'
    ? filterMediaForMode(activeScopeDraft.mediaItems, 'image').length
    : 0
  useEffect(() => {
    if (activeScopeImageCount === 0) {
      if (officialPhotoCoverIndex !== 0) setOfficialPhotoCoverIndex(0)
    } else if (officialPhotoCoverIndex >= activeScopeImageCount) {
      setOfficialPhotoCoverIndex(activeScopeImageCount - 1)
    }
  }, [activeScopeImageCount, officialPhotoCoverIndex])

  const activeOfficialTask = useMemo(() => {
    if (!activeOfficialRecordId) return null
    const rec = (publishRecords || []).find((r) => r?.id === activeOfficialRecordId)
    return rec?.tasks?.[0] || null
  }, [activeOfficialRecordId, publishRecords])

  const handleReconnectOfficial = () => {
    setOnboardingModalOpen(true)
  }

  const handlePublishOfficial = async () => {
    const officials = selectedAccounts.filter((a) => a?.runtimeKind === 'official_api')
    if (officials.length === 0 || officialSubmitting) return
    const primary = activeEditorTarget !== 'batch'
      ? (officials.find((a) => a.id === activeEditorTarget) || officials[0])
      : officials[0]
    const eff = resolveAccountEffectiveDraft(primary, batchDraft, accountOverrides)
    const isDirect = primary?.capabilities?.publish_direct === true
    const mode = eff.mode === 'image' ? 'image' : 'video'
    const compatibleMedia = filterMediaForMode(eff.mediaItems, mode)
    setOfficialSubmitting(true)
    try {
      const res = await api.publishNow({
        platform: 'tiktok',
        accountIds: officials.map((a) => a.id),
        mode,
        publishAction: isDirect ? 'publish' : 'platform_draft',
        title: mode === 'image' ? String(eff.title || '').trim() : '',
        caption: String(eff.caption || '').trim(),
        ...(mode === 'image' ? { description: String(eff.caption || '').trim(), photoCoverIndex: officialPhotoCoverIndex } : {}),
        mediaHashes: compatibleMedia.map((m) => m.sha256).filter(Boolean),
        tiktokOptions: {
          ...officialOptions,
          ...(isDirect ? { music_usage_confirmed: true } : {}),
        },
        isAigc: officialIsAigc,
        ...(mode === 'video' && officialVideoDurationSec ? { videoDurationSec: officialVideoDurationSec } : {}),
        confirm: true,
        async: true,
      })
      if (res?.record?.id) {
        setActiveOfficialRecordId(res.record.id)
      }
      await reloadAllAfterMutation()
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setOfficialSubmitting(false)
    }
  }

  const handleFilterChannelAccounts = (channel) => {
    const nextIds = selectedAccounts
      .filter((a) => (channel === 'official_api' ? a?.runtimeKind === 'official_api' : a?.runtimeKind !== 'official_api'))
      .map((a) => a.id)
    if (nextIds.length > 0) {
      setSelectedAccountIds(nextIds)
      setActiveEditorTarget('batch')
    }
  }

  return (
    <>
      <div className="omnimux-social-pub-subbar">
        <Tabs
          variant="pill"
          size="default"
          aria-label={t('tabPublish')}
          items={localMatrixEnabled ? [
            { id: 'calendar', label: t('pubSubTabCalendar') },
            { id: 'compose', label: t('pubSubTabCompose') },
            { id: 'records', label: t('pubSubTabRecords') },
          ] : [
            { id: 'compose', label: t('pubSubTabCompose') },
            { id: 'records', label: t('pubSubTabRecords') },
          ]}
          activeId={subTab}
          onChange={handleSubTabChange}
        />
      </div>

      {!localMatrixEnabled && subTab === 'compose' && activeAccounts.length === 0 ? (
        <div className="omnimux-social-official-onboarding" data-official-onboarding="true">
          <h2 className="omnimux-social-official-onboarding-title">{t('officialOnboardingTitle')}</h2>
          <p className="omnimux-social-subline">{t('officialOnboardingDesc')}</p>
          <div className="omnimux-social-official-cap-row">
            <Badge variant="neutral">{t('officialCapDirectPost')}</Badge>
            <Badge variant="neutral">{t('officialCapInboxDraft')}</Badge>
            <Badge variant="neutral">{t('officialCapBasicProfile')}</Badge>
          </div>
          <Button
            variant="primary"
            size="sm"
            data-onboarding-connect-btn="true"
            onClick={() => setOnboardingModalOpen(true)}
          >
            {t('officialConnectBtn')}
          </Button>
          <span className="omnimux-social-official-attribution">{t('officialAttribution')}</span>
        </div>
      ) : subTab === 'calendar' && localMatrixEnabled ? (
        <ContentCalendar
          publishRecords={publishRecords}
          analyticsHeatmap={analyticsHeatmap}
          onSelectRecord={(rec) => setSelectedRecordId(rec.id)}
          onRescheduleTask={handleRescheduleTask}
          onQuickScheduleAt={handleQuickScheduleAt}
          onNewCompose={handleOpenComposeEntry}
          onNotify={notify}
          t={t}
        />
      ) : subTab === 'compose' ? (
        <PublishComposer
          active={effectiveActive}
          selectedAccounts={selectedAccounts}
          activeEditorTarget={activeEditorTarget}
          onSelectEditorTarget={handleSelectEditorTarget}
          onOpenAccountDrawer={openAccountSelector}
          onRemoveAccount={handleRemoveAccount}
          batchDraft={batchDraft}
          accountOverrides={accountOverrides}
          onUpdateActiveDraft={handleUpdateActiveDraft}
          onSyncBatchToAll={handleSyncBatchToAll}
          onResetAccountOverride={(id) => {
            draftEpochRef.current += 1
            setUploadingMedia(false)
            setUploadingCover(false)
            setAccountOverrides((prev) => {
              if (!(id in prev)) return prev
              const next = { ...prev }
              delete next[id]
              return next
            })
          }}
          onStageLocalPaths={handleStageLocalPaths}
          onUploadWebFiles={handleUploadWebFiles}
          onOpenAssetLibrary={(purpose, mediaKind, targetScope, libraryScope = 'local') => {
            setAssetPickerRequest({
              purpose,
              mediaKind,
              targetScope,
              libraryScope: libraryScope === 'cloud' ? 'cloud' : 'local',
            })
          }}
          onStageCoverLocalPath={handleStageCoverLocalPath}
          onUploadCoverFile={handleUploadCoverFile}
          onRemoveCover={(targetScope) => {
            handleUpdateActiveDraft({ customCover: null }, targetScope)
          }}
          onOpenCoverCrop={(payload, targetScope) => {
            if (!payload?.cover) return
            const imageSrc = payload.cover.previewUrl || (payload.cover.sha256 ? api.publishMediaUrl(payload.cover.sha256) : '')
            if (!imageSrc) return
            setCoverCropTarget({
              imageSrc,
              fileName: payload.cover.fileName || 'cover-cropped.jpg',
              targetScope,
            })
          }}
          onOpenVideoFrameCapture={(videoItem, targetScope) => {
            if (!videoItem) return
            const videoUrl = videoItem.previewUrl || (videoItem.sha256 ? api.publishMediaUrl(videoItem.sha256) : '')
            if (!videoUrl) return
            setFrameCaptureTarget({
              videoUrl,
              fileName: videoItem.fileName ? `${videoItem.fileName.replace(/\.[^.]+$/, '')}-cover.jpg` : 'video-frame-cover.jpg',
              targetScope,
            })
          }}
          onRetryAutoCover={(videoItem, targetScope) => {
            if (!videoItem?.sha256) return
            handleUpdateActiveDraft({ autoCover: null }, targetScope)
            setAutoCoverRetryNonce((n) => n + 1)
          }}
          onRemoveMediaItem={handleRemoveMediaItem}
          onMoveMediaItem={handleMoveMediaItem}
          uploadingMedia={uploadingMedia}
          uploadingCover={uploadingCover}
          autoCoverState={autoCoverState}
          onNotify={notify}
          onOpenAccounts={onOpenAccounts ? () => requestGuardedAction({ type: 'open_accounts' }) : undefined}
          onLaunchAccount={(accountId) => void handleOpenPublishTarget(accountId, `launch-acc:${accountId}`)}
          onCancel={() => requestGuardedAction({ type: 'cancel' })}
          onSaveDraft={handleCreateDraft}
          onFilterChannelAccounts={handleFilterChannelAccounts}
          onPublishOfficial={() => void handlePublishOfficial()}
          officialState={{
            creatorInfo: officialCreatorInfo,
            creatorLoading: officialCreatorLoading,
            creatorError: officialCreatorError,
            creatorRequiresReconnect: officialCreatorNeedsReconnect,
            onRefreshCreatorInfo: () => void fetchOfficialCreatorInfo(selectedOfficialAccount?.id),
            onReconnectAccount: () => void handleReconnectOfficial(),
            tiktokOptions: officialOptions,
            onPatchOptions: (patch) => setOfficialOptions((prev) => ({ ...prev, ...patch })),
            isAigc: officialIsAigc,
            onToggleAigc: setOfficialIsAigc,
            photoCoverIndex: officialPhotoCoverIndex,
            onSelectPhotoCover: setOfficialPhotoCoverIndex,
            videoDurationSec: officialVideoDurationSec,
            onVideoDuration: setOfficialVideoDurationSec,
            submitting: officialSubmitting,
            activeTask: activeOfficialTask,
            onPublishAnother: () => {
              setActiveOfficialRecordId(null)
              setOfficialOptions({ ...DEFAULT_OFFICIAL_TIKTOK_OPTIONS })
              setOfficialIsAigc(false)
              setOfficialPhotoCoverIndex(0)
              setOfficialVideoDurationSec(null)
              handleUpdateActiveDraft({ title: '', caption: '', mediaItems: [] }, 'batch')
            },
          }}
          onSchedulePublish={() => {
            const groups = buildSubmissionGroups(selectedAccounts, batchDraft, accountOverrides)
            if (groups.length === 0) return
            const rawStart = batchDraft?.scheduledAt || ''
            const parsedStart = Date.parse(rawStart)
            if (!Number.isFinite(parsedStart)) {
              notify(t('errorOperation'), true)
              return
            }
            const stagger = Math.max(0, Math.min(240, Number(batchDraft?.staggerMinutes) || 0))
            const jitter = Math.max(0, Math.min(60, Number(batchDraft?.jitterMinutes) || 0))
            void runOp(
              'schedule-publish:create',
              async () => {
                let offsetAccounts = 0
                await submitGroupsSequentially(groups, (group) => {
                  const startIso = new Date(parsedStart + offsetAccounts * stagger * 60_000).toISOString()
                  offsetAccounts += group.accountIds.length
                  return api.schedulePublish({
                    ...group.payload,
                    accountIds: group.accountIds,
                    scheduledAt: startIso,
                    staggerMinutes: stagger,
                    jitterMinutes: jitter,
                    confirm: true,
                  })
                })
              },
              {
                onSettledSuccess: () => {
                  resetDraftForm({ toRecords: false })
                  setSubTab('records')
                },
              },
            )
          }}
          onPublishNow={() => {
            const groups = buildSubmissionGroups(selectedAccounts, batchDraft, accountOverrides)
            if (groups.length === 0) return
            const platformLabels = [...new Set(groups.map((g) => resolvePlatformInfo(g.platform).label))]
            const visibilityLabels = [...new Set(groups.map((g) => t(VISIBILITY_LABEL_KEY[g.payload.visibility] || 'pubVisPublic')))]
            const executionLabels = [...new Set(groups.map((g) => (g.payload.headless ? t('pubHeadlessOn') : t('pubHeadlessOff'))))]
            const listSep = t('pubListSeparator')
            setConfirmNowTarget({
              mode: 'create',
              groups,
              summary: {
                platformLabel: platformLabels.join(listSep),
                handles: selectedAccounts.map((acc) => resolveAccountDisplayName(acc, t)).join(listSep),
                visibilityLabel: visibilityLabels.join(listSep),
                executionLabel: executionLabels.join(listSep),
              },
            })
          }}
          canSubmit={canCreate}
          busyKey={busyKey}
          analyticsHeatmap={analyticsHeatmap}
          totalActiveAccounts={activeAccounts.length}
          allActiveAccounts={activeAccounts}
          onQuickSelectGroup={(groupName) => {
            if (groupName === 'all') {
              const allIds = activeAccounts.map((a) => a.id)
              if (allIds.length > 0) applyAccountSelection(allIds, { notifyAdjustment: false })
              return
            }
            const groupIds = activeAccounts
              .filter((a) => String(a?.group ?? a?.groupName ?? '').trim() === groupName)
              .map((a) => a.id)
            if (groupIds.length > 0) applyAccountSelection(groupIds, { notifyAdjustment: false })
          }}
          t={t}
        />
      ) : (
        <>
          {batchMode ? (
            <div
              className="omnimux-social-pub-batch-bar"
              role="toolbar"
              data-pub-batch-bar="true"
              aria-label={t('pubBatchModeBtn')}
            >
              <div className="omnimux-social-pub-batch-left">
                <div className="omnimux-social-pub-batch-select-all">
                  <SelectionCheckbox
                    checked={allSelectableSelected ? true : someSelectableSelected ? 'mixed' : false}
                    disabled={selectableRecords.length === 0 || isBatchDeleting}
                    label={t('pubBatchSelectAll')}
                    dataProps={{ 'data-pub-select-all': 'true' }}
                    onToggle={handleToggleSelectAllRecords}
                  />
                  <span className="omnimux-social-pub-batch-count" data-pub-selected-count="true">
                    {t('pubBatchSelectedCount').replace('{n}', String(visibleBatchSelectedIds.length))}
                  </span>
                </div>
                {hasActiveFilters && (
                  <>
                    <span className="omnimux-social-batch-divider" aria-hidden="true" />
                    <span className="omnimux-social-muted-tag omnimux-social-table-num">
                      {`${filteredRecords.length}/${publishRecords.length}`}
                    </span>
                    <Button variant="ghost" size="xs" disabled={isBatchDeleting} onClick={clearRecordFilters}>
                      {t('clearFilters')}
                    </Button>
                  </>
                )}
                <span className="omnimux-social-batch-divider" aria-hidden="true" />
                <Button
                  variant="ghost"
                  size="sm"
                  staticScale
                  className="omnimux-social-pub-batch-delete-btn"
                  data-pub-batch-delete="true"
                  disabled={visibleBatchSelectedIds.length === 0 || isBatchDeleting}
                  loading={isBatchDeleting}
                  leadingIcon={<IconTrashOutline16 size={14} />}
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  {t('pubBatchDeleteBtn')}
                </Button>
              </div>
              <Button
                variant="ghost"
                size="sm"
                staticScale
                data-pub-batch-cancel="true"
                disabled={isBatchDeleting}
                leadingIcon={<IconCloseOutline16 size={14} />}
                onClick={exitBatchMode}
              >
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <FilterBar
              className="omnimux-social-filterbar"
              search={
                <SearchField
                  value={search}
                  placeholder={t('pubSearchPlaceholder')}
                  onValueChange={setSearch}
                />
              }
              filters={
                <>
                  <DropdownSelect
                    prefix={t('filterPrefixPlatform')}
                    value={platformFilter}
                    options={platformOptions}
                    onChange={setPlatformFilter}
                    aria-label={t('colPlatform')}
                  />
                  <DropdownSelect
                    prefix={t('filterPrefixStatus')}
                    value={statusFilter}
                    options={statusOptions}
                    onChange={setStatusFilter}
                    aria-label={t('colStatus')}
                  />
                </>
              }
              actions={
                <div className="omnimux-social-row">
                  <Button
                    variant="outline"
                    size="sm"
                    data-pub-notify-open="true"
                    onClick={() => void openNotifyModal()}
                  >
                    {t('pubNotifySettingsBtn')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    data-pub-clear-open="true"
                    disabled={publishRecords.length === 0}
                    onClick={() => void handleOpenClearModal()}
                  >
                    {t('pubClearBtn')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-pub-batch-enter="true"
                    disabled={filteredRecords.length === 0}
                    onClick={enterBatchMode}
                  >
                    {t('pubBatchModeBtn')}
                  </Button>
                  <Button variant="primary" size="sm" onClick={handleOpenComposeEntry}>
                    {t('pubAddDraft')}
                  </Button>
                </div>
              }
            />
          )}

          {!batchMode && (scheduleCounts.scheduled > 0 || scheduleCounts.paused > 0) && (
            <div className="omnimux-social-sched-banner" data-schedule-banner="true">
              <span>
                {t('pubScheduleBannerText')
                  .replace('{scheduled}', String(scheduleCounts.scheduled))
                  .replace('{paused}', String(scheduleCounts.paused))}
              </span>
              <div className="omnimux-social-row">
                {scheduleCounts.scheduled > 0 && (
                  <Button
                    variant="danger"
                    size="xs"
                    data-emergency-pause-open="true"
                    onClick={() => setEmergencyPauseConfirmOpen(true)}
                  >
                    {t('pubEmergencyPauseBtn')}
                  </Button>
                )}
                {scheduleCounts.paused > 0 && (
                  <Button
                    variant="outline"
                    size="xs"
                    data-resume-all-paused="true"
                    onClick={() => void runOp('resume-all-paused', () => api.resumePausedPublish({ confirm: true }))}
                  >
                    {t('pubResumeAllPausedBtn')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {filteredRecords.length === 0 ? (
            publishRecords.length > 0 && hasActiveFilters ? (
              <EmptyState
                title={t('filteredEmptyTitle')}
                description={t('filteredEmptyDesc')}
                action={
                  <Button variant="outline" size="sm" onClick={clearRecordFilters}>
                    {t('clearFilters')}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={t('pubEmptyTitle')}
                description={t('pubEmptyDesc')}
                action={
                  <Button variant="primary" size="sm" onClick={handleOpenComposeEntry}>
                    {t('pubAddDraft')}
                  </Button>
                }
              />
            )
          ) : (
            <>
              <PublishRecordList
                records={pagedRecords}
                inflightKeys={inflightKeys}
                busyKey={busyKey}
                busyRecordIds={busyRecordIds}
                busyTaskIds={busyTaskIds}
                batchMode={batchMode}
                batchBusy={isBatchDeleting}
                selectedIds={batchSelectedIds}
                onToggleSelect={handleToggleRecordSelect}
                t={t}
                onInspect={(rec) => setSelectedRecordId(rec.id)}
                onEditRecord={(rec) => requestGuardedAction({ type: 'edit', record: rec })}
                onReuseRecord={(rec) => requestGuardedAction({ type: 'reuse', record: rec })}
                onPreflight={(recId, body, opKey) => runOp(opKey, () => api.preflightPublish(recId, body), { recordId: recId, taskId: body?.taskId })}
                onInject={(recId, body, opKey) => runOp(opKey, () => api.injectPublish(recId, body), { recordId: recId, taskId: body?.taskId })}
                onConfirmPublish={(recordId, task) => setConfirmPublishTarget({ recordId, task })}
                onPublishNow={(rec, task) => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
                onCancelTask={(recId, task) => runOp(`cancel:${recId}:${task.id}`, () => api.cancelPublishTask(recId, { taskId: task.id }))}
                onOpenWindow={(accountId, opKey, recId, taskId) => void handleOpenPublishTarget(accountId, opKey, recId, taskId)}
                onRetry={(recId, body, opKey) => runOp(opKey, () => api.retryPublishTask(recId, { ...body, confirm: true }), { recordId: recId, taskId: body?.taskId })}
                onVerifyUncertain={(recordId, task) => {
                  setVerifyReason('')
                  setVerifyTarget({ recordId, task })
                }}
                onPauseSchedule={(recId, task) => void runOp(`pause:${recId}:${task.id}`, () => api.emergencyPausePublish({ recordId: recId, accountId: task.accountId, confirm: true }))}
                onResumeSchedule={(recId, task) => void runOp(`resume:${recId}:${task.id}`, () => api.resumePausedPublish({ recordId: recId, accountId: task.accountId, confirm: true }))}
                onDelete={(recId) => setDeleteTargetId(recId)}
              />
              <PaginationBar
                total={filteredRecords.length}
                page={safeRecordPage}
                pageSize={recordPageSize}
                onPageChange={setRecordPage}
                onPageSizeChange={(nextSize) => {
                  setRecordPageSize(nextSize)
                  setRecordPage(1)
                }}
                t={t}
                dataScope="publish-records"
              />
            </>
          )}
        </>
      )}

      <PublishAccountSelectorDrawer
        open={accountDrawerOpen}
        active={effectiveActive}
        accounts={accounts}
        initialSelectedIds={selectedAccountIds}
        onClose={() => setAccountDrawerOpen(false)}
        onConfirm={handleConfirmAccountSelection}
        onOpenAccounts={onOpenAccounts ? () => requestGuardedAction({ type: 'open_accounts' }) : undefined}
        onQuickAction={(acc, kind) => {
          if (kind === 'resume') {
            void runOp(`resume-acc:${acc.id}`, () => api.updateAccount(acc.id, { status: 'active' }))
          } else {
            void runOp(`launch-acc:${acc.id}`, () => api.launchAccountBrowser(acc.id))
          }
        }}
        t={t}
      />

      <PublishAssetLibraryModal
        open={Boolean(assetPickerRequest)}
        mediaKind={assetPickerRequest?.mediaKind || 'image'}
        purpose={assetPickerRequest?.purpose || 'media'}
        initialLibraryScope={assetPickerRequest?.libraryScope || 'local'}
        alreadyKeys={(() => {
          if (!assetPickerRequest) return []
          const acc = assetPickerRequest.targetScope !== 'batch'
            ? selectedAccounts.find((a) => a.id === assetPickerRequest.targetScope)
            : null
          const eff = acc ? resolveAccountEffectiveDraft(acc, batchDraft, accountOverrides) : batchDraft
          if (assetPickerRequest.purpose === 'cover') {
            return [
              eff.customCover?.fileName,
              eff.customCover?.cloudAssetId ? `cloud:${eff.customCover.cloudAssetId}` : null,
            ].filter(Boolean)
          }
          const keys = []
          for (const m of eff.mediaItems || []) {
            if (m?.fileName) keys.push(m.fileName)
            if (m?.cloudAssetId) keys.push(`cloud:${m.cloudAssetId}`)
          }
          return keys
        })()}
        onClose={() => setAssetPickerRequest(null)}
        onConfirmItems={handleConfirmAssetLibraryItems}
        t={t}
      />

      <CoverCropModal
        open={Boolean(coverCropTarget)}
        imageSrc={coverCropTarget?.imageSrc || ''}
        fileName={coverCropTarget?.fileName || 'cover-cropped.jpg'}
        busy={uploadingCover}
        onClose={() => setCoverCropTarget(null)}
        onApplyCrop={async (result) => {
          if (!result?.file || !coverCropTarget) return false
          return handleUploadCoverFile(result.file, coverCropTarget.targetScope, {
            width: result.width,
            height: result.height,
          })
        }}
        onError={(msg) => notify(msg, true)}
        t={t}
      />

      <VideoFrameCaptureModal
        open={Boolean(frameCaptureTarget)}
        videoUrl={frameCaptureTarget?.videoUrl || ''}
        fileName={frameCaptureTarget?.fileName || 'video-frame-cover.jpg'}
        busy={uploadingCover}
        onClose={() => setFrameCaptureTarget(null)}
        onConfirmFrame={async (result) => {
          if (!result?.file || !frameCaptureTarget) return false
          return handleUploadCoverFile(result.file, frameCaptureTarget.targetScope, {
            width: result.width,
            height: result.height,
          })
        }}
        onError={(msg) => notify(msg, true)}
        t={t}
      />

      <PublishRecordDrawer
        record={selectedRecord}
        inflightKeys={inflightKeys}
        busyKey={busyKey}
        busyRecordIds={busyRecordIds}
        busyTaskIds={busyTaskIds}
        t={t}
        onClose={() => setSelectedRecordId(null)}
        onEditRecord={(rec) => requestGuardedAction({ type: 'edit', record: rec })}
        onReuseRecord={(rec) => requestGuardedAction({ type: 'reuse', record: rec })}
        onPreflight={(recId, body, opKey) => runOp(opKey, () => api.preflightPublish(recId, body), { recordId: recId, taskId: body?.taskId })}
        onInject={(recId, body, opKey) => runOp(opKey, () => api.injectPublish(recId, body), { recordId: recId, taskId: body?.taskId })}
        onConfirmPublish={(recordId, task) => setConfirmPublishTarget({ recordId, task })}
        onPublishNow={(rec, task) => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
        onCancelTask={(recId, task) => runOp(`cancel:${recId}:${task.id}`, () => api.cancelPublishTask(recId, { taskId: task.id }))}
        onOpenWindow={(accountId, opKey, recId, taskId) => void handleOpenPublishTarget(accountId, opKey, recId, taskId)}
        onRetry={(recId, body, opKey) => runOp(opKey, () => api.retryPublishTask(recId, { ...body, confirm: true }), { recordId: recId, taskId: body?.taskId })}
        onVerifyUncertain={(recordId, task) => {
          setVerifyReason('')
          setVerifyTarget({ recordId, task })
        }}
        onOpenManager={(recId, task) => void runOp(`mgr:${recId}:${task.id}`, () => api.openPostManager(recId, { taskId: task.id }))}
        onPauseSchedule={(recId, task) => void runOp(`pause:${recId}:${task.id}`, () => api.emergencyPausePublish({ recordId: recId, accountId: task.accountId, confirm: true }))}
        onResumeSchedule={(recId, task) => void runOp(`resume:${recId}:${task.id}`, () => api.resumePausedPublish({ recordId: recId, accountId: task.accountId, confirm: true }))}
        onRescheduleTaskRequest={openRescheduleModal}
        onDelete={(recId) => setDeleteTargetId(recId)}
      />

      <ModalDialog
        open={Boolean(rescheduleTarget)}
        onClose={() => setRescheduleTarget(null)}
        title={t('calRescheduleTitle')}
        closeLabel={t('close')}
        footer={(
          <div className="omnimux-social-row">
            <Button variant="secondary" size="sm" disabled={rescheduleSaving} onClick={() => setRescheduleTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={rescheduleSaving}
              disabled={rescheduleSaving}
              data-reschedule-confirm="true"
              onClick={async () => {
                if (!rescheduleTarget || rescheduleSaving) return
                const parsedMs = Date.parse(rescheduleInput)
                if (!Number.isFinite(parsedMs) || parsedMs < Date.now() - 60_000) {
                  setRescheduleError(t('calDropPastError'))
                  return
                }
                setRescheduleSaving(true)
                try {
                  const ok = await handleRescheduleTask(
                    rescheduleTarget.recordId,
                    rescheduleTarget.task,
                    new Date(parsedMs).toISOString(),
                  )
                  if (ok) setRescheduleTarget(null)
                } finally {
                  setRescheduleSaving(false)
                }
              }}
            >
              {t('calRescheduleConfirm')}
            </Button>
          </div>
        )}
      >
        <div className="omnimux-social-field-group" data-reschedule-modal="true">
          <InputField
            label={t('pubScheduleStartLabel')}
            type="datetime-local"
            value={rescheduleInput}
            error={rescheduleError || undefined}
            onChange={(e) => {
              setRescheduleInput(e.target.value)
              if (rescheduleError) setRescheduleError('')
            }}
          />
        </div>
      </ModalDialog>

      <ConfirmModal
        open={emergencyPauseConfirmOpen}
        onClose={() => setEmergencyPauseConfirmOpen(false)}
        title={t('pubEmergencyPauseTitle')}
        message={t('pubEmergencyPauseDesc')}
        confirmVariant="danger"
        confirmLabel={t('pubEmergencyPauseBtn')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          setEmergencyPauseConfirmOpen(false)
          void runOp('emergency-pause-all', () => api.emergencyPausePublish({ confirm: true }))
        }}
      />

      <ModalDialog
        open={notifyModalOpen}
        onClose={() => { if (!notifySaving) setNotifyModalOpen(false) }}
        title={t('pubNotifyModalTitle')}
        closeLabel={t('close')}
        footer={(
          <div className="omnimux-social-row">
            <Button variant="outline" size="sm" loading={notifyTesting} disabled={notifySaving} onClick={() => void handleSendTestNotify()}>
              {t('pubNotifyTestBtn')}
            </Button>
            <Button variant="secondary" size="sm" disabled={notifySaving} onClick={() => setNotifyModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" size="sm" loading={notifySaving} onClick={() => void handleSaveNotifyConfig()}>
              {t('pubNotifySaveBtn')}
            </Button>
          </div>
        )}
      >
        <div className="omnimux-social-notify-form" data-notify-modal="true">
          <label className="omnimux-social-notify-toggle">
            <span>{t('pubNotifyDesktopLabel')}</span>
            <input
              type="checkbox"
              checked={Boolean(notifyConfig.desktopEnabled)}
              onChange={(e) => setNotifyConfig((prev) => ({ ...prev, desktopEnabled: e.target.checked }))}
            />
          </label>
          <label className="omnimux-social-notify-toggle">
            <span>{t('pubNotifyOnSuccessLabel')}</span>
            <input
              type="checkbox"
              checked={Boolean(notifyConfig.notifyOnSuccess)}
              onChange={(e) => setNotifyConfig((prev) => ({ ...prev, notifyOnSuccess: e.target.checked }))}
            />
          </label>
          <div className="omnimux-social-field-group">
            <InputField
              label={t('pubNotifyWebhookUrlLabel')}
              type="url"
              placeholder={t('pubNotifyWebhookUrlPlaceholder')}
              value={notifyWebhookUrl}
              onChange={(e) => {
                setNotifyWebhookUrl(e.target.value)
                if (e.target.value) setNotifyClearUrl(false)
              }}
            />
            {notifyConfig.hasWebhookUrl && !notifyClearUrl && (
              <div className="omnimux-social-row">
                <span className="omnimux-social-subline">
                  {t('pubNotifyWebhookConfigured').replace('{masked}', notifyConfig.webhookUrlMasked || notifyConfig.webhookHost || '')}
                </span>
                <Button variant="ghost" size="xs" onClick={() => setNotifyClearUrl(true)}>
                  {t('pubNotifyWebhookClearBtn')}
                </Button>
              </div>
            )}
          </div>
          <div className="omnimux-social-field-group">
            <InputField
              label={t('pubNotifyWebhookSecretLabel')}
              type="password"
              placeholder={t('pubNotifyWebhookSecretPlaceholder')}
              value={notifyWebhookSecret}
              onChange={(e) => {
                setNotifyWebhookSecret(e.target.value)
                if (e.target.value) setNotifyClearSecret(false)
              }}
            />
            {notifyConfig.hasWebhookSecret && !notifyClearSecret && (
              <div className="omnimux-social-row">
                <span className="omnimux-social-subline">{t('pubNotifySecretSavedHint')}</span>
                <Button variant="ghost" size="xs" onClick={() => setNotifyClearSecret(true)}>
                  {t('pubNotifySecretClearBtn')}
                </Button>
              </div>
            )}
          </div>
          {Array.isArray(notifyConfig.recentReceipts) && notifyConfig.recentReceipts.length > 0 && (
            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('pubNotifyReceiptsTitle')}</span>
              <div className="omnimux-social-notify-receipts">
                {notifyConfig.recentReceipts.slice(0, 6).map((rc, idx) => (
                  <div key={`${rc.at || idx}-${idx}`} className="omnimux-social-notify-receipt-row">
                    <span>{`${rc.channel || ''}${rc.host ? ` ${rc.host}` : ''} ${rc.eventType || ''}`}</span>
                    <span className="omnimux-social-muted-tag">
                      {rc.skipped ? t('pubNotifyReceiptSkipped') : rc.ok ? t('pubNotifyReceiptOk') : (rc.error || t('pubNotifyReceiptFail'))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(confirmPublishTarget)}
        onClose={() => setConfirmPublishTarget(null)}
        title={t('pubConfirmModalTitle')}
        confirmLabel={t('pubConfirmBtn')}
        cancelLabel={t('cancel')}
        confirmVariant="primary"
        confirmLoading={isConfirmPublishLoading}
        onConfirm={() => {
          const target = confirmPublishTarget
          if (!target) return
          void runOp(
            `confirm-publish:${target.recordId}:${target.task.id}`,
            async () => {
              await api.confirmPublish(target.recordId, { taskId: target.task.id, confirm: true })
            },
            {
              recordId: target.recordId,
              taskId: target.task.id,
              onSettledSuccess: () => setConfirmPublishTarget(null),
            },
          )
        }}
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-subline">{t('pubConfirmModalDesc')}</div>
          {confirmPublishTarget && (
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('colAccount')}</span>
              <span className="omnimux-social-kv-v">{confirmPublishTarget.task.handle}</span>
            </div>
          )}
        </div>
      </ConfirmModal>

      <ConfirmModal
        open={Boolean(deviceForceSwitchTarget)}
        onClose={() => setDeviceForceSwitchTarget(null)}
        title={t('deviceForceSwitchTitle')}
        message={t('deviceForceSwitchDesc').replace(
          '{name}',
          accounts.find((a) => a.id === deviceForceSwitchTarget?.details?.currentAccountId)?.handle ||
            t('deviceStatusBusy'),
        )}
        confirmVariant="primary"
        confirmLabel={t('deviceForceSwitchBtn')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          const target = deviceForceSwitchTarget
          setDeviceForceSwitchTarget(null)
          if (target) {
            void handleOpenPublishTarget(target.accountId, target.opKey, target.recId, target.taskId, true)
          }
        }}
      />

      <ConfirmModal
        open={Boolean(confirmNowTarget)}
        onClose={() => setConfirmNowTarget(null)}
        title={t('pubNowModalTitle')}
        confirmLabel={t('pubNowBtn')}
        cancelLabel={t('cancel')}
        confirmVariant="primary"
        confirmLoading={isPublishingNowLoading}
        onConfirm={() => {
          const target = confirmNowTarget
          if (!target) return
          const opKey = target.mode === 'create'
            ? 'publish-now:create'
            : `publish-now:${target.recordId}:${target.task.id}`
          void runOp(
            opKey,
            async () => {
              if (target.mode === 'create') {
                await submitGroupsSequentially(
                  target.groups || [],
                  (group) => api.publishNow({ ...group.payload, accountIds: group.accountIds, confirm: true }),
                )
              } else {
                await api.publishRecordNow(target.recordId, {
                  taskId: target.task.id,
                  confirm: true,
                  headless: target.record?.headless !== false,
                  autoClose: target.record?.autoClose !== false,
                })
              }
            },
            {
              recordId: target.mode === 'record' ? target.recordId : null,
              taskId: target.mode === 'record' ? target.task?.id : null,
              onSettledSuccess: () => {
                if (target.mode === 'create') {
                  resetDraftForm({ toRecords: false })
                  setSubTab('records')
                }
                setConfirmNowTarget(null)
              },
            },
          )
        }}
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-subline">{t('pubNowModalDesc')}</div>
          {confirmNowTarget?.summary && (
            <>
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubSummaryPlatform')}</span>
                <span className="omnimux-social-kv-v">{confirmNowTarget.summary.platformLabel}</span>
              </div>
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubSummaryAccounts')}</span>
                <span className="omnimux-social-kv-v">{confirmNowTarget.summary.handles}</span>
              </div>
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubSummaryVisibility')}</span>
                <span className="omnimux-social-kv-v">{confirmNowTarget.summary.visibilityLabel}</span>
              </div>
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubSummaryMode')}</span>
                <span className="omnimux-social-kv-v">{confirmNowTarget.summary.executionLabel}</span>
              </div>
            </>
          )}
          {confirmNowTarget?.task && (
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('colAccount')}</span>
              <span className="omnimux-social-kv-v">{confirmNowTarget.task.handle}</span>
            </div>
          )}
        </div>
      </ConfirmModal>

      <ModalDialog
        open={Boolean(verifyTarget)}
        onClose={() => { if (busyKey !== 'verify-uncertain') setVerifyTarget(null) }}
        title={t('pubVerifyModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'verify-uncertain'} onClick={() => setVerifyTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              disabled={busyKey === 'verify-uncertain'}
              loading={busyKey === 'verify-uncertain'}
              onClick={() => {
                const target = verifyTarget
                if (!target) return
                void runOp(
                  'verify-uncertain',
                  async () => {
                    await api.resolveUncertainPublish(target.recordId, {
                      taskId: target.task.id,
                      resolution: 'confirmed_not_published',
                      reason: verifyReason.trim(),
                      confirm: true,
                    })
                  },
                  {
                    recordId: target.recordId,
                    taskId: target.task.id,
                    onSettledSuccess: () => setVerifyTarget(null),
                  },
                )
              }}
            >
              {t('pubConfirmNotPublished')}
            </Button>
            <Button
              variant="primary"
              disabled={busyKey === 'verify-uncertain'}
              loading={busyKey === 'verify-uncertain'}
              onClick={() => {
                const target = verifyTarget
                if (!target) return
                void runOp(
                  'verify-uncertain',
                  async () => {
                    await api.resolveUncertainPublish(target.recordId, {
                      taskId: target.task.id,
                      resolution: 'confirmed_published',
                      reason: verifyReason.trim(),
                      confirm: true,
                    })
                  },
                  {
                    recordId: target.recordId,
                    taskId: target.task.id,
                    onSettledSuccess: () => setVerifyTarget(null),
                  },
                )
              }}
            >
              {t('pubConfirmPublished')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-subline">{t('pubVerifyModalDesc')}</div>
          <InputField
            label={t('pubVerifyReasonLabel')}
            value={verifyReason}
            onChange={(e) => setVerifyReason(e.target.value)}
          />
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(deleteTargetId)}
        onClose={() => setDeleteTargetId(null)}
        title={t('pubDeleteModalTitle')}
        message={t('pubConfirmDeleteDesc')}
        confirmVariant="danger"
        confirmLabel={t('pubDeleteConfirmBtn')}
        cancelLabel={t('cancel')}
        confirmLoading={isDeletingDraftLoading}
        onConfirm={() => {
          const id = deleteTargetId
          if (!id) return
          void runOp(
            `delete:${id}`,
            async () => {
              await api.deletePublishRecord(id, true)
            },
            {
              recordId: id,
              onSettledSuccess: () => {
                setDeleteTargetId(null)
                setSelectedRecordId((prev) => (prev === id ? null : prev))
              },
            },
          )
        }}
      />

      <ModalDialog
        open={clearModalOpen}
        onClose={() => { if (!isClearingRecords) setClearModalOpen(false) }}
        title={t('pubClearModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={isClearingRecords} onClick={() => setClearModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              data-pub-clear-confirm="true"
              disabled={isClearingRecords || clearLoading || Number(clearStats?.[clearScope] ?? 0) === 0}
              loading={isClearingRecords}
              onClick={handleConfirmClearRecords}
            >
              {t('pubClearConfirmBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-subline">{t('pubClearModalDesc')}</div>
        <div className="omnimux-social-clear-scope-list" data-pub-clear-modal="true" role="radiogroup" aria-label={t('pubClearModalTitle')}>
          {[
            { id: 'finished', label: t('pubClearScopeFinished'), count: clearStats?.finished ?? 0 },
            { id: 'failed', label: t('pubClearScopeFailed'), count: clearStats?.failed ?? 0 },
            { id: 'all_removable', label: t('pubClearScopeAll'), count: clearStats?.all_removable ?? 0 },
          ].map((opt) => (
            <label
              key={opt.id}
              className="omnimux-social-clear-scope-item"
              data-active={clearScope === opt.id ? 'true' : 'false'}
              data-clear-scope={opt.id}
            >
              <span className="omnimux-social-clear-scope-main">
                <input
                  type="radio"
                  name="omx-pub-clear-scope"
                  value={opt.id}
                  checked={clearScope === opt.id}
                  onChange={() => setClearScope(opt.id)}
                />
                <span>{opt.label}</span>
              </span>
              <span className="omnimux-social-muted-tag omnimux-social-table-num">{clearLoading ? '…' : opt.count}</span>
            </label>
          ))}
        </div>
        {clearStats && (
          <div className="omnimux-social-clear-protected-note">
            {t('pubClearProtectedNote')
              .replace('{active}', String(clearStats.protectedActive ?? 0))
              .replace('{uncertain}', String(clearStats.protectedUncertain ?? 0))}
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={batchDeleteOpen}
        onClose={() => { if (!isBatchDeleting) setBatchDeleteOpen(false) }}
        title={t('pubBatchDeleteModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={isBatchDeleting} onClick={() => setBatchDeleteOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              data-pub-batch-confirm-delete="true"
              loading={isBatchDeleting}
              onClick={handleConfirmBatchDelete}
            >
              {t('pubBatchDeleteConfirmBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-subline">
          {t('pubBatchDeleteModalDesc').replace('{n}', String(visibleBatchSelectedIds.length))}
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(discardConfirmAction)}
        onClose={() => setDiscardConfirmAction(null)}
        title={t('pubDiscardDraftTitle')}
        message={t('pubDiscardDraftDesc')}
        confirmVariant="danger"
        confirmLabel={t('pubDiscardConfirm')}
        cancelLabel={t('pubContinueEditing')}
        onConfirm={() => {
          const pending = discardConfirmAction
          setDiscardConfirmAction(null)
          executeDiscardAction(pending)
        }}
      />

      <ConfirmModal
        open={syncAllConfirmOpen}
        onClose={() => setSyncAllConfirmOpen(false)}
        title={t('pubSyncAllConfirmTitle')}
        message={t('pubSyncAllConfirmDesc').replace('{n}', String(overriddenAccountCount))}
        confirmVariant="primary"
        confirmLabel={t('pubSyncAllConfirmBtn')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          draftEpochRef.current += 1
          setUploadingMedia(false)
          setUploadingCover(false)
          setAccountOverrides({})
          setSyncAllConfirmOpen(false)
        }}
      />

      <AddAccountModal
        open={onboardingModalOpen}
        onClose={() => setOnboardingModalOpen(false)}
        onSubmit={() => {}}
        onLoggedIn={async () => {
          setOnboardingModalOpen(false)
          await reloadAll({ silent: true })
        }}
        onOfficialConnected={async () => {
          setOnboardingModalOpen(false)
          await reloadAll({ silent: true })
        }}
        onNotify={notify}
        accounts={accounts}
        localMatrixEnabled={false}
        officialSignedIn={officialSignedIn}
        initialRuntimeKind="official_api"
        t={t}
        submitting={false}
      />
    </>
  )
}
