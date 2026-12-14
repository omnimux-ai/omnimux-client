import { useEffect, useRef, useState } from 'react'
import { Badge, Button } from 'dsh-ui-kit'

const ACTIVE_TASK_STATUSES = new Set(['running', 'queued', 'inject', 'submitting', 'preflight'])

function statusVariant(status) {
  if (status === 'completed') return 'success'
  if (status === 'failed' || status === 'uncertain') return 'error'
  if (status === 'needs_human_auth' || status === 'cancelled') return 'warning'
  return 'info'
}

function formatTaskStatus(task, t) {
  if (task.status === 'running' && typeof task.percent === 'number') {
    return `${task.percent}%`
  }
  switch (task.status) {
    case 'completed':
      return t('activityStatusDone')
    case 'failed':
      return t('activityStatusFailed')
    case 'cancelled':
      return t('activityStatusCancelled')
    case 'uncertain':
      return t('activityStatusUncertain')
    case 'needs_human_auth':
      return t('activityStatusAuth')
    default:
      return t('activityStatusRunning')
  }
}

export function ActivityCenterPopover({
  tasks = [],
  transport = 'idle',
  onClearCompleted,
  visible = true,
  t,
}) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef(null)
  const list = Array.isArray(tasks) ? tasks : []
  const activeCount = list.filter((item) => ACTIVE_TASK_STATUSES.has(item.status)).length
  const completedCount = list.length - activeCount

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    const handlePointerDown = (event) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <div className="omnimux-social-activity-anchor" ref={anchorRef}>
      <Button
        variant="secondary"
        size="sm"
        data-activity-trigger="true"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{t('activityCenterBtn')}</span>
        {(activeCount > 0 || list.length > 0) && (
          <Badge variant={activeCount > 0 ? 'info' : 'neutral'} data-activity-count="true">
            {activeCount > 0 ? activeCount : list.length}
          </Badge>
        )}
      </Button>

      {open && (
        <div
          className="omnimux-social-activity-popover"
          role="dialog"
          aria-label={t('activityCenterTitle')}
          data-activity-popover="true"
        >
          <div className="omnimux-social-activity-head">
            <div className="omnimux-social-row">
              <strong className="omnimux-social-activity-title">{t('activityCenterTitle')}</strong>
              {transport !== 'idle' && (
                <Badge variant={transport === 'sse' ? 'info' : 'neutral'} data-activity-transport={transport}>
                  {t(transport === 'sse' ? 'activitySseLive' : 'activityPollFallback')}
                </Badge>
              )}
            </div>
            <Button
              variant="ghost"
              size="xs"
              data-activity-clear="true"
              disabled={completedCount === 0}
              onClick={() => void onClearCompleted?.()}
            >
              {t('activityClearDone')}
            </Button>
          </div>

          {list.length === 0 ? (
            <div className="omnimux-social-subline" data-activity-empty="true">
              {t('activityEmpty')}
            </div>
          ) : (
            <div className="omnimux-social-activity-list">
              {list.map((task) => {
                const isRunning = ACTIVE_TASK_STATUSES.has(task.status)
                const progressRatio = task.status === 'completed'
                  ? 1
                  : typeof task.percent === 'number'
                    ? Math.max(0.05, Math.min(1, task.percent / 100))
                    : isRunning
                      ? 0.25
                      : 1
                return (
                  <div
                    key={task.id}
                    className="omnimux-social-activity-item"
                    data-activity-task-id={task.id}
                    data-activity-status={task.status}
                  >
                    <div className="omnimux-social-activity-item-top">
                      <span className="omnimux-social-activity-item-label">{task.label}</span>
                      <Badge variant={statusVariant(task.status)}>{formatTaskStatus(task, t)}</Badge>
                    </div>
                    {task.detail && (
                      <div className="omnimux-social-subline">{task.detail}</div>
                    )}
                    <div className="omnimux-social-progress-track">
                      <div
                        className="omnimux-social-progress-fill"
                        style={{ '--social-progress': progressRatio }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
