import { Badge, Button, EmptyState, IconButton } from 'dsh-ui-kit'
import {
  canDeriveMultiView,
  isSuccessStatus,
  isTerminalStatus,
  multiViewProgress,
  multiViewState,
  parseTaskMeta,
  partitionTasks,
  taskKey,
} from '../domain/history-helpers.js'
import { IconGrid, IconHistory, IconPlayFilled, IconTrash, IconVideoFilm } from '../icons.jsx'

function isVideoTask(task) {
  return ['motion', 'replace', 'recreate'].includes(task?.kind)
}

function handleCardKeyDown(e, action) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    action()
  }
}

export function HistoryPanel({
  t,
  tasks = [],
  onOpenPreview,
  onOpenMultiView,
  onGenerateMultiView,
  onUseInMotion,
  onDeleteTask,
  onRetryTask,
}) {
  const { roots, childByParent } = partitionTasks(tasks)

  if (roots.length === 0) {
    return (
      <EmptyState
        icon={<IconHistory size={22} />}
        title={t('No generation history yet')}
        description={t('Generated characters, multi-view sheets, and motion videos appear here')}
      />
    )
  }

  return (
    <div className="inf-grid-cards" data-history-grid="true">
      {roots.map((task) => {
        const key = taskKey(task)
        const childMv = childByParent.get(key)
        const mvState = multiViewState(childMv)
        const mvPct = multiViewProgress(childMv)
        const meta = parseTaskMeta(task)
        const done = isSuccessStatus(task)
        const terminal = isTerminalStatus(task.status)
        const video = isVideoTask(task)
        const canMv = canDeriveMultiView(task)

        return (
          <div
            key={key}
            role="button"
            tabIndex={0}
            className="inf-media-card"
            data-kind="history"
            data-task-id={key}
            aria-label={meta.brief || task.prompt?.slice(0, 48) || key}
            onClick={() => onOpenPreview(task, childMv)}
            onKeyDown={(e) => handleCardKeyDown(e, () => onOpenPreview(task, childMv))}
          >
            {task.outputUrl ? (
              video ? (
                <video src={task.outputUrl} muted playsInline preload="metadata" />
              ) : (
                <img src={task.outputUrl} alt={meta.brief || task.prompt || t('Character')} loading="lazy" />
              )
            ) : null}

            {video && done ? (
              <span className="inf-play-circle" aria-hidden="true">
                <IconPlayFilled size={18} />
              </span>
            ) : null}

            {!terminal ? (
              <div className="inf-card-status-overlay">
                <Badge variant="info" size="sm">{t(task.status || 'RUNNING')}</Badge>
                <span>{task.progress || '10%'}</span>
              </div>
            ) : !done ? (
              <div className="inf-card-status-overlay">
                <Badge variant="error" size="sm">{t('Failed')}</Badge>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRetryTask(key)
                  }}
                >
                  {t('Retry')}
                </Button>
              </div>
            ) : null}

            {/* Embedded 1:1 Multi-View Corner Tile */}
            {mvState !== 'absent' ? (
              <Button
                variant="ghost"
                className="inf-mv-tile"
                aria-label={t('View multi-view')}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenMultiView(task, childMv)
                }}
              >
                {mvState === 'ready' && childMv?.outputUrl ? (
                  <img src={childMv.outputUrl} alt="" loading="lazy" />
                ) : mvState === 'failed' ? (
                  <Badge variant="error" size="sm">!</Badge>
                ) : (
                  <span className="inf-mv-pct">{mvPct}%</span>
                )}
              </Button>
            ) : null}

            {/* Clean Hover/Focus Overlay Actions (keeps rest state sleek like cloud) */}
            <div className="inf-card-hover-bar">
              <span className="inf-row-wrap">
                {done && !video && task.outputUrl ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    className="inf-hover-act-btn"
                    leadingIcon={<IconVideoFilm size={12} />}
                    onClick={(e) => {
                      e.stopPropagation()
                      onUseInMotion(task.outputUrl)
                    }}
                  >
                    {t('Turn to motion')}
                  </Button>
                ) : null}
                {done && !video && canMv && mvState === 'absent' ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    className="inf-hover-act-btn"
                    leadingIcon={<IconGrid size={12} />}
                    onClick={(e) => {
                      e.stopPropagation()
                      onGenerateMultiView(key)
                    }}
                  >
                    {t('Multi-view')}
                  </Button>
                ) : null}
              </span>
              <IconButton
                size="xs"
                variant="secondary"
                className="inf-hover-act-btn"
                aria-label={t('Delete')}
                onClick={(e) => {
                  e.stopPropagation()
                  onDeleteTask(key)
                }}
              >
                <IconTrash size={12} />
              </IconButton>
            </div>
          </div>
        )
      })}
    </div>
  )
}
