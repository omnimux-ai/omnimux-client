import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconCloseOutline16,
  IconTrashOutline16,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { resolvePlatformInfo, SOCIAL_PLATFORMS } from './platforms.js'
import { filterMediaForMode, getPlatformPublishCapability, isMediaCompatibleWithMode, resolvePlatformCapabilitiesForMode } from './publish-capabilities.js'
import { SelectionCheckbox } from './AccountCard.jsx'
import { resolveAccountDisplayName } from './PublishAccountPicker.jsx'
import { PublishAccountSelectorDrawer } from './PublishAccountSelectorDrawer.jsx'
import { PublishComposer } from './PublishComposer.jsx'
import {
  buildSubmissionGroups,
  createEmptyBatchDraft,
  resolveAccountEffectiveDraft,
  resolveBatchCapabilities,
  validateAccountDraft,
} from './publish-draft-state.js'
import { isRecordDeleteLocked, PublishRecordDrawer, PublishRecordList } from './PublishRecordList.jsx'

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

function resolveInitialPlatform(accounts = []) {
  const active = accounts.filter((a) => a.status !== 'archived')
  if (active.some((a) => a.platform === 'tiktok') || active.length === 0) return 'tiktok'
  return active[0].platform || 'tiktok'
}

export function PublishHubTab({
  accounts,
  publishRecords,
  onOpenAccounts,
  t,
  notify,
  reloadAll,
}) {
  const [subTab, setSubTab] = useState(() => (publishRecords.length > 0 ? 'records' : 'compose'))
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')

  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [activeEditorTarget, setActiveEditorTarget] = useState('batch')
  const [batchDraft, setBatchDraft] = useState(() => createEmptyBatchDraft(resolveInitialPlatform(accounts)))
  const [accountOverrides, setAccountOverrides] = useState({})
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false)

  const [uploadingMedia, setUploadingMedia] = useState(false)
  const [busyKey, setBusyKey] = useState(null)
  const [inflightKeys, setInflightKeys] = useState(() => new Set())

  const draftEpochRef = useRef(0)
  const hasAutoPromptedRef = useRef(false)

  const [confirmPublishTarget, setConfirmPublishTarget] = useState(null)
  const [confirmNowTarget, setConfirmNowTarget] = useState(null)
  const [verifyTarget, setVerifyTarget] = useState(null)
  const [verifyReason, setVerifyReason] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState(null)
  const [selectedRecordId, setSelectedRecordId] = useState(null)
  const [batchMode, setBatchMode] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState(() => new Set())
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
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

  useEffect(() => {
    const validIds = new Set(activeAccounts.map((a) => a.id))
    setSelectedAccountIds((prev) => {
      const next = prev.filter((id) => validIds.has(id))
      return next.length === prev.length ? prev : next
    })
    setAccountOverrides((prev) => {
      let changed = false
      const next = {}
      for (const [id, val] of Object.entries(prev)) {
        if (validIds.has(id)) next[id] = val
        else changed = true
      }
      return changed ? next : prev
    })
    setActiveEditorTarget((cur) => (cur !== 'batch' && !validIds.has(cur) ? 'batch' : cur))
  }, [activeAccounts])

  useEffect(() => {
    if (subTab === 'compose' && selectedAccountIds.length === 0 && activeAccounts.length > 0 && !hasAutoPromptedRef.current) {
      hasAutoPromptedRef.current = true
      setAccountDrawerOpen(true)
    }
  }, [subTab, selectedAccountIds.length, activeAccounts.length])

  const openAccountSelector = () => {
    hasAutoPromptedRef.current = true
    setAccountDrawerOpen(true)
  }

  const handleConfirmAccountSelection = (nextIds) => {
    const valid = new Set(activeAccounts.map((a) => a.id))
    const cleanedIds = nextIds.filter((id) => valid.has(id))
    if (cleanedIds.length === 0) return

    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    const nextAccounts = cleanedIds.map((id) => byId.get(id)).filter(Boolean)

    if (selectedAccountIds.length === 0 && batchDraft.mediaItems.length === 0 && !batchDraft.title && !batchDraft.caption) {
      const firstAcc = nextAccounts[0]
      if (firstAcc) {
        const cap = getPlatformPublishCapability(firstAcc.platform)
        const nextBatchCap = resolveBatchCapabilities(nextAccounts, cap.defaultMode)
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
      setBatchDraft((prev) => {
        const nextBatchCap = resolveBatchCapabilities(nextAccounts, prev.mode)
        if (nextBatchCap.visibilities.includes(prev.visibility)) return prev
        return { ...prev, visibility: nextBatchCap.visibilities[0] || 'public' }
      })
    }

    setSelectedAccountIds(cleanedIds)
    const nextSet = new Set(cleanedIds)
    setActiveEditorTarget((cur) => (cur !== 'batch' && !nextSet.has(cur) ? 'batch' : cur))
    setAccountOverrides((prev) => {
      const next = {}
      for (const [id, ov] of Object.entries(prev)) {
        if (nextSet.has(id)) next[id] = ov
      }
      return next
    })
    setAccountDrawerOpen(false)
    setSubTab('compose')
  }

  const handleRemoveAccount = (accountId) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    const nextIds = selectedAccountIds.filter((id) => id !== accountId)
    const byId = new Map(activeAccounts.map((a) => [a.id, a]))
    const remainingAccounts = nextIds.map((id) => byId.get(id)).filter(Boolean)
    setSelectedAccountIds(nextIds)
    setBatchDraft((prev) => {
      const nextBatchCap = resolveBatchCapabilities(remainingAccounts, prev.mode)
      if (nextBatchCap.visibilities.includes(prev.visibility)) return prev
      return { ...prev, visibility: nextBatchCap.visibilities[0] || 'public' }
    })
    setAccountOverrides((prev) => {
      if (!(accountId in prev)) return prev
      const next = { ...prev }
      delete next[accountId]
      return next
    })
    setActiveEditorTarget((cur) => (cur === accountId ? 'batch' : cur))
  }

  const handleSelectEditorTarget = (target) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setActiveEditorTarget(target)
  }

  const handleUpdateActiveDraft = (patch, targetScope = activeEditorTarget) => {
    if (patch.mode !== undefined) {
      draftEpochRef.current += 1
      setUploadingMedia(false)
    }

    if (targetScope === 'batch') {
      setBatchDraft((prev) => {
        const nextMode = patch.mode !== undefined ? patch.mode : prev.mode
        const nextMedia = patch.mode !== undefined
          ? filterMediaForMode(prev.mediaItems, nextMode)
          : patch.mediaItems !== undefined
            ? patch.mediaItems
            : prev.mediaItems
        const nextBatchCap = resolveBatchCapabilities(selectedAccounts, nextMode)
        const candidateVisibility = patch.visibility !== undefined ? patch.visibility : prev.visibility
        const nextVisibility = patch.visibility !== undefined
          ? patch.visibility
          : nextBatchCap.visibilities.includes(candidateVisibility)
            ? candidateVisibility
            : (nextBatchCap.visibilities[0] || 'public')
        return {
          ...prev,
          ...patch,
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
      return {
        ...prev,
        [targetScope]: {
          ...(prev[targetScope] || {}),
          ...patch,
          ...(patch.mode !== undefined ? { mode: nextMode, visibility: nextVisibility } : {}),
          ...(nextMedia !== undefined ? { mediaItems: nextMedia } : {}),
        },
      }
    })
  }

  const mutateTargetMedia = (targetScope, updater) => {
    if (targetScope === 'batch') {
      setBatchDraft((prev) => ({
        ...prev,
        mediaItems: updater(prev.mediaItems || []),
      }))
      return
    }
    const account = selectedAccounts.find((a) => a.id === targetScope)
    if (!account) return
    setAccountOverrides((prev) => {
      const eff = resolveAccountEffectiveDraft(account, batchDraft, prev)
      return {
        ...prev,
        [targetScope]: {
          ...(prev[targetScope] || {}),
          mediaItems: updater(eff.mediaItems || []),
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

  const platformOptions = [
    { value: 'all', label: t('filterAll') },
    ...SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
  ]
  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'draft', label: t('pubStageDraft') },
    { value: 'queued', label: t('pubStageQueued') },
    { value: 'preflight', label: t('pubStagePreflight') },
    { value: 'awaiting_confirm', label: t('pubStageAwaiting') },
    { value: 'needs_human_auth', label: t('pubStageAuth') },
    { value: 'uncertain', label: t('pubStageUncertain') },
    { value: 'published', label: t('pubStagePublished') },
    { value: 'failed', label: t('pubStageFailed') },
  ]

  const isBatchDeleting = busyKey === 'batch-delete-records'

  const selectableRecords = useMemo(
    () => filteredRecords.filter((rec) => !isRecordDeleteLocked(rec, inflightKeys)),
    [filteredRecords, inflightKeys],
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
    if (!batchMode || batchDeleteOpen || isBatchDeleting) return undefined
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
  }, [batchMode, batchDeleteOpen, isBatchDeleting])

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

  const handleConfirmBatchDelete = () => {
    const ids = [...visibleBatchSelectedIds]
    if (ids.length === 0 || isBatchDeleting) return
    setBatchDeleteOpen(false)
    void runOp('batch-delete-records', async () => {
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
    })
  }

  const runOp = async (key, fn) => {
    setBusyKey(key)
    setInflightKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    try {
      await fn()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyKey((cur) => (cur === key ? null : cur))
      setInflightKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  const resetDraftForm = ({ toRecords = true } = {}) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setBatchDraft(createEmptyBatchDraft(resolveInitialPlatform(accounts)))
    setAccountOverrides({})
    setActiveEditorTarget('batch')
    setSelectedAccountIds([])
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

  const submitGroupsSequentially = async (groups, submitGroupFn, { switchToRecordsImmediately = false } = {}) => {
    const succeededIds = new Set()
    if (switchToRecordsImmediately) {
      setSubTab('records')
    }
    try {
      for (const group of groups) {
        await submitGroupFn(group)
        for (const id of group.accountIds) succeededIds.add(id)
      }
      resetDraftForm({ toRecords: false })
      setSubTab('records')
    } catch (err) {
      removeCompletedAccountIds(succeededIds)
      if (switchToRecordsImmediately) {
        setSubTab('compose')
      }
      throw err
    }
  }

  const canCreate = useMemo(() => {
    if (uploadingMedia || selectedAccounts.length === 0) return false
    return selectedAccounts.every((acc) => {
      const eff = resolveAccountEffectiveDraft(acc, batchDraft, accountOverrides)
      return validateAccountDraft(acc, eff).valid
    })
  }, [uploadingMedia, selectedAccounts, batchDraft, accountOverrides])

  const handleCreateDraft = async () => {
    const groups = buildSubmissionGroups(selectedAccounts, batchDraft, accountOverrides)
    if (groups.length === 0) return
    await runOp('create-draft', async () => {
      await submitGroupsSequentially(
        groups,
        (group) => api.createPublishDraft({ ...group.payload, accountIds: group.accountIds }),
      )
    })
  }

  const handleOpenComposeEntry = () => {
    if (selectedAccountIds.length === 0 && activeAccounts.length > 0) {
      openAccountSelector()
      return
    }
    setSubTab('compose')
  }

  return (
    <>
      <div className="omnimux-social-pub-subbar">
        <div className="omnimux-social-pub-subtabs" role="tablist" aria-label={t('tabPublish')}>
          <Button
            variant="ghost"
            size="sm"
            staticScale
            role="tab"
            aria-selected={subTab === 'compose'}
            className="omnimux-social-pub-subtab"
            data-active={subTab === 'compose' ? 'true' : 'false'}
            onClick={handleOpenComposeEntry}
          >
            {t('pubSubTabCompose')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            staticScale
            role="tab"
            aria-selected={subTab === 'records'}
            className="omnimux-social-pub-subtab"
            data-active={subTab === 'records' ? 'true' : 'false'}
            onClick={() => setSubTab('records')}
          >
            <span>{t('pubSubTabRecords')}</span>
            {publishRecords.length > 0 && (
              <span className="omnimux-social-pub-subcount">{publishRecords.length}</span>
            )}
          </Button>
        </div>
      </div>

      {subTab === 'compose' ? (
        <PublishComposer
          selectedAccounts={selectedAccounts}
          activeEditorTarget={activeEditorTarget}
          onSelectEditorTarget={handleSelectEditorTarget}
          onOpenAccountDrawer={openAccountSelector}
          onRemoveAccount={handleRemoveAccount}
          batchDraft={batchDraft}
          accountOverrides={accountOverrides}
          onUpdateActiveDraft={handleUpdateActiveDraft}
          onSyncBatchToAll={() => {
            draftEpochRef.current += 1
            setUploadingMedia(false)
            setAccountOverrides({})
          }}
          onResetAccountOverride={(id) => {
            draftEpochRef.current += 1
            setUploadingMedia(false)
            setAccountOverrides((prev) => {
              if (!(id in prev)) return prev
              const next = { ...prev }
              delete next[id]
              return next
            })
          }}
          onStageLocalPaths={handleStageLocalPaths}
          onUploadWebFiles={handleUploadWebFiles}
          onRemoveMediaItem={handleRemoveMediaItem}
          onMoveMediaItem={handleMoveMediaItem}
          uploadingMedia={uploadingMedia}
          onNotify={notify}
          onOpenAccounts={onOpenAccounts}
          onLaunchAccount={(accountId) => runOp(`launch-acc:${accountId}`, () => api.launchAccountBrowser(accountId))}
          onCancel={() => resetDraftForm({ toRecords: true })}
          onSaveDraft={handleCreateDraft}
          onPublishNow={() => {
            const groups = buildSubmissionGroups(selectedAccounts, batchDraft, accountOverrides)
            if (groups.length === 0) return
            const platformLabels = [...new Set(groups.map((g) => resolvePlatformInfo(g.platform).label))]
            const visibilityLabels = [...new Set(groups.map((g) => t(VISIBILITY_LABEL_KEY[g.payload.visibility] || 'pubVisPublic')))]
            const executionLabels = [...new Set(groups.map((g) => (g.payload.headless ? t('pubHeadlessOn') : t('pubHeadlessOff'))))]
            setConfirmNowTarget({
              mode: 'create',
              groups,
              summary: {
                platformLabel: platformLabels.join('、'),
                handles: selectedAccounts.map((acc) => resolveAccountDisplayName(acc, t)).join('、'),
                visibilityLabel: visibilityLabels.join('、'),
                executionLabel: executionLabels.join('、'),
              },
            })
          }}
          canSubmit={canCreate}
          busyKey={busyKey}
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
                    value={platformFilter}
                    options={platformOptions}
                    onChange={setPlatformFilter}
                    aria-label={t('colPlatform')}
                  />
                  <DropdownSelect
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

          {filteredRecords.length === 0 ? (
            <EmptyState
              title={t('pubEmptyTitle')}
              description={t('pubEmptyDesc')}
              action={
                <Button variant="primary" size="sm" onClick={handleOpenComposeEntry}>
                  {t('pubAddDraft')}
                </Button>
              }
            />
          ) : (
            <PublishRecordList
              records={filteredRecords}
              inflightKeys={inflightKeys}
              busyKey={busyKey}
              batchMode={batchMode}
              batchBusy={isBatchDeleting}
              selectedIds={batchSelectedIds}
              onToggleSelect={handleToggleRecordSelect}
              t={t}
              onInspect={(rec) => setSelectedRecordId(rec.id)}
              onPreflight={(recId, body, opKey) => runOp(opKey, () => api.preflightPublish(recId, body))}
              onInject={(recId, body, opKey) => runOp(opKey, () => api.injectPublish(recId, body))}
              onConfirmPublish={(recordId, task) => setConfirmPublishTarget({ recordId, task })}
              onPublishNow={(rec, task) => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
              onOpenWindow={(accountId, opKey) => runOp(opKey, () => api.launchAccountBrowser(accountId))}
              onRetry={(recId, body, opKey) => runOp(opKey, () => api.retryPublishTask(recId, body))}
              onVerifyUncertain={(recordId, task) => {
                setVerifyReason('')
                setVerifyTarget({ recordId, task })
              }}
              onDelete={(recId) => setDeleteTargetId(recId)}
            />
          )}
        </>
      )}

      <PublishAccountSelectorDrawer
        open={accountDrawerOpen}
        accounts={accounts}
        initialSelectedIds={selectedAccountIds}
        onClose={() => setAccountDrawerOpen(false)}
        onConfirm={handleConfirmAccountSelection}
        onOpenAccounts={onOpenAccounts}
        t={t}
      />

      <PublishRecordDrawer
        record={selectedRecord}
        inflightKeys={inflightKeys}
        busyKey={busyKey}
        t={t}
        onClose={() => setSelectedRecordId(null)}
        onPreflight={(recId, body, opKey) => runOp(opKey, () => api.preflightPublish(recId, body))}
        onInject={(recId, body, opKey) => runOp(opKey, () => api.injectPublish(recId, body))}
        onConfirmPublish={(recordId, task) => setConfirmPublishTarget({ recordId, task })}
        onPublishNow={(rec, task) => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
        onOpenWindow={(accountId, opKey) => runOp(opKey, () => api.launchAccountBrowser(accountId))}
        onRetry={(recId, body, opKey) => runOp(opKey, () => api.retryPublishTask(recId, body))}
        onVerifyUncertain={(recordId, task) => {
          setVerifyReason('')
          setVerifyTarget({ recordId, task })
        }}
        onDelete={(recId) => setDeleteTargetId(recId)}
      />

      <ModalDialog
        open={Boolean(confirmPublishTarget)}
        onClose={() => setConfirmPublishTarget(null)}
        title={t('pubConfirmModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setConfirmPublishTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={Boolean(busyKey && busyKey.startsWith('confirm-publish:'))}
              onClick={() => {
                const target = confirmPublishTarget
                if (!target) return
                setConfirmPublishTarget(null)
                void runOp(`confirm-publish:${target.recordId}:${target.task.id}`, async () => {
                  await api.confirmPublish(target.recordId, { taskId: target.task.id, confirm: true })
                })
              }}
            >
              {t('pubConfirmBtn')}
            </Button>
          </div>
        }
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
      </ModalDialog>

      <ModalDialog
        open={Boolean(confirmNowTarget)}
        onClose={() => setConfirmNowTarget(null)}
        title={t('pubNowModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setConfirmNowTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={Boolean(busyKey && busyKey.startsWith('publish-now:'))}
              onClick={() => {
                const target = confirmNowTarget
                if (!target) return
                setConfirmNowTarget(null)
                const opKey = target.mode === 'create'
                  ? 'publish-now:create'
                  : `publish-now:${target.recordId}:${target.task.id}`
                void runOp(opKey, async () => {
                  if (target.mode === 'create') {
                    await submitGroupsSequentially(
                      target.groups || [],
                      (group) => api.publishNow({ ...group.payload, accountIds: group.accountIds, confirm: true }),
                      { switchToRecordsImmediately: true },
                    )
                  } else {
                    await api.publishRecordNow(target.recordId, {
                      taskId: target.task.id,
                      confirm: true,
                      headless: target.record?.headless !== false,
                      autoClose: target.record?.autoClose !== false,
                    })
                  }
                })
              }}
            >
              {t('pubNowBtn')}
            </Button>
          </div>
        }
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
      </ModalDialog>

      <ModalDialog
        open={Boolean(verifyTarget)}
        onClose={() => setVerifyTarget(null)}
        title={t('pubVerifyModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setVerifyTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              loading={busyKey === 'verify-uncertain'}
              onClick={() => {
                const target = verifyTarget
                if (!target) return
                void runOp('verify-uncertain', async () => {
                  await api.resolveUncertainPublish(target.recordId, {
                    taskId: target.task.id,
                    resolution: 'confirmed_not_published',
                    reason: verifyReason.trim(),
                    confirm: true,
                  })
                  setVerifyTarget(null)
                })
              }}
            >
              {t('pubConfirmNotPublished')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'verify-uncertain'}
              onClick={() => {
                const target = verifyTarget
                if (!target) return
                void runOp('verify-uncertain', async () => {
                  await api.resolveUncertainPublish(target.recordId, {
                    taskId: target.task.id,
                    resolution: 'confirmed_published',
                    reason: verifyReason.trim(),
                    confirm: true,
                  })
                  setVerifyTarget(null)
                })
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

      <ModalDialog
        open={Boolean(deleteTargetId)}
        onClose={() => setDeleteTargetId(null)}
        title={t('pubDeleteModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setDeleteTargetId(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              loading={busyKey === 'delete-draft'}
              onClick={() => {
                const id = deleteTargetId
                if (!id) return
                void runOp('delete-draft', async () => {
                  await api.deletePublishRecord(id, true)
                  setDeleteTargetId(null)
                  setSelectedRecordId((prev) => (prev === id ? null : prev))
                })
              }}
            >
              {t('pubDeleteConfirmBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-subline">{t('pubConfirmDeleteDesc')}</div>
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
    </>
  )
}
