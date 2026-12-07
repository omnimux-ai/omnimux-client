import { useEffect, useState } from 'react'
import { Badge, Button, Drawer } from 'dsh-ui-kit'
import { SelectionCheckbox } from './AccountCard.jsx'
import { formatDateTime } from './analytics/format.js'
import { api } from './api.js'
import { PlatformGlyph, resolvePlatformInfo } from './platforms.js'
import { formatFileSize } from './publish-capabilities.js'

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

const ACTIONABLE_HINT_STATUSES = new Set(['failed', 'needs_human_auth', 'uncertain'])

export function taskStatusIndicator(status, t) {
  if (status === 'published') {
    return (
      <span className="omnimux-social-status-dot" data-tone="success">
        <span className="omnimux-social-dot" aria-hidden="true" />
        <span>{t('pubStagePublished')}</span>
      </span>
    )
  }
  switch (status) {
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
      return (
        <Badge variant="info">
          {t(status === 'preflight' ? 'pubStagePreflight' : status === 'inject' ? 'pubStageInject' : 'pubStageSubmitting')}
        </Badge>
      )
    case 'cancelled':
      return <Badge variant="neutral">{t('pubStageCancelled')}</Badge>
    default:
      return <Badge variant="neutral">{t('pubStageDraft')}</Badge>
  }
}

function PlayThumbGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <path d="M4 2.3 L10 6 L4 9.7 Z" />
    </svg>
  )
}

function VideoFallbackGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="1.8" y="3.2" width="9" height="9.6" rx="1.8" />
      <path d="m10.8 6.4 3.4-2v7.2l-3.4-2z" />
    </svg>
  )
}

function ImageFallbackGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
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

function TextFallbackGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="2.2" width="10" height="11.6" rx="1.8" />
      <path d="M5.4 5.8h5.2M5.4 8.4h5.2M5.4 11h3.2" />
    </svg>
  )
}

export function PublishWorkThumb({ record, t }) {
  const media = Array.isArray(record?.media) ? record.media : []
  const firstMedia = media[0] || null
  const mediaSrc = firstMedia
    ? (firstMedia.previewUrl || (firstMedia.sha256 ? api.publishMediaUrl(firstMedia.sha256) : ''))
    : ''
  const [mediaError, setMediaError] = useState(false)

  useEffect(() => {
    setMediaError(false)
  }, [firstMedia?.sha256, firstMedia?.previewUrl])

  const effectiveKind = firstMedia?.kind || record?.mode || 'text'

  return (
    <div className="omnimux-social-pub-thumb">
      {firstMedia?.kind === 'video' && mediaSrc && !mediaError ? (
        <>
          <video
            className="omnimux-social-pub-thumb-media"
            src={`${mediaSrc}#t=0.1`}
            muted
            playsInline
            preload="metadata"
            onError={() => setMediaError(true)}
            aria-label={firstMedia.fileName || record?.title || t('pubModeVideo')}
          />
          <span className="omnimux-social-pub-thumb-badge" aria-hidden="true">
            <PlayThumbGlyph />
          </span>
        </>
      ) : firstMedia?.kind === 'image' && mediaSrc && !mediaError ? (
        <>
          <img
            className="omnimux-social-pub-thumb-media"
            src={mediaSrc}
            alt={firstMedia.fileName || record?.title || t('pubModeImage')}
            loading="lazy"
            onError={() => setMediaError(true)}
          />
          {media.length > 1 && (
            <span className="omnimux-social-pub-thumb-badge">{`+${media.length - 1}`}</span>
          )}
        </>
      ) : (
        <div className="omnimux-social-pub-thumb-fallback" aria-hidden="true">
          {effectiveKind === 'video' ? (
            <VideoFallbackGlyph />
          ) : effectiveKind === 'image' ? (
            <ImageFallbackGlyph />
          ) : (
            <TextFallbackGlyph />
          )}
        </div>
      )}
    </div>
  )
}

function computeRecordFlags(rec, inflightKeys) {
  const tasks = Array.isArray(rec?.tasks) ? rec.tasks : []
  const hasActiveTask =
    rec?.status === 'queued' ||
    rec?.status === 'inject' ||
    rec?.status === 'submitting' ||
    tasks.some((tk) => tk.status === 'queued' || tk.status === 'inject' || tk.status === 'submitting')
  const isRecordInFlight = [...inflightKeys].some(
    (k) =>
      k === `pre:${rec?.id}` ||
      k.startsWith(`publish-now:${rec?.id}:`) ||
      k.startsWith(`confirm-publish:${rec?.id}:`) ||
      k.startsWith(`${rec?.id}:`),
  )
  return { tasks, hasActiveTask, isRecordInFlight }
}

export function isRecordDeleteLocked(rec, inflightKeys) {
  const { hasActiveTask, isRecordInFlight } = computeRecordFlags(rec, inflightKeys)
  return hasActiveTask || isRecordInFlight
}

function isTaskLocked(recId, taskId, hasActiveTask, inflightKeys) {
  const keyPrefix = `${recId}:${taskId}`
  if (hasActiveTask) return true
  return [...inflightKeys].some(
    (k) =>
      k === `pre:${recId}` ||
      k === `publish-now:${keyPrefix}` ||
      k === `confirm-publish:${keyPrefix}` ||
      k === `${keyPrefix}:pre` ||
      k === `${keyPrefix}:inject`,
  )
}

function TaskStageButtons({
  rec,
  task,
  isTaskPublishing,
  inflightKeys,
  busyKey,
  size = 'xs',
  t,
  onPreflight,
  onInject,
  onConfirmPublish,
  onPublishNow,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
}) {
  const keyPrefix = `${rec.id}:${task.id}`
  if (task.status === 'draft' || task.status === 'failed') {
    return (
      <>
        <Button
          variant="outline"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`${keyPrefix}:pre`)}
          onClick={() => onPreflight?.(rec.id, { taskId: task.id }, `${keyPrefix}:pre`)}
        >
          {t('pubRunPreflight')}
        </Button>
        <Button
          variant="secondary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`publish-now:${keyPrefix}`)}
          onClick={() => onPublishNow?.(rec, task)}
        >
          {t('pubNowBtn')}
        </Button>
      </>
    )
  }
  if (task.status === 'preflight') {
    return (
      <>
        <Button
          variant="secondary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`${keyPrefix}:inject`)}
          onClick={() => onInject?.(rec.id, { taskId: task.id }, `${keyPrefix}:inject`)}
        >
          {t('pubInjectStudio')}
        </Button>
        <Button
          variant="primary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`publish-now:${keyPrefix}`)}
          onClick={() => onPublishNow?.(rec, task)}
        >
          {t('pubNowBtn')}
        </Button>
      </>
    )
  }
  if (task.status === 'awaiting_confirm') {
    return (
      <Button
        variant="primary"
        size={size}
        disabled={isTaskPublishing}
        loading={inflightKeys.has(`confirm-publish:${keyPrefix}`)}
        onClick={() => onConfirmPublish?.(rec.id, task)}
      >
        {t('pubConfirmBtn')}
      </Button>
    )
  }
  if (task.status === 'needs_human_auth') {
    return (
      <>
        <Button
          variant="secondary"
          size={size}
          loading={busyKey === `${keyPrefix}:open`}
          onClick={() => onOpenWindow?.(task.accountId, `${keyPrefix}:open`)}
        >
          {t('pubOpenWindow')}
        </Button>
        <Button
          variant="outline"
          size={size}
          loading={busyKey === `${keyPrefix}:retry`}
          onClick={() => onRetry?.(rec.id, { taskId: task.id }, `${keyPrefix}:retry`)}
        >
          {t('pubRetry')}
        </Button>
      </>
    )
  }
  if (task.status === 'uncertain') {
    return (
      <>
        <Button
          variant="outline"
          size={size}
          loading={busyKey === `${keyPrefix}:open`}
          onClick={() => onOpenWindow?.(task.accountId, `${keyPrefix}:open`)}
        >
          {t('pubOpenWindow')}
        </Button>
        <Button
          variant="primary"
          size={size}
          onClick={() => onVerifyUncertain?.(rec.id, task)}
        >
          {t('pubVerifyUncertain')}
        </Button>
      </>
    )
  }
  return null
}

function stopRowTrigger(target) {
  return target instanceof Element && Boolean(target.closest('button, a, input, select, textarea'))
}

export function PublishRecordList({
  records,
  inflightKeys,
  busyKey,
  batchMode = false,
  batchBusy = false,
  selectedIds,
  onToggleSelect,
  t,
  onInspect,
  onPreflight,
  onInject,
  onConfirmPublish,
  onPublishNow,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
  onDelete,
}) {
  const [expandedIds, setExpandedIds] = useState(() => new Set())

  useEffect(() => {
    if (batchMode) setExpandedIds(new Set())
  }, [batchMode])

  const toggleExpanded = (recordId) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(recordId)) next.delete(recordId)
      else next.add(recordId)
      return next
    })
  }

  return (
    <div className="omnimux-social-pub-list" data-batch-mode={batchMode ? 'true' : undefined}>
      <div className="omnimux-social-pub-list-head" aria-hidden="true">
        {batchMode && <span className="omnimux-social-pub-check-col" />}
        <span>{t('pubColWork')}</span>
        <span>{t('colAccount')}</span>
        <span>{t('colStatus')}</span>
        <span>{t('pubColTime')}</span>
        <span className="omnimux-social-pub-head-actions">{t('colActions')}</span>
      </div>

      {records.map((rec) => {
        const pInfo = resolvePlatformInfo(rec.platform)
        const { tasks, hasActiveTask, isRecordInFlight } = computeRecordFlags(rec, inflightKeys)
        const isSingleTask = tasks.length === 1
        const singleTask = isSingleTask ? tasks[0] : null
        const primaryTask = tasks[0] || null
        const fallbackActionableTask = tasks.find((tk) => ACTIONABLE_HINT_STATUSES.has(tk.status) && tk.message) || null
        const displayStatus = singleTask
          ? singleTask.status
          : (rec.status || fallbackActionableTask?.status || primaryTask?.status || 'draft')
        const actionableTask = (ACTIONABLE_HINT_STATUSES.has(displayStatus)
          ? tasks.find((tk) => tk.status === displayStatus && tk.message)
          : null) || fallbackActionableTask
        const rowHint = actionableTask ? actionableTask.message : ''
        const rowHintTone = actionableTask?.status === 'needs_human_auth' ? 'warn' : 'error'
        const titleText = rec.title || rec.caption || t('pubModeText')
        const timeText = formatDateTime(rec.updatedAt || rec.createdAt)
        const expanded = !batchMode && !isSingleTask && expandedIds.has(rec.id)
        const canMultiPreflight = !isSingleTask && tasks.some((tk) => tk.status === 'draft' || tk.status === 'failed')
        const recordLocked = hasActiveTask || isRecordInFlight
        const interactionDisabled = recordLocked || batchBusy
        const isSelected = batchMode && !recordLocked && Boolean(selectedIds?.has?.(rec.id))

        return (
          <div key={rec.id} className="omnimux-social-pub-row-wrap">
            <div
              className="omnimux-social-pub-row"
              data-publish-record-id={rec.id}
              data-selected={isSelected ? 'true' : undefined}
              data-locked={batchMode && recordLocked ? 'true' : undefined}
              role="button"
              tabIndex={0}
              onMouseDown={(e) => {
                if (batchMode && !interactionDisabled && e.shiftKey) e.preventDefault()
              }}
              onClick={(e) => {
                if (stopRowTrigger(e.target)) return
                if (batchMode) {
                  if (!interactionDisabled) onToggleSelect?.(rec, Boolean(e.shiftKey))
                  return
                }
                onInspect?.(rec)
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                if (stopRowTrigger(e.target)) return
                e.preventDefault()
                if (batchMode) {
                  if (!interactionDisabled) onToggleSelect?.(rec, Boolean(e.shiftKey))
                  return
                }
                onInspect?.(rec)
              }}
            >
              {batchMode && (
                <div className="omnimux-social-pub-check-cell">
                  <SelectionCheckbox
                    checked={isSelected}
                    disabled={interactionDisabled}
                    label={recordLocked ? t('pubBatchLockedHint') : `${t('pubBatchSelectRecord')} ${titleText}`}
                    dataProps={{ 'data-publish-record-check': rec.id }}
                    onToggle={(shiftKey) => onToggleSelect?.(rec, shiftKey)}
                  />
                </div>
              )}
              <div className="omnimux-social-pub-work-cell">
                <PublishWorkThumb record={rec} t={t} />
                <div className="omnimux-social-pub-work-copy">
                  <div className="omnimux-social-pub-work-title" title={titleText}>
                    {titleText}
                  </div>
                  <div className="omnimux-social-pub-work-meta">
                    <span className="omnimux-social-inline-val">
                      <PlatformGlyph platform={pInfo.id} size={12} />
                      <span>{pInfo.label}</span>
                    </span>
                    {rec.visibility && rec.visibility !== 'public' && (
                      <span className="omnimux-social-muted-tag">
                        {t(VISIBILITY_LABEL_KEY[rec.visibility] || 'pubVisPrivate')}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="omnimux-social-pub-account-cell">
                <span className="omnimux-social-pub-handle-text" title={primaryTask?.handle || t('unassigned')}>
                  {primaryTask?.handle || t('unassigned')}
                </span>
                {tasks.length > 1 && (
                  <span className="omnimux-social-muted-tag">{`+${tasks.length - 1}`}</span>
                )}
              </div>

              <div className="omnimux-social-pub-status-cell">
                <div>{taskStatusIndicator(displayStatus, t)}</div>
                {rowHint && (
                  <div
                    className="omnimux-social-pub-row-hint"
                    data-tone={rowHintTone}
                    title={rowHint}
                  >
                    {rowHint}
                  </div>
                )}
              </div>

              <div className="omnimux-social-pub-time-cell">{timeText}</div>

              <div className="omnimux-social-pub-actions-cell" onClick={(e) => e.stopPropagation()}>
                {!batchMode && (
                  <>
                    {singleTask ? (
                      <TaskStageButtons
                        rec={rec}
                        task={singleTask}
                        isTaskPublishing={isTaskLocked(rec.id, singleTask.id, hasActiveTask, inflightKeys)}
                        inflightKeys={inflightKeys}
                        busyKey={busyKey}
                        size="xs"
                        t={t}
                        onPreflight={onPreflight}
                        onInject={onInject}
                        onConfirmPublish={onConfirmPublish}
                        onPublishNow={onPublishNow}
                        onOpenWindow={onOpenWindow}
                        onRetry={onRetry}
                        onVerifyUncertain={onVerifyUncertain}
                      />
                    ) : (
                      <>
                        {canMultiPreflight && (
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={hasActiveTask || isRecordInFlight}
                            loading={inflightKeys.has(`pre:${rec.id}`)}
                            onClick={() => onPreflight?.(rec.id, {}, `pre:${rec.id}`)}
                          >
                            {t('pubRunPreflight')}
                          </Button>
                        )}
                        {tasks.length > 1 && (
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-expanded={expanded}
                            onClick={() => toggleExpanded(rec.id)}
                          >
                            {expanded
                              ? t('pubDetailCollapseTasks')
                              : t('pubDetailExpandTasks').replace('{n}', String(tasks.length))}
                          </Button>
                        )}
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={hasActiveTask || isRecordInFlight}
                      onClick={() => onDelete?.(rec.id)}
                    >
                      {t('pubDeleteDraft')}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {expanded && (
              <div className="omnimux-social-pub-subrows">
                {tasks.map((task) => (
                  <div key={task.id} className="omnimux-social-pub-subrow">
                    <div className="omnimux-social-notice-col">
                      <div className="omnimux-social-row">
                        <strong>{task.handle}</strong>
                        {taskStatusIndicator(task.status, t)}
                      </div>
                      {ACTIONABLE_HINT_STATUSES.has(task.status) && task.message && (
                        <span className="omnimux-social-subline">{task.message}</span>
                      )}
                    </div>
                    <div className="omnimux-social-row">
                      <TaskStageButtons
                        rec={rec}
                        task={task}
                        isTaskPublishing={isTaskLocked(rec.id, task.id, hasActiveTask, inflightKeys)}
                        inflightKeys={inflightKeys}
                        busyKey={busyKey}
                        size="xs"
                        t={t}
                        onPreflight={onPreflight}
                        onInject={onInject}
                        onConfirmPublish={onConfirmPublish}
                        onPublishNow={onPublishNow}
                        onOpenWindow={onOpenWindow}
                        onRetry={onRetry}
                        onVerifyUncertain={onVerifyUncertain}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function PublishRecordDrawer({
  record,
  inflightKeys,
  busyKey,
  t,
  onClose,
  onPreflight,
  onInject,
  onConfirmPublish,
  onPublishNow,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
  onDelete,
}) {
  const { tasks, hasActiveTask, isRecordInFlight } = computeRecordFlags(record, inflightKeys)
  const plat = record ? resolvePlatformInfo(record.platform) : null
  const media = Array.isArray(record?.media) ? record.media : []

  return (
    <Drawer
      open={Boolean(record)}
      onClose={onClose}
      title={t('pubDetailTitle')}
      width="min(460px, 100vw)"
      footer={
        record ? (
          <div className="omnimux-social-toolbar-row">
            <Button
              variant="danger"
              size="sm"
              disabled={hasActiveTask || isRecordInFlight}
              onClick={() => onDelete?.(record.id)}
            >
              {t('pubDeleteConfirmBtn')}
            </Button>
          </div>
        ) : null
      }
    >
      {record && plat && (
        <>
          <div className="omnimux-social-drawer-section">
            <div className="omnimux-social-card-head">
              <div className="omnimux-social-card-title">
                <PlatformGlyph platform={plat.id} size={16} />
                <span>{record.title || record.caption || t('pubModeText')}</span>
              </div>
              {taskStatusIndicator(tasks.length === 1 ? tasks[0].status : record.status, t)}
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('pubSummaryPlatform')}</span>
              <span className="omnimux-social-kv-v">{plat.label}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('pubSummaryVisibility')}</span>
              <span className="omnimux-social-kv-v">
                {t(VISIBILITY_LABEL_KEY[record.visibility] || 'pubVisPublic')}
              </span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('pubSummaryMode')}</span>
              <span className="omnimux-social-kv-v">
                {record.headless === false ? t('pubHeadlessOff') : t('pubHeadlessOn')}
              </span>
            </div>
            {record.createdAt && (
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubDetailCreatedAt')}</span>
                <span className="omnimux-social-kv-v">{formatDateTime(record.createdAt)}</span>
              </div>
            )}
            {record.updatedAt && (
              <div className="omnimux-social-kv">
                <span className="omnimux-social-kv-k">{t('pubDetailUpdatedAt')}</span>
                <span className="omnimux-social-kv-v">{formatDateTime(record.updatedAt)}</span>
              </div>
            )}
          </div>

          {media.length > 0 && (
            <div className="omnimux-social-drawer-section">
              <h3 className="omnimux-social-section-title">{t('pubDetailMediaTitle')}</h3>
              <div className="omnimux-social-pub-drawer-media">
                {media.map((m, idx) => {
                  const mediaSrc = m.previewUrl || (m.sha256 ? api.publishMediaUrl(m.sha256) : '')
                  return (
                    <div key={m.sha256 || `${m.fileName || 'media'}-${idx}`} className="omnimux-social-pub-drawer-media-item">
                      {mediaSrc && (
                        m.kind === 'video' ? (
                          <video
                            src={mediaSrc}
                            controls
                            preload="metadata"
                            className="omnimux-social-preview-video"
                            aria-label={m.fileName || t('pubModeVideo')}
                          />
                        ) : (
                          <img
                            src={mediaSrc}
                            alt={m.fileName || t('pubModeImage')}
                            className="omnimux-social-preview-img"
                          />
                        )
                      )}
                      <div className="omnimux-social-row">
                        <span className="omnimux-social-subline">{m.fileName || m.sha256?.slice(0, 12)}</span>
                        {m.bytes > 0 && (
                          <span className="omnimux-social-muted-tag">{formatFileSize(m.bytes)}</span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {(record.caption || (Array.isArray(record.tags) && record.tags.length > 0)) && (
            <div className="omnimux-social-drawer-section">
              <h3 className="omnimux-social-section-title">{t('pubDetailCaptionTitle')}</h3>
              {record.caption && (
                <div className="omnimux-social-pub-drawer-caption">{record.caption}</div>
              )}
              {Array.isArray(record.tags) && record.tags.length > 0 && (
                <div className="omnimux-social-preview-tags">
                  {record.tags.map((tag) => (
                    <span key={tag} className="omnimux-social-preview-tag">{`#${tag}`}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="omnimux-social-drawer-section">
            <h3 className="omnimux-social-section-title">{t('pubDetailTasksTitle')}</h3>
            <div className="omnimux-social-item-list">
              {tasks.map((task) => (
                <div key={task.id} className="omnimux-social-task-row">
                  <div className="omnimux-social-notice-col">
                    <div className="omnimux-social-row">
                      <strong>{task.handle}</strong>
                      {taskStatusIndicator(task.status, t)}
                      {task.exitKey && (
                        <span className="omnimux-social-muted-tag omnimux-social-mono">{task.exitKey}</span>
                      )}
                    </div>
                    {task.message && (
                      <span className="omnimux-social-subline">{task.message}</span>
                    )}
                    {task.publishedUrl && /^https?:\/\//i.test(task.publishedUrl) && (
                      <a
                        href={task.publishedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="omnimux-social-analytics-link"
                      >
                        {t('pubDetailPublishedLink')}
                      </a>
                    )}
                  </div>
                  <div className="omnimux-social-row">
                    <TaskStageButtons
                      rec={record}
                      task={task}
                      isTaskPublishing={isTaskLocked(record.id, task.id, hasActiveTask, inflightKeys)}
                      inflightKeys={inflightKeys}
                      busyKey={busyKey}
                      size="xs"
                      t={t}
                      onPreflight={onPreflight}
                      onInject={onInject}
                      onConfirmPublish={onConfirmPublish}
                      onPublishNow={onPublishNow}
                      onOpenWindow={onOpenWindow}
                      onRetry={onRetry}
                      onVerifyUncertain={onVerifyUncertain}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </Drawer>
  )
}
