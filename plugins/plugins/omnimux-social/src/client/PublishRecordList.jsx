import { useEffect, useState } from 'react'
import { Badge, Button, Drawer, IconButton, IconTrashOutline16, ModalDialog } from 'dsh-ui-kit'
import { SelectionCheckbox } from './AccountCard.jsx'
import { formatDateTime } from './analytics/format.js'
import { api } from './api.js'
import { PlatformBadge, resolvePlatformInfo } from './platforms.js'
import { formatFileSize, withVideoThumbnailTimeHint } from './publish-capabilities.js'

const VISIBILITY_LABEL_KEY = {
  public: 'pubVisPublic',
  friends: 'pubVisFriends',
  private: 'pubVisPrivate',
  unlisted: 'pubVisUnlisted',
}

const ACTIONABLE_HINT_STATUSES = new Set(['failed', 'needs_human_auth', 'uncertain'])

const PROGRESS_PHASE_KEY = {
  inject: 'pubProgressPhaseInject',
  uploading: 'pubProgressPhaseUploading',
  transcoding: 'pubProgressPhaseTranscoding',
  checking: 'pubProgressPhaseChecking',
  ready: 'pubProgressPhaseReady',
}

export function taskStatusIndicator(status, t) {
  if (status === 'published' || status === 'saved_to_platform_draft') {
    return (
      <span className="omnimux-social-status-dot" data-tone="success">
        <span className="omnimux-social-dot" aria-hidden="true" />
        <span>{t(status === 'saved_to_platform_draft' ? 'pubStagePlatformDraft' : 'pubStagePublished')}</span>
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
    case 'scheduled':
      return <Badge variant="info">{t('pubStageScheduled')}</Badge>
    case 'paused_schedule':
      return <Badge variant="warning">{t('pubStagePausedSchedule')}</Badge>
    case 'missed':
      return <Badge variant="warning">{t('pubStageMissed')}</Badge>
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
      return <span className="omnimux-social-muted-tag">{t('pubStageCancelled')}</span>
    default:
      return <span className="omnimux-social-muted-tag">{t('pubStageDraft')}</span>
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
  const cover = record?.cover && typeof record.cover === 'object' ? record.cover : null
  const coverSrc = cover
    ? (cover.previewUrl || (cover.sha256 ? api.publishMediaUrl(cover.sha256) : ''))
    : ''
  const mediaSrc = firstMedia
    ? (firstMedia.previewUrl || (firstMedia.sha256 ? api.publishMediaUrl(firstMedia.sha256) : ''))
    : ''
  const [mediaError, setMediaError] = useState(false)
  const [coverError, setCoverError] = useState(false)

  useEffect(() => {
    setMediaError(false)
  }, [firstMedia?.sha256, firstMedia?.previewUrl])

  useEffect(() => {
    setCoverError(false)
  }, [cover?.sha256, cover?.previewUrl])

  const effectiveKind = firstMedia?.kind || record?.mode || 'text'

  return (
    <div className="omnimux-social-pub-thumb">
      {effectiveKind === 'video' && coverSrc && !coverError ? (
        <>
          <img
            className="omnimux-social-pub-thumb-media"
            src={coverSrc}
            alt={cover?.fileName || record?.title || t('pubModeVideo')}
            loading="lazy"
            onError={() => setCoverError(true)}
          />
          <span className="omnimux-social-pub-thumb-badge" aria-hidden="true">
            <PlayThumbGlyph />
          </span>
        </>
      ) : firstMedia?.kind === 'video' && mediaSrc && !mediaError ? (
        <>
          <video
            className="omnimux-social-pub-thumb-media"
            src={withVideoThumbnailTimeHint(mediaSrc)}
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

function computeRecordFlags(rec, inflightKeys, busyRecordIds) {
  const tasks = Array.isArray(rec?.tasks) ? rec.tasks : []
  const hasActiveTask =
    rec?.status === 'queued' ||
    rec?.status === 'inject' ||
    rec?.status === 'submitting' ||
    tasks.some((tk) => tk.status === 'queued' || tk.status === 'inject' || tk.status === 'submitting')
  const isRecordInFlight = Boolean(
    (rec?.id && busyRecordIds?.has?.(rec.id)) ||
    [...(inflightKeys || [])].some(
      (k) =>
        k === `pre:${rec?.id}` ||
        k === `delete:${rec?.id}` ||
        k.startsWith(`publish-now:${rec?.id}:`) ||
        k.startsWith(`confirm-publish:${rec?.id}:`) ||
        k.startsWith(`verify:${rec?.id}:`) ||
        k.startsWith(`${rec?.id}:`),
    ),
  )
  return { tasks, hasActiveTask, isRecordInFlight }
}

export function isRecordDeleteLocked(rec, inflightKeys, busyRecordIds) {
  const { hasActiveTask, isRecordInFlight } = computeRecordFlags(rec, inflightKeys, busyRecordIds)
  return hasActiveTask || isRecordInFlight
}

function isTaskLocked(recId, taskId, hasActiveTask, inflightKeys, busyRecordIds, busyTaskIds) {
  const keyPrefix = `${recId}:${taskId}`
  if (hasActiveTask) return true
  if (busyRecordIds?.has?.(recId) || busyTaskIds?.has?.(taskId)) return true
  return [...(inflightKeys || [])].some(
    (k) =>
      k === `pre:${recId}` ||
      k === `delete:${recId}` ||
      k === `publish-now:${keyPrefix}` ||
      k === `confirm-publish:${keyPrefix}` ||
      k === `verify:${keyPrefix}` ||
      k === `${keyPrefix}:pre` ||
      k === `${keyPrefix}:inject` ||
      k === `${keyPrefix}:retry` ||
      k === `${keyPrefix}:open`,
  )
}

function TaskProgressBar({ task, t }) {
  if (!task || !['queued', 'preflight', 'inject', 'submitting'].includes(task.status)) return null
  const prog = task.progress
  if (!prog || typeof prog !== 'object') return null
  const pct = typeof prog.percent === 'number' && Number.isFinite(prog.percent)
    ? Math.max(0, Math.min(100, Math.round(prog.percent)))
    : null
  const phaseLabel = prog.phase ? t(PROGRESS_PHASE_KEY[prog.phase] || 'pubProgressPhaseUploading') : t('pubProgressPhaseUploading')
  return (
    <div className="omnimux-social-pub-progress-wrap" data-task-progress={task.id}>
      <div className="omnimux-social-pub-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <div
          className="omnimux-social-pub-progress-fill"
          data-indeterminate={pct === null ? 'true' : undefined}
          style={pct !== null ? { width: `${pct}%` } : undefined}
        />
      </div>
      <div className="omnimux-social-pub-progress-meta">
        <span>{phaseLabel}</span>
        {pct !== null && <span>{`${pct}%`}</span>}
        {prog.detail && <span title={prog.detail}>{prog.detail}</span>}
      </div>
    </div>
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
  onCancelTask,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
  onPauseSchedule,
  onResumeSchedule,
}) {
  const keyPrefix = `${rec.id}:${task.id}`
  const isDeviceTask = task?.runtimeKind === 'device' || Boolean(task?.deviceId)
  if (task.status === 'scheduled') {
    return (
      <>
        {typeof onPauseSchedule === 'function' && (
          <Button
            variant="outline"
            size={size}
            data-pause-task={task.id}
            disabled={isTaskPublishing}
            onClick={() => onPauseSchedule(rec.id, task)}
          >
            {t('pubPauseScheduleBtn')}
          </Button>
        )}
        {typeof onCancelTask === 'function' && (
          <Button
            variant="ghost"
            size={size}
            data-cancel-task={task.id}
            disabled={isTaskPublishing}
            onClick={() => onCancelTask(rec.id, task)}
          >
            {t('pubCancelBtn')}
          </Button>
        )}
      </>
    )
  }
  if (task.status === 'paused_schedule') {
    return (
      <>
        {typeof onResumeSchedule === 'function' && (
          <Button
            variant="secondary"
            size={size}
            data-resume-task={task.id}
            disabled={isTaskPublishing}
            onClick={() => onResumeSchedule(rec.id, task)}
          >
            {t('pubResumeScheduleBtn')}
          </Button>
        )}
        {typeof onCancelTask === 'function' && (
          <Button
            variant="ghost"
            size={size}
            data-cancel-task={task.id}
            disabled={isTaskPublishing}
            onClick={() => onCancelTask(rec.id, task)}
          >
            {t('pubCancelBtn')}
          </Button>
        )}
      </>
    )
  }
  if (task.status === 'missed') {
    return (
      <Button
        variant="secondary"
        size={size}
        disabled={isTaskPublishing}
        loading={inflightKeys.has(`${keyPrefix}:retry`) || busyKey === `${keyPrefix}:retry`}
        onClick={() => onRetry?.(rec.id, { taskId: task.id }, `${keyPrefix}:retry`)}
      >
        {t('pubRetry')}
      </Button>
    )
  }
  if (task.status === 'queued' || task.status === 'preflight' || task.status === 'inject' || task.status === 'submitting') {
    const cancelKey = `cancel:${rec.id}:${task.id}`
    const cancelling = inflightKeys.has(cancelKey) || busyKey === cancelKey
    return (
      <>
        {task.status === 'preflight' && (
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
        )}
        {typeof onCancelTask === 'function' && (
          <Button
            variant="outline"
            size={size}
            data-cancel-task={task.id}
            disabled={cancelling}
            loading={cancelling}
            onClick={() => onCancelTask(rec.id, task)}
          >
            {t('pubCancelBtn')}
          </Button>
        )}
      </>
    )
  }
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
  if (task.status === 'awaiting_confirm') {
    return (
      <>
        {isDeviceTask && (
          <Button
            variant="secondary"
            size={size}
            disabled={isTaskPublishing}
            loading={inflightKeys.has(`${keyPrefix}:open`) || busyKey === `${keyPrefix}:open`}
            onClick={() => onOpenWindow?.(task.accountId, `${keyPrefix}:open`, rec.id, task.id)}
          >
            {t('deviceOpenScreenBtn')}
          </Button>
        )}
        <Button
          variant="primary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`confirm-publish:${keyPrefix}`)}
          onClick={() => onConfirmPublish?.(rec.id, task)}
        >
          {t('pubConfirmBtn')}
        </Button>
      </>
    )
  }
  if (task.status === 'needs_human_auth') {
    return (
      <>
        {isDeviceTask && task.reasonCode === 'device_media_import_manual' && typeof onConfirmPublish === 'function' && (
          <Button
            variant="primary"
            size={size}
            disabled={isTaskPublishing}
            loading={inflightKeys.has(`confirm-publish:${keyPrefix}`) || busyKey === `confirm-publish:${keyPrefix}`}
            onClick={() => onConfirmPublish(rec.id, task)}
          >
            {t('devicePublishConfirmBtn')}
          </Button>
        )}
        <Button
          variant="secondary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`${keyPrefix}:open`) || busyKey === `${keyPrefix}:open`}
          onClick={() => onOpenWindow?.(task.accountId, `${keyPrefix}:open`, rec.id, task.id)}
        >
          {isDeviceTask ? t('deviceOpenScreenBtn') : t('pubOpenWindow')}
        </Button>
        <Button
          variant="outline"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`${keyPrefix}:retry`) || busyKey === `${keyPrefix}:retry`}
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
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`${keyPrefix}:open`) || busyKey === `${keyPrefix}:open`}
          onClick={() => onOpenWindow?.(task.accountId, `${keyPrefix}:open`, rec.id, task.id)}
        >
          {isDeviceTask ? t('deviceOpenScreenBtn') : t('pubOpenWindow')}
        </Button>
        <Button
          variant="primary"
          size={size}
          disabled={isTaskPublishing}
          loading={inflightKeys.has(`verify:${keyPrefix}`)}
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
  busyRecordIds,
  busyTaskIds,
  batchMode = false,
  batchBusy = false,
  selectedIds,
  onToggleSelect,
  t,
  onInspect,
  onEditRecord,
  onReuseRecord,
  onPreflight,
  onInject,
  onConfirmPublish,
  onPublishNow,
  onCancelTask,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
  onPauseSchedule,
  onResumeSchedule,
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
        const { tasks, hasActiveTask, isRecordInFlight } = computeRecordFlags(rec, inflightKeys, busyRecordIds)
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
        const failedTasks = tasks.filter((tk) => tk.status === 'failed')
        const isMultiFailed = !isSingleTask && displayStatus === 'failed' && failedTasks.length > 1
        const firstFailedName = failedTasks[0]?.handle || primaryTask?.handle || t('unassigned')
        const rowHint = isMultiFailed
          ? t('pubMultiTaskSummary').replace('{n}', String(failedTasks.length)).replace('{name}', firstFailedName)
          : (actionableTask ? actionableTask.message : '')
        const rowHintTitle = isMultiFailed && actionableTask?.message
          ? `${rowHint} (${actionableTask.message})`
          : rowHint
        const rowHintTone = !isMultiFailed && actionableTask?.status === 'needs_human_auth' ? 'warn' : 'error'
        const titleText = rec.title || rec.caption || t('pubModeText')
        const timeText = formatDateTime(rec.updatedAt || rec.createdAt)
        const expanded = !batchMode && !isSingleTask && expandedIds.has(rec.id)
        const canMultiPreflight = !isSingleTask && tasks.some((tk) => tk.status === 'draft' || tk.status === 'failed')
        const recordLocked = hasActiveTask || isRecordInFlight
        const interactionDisabled = recordLocked || batchBusy
        const isSelected = batchMode && !recordLocked && Boolean(selectedIds?.has?.(rec.id))

        const isDraftRecord = displayStatus === 'draft'
        const isReusableRecord = displayStatus === 'failed' || displayStatus === 'published' || displayStatus === 'saved_to_platform_draft' || displayStatus === 'cancelled'
        const useIconDelete = singleTask
          ? ['draft', 'failed', 'needs_human_auth', 'uncertain'].includes(singleTask.status)
          : Boolean(canMultiPreflight && (isDraftRecord || isReusableRecord))
        const activeProgressTask = singleTask || tasks.find((tk) => tk.progress && ['queued', 'preflight', 'inject', 'submitting'].includes(tk.status)) || null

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
                      <PlatformBadge platform={pInfo.id} size={16} shape="rounded" />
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
                {(primaryTask?.runtimeKind === 'device' || primaryTask?.deviceId) && (
                  <span className="omnimux-social-muted-tag">{t('devicePublishMobileTag')}</span>
                )}
                {(rec.runtimeKind === 'official_api' || primaryTask?.runtimeKind === 'official_api') && (
                  <Badge variant="info">{t('runtimeOfficialApi')}</Badge>
                )}
                {typeof primaryTask?.publishedUrl === 'string' && /^https:\/\//i.test(primaryTask.publishedUrl.trim()) && (rec.runtimeKind === 'official_api' || primaryTask?.runtimeKind === 'official_api') && (
                  <a
                    href={primaryTask.publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="omnimux-social-tt-link"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {t('ttViewOnTikTok')}
                  </a>
                )}
                {tasks.length > 1 && (
                  <span className="omnimux-social-muted-tag">{`+${tasks.length - 1}`}</span>
                )}
              </div>

              <div className="omnimux-social-pub-status-cell">
                <div>{taskStatusIndicator(displayStatus, t)}</div>
                <TaskProgressBar task={activeProgressTask} t={t} />
                {rowHint && (
                  <div
                    className="omnimux-social-pub-row-hint"
                    data-tone={rowHintTone}
                    title={rowHintTitle}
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
                        isTaskPublishing={isTaskLocked(rec.id, singleTask.id, hasActiveTask, inflightKeys, busyRecordIds, busyTaskIds)}
                        inflightKeys={inflightKeys}
                        busyKey={busyKey}
                        size="xs"
                        t={t}
                        onPreflight={onPreflight}
                        onInject={onInject}
                        onConfirmPublish={onConfirmPublish}
                        onPublishNow={onPublishNow}
                        onCancelTask={onCancelTask}
                        onOpenWindow={onOpenWindow}
                        onRetry={onRetry}
                        onVerifyUncertain={onVerifyUncertain}
                        onPauseSchedule={onPauseSchedule}
                        onResumeSchedule={onResumeSchedule}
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
                    {isDraftRecord && (
                      <Button
                        variant="ghost"
                        size="xs"
                        data-pub-edit-record={rec.id}
                        disabled={hasActiveTask || isRecordInFlight}
                        onClick={() => onEditRecord?.(rec)}
                      >
                        {t('pubEditDraftAction')}
                      </Button>
                    )}
                    {isReusableRecord && (
                      <Button
                        variant="ghost"
                        size="xs"
                        data-pub-reuse-record={rec.id}
                        disabled={hasActiveTask || isRecordInFlight}
                        onClick={() => onReuseRecord?.(rec)}
                      >
                        {t('pubReuseAction')}
                      </Button>
                    )}
                    {useIconDelete ? (
                      <IconButton
                        variant="ghost"
                        size="xs"
                        staticScale
                        data-pub-delete-record={rec.id}
                        aria-label={t('pubDeleteDraft')}
                        title={t('pubDeleteDraft')}
                        disabled={hasActiveTask || isRecordInFlight}
                        onClick={() => onDelete?.(rec.id)}
                      >
                        <IconTrashOutline16 size={13} />
                      </IconButton>
                    ) : (
                      <Button
                        variant="ghost"
                        size="xs"
                        data-pub-delete-record={rec.id}
                        disabled={hasActiveTask || isRecordInFlight}
                        onClick={() => onDelete?.(rec.id)}
                      >
                        {t('pubDeleteDraft')}
                      </Button>
                    )}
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
                        {(task.runtimeKind === 'device' || task.deviceId) && (
                          <span className="omnimux-social-muted-tag">{t('devicePublishMobileTag')}</span>
                        )}
                        {taskStatusIndicator(task.status, t)}
                      </div>
                      <TaskProgressBar task={task} t={t} />
                      {ACTIONABLE_HINT_STATUSES.has(task.status) && task.message && (
                        <span className="omnimux-social-subline">{task.message}</span>
                      )}
                    </div>
                    <div className="omnimux-social-row">
                      <TaskStageButtons
                        rec={rec}
                        task={task}
                        isTaskPublishing={isTaskLocked(rec.id, task.id, hasActiveTask, inflightKeys, busyRecordIds, busyTaskIds)}
                        inflightKeys={inflightKeys}
                        busyKey={busyKey}
                        size="xs"
                        t={t}
                        onPreflight={onPreflight}
                        onInject={onInject}
                        onConfirmPublish={onConfirmPublish}
                        onPublishNow={onPublishNow}
                        onCancelTask={onCancelTask}
                        onOpenWindow={onOpenWindow}
                        onRetry={onRetry}
                        onVerifyUncertain={onVerifyUncertain}
                        onPauseSchedule={onPauseSchedule}
                        onResumeSchedule={onResumeSchedule}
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
  busyRecordIds,
  busyTaskIds,
  t,
  onClose,
  onEditRecord,
  onReuseRecord,
  onPreflight,
  onInject,
  onConfirmPublish,
  onPublishNow,
  onCancelTask,
  onOpenWindow,
  onRetry,
  onVerifyUncertain,
  onOpenManager,
  onPauseSchedule,
  onResumeSchedule,
  onRescheduleTaskRequest,
  onDelete,
}) {
  const [evidenceLightbox, setEvidenceLightbox] = useState(null)
  useEffect(() => {
    setEvidenceLightbox(null)
  }, [record?.id])
  const { tasks, hasActiveTask, isRecordInFlight } = computeRecordFlags(record, inflightKeys, busyRecordIds)
  const plat = record ? resolvePlatformInfo(record.platform) : null
  const media = Array.isArray(record?.media) ? record.media : []
  const drawerStatus = tasks.length === 1 ? tasks[0].status : record?.status
  const canEdit = drawerStatus === 'draft' && typeof onEditRecord === 'function'
  const canReuse = ['failed', 'published', 'saved_to_platform_draft', 'cancelled'].includes(drawerStatus) && typeof onReuseRecord === 'function'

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
            <div className="omnimux-social-row">
              {canEdit && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={hasActiveTask || isRecordInFlight}
                  onClick={() => {
                    onClose?.()
                    onEditRecord?.(record)
                  }}
                >
                  {t('pubEditDraftAction')}
                </Button>
              )}
              {canReuse && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={hasActiveTask || isRecordInFlight}
                  onClick={() => {
                    onClose?.()
                    onReuseRecord?.(record)
                  }}
                >
                  {t('pubReuseAction')}
                </Button>
              )}
            </div>
          </div>
        ) : null
      }
    >
      {record && plat && (
        <>
          <div className="omnimux-social-drawer-section">
            <div className="omnimux-social-card-head">
              <div className="omnimux-social-card-title">
                <PlatformBadge platform={plat.id} size={20} shape="rounded" />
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

          {record.cover && typeof record.cover === 'object' && (
            <div className="omnimux-social-drawer-section">
              <h3 className="omnimux-social-section-title">{t('pubDetailCoverTitle')}</h3>
              <div className="omnimux-social-pub-drawer-media">
                <div className="omnimux-social-pub-drawer-media-item">
                  <img
                    src={record.cover.previewUrl || (record.cover.sha256 ? api.publishMediaUrl(record.cover.sha256) : '')}
                    alt={record.cover.fileName || t('pubFieldCover')}
                    className="omnimux-social-preview-img"
                  />
                  <div className="omnimux-social-row">
                    <span className="omnimux-social-subline">{record.cover.fileName || record.cover.sha256?.slice(0, 12)}</span>
                    {record.cover.bytes > 0 && (
                      <span className="omnimux-social-muted-tag">{formatFileSize(record.cover.bytes)}</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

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
                      {(task.runtimeKind === 'device' || task.deviceId) && (
                        <span className="omnimux-social-muted-tag">{t('devicePublishMobileTag')}</span>
                      )}
                      {taskStatusIndicator(task.status, t)}
                      {task.exitKey && (
                        <span className="omnimux-social-muted-tag omnimux-social-mono">{task.exitKey}</span>
                      )}
                    </div>
                    {task.message && (
                      <span className="omnimux-social-subline">{task.message}</span>
                    )}
                    <TaskProgressBar task={task} t={t} />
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
                    {task.evidenceImage?.id && (
                      <Button
                        variant="ghost"
                        size="xs"
                        staticScale
                        className="omnimux-social-evidence-thumb-btn"
                        data-evidence-thumb={task.evidenceImage.id}
                        aria-label={t('pubEvidencePreviewBtn')}
                        onClick={() => setEvidenceLightbox({
                          id: task.evidenceImage.id,
                          url: api.publishEvidenceUrl(task.evidenceImage.id),
                          label: task.handle || record.title || t('pubEvidenceTitle'),
                        })}
                      >
                        <img
                          src={api.publishEvidenceUrl(task.evidenceImage.id)}
                          alt={t('pubEvidenceTitle')}
                          className="omnimux-social-evidence-thumb-img"
                          loading="lazy"
                        />
                        <span className="omnimux-social-subline">{t('pubEvidencePreviewBtn')}</span>
                      </Button>
                    )}
                  </div>
                  <div className="omnimux-social-row">
                    {typeof onOpenManager === 'function' && (
                      <Button
                        variant="ghost"
                        size="xs"
                        data-open-manager={task.id}
                        onClick={() => onOpenManager(record.id, task)}
                      >
                        {t('pubOpenManagerBtn')}
                      </Button>
                    )}
                    {typeof onRescheduleTaskRequest === 'function' && (task.status === 'scheduled' || task.status === 'paused_schedule') && (
                      <Button
                        variant="secondary"
                        size="xs"
                        data-reschedule-task={task.id}
                        onClick={() => onRescheduleTaskRequest(record.id, task)}
                      >
                        {t('calRescheduleBtn')}
                      </Button>
                    )}
                    <TaskStageButtons
                      rec={record}
                      task={task}
                      isTaskPublishing={isTaskLocked(record.id, task.id, hasActiveTask, inflightKeys, busyRecordIds, busyTaskIds)}
                      inflightKeys={inflightKeys}
                      busyKey={busyKey}
                      size="xs"
                      t={t}
                      onPreflight={onPreflight}
                      onInject={onInject}
                      onConfirmPublish={onConfirmPublish}
                      onPublishNow={onPublishNow}
                      onCancelTask={onCancelTask}
                      onOpenWindow={onOpenWindow}
                      onRetry={onRetry}
                      onVerifyUncertain={onVerifyUncertain}
                      onPauseSchedule={onPauseSchedule}
                      onResumeSchedule={onResumeSchedule}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <ModalDialog
        open={Boolean(evidenceLightbox)}
        onClose={() => setEvidenceLightbox(null)}
        title={t('pubEvidenceTitle')}
        closeLabel={t('close')}
        size="lg"
        footer={(
          <Button variant="outline" size="sm" onClick={() => setEvidenceLightbox(null)}>
            {t('close')}
          </Button>
        )}
      >
        {evidenceLightbox && (
          <div className="omnimux-social-evidence-lightbox" data-evidence-lightbox="true">
            <img
              src={evidenceLightbox.url}
              alt={evidenceLightbox.label}
              className="omnimux-social-evidence-lightbox-img"
            />
          </div>
        )}
      </ModalDialog>
    </Drawer>
  )
}
