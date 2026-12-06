import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { PlatformGlyph, resolvePlatformInfo, SOCIAL_PLATFORMS } from './platforms.js'
import {
  clampPublishOptionsForPlatform,
  filterMediaForMode,
  formatFileSize,
  getPlatformPublishCapability,
  isMediaCompatibleWithMode,
  resolvePlatformCapabilitiesForMode,
} from './publish-capabilities.js'
import { PublishComposer } from './PublishComposer.jsx'

function taskStatusBadge(status, t) {
  switch (status) {
    case 'published':
      return <Badge variant="success">{t('pubStagePublished')}</Badge>
    case 'awaiting_confirm':
      return <Badge variant="warning">{t('pubStageAwaiting')}</Badge>
    case 'needs_human_auth':
      return <Badge variant="warning">{t('pubStageAuth')}</Badge>
    case 'uncertain':
      return <Badge variant="error">{t('pubStageUncertain')}</Badge>
    case 'failed':
      return <Badge variant="error">{t('pubStageFailed')}</Badge>
    case 'queued':
      return <Badge variant="info">{t('pubStageQueued')}</Badge>
    case 'preflight':
    case 'inject':
    case 'submitting':
      return <Badge variant="info">{t(status === 'preflight' ? 'pubStagePreflight' : status === 'inject' ? 'pubStageInject' : 'pubStageSubmitting')}</Badge>
    case 'cancelled':
      return <Badge variant="neutral">{t('pubStageCancelled')}</Badge>
    default:
      return <Badge variant="neutral">{t('pubStageDraft')}</Badge>
  }
}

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

  const [platform, setPlatform] = useState(() => resolveInitialPlatform(accounts))
  const [mode, setMode] = useState(() => getPlatformPublishCapability(resolveInitialPlatform(accounts)).defaultMode)
  const [visibility, setVisibility] = useState(() => getPlatformPublishCapability(resolveInitialPlatform(accounts)).visibilities[0])
  const [headless, setHeadless] = useState(true)
  const [title, setTitle] = useState('')
  const [caption, setCaption] = useState('')
  const [tags, setTags] = useState([])
  const [mediaItems, setMediaItems] = useState([])
  const [uploadingMedia, setUploadingMedia] = useState(false)
  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [busyKey, setBusyKey] = useState(null)
  const [inflightKeys, setInflightKeys] = useState(() => new Set())

  const draftEpochRef = useRef(0)

  const [confirmPublishTarget, setConfirmPublishTarget] = useState(null)
  const [confirmNowTarget, setConfirmNowTarget] = useState(null)
  const [verifyTarget, setVerifyTarget] = useState(null)
  const [verifyReason, setVerifyReason] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState(null)

  useEffect(() => {
    const validIds = new Set(accounts.filter((a) => a.platform === platform && a.status !== 'archived').map((a) => a.id))
    setSelectedAccountIds((prev) => prev.filter((id) => validIds.has(id)))
  }, [accounts, platform])

  const handlePlatformChange = (nextPlatform) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setPlatform(nextPlatform)
    const clamped = clampPublishOptionsForPlatform(nextPlatform, {
      mode,
      visibility,
      hasMedia: mediaItems.length > 0,
    })
    setMode(clamped.mode)
    setVisibility(clamped.visibility)
    setMediaItems((prev) => filterMediaForMode(prev, clamped.mode))
    const matching = accounts.filter((a) => a.platform === nextPlatform && a.status !== 'archived')
    setSelectedAccountIds(matching.length === 1 ? [matching[0].id] : [])
  }

  const handleModeChange = (nextMode) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setMode(nextMode)
    const modeCap = resolvePlatformCapabilitiesForMode(platform, nextMode)
    if (!modeCap.visibilities.includes(visibility)) {
      setVisibility(modeCap.visibilities[0])
    }
    setMediaItems((prev) => filterMediaForMode(prev, nextMode))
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

  const stats = useMemo(() => {
    let draft = 0
    let awaiting = 0
    let auth = 0
    let uncertain = 0
    let published = 0
    for (const r of publishRecords) {
      for (const tk of r.tasks || []) {
        if (tk.status === 'draft' || tk.status === 'queued' || tk.status === 'preflight' || tk.status === 'inject' || tk.status === 'submitting') draft += 1
        else if (tk.status === 'awaiting_confirm') awaiting += 1
        else if (tk.status === 'needs_human_auth') auth += 1
        else if (tk.status === 'uncertain') uncertain += 1
        else if (tk.status === 'published') published += 1
      }
    }
    return { total: publishRecords.length, draft, awaiting, auth, uncertain, published }
  }, [publishRecords])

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

  const eligibleAccounts = useMemo(
    () => accounts.filter((a) => a.platform === platform && a.status !== 'archived'),
    [accounts, platform],
  )

  const toggleAccount = (id) => {
    setSelectedAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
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

  const appendCompatibleStagedItems = (items, activeMode) => {
    if (activeMode === 'text') return
    const mismatched = items.filter((item) => !isMediaCompatibleWithMode(item, activeMode))
    const compatible = items.filter((item) => isMediaCompatibleWithMode(item, activeMode))
    if (mismatched.length > 0) {
      notify(activeMode === 'video' ? t('pubMediaModeMismatchVideo') : t('pubMediaModeMismatchImage'), true)
    }
    if (compatible.length === 0) return
    setMediaItems((prev) => {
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

  const handleStageLocalPaths = async (paths = []) => {
    if (mode === 'text') return
    const queue = mode === 'video' ? paths.slice(0, 1) : paths
    if (queue.length === 0) return
    const epoch = draftEpochRef.current
    const activeMode = mode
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
      appendCompatibleStagedItems(stagedList, activeMode)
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

  const handleUploadWebFiles = async (fileList) => {
    if (mode === 'text') return
    const allFiles = Array.from(fileList || [])
    const files = mode === 'video' ? allFiles.slice(0, 1) : allFiles
    if (files.length === 0) return
    const epoch = draftEpochRef.current
    const activeMode = mode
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
      appendCompatibleStagedItems(uploadedList, activeMode)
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

  const handleRemoveMediaItem = (idx) => {
    setMediaItems((prev) => prev.filter((_, i) => i !== idx))
  }

  const handleMoveMediaItem = (idx, delta) => {
    setMediaItems((prev) => {
      const target = idx + delta
      if (target < 0 || target >= prev.length) return prev
      const copy = [...prev]
      const temp = copy[idx]
      copy[idx] = copy[target]
      copy[target] = temp
      return copy
    })
  }

  const buildDraftPayload = () => ({
    platform,
    mode,
    title: title.trim(),
    caption: caption.trim(),
    tags: tags.map((tag) => tag.trim()).filter(Boolean),
    visibility,
    headless,
    autoClose: true,
    mediaHashes: mode === 'text' ? [] : mediaItems.map((m) => m.sha256).filter(Boolean),
    accountIds: selectedAccountIds,
  })

  const resetDraftForm = ({ toRecords = true } = {}) => {
    draftEpochRef.current += 1
    setUploadingMedia(false)
    setTitle('')
    setCaption('')
    setTags([])
    setMediaItems([])
    setSelectedAccountIds([])
    if (toRecords && publishRecords.length > 0) {
      setSubTab('records')
    }
  }

  const handleCreateDraft = async () => {
    const payload = buildDraftPayload()
    await runOp('create-draft', async () => {
      await api.createPublishDraft(payload)
      draftEpochRef.current += 1
      setUploadingMedia(false)
      setTitle('')
      setCaption('')
      setTags([])
      setMediaItems([])
      setSelectedAccountIds([])
      setSubTab('records')
    })
  }

  const activeCapability = useMemo(() => resolvePlatformCapabilitiesForMode(platform, mode), [platform, mode])
  const titleOverLimit = Boolean(activeCapability.titleMax && title.length > activeCapability.titleMax)
  const canCreate = !uploadingMedia
    && !titleOverLimit
    && (title.trim().length > 0 || caption.trim().length > 0)
    && selectedAccountIds.length > 0

  const selectedAccountHandles = useMemo(
    () => accounts.filter((a) => selectedAccountIds.includes(a.id)).map((a) => a.handle),
    [accounts, selectedAccountIds],
  )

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
            onClick={() => setSubTab('compose')}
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
          accounts={accounts}
          platform={platform}
          onPlatformChange={handlePlatformChange}
          selectedAccountIds={selectedAccountIds}
          onToggleAccount={toggleAccount}
          onSelectAllAccounts={() => setSelectedAccountIds(eligibleAccounts.map((a) => a.id))}
          onClearAccounts={() => setSelectedAccountIds([])}
          mode={mode}
          onModeChange={handleModeChange}
          title={title}
          onTitleChange={setTitle}
          caption={caption}
          onCaptionChange={setCaption}
          tags={tags}
          onTagsChange={setTags}
          visibility={visibility}
          onVisibilityChange={setVisibility}
          headless={headless}
          onHeadlessChange={setHeadless}
          mediaItems={mediaItems}
          onStageLocalPaths={handleStageLocalPaths}
          onUploadWebFiles={handleUploadWebFiles}
          onRemoveMediaItem={handleRemoveMediaItem}
          onMoveMediaItem={handleMoveMediaItem}
          uploadingMedia={uploadingMedia}
          onNotify={notify}
          onOpenAccounts={onOpenAccounts}
          onCancel={() => resetDraftForm({ toRecords: true })}
          onSaveDraft={handleCreateDraft}
          onPublishNow={() => {
            const payload = buildDraftPayload()
            setConfirmNowTarget({
              mode: 'create',
              payload,
              summary: {
                platformLabel: resolvePlatformInfo(platform).label,
                handles: selectedAccountHandles.join('、'),
                visibilityLabel: t(VISIBILITY_LABEL_KEY[visibility] || 'pubVisPublic'),
                executionLabel: headless ? t('pubHeadlessOn') : t('pubHeadlessOff'),
              },
            })
          }}
          canSubmit={canCreate}
          busyKey={busyKey}
          t={t}
        />
      ) : (
        <>
          {publishRecords.length > 0 && (
            <div className="omnimux-social-summary-strip" aria-label={t('pubSubTabRecords')}>
              <span className="omnimux-social-summary-item">
                <span>{t('pubSummaryRecordsTotal')}</span>
                <strong>{stats.total}</strong>
              </span>
              {stats.draft > 0 && (
                <span className="omnimux-social-summary-item">
                  <span>{t('pubKpiDraft')}</span>
                  <strong>{stats.draft}</strong>
                </span>
              )}
              {stats.awaiting > 0 && (
                <span className="omnimux-social-summary-item" data-tone="warn">
                  <span>{t('pubKpiAwaiting')}</span>
                  <strong>{stats.awaiting}</strong>
                </span>
              )}
              {stats.auth > 0 && (
                <span className="omnimux-social-summary-item" data-tone="warn">
                  <span>{t('pubKpiAuth')}</span>
                  <strong>{stats.auth}</strong>
                </span>
              )}
              {stats.uncertain > 0 && (
                <span className="omnimux-social-summary-item" data-tone="error">
                  <span>{t('pubKpiUncertain')}</span>
                  <strong>{stats.uncertain}</strong>
                </span>
              )}
              {stats.published > 0 && (
                <span className="omnimux-social-summary-item">
                  <span>{t('pubKpiPublished')}</span>
                  <strong>{stats.published}</strong>
                </span>
              )}
            </div>
          )}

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
              <Button variant="primary" size="sm" onClick={() => setSubTab('compose')}>
                {t('pubAddDraft')}
              </Button>
            }
          />

          {filteredRecords.length === 0 ? (
            <EmptyState
              title={t('pubEmptyTitle')}
              description={t('pubEmptyDesc')}
              action={
                <Button variant="primary" size="sm" onClick={() => setSubTab('compose')}>
                  {t('pubAddDraft')}
                </Button>
              }
            />
          ) : (
            <div className="omnimux-social-item-list">
              {filteredRecords.map((rec) => {
                const pInfo = resolvePlatformInfo(rec.platform)
                const hasActiveTask =
                  rec.status === 'queued' ||
                  rec.status === 'inject' ||
                  rec.status === 'submitting' ||
                  (rec.tasks || []).some((tk) => tk.status === 'queued' || tk.status === 'inject' || tk.status === 'submitting')
                const isRecordInFlight = [...inflightKeys].some(
                  (k) =>
                    k === `pre:${rec.id}` ||
                    k.startsWith(`publish-now:${rec.id}:`) ||
                    k.startsWith(`confirm-publish:${rec.id}:`) ||
                    k.startsWith(`${rec.id}:`),
                )
                return (
                  <div key={rec.id} className="omnimux-social-card">
                    <div className="omnimux-social-card-head">
                      <div className="omnimux-social-row">
                        <span className="omnimux-social-inline-val omnimux-social-subline">
                          <PlatformGlyph platform={pInfo.id} size={13} />
                          <span>{pInfo.label}</span>
                        </span>
                        <h2 className="omnimux-social-card-title">{rec.title}</h2>
                        {(rec.tasks || []).length !== 1 && taskStatusBadge(rec.status, t)}
                        {rec.visibility && rec.visibility !== 'public' && (
                          <span className="omnimux-social-muted-tag">
                            {t(VISIBILITY_LABEL_KEY[rec.visibility] || 'pubVisPrivate')}
                          </span>
                        )}
                      </div>
                      <div className="omnimux-social-row">
                        {(rec.tasks || []).length > 1 && (rec.tasks || []).some((tk) => tk.status === 'draft' || tk.status === 'failed') && (
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={hasActiveTask || isRecordInFlight}
                            loading={inflightKeys.has(`pre:${rec.id}`)}
                            onClick={() => runOp(`pre:${rec.id}`, () => api.preflightPublish(rec.id, {}))}
                          >
                            {t('pubRunPreflight')}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={hasActiveTask || isRecordInFlight}
                          onClick={() => setDeleteTargetId(rec.id)}
                        >
                          {t('pubDeleteDraft')}
                        </Button>
                      </div>
                    </div>

                    {rec.caption && <div className="omnimux-social-subline">{rec.caption}</div>}

                    {Array.isArray(rec.media) && rec.media.length > 0 && (
                      <div className="omnimux-social-record-media-row">
                        {rec.media.map((m) => (
                          <div key={m.sha256} className="omnimux-social-record-media-item">
                            {m.kind === 'image' ? (
                              <img
                                className="omnimux-social-record-thumb"
                                src={api.publishMediaUrl(m.sha256)}
                                alt={m.fileName || m.sha256.slice(0, 10)}
                              />
                            ) : (
                              <span className="omnimux-social-muted-tag">
                                {`${t('pubModeVideo')} ${m.fileName || m.sha256.slice(0, 10)}`}
                              </span>
                            )}
                            {m.bytes > 0 && (
                              <span className="omnimux-social-subline">{formatFileSize(m.bytes)}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="omnimux-social-item-list">
                      {(rec.tasks || []).map((task) => {
                        const keyPrefix = `${rec.id}:${task.id}`
                        const isTaskPublishing = hasActiveTask || [...inflightKeys].some(
                          (k) =>
                            k === `pre:${rec.id}` ||
                            k === `publish-now:${keyPrefix}` ||
                            k === `confirm-publish:${keyPrefix}` ||
                            k === `${keyPrefix}:pre` ||
                            k === `${keyPrefix}:inject`,
                        )
                        return (
                          <div key={task.id} className="omnimux-social-task-row">
                            <div className="omnimux-social-notice-col">
                              <div className="omnimux-social-row">
                                <strong>{task.handle}</strong>
                                {taskStatusBadge(task.status, t)}
                                {task.exitKey && (
                                  <span className="omnimux-social-muted-tag omnimux-social-mono">{task.exitKey}</span>
                                )}
                              </div>
                              {task.message && <span className="omnimux-social-subline">{task.message}</span>}
                            </div>

                            <div className="omnimux-social-row">
                              {(task.status === 'draft' || task.status === 'failed') && (
                                <>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={isTaskPublishing}
                                    loading={inflightKeys.has(`${keyPrefix}:pre`)}
                                    onClick={() => runOp(`${keyPrefix}:pre`, () => api.preflightPublish(rec.id, { taskId: task.id }))}
                                  >
                                    {t('pubRunPreflight')}
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={isTaskPublishing}
                                    loading={inflightKeys.has(`publish-now:${keyPrefix}`)}
                                    onClick={() => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
                                  >
                                    {t('pubNowBtn')}
                                  </Button>
                                </>
                              )}
                              {task.status === 'preflight' && (
                                <>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={isTaskPublishing}
                                    loading={inflightKeys.has(`${keyPrefix}:inject`)}
                                    onClick={() => runOp(`${keyPrefix}:inject`, () => api.injectPublish(rec.id, { taskId: task.id }))}
                                  >
                                    {t('pubInjectStudio')}
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={isTaskPublishing}
                                    loading={inflightKeys.has(`publish-now:${keyPrefix}`)}
                                    onClick={() => setConfirmNowTarget({ mode: 'record', recordId: rec.id, record: rec, task })}
                                  >
                                    {t('pubNowBtn')}
                                  </Button>
                                </>
                              )}
                              {task.status === 'awaiting_confirm' && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={isTaskPublishing}
                                  loading={inflightKeys.has(`confirm-publish:${keyPrefix}`)}
                                  onClick={() => setConfirmPublishTarget({ recordId: rec.id, task })}
                                >
                                  {t('pubConfirmBtn')}
                                </Button>
                              )}
                              {task.status === 'needs_human_auth' && (
                                <>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    loading={busyKey === `${keyPrefix}:open`}
                                    onClick={() => runOp(`${keyPrefix}:open`, () => api.launchAccountBrowser(task.accountId))}
                                  >
                                    {t('pubOpenWindow')}
                                  </Button>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    loading={busyKey === `${keyPrefix}:retry`}
                                    onClick={() => runOp(`${keyPrefix}:retry`, () => api.retryPublishTask(rec.id, { taskId: task.id }))}
                                  >
                                    {t('pubRetry')}
                                  </Button>
                                </>
                              )}
                              {task.status === 'uncertain' && (
                                <>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    loading={busyKey === `${keyPrefix}:open`}
                                    onClick={() => runOp(`${keyPrefix}:open`, () => api.launchAccountBrowser(task.accountId))}
                                  >
                                    {t('pubOpenWindow')}
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => {
                                      setVerifyReason('')
                                      setVerifyTarget({ recordId: rec.id, task })
                                    }}
                                  >
                                    {t('pubVerifyUncertain')}
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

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
                if (target.mode === 'create') {
                  setSubTab('records')
                }
                void runOp(opKey, async () => {
                  if (target.mode === 'create') {
                    await api.publishNow({ ...target.payload, confirm: true })
                    setTitle('')
                    setCaption('')
                    setTags([])
                    setMediaItems([])
                    setSelectedAccountIds([])
                    setSubTab('records')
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
        title={t('pubDeleteDraft')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setDeleteTargetId(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'delete-draft'}
              onClick={() => {
                const id = deleteTargetId
                if (!id) return
                void runOp('delete-draft', async () => {
                  await api.deletePublishRecord(id, true)
                  setDeleteTargetId(null)
                })
              }}
            >
              {t('pubDeleteDraft')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-subline">{t('pubConfirmDeleteDesc')}</div>
      </ModalDialog>
    </>
  )
}
