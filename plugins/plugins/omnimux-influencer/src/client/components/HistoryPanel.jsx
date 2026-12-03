import { useCallback, useEffect, useMemo, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Badge,
  Button,
  CardGrid,
  EmptyState,
  IconButton,
  IconEllipsisOutline16,
  IconRefreshOutline14,
  IconTrashOutline16,
  MediaCard,
} from 'dsh-ui-kit'
import {
  canDeriveMultiView,
  formatHistoryTaskTitle,
  formatHistoryTimeAgo,
  isSuccessStatus,
  isTerminalStatus,
  multiViewProgress,
  multiViewState,
  partitionTasks,
  taskKey,
  taskProgressPercent,
} from '../domain/history-helpers.js'
import {
  IconAlert,
  IconGrid,
  IconHistory,
  IconMaximize,
  IconPlayFilled,
  IconVideoFilm,
} from '../icons.jsx'

const PROGRESS_RADIUS = 16
const PROGRESS_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RADIUS

function isVideoTask(task) {
  return ['motion', 'replace', 'recreate'].includes(task?.kind)
}

function stopNestedKey(event) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

function HistoryTaskCard({
  task,
  childMv,
  taxonomy,
  t,
  onOpenPreview,
  onOpenMultiView,
  onGenerateMultiView,
  onUseInMotion,
  onDeleteTask,
  onRetryTask,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [broken, setBroken] = useState(false)

  const key = taskKey(task)
  const mvState = multiViewState(childMv)
  const mvPct = multiViewProgress(childMv)
  const done = isSuccessStatus(task)
  const terminal = isTerminalStatus(task.status)
  const video = isVideoTask(task)
  const canMv = canDeriveMultiView(task)
  const titleText = useMemo(() => formatHistoryTaskTitle(task, { taxonomy, t }), [task, taxonomy, t])
  const timeText = useMemo(
    () => formatHistoryTimeAgo(task?.created_at || task?.updated_at, t),
    [task?.created_at, task?.updated_at, t],
  )

  useEffect(() => {
    setBroken(false)
  }, [key, task?.outputUrl])

  const handleMenuToggle = useCallback((event) => {
    event.stopPropagation()
    setMenuOpen((prev) => !prev)
  }, [])

  const handleMenuClose = useCallback((event) => {
    event?.stopPropagation?.()
    setMenuOpen(false)
  }, [])

  const handleMenuSelect = useCallback((id) => {
    setMenuOpen(false)
    if (id === 'view') {
      onOpenPreview(task, childMv)
    } else if (id === 'motion') {
      if (task?.outputUrl) onUseInMotion(task.outputUrl)
    } else if (id === 'multiview') {
      onGenerateMultiView(key)
    } else if (id === 'open-multiview') {
      onOpenMultiView(task, childMv)
    } else if (id === 'retry') {
      onRetryTask(key)
    } else if (id === 'delete') {
      onDeleteTask(key)
    }
  }, [
    childMv,
    key,
    onDeleteTask,
    onGenerateMultiView,
    onOpenMultiView,
    onOpenPreview,
    onRetryTask,
    onUseInMotion,
    task,
  ])

  const menuItems = useMemo(() => {
    const items = [
      { id: 'view', label: t('View details'), icon: <IconMaximize size={14} /> },
    ]
    if (done && !video && task?.outputUrl) {
      items.push({ id: 'motion', label: t('Turn to motion'), icon: <IconVideoFilm size={14} /> })
    }
    if (done && !video && canMv && mvState === 'absent') {
      items.push({ id: 'multiview', label: t('Generate multi-view'), icon: <IconGrid size={14} /> })
    }
    if (mvState !== 'absent') {
      items.push({ id: 'open-multiview', label: t('View multi-view'), icon: <IconGrid size={14} /> })
    }
    if (terminal && !done) {
      items.push({ id: 'retry', label: t('Retry'), icon: <IconRefreshOutline14 size={14} /> })
    }
    items.push({ id: 'delete', label: t('Delete'), icon: <IconTrashOutline16 size={14} />, danger: true })
    return items
  }, [canMv, done, mvState, t, task?.outputUrl, terminal, video])

  let visualNode
  if (!terminal) {
    const pct = taskProgressPercent(task)
    const dashOffset = PROGRESS_CIRCUMFERENCE * (1 - pct / 100)
    visualNode = (
      <div className="inf-history-progress" aria-label={`${pct}%`}>
        <div className="inf-history-progress-ring">
          <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
            <circle
              className="inf-history-progress-track"
              cx="20"
              cy="20"
              r={PROGRESS_RADIUS}
              fill="none"
              strokeWidth="3"
            />
            <circle
              className="inf-history-progress-arc"
              cx="20"
              cy="20"
              r={PROGRESS_RADIUS}
              fill="none"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={PROGRESS_CIRCUMFERENCE.toFixed(1)}
              strokeDashoffset={dashOffset.toFixed(1)}
            />
          </svg>
          <span className="inf-history-progress-pct">{pct}%</span>
        </div>
      </div>
    )
  } else if (!done) {
    visualNode = (
      <div className="inf-history-failed">
        <div className="inf-history-placeholder-icon inf-history-placeholder-icon--error" aria-hidden="true">
          <IconAlert size={20} />
        </div>
        <Button
          size="xs"
          variant="secondary"
          onKeyDown={stopNestedKey}
          onClick={(e) => {
            e.stopPropagation()
            onRetryTask(key)
          }}
        >
          {t('Retry')}
        </Button>
      </div>
    )
  } else if (task?.outputUrl && !broken) {
    visualNode = video ? (
      <>
        <video
          src={task.outputUrl}
          muted
          playsInline
          preload="metadata"
          className="inf-history-video"
          onError={() => setBroken(true)}
        />
        <span className="inf-history-video-play" aria-hidden="true">
          <IconPlayFilled size={13} />
        </span>
      </>
    ) : (
      <img
        src={task.outputUrl}
        alt={titleText}
        loading="lazy"
        className="inf-history-media"
        onError={() => setBroken(true)}
      />
    )
  } else {
    visualNode = (
      <div className="inf-history-placeholder-icon" aria-hidden="true">
        <IconHistory size={20} />
      </div>
    )
  }

  const mvTile = mvState !== 'absent' ? (
    <Button
      variant="ghost"
      className="inf-mv-tile"
      aria-label={t('View multi-view')}
      title={t('View multi-view')}
      onKeyDown={stopNestedKey}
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
  ) : null

  const statusBadge = !terminal ? (
    <Badge size="sm" shape="capsule" className="inf-history-badge inf-history-badge--running">
      {t(task.status === 'QUEUED' || task.status === 'WAITING' ? 'QUEUED' : 'Generating')}
    </Badge>
  ) : !done ? (
    <Badge size="sm" shape="capsule" variant="error" className="inf-history-badge inf-history-badge--error">
      {t('Failed')}
    </Badge>
  ) : (
    <Badge size="sm" shape="capsule" className="inf-history-badge">
      {t(video ? 'Video file' : 'Character')}
    </Badge>
  )

  const cornerActions = done && !video && task?.outputUrl ? (
    <IconButton
      variant="ghost"
      size="xs"
      className="inf-history-quick-btn"
      aria-label={t('Turn to motion')}
      title={t('Turn to motion')}
      onKeyDown={stopNestedKey}
      onClick={(e) => {
        e.stopPropagation()
        onUseInMotion(task.outputUrl)
      }}
    >
      <IconVideoFilm size={13} />
    </IconButton>
  ) : null

  const titleActions = (
    <div
      className="inf-history-card-more"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={stopNestedKey}
    >
      <Menu
        open={menuOpen}
        portal
        dense
        align="end"
        items={menuItems}
        onSelect={handleMenuSelect}
        onClose={handleMenuClose}
        anchor={(
          <IconButton
            variant="ghost"
            size="xs"
            className="inf-history-more-btn"
            aria-label={t('More actions')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={handleMenuToggle}
          >
            <IconEllipsisOutline16 size={15} />
          </IconButton>
        )}
      />
    </div>
  )

  const statusAttr = !terminal ? 'running' : done ? 'ready' : 'failed'

  return (
    <MediaCard
      variant="tray"
      aspectRatio="16:10"
      className="inf-media-card inf-history-card"
      data-kind="history"
      data-task-id={key}
      data-status={statusAttr}
      aria-label={titleText}
      onClick={() => onOpenPreview(task, childMv)}
      coverNode={(
        <>
          {visualNode}
          {mvTile}
        </>
      )}
      cornerActions={cornerActions}
      badge={statusBadge}
      title={<span className="inf-history-card-title" title={titleText}>{titleText}</span>}
      titleActions={titleActions}
      subtitle={timeText}
    />
  )
}

export function HistoryPanel({
  t,
  tasks = [],
  taxonomy = null,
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
    <CardGrid minItemWidth="min(220px, 100%)" gap="16px" className="inf-history-grid" data-history-grid="true">
      {roots.map((task) => {
        const key = taskKey(task)
        return (
          <HistoryTaskCard
            key={key}
            task={task}
            childMv={childByParent.get(key)}
            taxonomy={taxonomy}
            t={t}
            onOpenPreview={onOpenPreview}
            onOpenMultiView={onOpenMultiView}
            onGenerateMultiView={onGenerateMultiView}
            onUseInMotion={onUseInMotion}
            onDeleteTask={onDeleteTask}
            onRetryTask={onRetryTask}
          />
        )
      })}
    </CardGrid>
  )
}
