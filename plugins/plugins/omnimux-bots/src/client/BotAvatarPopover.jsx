/**
 * 64px squircle avatar trigger with bottom-right edit pencil badge and L2 avatar+color popover.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, createPortalSafe } from 'dsh-ui-kit/controls'
import { DEFAULT_BOT_COLORS } from '../protocol.js'
import { containsNode, isImeComposing, resolveBotColorLabel } from './a11y-helpers.js'
import { AvatarPicker, BotAvatar } from './avatar-art.jsx'

function clampPopoverPos(anchorEl, popW = 320, popH = 300) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = anchorEl?.getBoundingClientRect?.()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { left: 16, top: 80, width: Math.min(popW, Math.max(240, vw - 24)) }
  }
  const width = Math.min(popW, Math.max(240, vw - 24))
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  const spaceBelow = vh - rect.bottom - 12
  const top = spaceBelow >= Math.min(popH, 260) || rect.top < 240
    ? Math.max(12, Math.min(rect.bottom + 8, vh - Math.min(popH, vh - 24) - 12))
    : Math.max(12, rect.top - Math.min(popH, vh - 24) - 8)
  return { left, top, width }
}

export function BotAvatarPopover({
  value,
  color = 'green',
  onChange,
  onColorChange,
  disabled = false,
  t,
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 16, top: 80, width: 320 })
  const triggerRef = useRef(null)
  const popRef = useRef(null)
  const popId = useId()

  useLayoutEffect(() => {
    if (!open) return
    const rect = popRef.current?.getBoundingClientRect?.()
    setPos(clampPopoverPos(
      triggerRef.current,
      rect?.width > 0 ? rect.width : 320,
      Math.max(rect?.height || 0, 300),
    ))
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus?.({ preventScroll: true })
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(popRef.current, target) || containsNode(triggerRef.current, target)) return
      setOpen(false)
    }
    const onResize = () => {
      const rect = popRef.current?.getBoundingClientRect?.()
      setPos(clampPopoverPos(triggerRef.current, rect?.width || 320, Math.max(rect?.height || 0, 300)))
    }
    const onScroll = event => {
      if (containsNode(popRef.current, event?.target)) return
      const tr = triggerRef.current?.getBoundingClientRect?.()
      if (tr && tr.width > 0 && tr.height > 0 && (tr.bottom <= 0 || tr.top >= window.innerHeight || tr.right <= 0 || tr.left >= window.innerWidth)) {
        setOpen(false)
        return
      }
      onResize()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const popStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-width': `${pos.width}px`,
  }

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        staticScale
        className="omx-bot-hero-avatar-btn"
        data-color={color || 'green'}
        aria-label={t('avatarEditAria')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen(prev => !prev) }}
      >
        <BotAvatar bot={{ color }} dna={value} size={46} className="omx-bot-hero-avatar-art" />
        <span className="omx-bot-hero-avatar-badge" aria-hidden="true">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
            <path d="M11.8 2.2a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3L11.8 2.2Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
        </span>
      </Button>

      {open && createPortalSafe(
        <div
          ref={popRef}
          id={popId}
          className="omx-avatar-popover"
          role="dialog"
          aria-label={t('avatarEditAria')}
          style={popStyle}
        >
          <AvatarPicker
            value={value}
            color={color}
            onChange={onChange}
            disabled={disabled}
            t={t}
          />
          <div className="omx-avatar-popover-colors">
            <div className="omx-bot-section-color-head">
              <span className="omx-bot-field-label">{t('color')}</span>
              <span className="omx-bot-section-color-value">{resolveBotColorLabel(color || 'green', t)}</span>
            </div>
            <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
              {DEFAULT_BOT_COLORS.map(swatch => {
                const swatchName = resolveBotColorLabel(swatch, t)
                return (
                  <Button
                    key={swatch}
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="omx-bot-swatch"
                    data-color={swatch}
                    aria-label={t('colorLabel', { color: swatchName })}
                    title={swatchName}
                    aria-pressed={color === swatch}
                    disabled={disabled}
                    onClick={() => onColorChange?.(swatch)}
                  />
                )
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
