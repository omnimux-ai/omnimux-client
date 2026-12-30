/**
 * Hover-revealed Bots sidebar display options popover (sort modes and runtime-backed filters).
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, IconCheckOutline16, createPortalSafe } from 'dsh-ui-kit/controls'
import { containsNode, focusFirstFocusable, isImeComposing, stepMenuFocus } from './a11y-helpers.js'
import { countActiveSidebarFilters } from './sidebar-order.js'

const SORT_CHOICES = Object.freeze([
  { id: 'smart', labelKey: 'sortSmart', descKey: 'sortSmartDesc' },
  { id: 'manual', labelKey: 'sortManual', descKey: 'sortManualDesc' },
  { id: 'recent', labelKey: 'sortRecent', descKey: 'sortRecentDesc' },
  { id: 'name', labelKey: 'sortName', descKey: 'sortNameDesc' },
])

export function CollapseAllGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.8 3.2L8 6.4L11.2 3.2" />
      <path d="M4.8 12.8L8 9.6L11.2 12.8" />
    </svg>
  )
}

export function ExpandAllGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.8 6.2L8 3L11.2 6.2" />
      <path d="M4.8 9.8L8 13L11.2 9.8" />
    </svg>
  )
}

export function SlidersGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 4h2.1M8.4 4h5.1" />
      <circle cx="6.5" cy="4" r="1.6" />
      <path d="M2.5 8h6.1M12.4 8h1.1" />
      <circle cx="10.5" cy="8" r="1.6" />
      <path d="M2.5 12h1.6M7.9 12h5.6" />
      <circle cx="6" cy="12" r="1.6" />
    </svg>
  )
}

function MoonGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.8 10.2A5.3 5.3 0 0 1 5.8 3.2a5.5 5.5 0 1 0 7 7z" />
    </svg>
  )
}

function TaskFilterGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="4.5" cy="4" r="1.6" />
      <circle cx="11.5" cy="4.5" r="1.6" />
      <circle cx="4.5" cy="12" r="1.6" />
      <path d="M4.5 5.6v4.8" />
      <path d="M11.5 6.1c0 2.5-3.2 2.4-7 3.6" />
    </svg>
  )
}

function FilterClearGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 3.5h11l-4 4.8v4l-3-1.4V8.3l-4-4.8z" />
      <path d="M3 13L13 3" />
    </svg>
  )
}

function computeOptionsMenuPosition(anchorEl, menuEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const anchorRect = anchorEl?.getBoundingClientRect?.()
  const menuRect = menuEl?.getBoundingClientRect?.()
  const width = menuRect?.width > 0 ? menuRect.width : 236
  const height = menuRect?.height > 0 ? menuRect.height : 280
  if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) {
    return { top: 64, left: 16 }
  }
  const left = Math.max(8, Math.min(anchorRect.right - width, vw - width - 8))
  let top = anchorRect.bottom + 6
  if (top + height > vh - 8 && anchorRect.top - height - 6 >= 8) {
    top = anchorRect.top - height - 6
  } else {
    top = Math.max(8, Math.min(top, vh - height - 8))
  }
  return { top, left }
}

/**
 * Portaled L2 popover exposing sort choices (radio, closes on pick) and filter toggles
 * (checkbox, stays open for multi-selection) without backdrop-filter translucency.
 */
const OPTIONS_MENU_ITEM_SELECTOR = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled), [role="menuitemradio"]:not(:disabled)'

export function BotSidebarOptionsMenu({
  open,
  anchorRef,
  view,
  onChangeView,
  onClearFilters,
  onClose,
  t,
}) {
  const menuRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [pos, setPos] = useState({ top: 64, left: 16 })
  const activeFilters = countActiveSidebarFilters(view)

  useLayoutEffect(() => {
    if (!open) return
    setPos(computeOptionsMenuPosition(anchorRef?.current, menuRef.current))
  }, [open, anchorRef, activeFilters])

  useEffect(() => {
    if (!open) return undefined
    focusFirstFocusable(menuRef.current)
    return undefined
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current?.()
        anchorRef?.current?.focus?.()
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(menuRef.current, target) || containsNode(anchorRef?.current, target)) return
      onCloseRef.current?.()
    }
    const onResize = () => setPos(computeOptionsMenuPosition(anchorRef?.current, menuRef.current))
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', onResize)
    }
  }, [open, anchorRef])

  if (!open) return null

  const style = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
  }

  return createPortalSafe(
    <div
      ref={menuRef}
      className="omx-bot-options-menu"
      role="menu"
      aria-label={t('sidebarOptions')}
      style={style}
      onKeyDown={event => stepMenuFocus(menuRef.current, event, OPTIONS_MENU_ITEM_SELECTOR)}
    >
      <div className="omx-bot-options-heading">{t('sortBy')}</div>
      {SORT_CHOICES.map(choice => {
        const active = view?.sortBy === choice.id
        return (
          <Button
            key={choice.id}
            size="sm"
            variant="ghost"
            role="menuitemradio"
            aria-checked={active}
            className="omx-bot-ctx-item omx-bot-options-item"
            onClick={() => {
              onChangeView?.({ sortBy: choice.id })
              onClose?.()
              anchorRef?.current?.focus?.()
            }}
          >
            <span className="omx-bot-options-item-body">
              <span className="omx-bot-options-item-label">{t(choice.labelKey)}</span>
              <span className="omx-bot-options-item-desc">{t(choice.descKey)}</span>
            </span>
            {active && <IconCheckOutline16 size={14} className="omx-bot-options-check" aria-hidden="true" />}
          </Button>
        )
      })}

      <div className="omx-bot-ctx-sep" role="separator" />
      <div className="omx-bot-options-heading">{t('filtersHeading')}</div>

      <Button
        size="sm"
        variant="ghost"
        role="menuitemcheckbox"
        aria-checked={view?.hideIdleBots === true}
        className="omx-bot-ctx-item omx-bot-options-item"
        onClick={() => onChangeView?.({ hideIdleBots: !view?.hideIdleBots })}
      >
        <span className="omx-bot-ctx-item-label">
          <MoonGlyph size={14} />
          <span>{t('hideIdleBots')}</span>
        </span>
        {view?.hideIdleBots && <IconCheckOutline16 size={14} className="omx-bot-options-check" aria-hidden="true" />}
      </Button>

      <Button
        size="sm"
        variant="ghost"
        role="menuitemcheckbox"
        aria-checked={view?.hideIdleTasks === true}
        className="omx-bot-ctx-item omx-bot-options-item"
        onClick={() => onChangeView?.({ hideIdleTasks: !view?.hideIdleTasks })}
      >
        <span className="omx-bot-ctx-item-label">
          <TaskFilterGlyph size={14} />
          <span>{t('hideIdleTasks')}</span>
        </span>
        {view?.hideIdleTasks && <IconCheckOutline16 size={14} className="omx-bot-options-check" aria-hidden="true" />}
      </Button>

      {activeFilters > 0 && (
        <>
          <div className="omx-bot-ctx-sep" role="separator" />
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="omx-bot-ctx-item omx-bot-options-item"
            onClick={() => {
              onClearFilters?.()
              onClose?.()
              anchorRef?.current?.focus?.()
            }}
          >
            <span className="omx-bot-ctx-item-label">
              <FilterClearGlyph size={14} />
              <span>{t('clearFilters')}</span>
            </span>
          </Button>
        </>
      )}
    </div>,
    document.body,
  )
}
