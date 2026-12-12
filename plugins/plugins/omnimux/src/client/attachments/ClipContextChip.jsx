import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { IconSparkleMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button, IconButton, IconCloseOutline16 } from 'dsh-ui-kit'
import { clipMentionRef } from './clipMentionSource.ts'

function timecode(seconds) {
  const rounded = Math.round(seconds * 10) / 10
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${(rounded % 60).toFixed(1).padStart(4, '0')}`
}

function tr(t, key, fallback) {
  if (typeof t !== 'function') return fallback
  const value = t(key)
  return !value || value === key ? fallback : value
}

export function ClipContextChip({ bridge, sessionId, t, onInsertMention }) {
  const [anchor, setAnchor] = useState(null)
  useLayoutEffect(() => anchor ? bridge.register(anchor, sessionId) : undefined, [anchor, bridge, sessionId])
  const snapshot = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot, bridge.getSnapshot)
  const clip = snapshot?.anchor === anchor ? snapshot.clip : null
  const pinned = Boolean(snapshot?.anchor === anchor && (snapshot?.pinned === true || clip?.frozen === true))
  const closeLabel = tr(t, 'clipComposer.remove', '移除剪辑上下文')
  const modeLabel = clip ? tr(t, clip.mode === 'canvas' ? 'clipComposer.canvas' : 'clipComposer.studio', clip.mode === 'canvas' ? '画布剪辑' : '独立剪辑') : ''
  const titleText = clip?.title ? `${modeLabel} ${clip.title}` : modeLabel
  const playheadLabel = tr(t, 'clipComposer.playhead', '播放头')
  const inOutLabel = tr(t, 'clipComposer.inOut', '出入点')
  const pinnedLabel = tr(t, 'clipComposer.pinned', '已锁定')
  const pinLabel = tr(t, pinned ? 'clipComposer.unpin' : 'clipComposer.pin', pinned ? '恢复跟随' : '锁定指针')
  const insertTitle = tr(t, 'clipComposer.insertMention', '点击插入 @ 引用')
  const canPin = typeof bridge?.togglePin === 'function'
  const canInsert = typeof onInsertMention === 'function'

  const renderPill = (ref, label, text, key) => (
    canInsert ? (
      <Button
        key={key}
        type="button"
        variant="ghost"
        size="xs"
        staticScale
        className="omx-clip-context-pill"
        title={insertTitle}
        onClick={() => onInsertMention(ref, label)}
      >
        {text}
      </Button>
    ) : (
      <span key={key} className="omx-clip-context-pill-text">{text}</span>
    )
  )

  return <>
    <span ref={setAnchor} hidden />
    {clip && <div className={`omx-clip-context-chip${pinned ? ' is-pinned' : ''}`} role="group" aria-label={tr(t, 'clipComposer.context', '剪辑上下文')}>
      <span className="omx-clip-context-icon"><IconSparkleMedium size={16} aria-hidden="true" /></span>
      <div className="omx-clip-context-copy">
        <div className="omx-clip-context-heading">
          <div className="omx-clip-context-title-row">
            <strong>{titleText}</strong>
            {pinned && <span className="omx-clip-context-badge">{pinnedLabel}</span>}
          </div>
          {canPin && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              staticScale
              className="omx-clip-context-pin"
              aria-pressed={pinned}
              onClick={() => bridge.togglePin(anchor)}
            >
              {pinLabel}
            </Button>
          )}
        </div>
        <div className="omx-clip-context-meta">
          {renderPill(
            clipMentionRef('playhead'),
            playheadLabel,
            `${playheadLabel} ${timecode(clip.playheadSec)} / ${timecode(clip.durationSec)}`,
            'playhead',
          )}
          {clip.inOut && renderPill(
            clipMentionRef('range'),
            inOutLabel,
            `${inOutLabel} ${timecode(clip.inOut.inSec)}–${timecode(clip.inOut.outSec)}`,
            'range',
          )}
        </div>
        <div className="omx-clip-context-meta">
          {clip.selectedClips.length ? clip.selectedClips.map(row => (
            renderPill(
              clipMentionRef('clip', row.id),
              row.name || row.id,
              `${row.name || row.id} [${timecode(row.startSec)}–${timecode(row.endSec)}]`,
              row.id,
            )
          )) : <span>{tr(t, 'clipComposer.noSelection', '未选中片段')}</span>}
        </div>
      </div>
      <IconButton size="xs" aria-label={closeLabel} onClick={() => bridge.dismiss(anchor)}>
        <IconCloseOutline16 size={14} />
      </IconButton>
    </div>}
  </>
}
