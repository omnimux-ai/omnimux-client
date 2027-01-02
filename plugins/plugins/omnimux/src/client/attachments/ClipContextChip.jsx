import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { shouldOpenComposerMenuBelow } from '@omnimux/client-shared/composer-geometry'
import { IconSparkleMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button } from 'dsh-ui-kit/button'
import { clipMentionRef } from './clipMentionSource.ts'
import { ensureStylesInjected } from './trayStyles.ts'

function timecode(seconds) {
  const rounded = Math.round(seconds * 10) / 10
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${(rounded % 60).toFixed(1).padStart(4, '0')}`
}

function tr(t, key, fallback) {
  if (typeof t !== 'function') return fallback
  const value = t(key)
  return !value || value === key ? fallback : value
}

const NOOP_SUBSCRIBE = () => () => {}
const NULL_SNAPSHOT = () => null

const CloseIcon = () => (
  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
)

export function ClipContextChip(props) {
  const { bridge, sessionId, t, onInsertMention } = props
  const controlled = Object.prototype.hasOwnProperty.call(props, 'clip') || Object.prototype.hasOwnProperty.call(props, 'anchor')
  const [internalAnchor, setInternalAnchor] = useState(null)
  useLayoutEffect(() => {
    if (controlled || !internalAnchor || !bridge) return undefined
    return bridge.register(internalAnchor, sessionId)
  }, [controlled, internalAnchor, bridge, sessionId])

  const subscribe = controlled || !bridge ? NOOP_SUBSCRIBE : bridge.subscribe
  const getSnapshot = controlled || !bridge ? NULL_SNAPSHOT : bridge.getSnapshot
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const activeAnchor = controlled ? props.anchor : internalAnchor
  const clip = controlled ? props.clip : (snapshot?.anchor === internalAnchor ? snapshot.clip : null)
  const pinned = controlled
    ? Boolean(props.pinned === true || clip?.frozen === true)
    : Boolean(snapshot?.anchor === internalAnchor && (snapshot?.pinned === true || clip?.frozen === true))

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverPos, setPopoverPos] = useState({ left: 12, top: 12, width: 300, maxHeight: 360, placement: 'top' })
  const cardRef = useRef(null)
  const triggerRef = useRef(null)
  const popoverRef = useRef(null)

  useEffect(() => {
    ensureStylesInjected()
  }, [])

  useEffect(() => {
    if (!clip && popoverOpen) {
      setPopoverOpen(false)
    }
  }, [clip, popoverOpen])

  useLayoutEffect(() => {
    if (!popoverOpen || !clip || typeof window === 'undefined') return undefined
    const reposition = () => {
      const cardEl = cardRef.current
      if (!cardEl) return
      const rect = cardEl.getBoundingClientRect()
      const margin = 12
      const gap = 8
      const availableWidth = Math.max(200, window.innerWidth - margin * 2)
      const width = Math.min(300, availableWidth)
      const popHeight = popoverRef.current?.getBoundingClientRect().height || 168
      const composerCard = cardEl.closest?.('[data-composer-card]')
      const composerRect = composerCard?.getBoundingClientRect?.()
      const forceBelow = Boolean(composerCard && shouldOpenComposerMenuBelow(composerCard, window))
      const belowAnchor = forceBelow ? Math.max(rect.bottom, composerRect?.bottom ?? rect.bottom) : rect.bottom
      const spaceAbove = rect.top - gap - margin
      const spaceBelow = window.innerHeight - belowAnchor - gap - margin
      const useAbove = !forceBelow && (spaceAbove >= popHeight || spaceAbove >= spaceBelow)
      const placement = useAbove ? 'top' : 'bottom'
      const aboveMaxHeight = Math.max(0, Math.min(360, Math.floor(spaceAbove)))
      const top = useAbove
        ? Math.max(margin, rect.top - gap - Math.min(popHeight, aboveMaxHeight))
        : Math.max(margin, Math.round(belowAnchor + gap))
      const maxHeight = useAbove
        ? aboveMaxHeight
        : Math.max(0, Math.min(360, Math.floor(window.innerHeight - top - margin)))
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      setPopoverPos((prev) => (
        prev.left === left && prev.top === top && prev.width === width && prev.maxHeight === maxHeight && prev.placement === placement
          ? prev
          : { left, top, width, maxHeight, placement }
      ))
    }
    reposition()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null
    if (cardRef.current) observer?.observe(cardRef.current)
    if (popoverRef.current) observer?.observe(popoverRef.current)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [popoverOpen, clip])

  useEffect(() => {
    if (!popoverOpen || typeof document === 'undefined') return undefined
    const handlePointerDown = (event) => {
      const target = event.target
      if (cardRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setPopoverOpen(false)
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPopoverOpen(false)
        triggerRef.current?.focus?.()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [popoverOpen])

  const closeLabel = tr(t, 'clipComposer.remove', '移除剪辑上下文')
  const modeLabel = clip ? tr(t, clip.mode === 'canvas' ? 'clipComposer.canvas' : 'clipComposer.studio', clip.mode === 'canvas' ? '画布剪辑' : '独立剪辑') : ''
  const cardTitle = clip?.title || modeLabel
  const playheadLabel = tr(t, 'clipComposer.playhead', '播放头')
  const inOutLabel = tr(t, 'clipComposer.inOut', '出入点')
  const pinLabel = tr(t, pinned ? 'clipComposer.unpin' : 'clipComposer.pin', pinned ? '恢复跟随' : '锁定指针')
  const insertTitle = tr(t, 'clipComposer.insertMention', '点击插入 @ 引用')
  const dialogLabel = tr(t, 'clipComposer.context', '剪辑上下文')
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

  const handleDismiss = (event) => {
    event.stopPropagation()
    setPopoverOpen(false)
    if (typeof bridge?.dismiss === 'function') {
      bridge.dismiss(activeAnchor)
    }
  }

  const timeRangeText = clip ? `${timecode(clip.playheadSec)} / ${timecode(clip.durationSec)}` : ''
  const tooltipText = clip ? (clip.title ? `${modeLabel} ${clip.title} ${timeRangeText}` : `${modeLabel} ${timeRangeText}`) : ''

  const popoverNode = popoverOpen && clip ? (
    <div
      ref={popoverRef}
      className="omx-clip-context-popover"
      role="dialog"
      aria-label={dialogLabel}
      data-placement={popoverPos.placement}
      style={/* exempt-ui02: 动态视口锚定坐标 */ {
        position: 'fixed',
        left: `${popoverPos.left}px`,
        top: `${popoverPos.top}px`,
        width: `${popoverPos.width}px`,
        maxHeight: `${popoverPos.maxHeight}px`,
        zIndex: 9999,
      }}
    >
      <div className="omx-clip-context-popover-header">
        <div className="omx-clip-context-popover-heading">
          <span className="omx-clip-context-popover-title">{cardTitle}</span>
          {clip.title && <span className="omx-clip-context-popover-mode">{modeLabel}</span>}
        </div>
        {canPin && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            staticScale
            className="omx-clip-context-pin"
            aria-pressed={pinned}
            onClick={() => bridge.togglePin(activeAnchor)}
          >
            {pinLabel}
          </Button>
        )}
      </div>
      <div className="omx-clip-context-meta">
        {renderPill(
          clipMentionRef('playhead'),
          playheadLabel,
          `${playheadLabel} ${timeRangeText}`,
          'playhead',
        )}
        {clip.inOut && renderPill(
          clipMentionRef('range'),
          inOutLabel,
          `${inOutLabel} ${timecode(clip.inOut.inSec)}–${timecode(clip.inOut.outSec)}`,
          'range',
        )}
        {Array.isArray(clip.selectedClips) && clip.selectedClips.map(row => (
          renderPill(
            clipMentionRef('clip', row.id),
            row.name || row.id,
            `${row.name || row.id} [${timecode(row.startSec)}–${timecode(row.endSec)}]`,
            row.id,
          )
        ))}
      </div>
    </div>
  ) : null

  return <>
    {!controlled && <span ref={setInternalAnchor} hidden />}
    {clip && (
      <div
        ref={cardRef}
        className={`omx-att-card omx-att-card--file omx-att-card--clickable omx-clip-context-chip${pinned ? ' is-pinned' : ''}${popoverOpen ? ' is-open' : ''}`}
        role="listitem"
        aria-label={dialogLabel}
      >
        <button /* exempt-ui01: 剪辑上下文卡片展开按钮 */
          ref={triggerRef}
          type="button"
          className="omx-clip-context-trigger"
          aria-expanded={popoverOpen}
          aria-haspopup="dialog"
          aria-label={`${cardTitle}, ${timeRangeText}`}
          title={tooltipText}
          onClick={() => setPopoverOpen(prev => !prev)}
        >
          <span className="omx-att-card__file-icon omx-clip-context-icon">
            <IconSparkleMedium size={16} aria-hidden="true" />
          </span>
          <span className="omx-att-card__file-info omx-clip-context-info">
            <span className="omx-att-card__file-title omx-clip-context-title">{cardTitle}</span>
            <span className="omx-att-card__file-ext omx-clip-context-sub">{timeRangeText}</span>
          </span>
        </button>
        <button /* exempt-ui01: 剪辑上下文卡片角标关闭按钮 */
          type="button"
          className="omx-att-card__remove-btn"
          aria-label={closeLabel}
          onClick={handleDismiss}
        >
          <CloseIcon />
        </button>
      </div>
    )}
    {popoverNode && (typeof document !== 'undefined' && document.body ? createPortal(popoverNode, document.body) : popoverNode)}
  </>
}
