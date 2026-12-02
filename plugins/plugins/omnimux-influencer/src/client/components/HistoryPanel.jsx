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
import { IconBookmark, IconGrid, IconHistory, IconTrash, IconVideoFilm } from '../icons.jsx'

function isVideoTask(task) {
  return ['motion', 'replace', 'recreate'].includes(task?.kind)
}

export function HistoryPanel({
  t,
  tasks = [],
  onOpenPreview,
  onOpenMultiView,
  onGenerateMultiView,
  onUseInMotion,
  onSaveToAssetLibrary,
  onSaveLocalPreset,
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
    <div className="inf-grid-cards">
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
          <article key={key} className="inf-card">
            <div
              className={video ? 'inf-card-media inf-card-media-video' : 'inf-card-media'}
              onClick={() => onOpenPreview(task, childMv)}
            >
              {task.outputUrl ? (
                video ? (
                  <video src={task.outputUrl} muted playsInline preload="metadata" />
                ) : (
                  <img src={task.outputUrl} alt={meta.brief || task.prompt || t('Character')} loading="lazy" />
                )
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
            </div>

            <div className="inf-card-foot">
              <div className="inf-card-title">
                {meta.brief || task.prompt?.slice(0, 48) || key}
              </div>
              <div className="inf-row-between">
                <Badge variant="neutral" size="sm">{task.model || task.kind}</Badge>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={t('Delete')}
                  onClick={() => onDeleteTask(key)}
                >
                  <IconTrash size={12} />
                </IconButton>
              </div>
              {done ? (
                <div className="inf-card-actions">
                  {!video ? (
                    <>
                      <Button size="xs" variant="secondary" leadingIcon={<IconVideoFilm size={12} />} onClick={() => onUseInMotion(task.outputUrl)}>
                        {t('Motion video')}
                      </Button>
                      {canMv && mvState === 'absent' ? (
                        <Button size="xs" variant="outline" leadingIcon={<IconGrid size={12} />} onClick={() => onGenerateMultiView(key)}>
                          {t('Multi-view')}
                        </Button>
                      ) : null}
                      <Button size="xs" variant="ghost" leadingIcon={<IconBookmark size={12} />} onClick={() => onSaveToAssetLibrary(task)}>
                        {t('Save to asset library')}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => onSaveLocalPreset(task)}>
                        {t('Save as local preset')}
                      </Button>
                    </>
                  ) : (
                    <Button size="xs" variant="secondary" onClick={() => onOpenPreview(task, childMv)}>
                      {t('Preview')}
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          </article>
        )
      })}
    </div>
  )
}
