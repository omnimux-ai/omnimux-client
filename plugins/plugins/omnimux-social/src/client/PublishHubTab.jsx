import { useMemo, useState } from 'react'
import {
  Badge,
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  InputField,
  ModalDialog,
  SearchField,
  StatBar,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { SOCIAL_PLATFORMS } from './platforms.js'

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

export function PublishHubTab({
  accounts,
  publishRecords,
  t,
  notify,
  reloadAll,
}) {
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [platform, setPlatform] = useState('tiktok')
  const [title, setTitle] = useState('')
  const [caption, setCaption] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [mediaPath, setMediaPath] = useState('')
  const [visibility, setVisibility] = useState('public')
  const [headless, setHeadless] = useState(true)
  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [busyKey, setBusyKey] = useState(null)

  const [confirmPublishTarget, setConfirmPublishTarget] = useState(null)
  const [confirmNowTarget, setConfirmNowTarget] = useState(null)
  const [verifyTarget, setVerifyTarget] = useState(null)
  const [verifyReason, setVerifyReason] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState(null)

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
        if (tk.status === 'draft' || tk.status === 'preflight') draft += 1
        else if (tk.status === 'awaiting_confirm') awaiting += 1
        else if (tk.status === 'needs_human_auth') auth += 1
        else if (tk.status === 'uncertain') uncertain += 1
        else if (tk.status === 'published') published += 1
      }
    }
    return [
      { key: 'draft', label: t('pubKpiDraft'), value: draft },
      { key: 'awaiting', label: t('pubKpiAwaiting'), value: awaiting },
      { key: 'auth', label: t('pubKpiAuth'), value: auth },
      { key: 'uncertain', label: t('pubKpiUncertain'), value: uncertain },
      { key: 'published', label: t('pubKpiPublished'), value: published },
    ]
  }, [publishRecords, t])

  const platformOptions = [
    { value: 'all', label: t('filterAll') },
    ...SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
  ]
  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'draft', label: t('pubStageDraft') },
    { value: 'preflight', label: t('pubStagePreflight') },
    { value: 'awaiting_confirm', label: t('pubStageAwaiting') },
    { value: 'needs_human_auth', label: t('pubStageAuth') },
    { value: 'uncertain', label: t('pubStageUncertain') },
    { value: 'published', label: t('pubStagePublished') },
    { value: 'failed', label: t('pubStageFailed') },
  ]
  const visibilityOptions = [
    { value: 'public', label: t('pubVisPublic') },
    { value: 'friends', label: t('pubVisFriends') },
    { value: 'private', label: t('pubVisPrivate') },
    { value: 'unlisted', label: t('pubVisUnlisted') },
  ]
  const createPlatformOptions = SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))
  const eligibleAccounts = useMemo(
    () => accounts.filter((a) => a.platform === platform && a.status !== 'archived'),
    [accounts, platform],
  )

  const toggleAccount = (id) => {
    setSelectedAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const runOp = async (key, fn) => {
    setBusyKey(key)
    try {
      await fn()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyKey(null)
    }
  }

  const buildDraftPayload = () => {
    const tags = tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    return {
      platform,
      title: title.trim(),
      caption: caption.trim(),
      tags,
      visibility,
      headless,
      autoClose: true,
      mediaPaths: mediaPath.trim() ? [mediaPath.trim()] : [],
      accountIds: selectedAccountIds,
    }
  }

  const resetDraftForm = () => {
    setCreateOpen(false)
    setTitle('')
    setCaption('')
    setTagsText('')
    setMediaPath('')
    setVisibility('public')
    setHeadless(true)
    setSelectedAccountIds([])
  }

  const handleCreateDraft = async () => {
    const payload = buildDraftPayload()
    await runOp('create-draft', async () => {
      await api.createPublishDraft(payload)
      resetDraftForm()
    })
  }

  const canCreate = (title.trim().length > 0 || caption.trim().length > 0) && selectedAccountIds.length > 0

  return (
    <>
      <StatBar items={stats} />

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
          <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
            {t('pubAddDraft')}
          </Button>
        }
      />

      {filteredRecords.length === 0 ? (
        <EmptyState
          title={t('pubEmptyTitle')}
          description={t('pubEmptyDesc')}
          action={
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              {t('pubAddDraft')}
            </Button>
          }
        />
      ) : (
        <div className="omnimux-social-item-list">
          {filteredRecords.map((rec) => (
            <div key={rec.id} className="omnimux-social-card">
              <div className="omnimux-social-card-head">
                <div className="omnimux-social-row">
                  <Badge variant="neutral">{rec.platform}</Badge>
                  <h2 className="omnimux-social-card-title">{rec.title}</h2>
                  {taskStatusBadge(rec.status, t)}
                  {rec.visibility && rec.visibility !== 'public' && (
                    <Badge variant="info">{t(VISIBILITY_LABEL_KEY[rec.visibility] || 'pubVisPrivate')}</Badge>
                  )}
                </div>
                <div className="omnimux-social-row">
                  {(rec.tasks || []).some((tk) => tk.status === 'draft' || tk.status === 'failed') && (
                    <Button
                      variant="outline"
                      size="sm"
                      loading={busyKey === `pre:${rec.id}`}
                      onClick={() => runOp(`pre:${rec.id}`, () => api.preflightPublish(rec.id, {}))}
                    >
                      {t('pubRunPreflight')}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteTargetId(rec.id)}
                  >
                    {t('pubDeleteDraft')}
                  </Button>
                </div>
              </div>

              {rec.caption && <div className="omnimux-social-subline">{rec.caption}</div>}

              {Array.isArray(rec.media) && rec.media.length > 0 && (
                <div className="omnimux-social-row">
                  {rec.media.map((m) => (
                    <Badge key={m.sha256} variant="neutral">
                      {`${m.kind} ${m.sha256.slice(0, 10)}`}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="omnimux-social-item-list">
                {(rec.tasks || []).map((task) => {
                  const keyPrefix = `${rec.id}:${task.id}`
                  return (
                    <div key={task.id} className="omnimux-social-task-row">
                      <div className="omnimux-social-notice-col">
                        <div className="omnimux-social-row">
                          <strong>{task.handle}</strong>
                          {taskStatusBadge(task.status, t)}
                          {task.exitKey && <Badge variant="neutral">{task.exitKey}</Badge>}
                        </div>
                        {task.message && <span className="omnimux-social-subline">{task.message}</span>}
                      </div>

                      <div className="omnimux-social-row">
                        {(task.status === 'draft' || task.status === 'failed') && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              loading={busyKey === `${keyPrefix}:pre`}
                              onClick={() => runOp(`${keyPrefix}:pre`, () => api.preflightPublish(rec.id, { taskId: task.id }))}
                            >
                              {t('pubRunPreflight')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmNowTarget({ mode: 'record', recordId: rec.id, task })}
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
                              loading={busyKey === `${keyPrefix}:inject`}
                              onClick={() => runOp(`${keyPrefix}:inject`, () => api.injectPublish(rec.id, { taskId: task.id }))}
                            >
                              {t('pubInjectStudio')}
                            </Button>
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => setConfirmNowTarget({ mode: 'record', recordId: rec.id, task })}
                            >
                              {t('pubNowBtn')}
                            </Button>
                          </>
                        )}
                        {task.status === 'awaiting_confirm' && (
                          <Button
                            variant="primary"
                            size="sm"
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
          ))}
        </div>
      )}

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('pubAddDraft')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              loading={busyKey === 'create-draft'}
              disabled={!canCreate}
              onClick={handleCreateDraft}
            >
              {t('pubSubmitCreate')}
            </Button>
            <Button
              variant="primary"
              disabled={!canCreate}
              onClick={() => {
                const payload = buildDraftPayload()
                setConfirmNowTarget({ mode: 'create', payload })
              }}
            >
              {t('pubNowBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('fieldPlatform')}</label>
            <DropdownSelect
              value={platform}
              options={createPlatformOptions}
              onChange={(next) => {
                setPlatform(next)
                setSelectedAccountIds([])
              }}
              aria-label={t('fieldPlatform')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('pubFieldVisibility')}</label>
            <DropdownSelect
              value={visibility}
              options={visibilityOptions}
              onChange={setVisibility}
              aria-label={t('pubFieldVisibility')}
            />
          </div>
          <div className="omnimux-social-toolbar-row">
            <span className="omnimux-social-field-label">{t('pubFieldHeadless')}</span>
            <Button
              variant={headless ? 'primary' : 'outline'}
              size="sm"
              role="switch"
              aria-checked={headless}
              onClick={() => setHeadless((prev) => !prev)}
            >
              {headless ? t('pubHeadlessOn') : t('pubHeadlessOff')}
            </Button>
          </div>
          <InputField
            label={t('pubFieldTitle')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor="omx-pub-caption">{t('pubFieldCaption')}</label>
            <textarea
              id="omx-pub-caption"
              className="omnimux-social-textarea"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
          </div>
          <InputField
            label={t('pubFieldTags')}
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
          />
          <InputField
            label={t('pubFieldMediaPath')}
            value={mediaPath}
            onChange={(e) => setMediaPath(e.target.value)}
          />
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('pubFieldAccounts')}</label>
            <div className="omnimux-social-item-list">
              {eligibleAccounts.map((acc) => (
                <label key={acc.id} className="omnimux-social-account-check">
                  <span className="omnimux-social-row">
                    <input
                      type="checkbox"
                      checked={selectedAccountIds.includes(acc.id)}
                      onChange={() => toggleAccount(acc.id)}
                    />
                    <span>{acc.handle}</span>
                  </span>
                  <span className="omnimux-social-row">
                    <Badge variant={acc.agent_usable ? 'success' : 'neutral'}>
                      {acc.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}
                    </Badge>
                    <Badge variant={acc.profileId ? 'info' : 'warning'}>
                      {acc.profileName || acc.profileId || t('unassigned')}
                    </Badge>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </ModalDialog>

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
              loading={busyKey === 'confirm-publish'}
              onClick={() => {
                const target = confirmPublishTarget
                if (!target) return
                void runOp('confirm-publish', async () => {
                  await api.confirmPublish(target.recordId, { taskId: target.task.id, confirm: true })
                  setConfirmPublishTarget(null)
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
              loading={busyKey === 'publish-now'}
              onClick={() => {
                const target = confirmNowTarget
                if (!target) return
                void runOp('publish-now', async () => {
                  if (target.mode === 'create') {
                    await api.publishNow({ ...target.payload, confirm: true })
                    resetDraftForm()
                  } else {
                    await api.publishRecordNow(target.recordId, {
                      taskId: target.task.id,
                      confirm: true,
                      headless: true,
                      autoClose: true,
                    })
                  }
                  setConfirmNowTarget(null)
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
