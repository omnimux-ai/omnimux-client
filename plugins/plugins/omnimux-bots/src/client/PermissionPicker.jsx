/**
 * Permission preset menu picker with descriptions, icons, and danger divider.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, IconCheckOutline16, createPortalSafe } from 'dsh-ui-kit/controls'
import {
  IconChevronDownOutlineRegular,
  IconShieldOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { PERMISSION_PRESETS } from '../protocol.js'
import { containsNode, focusFirstFocusable, isImeComposing, stepMenuFocus } from './a11y-helpers.js'
import { formatDefaultPermissionLabel, isNeverPermissionPreset } from './store.js'

const SAFE_ORDER = Object.freeze(['read-only', 'ask', 'workspace-write', 'review'])
const DANGER_ORDER = Object.freeze(['danger-full-access', 'never'])

function safeRank(value) {
  const idx = SAFE_ORDER.indexOf(value)
  return idx === -1 ? SAFE_ORDER.length : idx
}

function dangerRank(value) {
  const idx = DANGER_ORDER.indexOf(value)
  return idx === -1 ? DANGER_ORDER.length : idx
}

function clampPopoverPosition(anchorEl, menuWidth = 280, menuHeight = 280) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = anchorEl?.getBoundingClientRect?.()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return {
      left: 16,
      top: 64,
      minWidth: Math.min(280, Math.max(220, vw - 16)),
    }
  }
  const desiredWidth = Math.max(260, Math.min(340, Math.max(rect.width, menuWidth)))
  const safeWidth = Math.min(desiredWidth, Math.max(200, vw - 16))
  const safeHeight = Math.min(menuHeight, Math.max(120, vh - 16))
  const spaceBelow = vh - rect.bottom - 8
  const top = spaceBelow >= safeHeight || rect.top < safeHeight
    ? Math.max(8, Math.min(rect.bottom + 4, vh - safeHeight - 8))
    : Math.max(8, rect.top - safeHeight - 4)
  const left = Math.max(8, Math.min(rect.left, vw - safeWidth - 8))
  return { left, top, minWidth: safeWidth }
}

/**
 * Returns a localized description for a permission preset option.
 * Prefers host-provided `description` text when present.
 */
export function permissionPresetDescription(item, t) {
  if (typeof item === 'object' && item !== null) {
    if (typeof item.description === 'string' && item.description.trim()) {
      return item.description.trim()
    }
  }
  const value = typeof item === 'string'
    ? item.trim()
    : String(item?.value ?? item?.id ?? '').trim()
  if (!value || value === 'default') return t('permDescDefault')
  if (value === 'read-only') return t('permDescReadOnly')
  if (value === 'ask') return t('permDescAsk')
  if (value === 'workspace-write') return t('permDescWorkspace')
  if (value === 'review') return t('permDescReview')
  if (isNeverPermissionPreset(item)) return t('permDescFullAccess')
  return ''
}

/**
 * Deduplicates and partitions permission options into safe presets followed by
 * danger presets (`danger-full-access` / `never`).
 */
export function orderPermissionOptions(rawOptions = [], { disableNever = false, currentValue = '', t } = {}) {
  const source = Array.isArray(rawOptions) && rawOptions.length > 0
    ? rawOptions
    : PERMISSION_PRESETS.map(value => ({ value, name: value }))
  const seen = new Set([''])
  const safe = []
  const danger = []
  const pushOption = item => {
    const value = String(item?.value ?? item?.id ?? '').trim()
    if (!value || seen.has(value)) return
    seen.add(value)
    const isDanger = isNeverPermissionPreset(item)
    const normalized = {
      value,
      label: item?.name || item?.label || value,
      description: typeof t === 'function' ? permissionPresetDescription(item, t) : (item?.description ?? ''),
      danger: isDanger,
      disabled: Boolean(item?.disabled || (disableNever && isDanger)),
    }
    if (isDanger) danger.push(normalized)
    else safe.push(normalized)
  }
  for (const item of source) pushOption(item)
  if (currentValue && currentValue !== 'default' && !seen.has(currentValue)) {
    pushOption({ value: currentValue, name: currentValue })
  }
  safe.sort((a, b) => safeRank(a.value) - safeRank(b.value))
  danger.sort((a, b) => dangerRank(a.value) - dangerRank(b.value))
  return { safe, danger }
}

function PermissionIcon({ value, danger }) {
  if (danger) {
    return (
      <svg className="omx-perm-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2.2 14.2 13H1.8L8 2.2Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path d="M8 6.1v3.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="8" cy="11.35" r="0.7" fill="currentColor" />
      </svg>
    )
  }
  if (value === 'read-only') {
    return (
      <svg className="omx-perm-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M1.8 8s2.3-4.1 6.2-4.1S14.2 8 14.2 8s-2.3 4.1-6.2 4.1S1.8 8 1.8 8Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    )
  }
  if (!value || value === 'default') {
    return (
      <svg className="omx-perm-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" stroke="currentColor" strokeWidth="1.4" />
        <path d="M5.4 7V5.4a2.6 2.6 0 1 1 5.2 0V7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }
  return <IconShieldOutlineRegular size={14} aria-hidden="true" />
}

/**
 * Portaled menu picker for Bot and Group permission presets.
 */
export function PermissionPicker({
  id,
  'aria-label': ariaLabelProp,
  ariaLabel,
  value = '',
  options,
  permissionsCatalog,
  allowedValues,
  includeDefault = true,
  showResolvedDefault = false,
  showDefaultBadge = false,
  disableNever = false,
  disabled = false,
  className = '',
  onChange,
  t,
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 16, top: 64, minWidth: 260 })
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()
  const openEdgeRef = useRef('first')

  const normalizedValue = value && value !== 'default' ? value : ''
  const rawOptions = Array.isArray(options) && options.length > 0
    ? options
    : permissionsCatalog?.options
  const allowedKey = Array.isArray(allowedValues) ? allowedValues.join('\0') : null
  const allowedSet = useMemo(
    () => (allowedKey !== null ? new Set(allowedKey.split('\0').filter(Boolean)) : null),
    [allowedKey],
  )
  const filteredRawOptions = useMemo(() => {
    if (!allowedSet) return rawOptions
    if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
      return PERMISSION_PRESETS.filter(v => allowedSet.has(v)).map(v => ({ value: v, name: v }))
    }
    return rawOptions.filter(item => {
      const val = String(item?.value ?? item?.id ?? '').trim()
      return !val || allowedSet.has(val)
    })
  }, [rawOptions, allowedSet])
  const { safe, danger } = useMemo(
    () => orderPermissionOptions(filteredRawOptions, { disableNever, currentValue: normalizedValue, t }),
    [filteredRawOptions, disableNever, normalizedValue, t],
  )
  const allPresets = useMemo(() => [...safe, ...danger], [safe, danger])
  const selectedPreset = normalizedValue
    ? allPresets.find(item => item.value === normalizedValue)
    : undefined
  const defaultLabel = showResolvedDefault
    ? formatDefaultPermissionLabel(permissionsCatalog, t)
    : t('permissionDefault')
  const triggerLabel = normalizedValue
    ? (selectedPreset?.label ?? normalizedValue)
    : defaultLabel
  const selectedIsDanger = Boolean(selectedPreset?.danger)
  const resolvedAriaLabel = ariaLabelProp ?? ariaLabel ?? t('permission')

  useLayoutEffect(() => {
    if (!open) return
    const rect = menuRef.current?.getBoundingClientRect?.()
    setPos(clampPopoverPosition(
      triggerRef.current,
      rect?.width > 0 ? rect.width : 280,
      rect?.height > 0 ? rect.height : 280,
    ))
  }, [open, safe.length, danger.length])

  useEffect(() => {
    if (!open) return undefined
    if (openEdgeRef.current === 'last') {
      const items = menuRef.current?.querySelectorAll?.('[role="menuitem"]:not(:disabled)')
      const last = items?.length ? items[items.length - 1] : undefined
      if (last?.focus) last.focus()
      else focusFirstFocusable(menuRef.current)
    } else {
      focusFirstFocusable(menuRef.current)
    }
    openEdgeRef.current = 'first'
    return undefined
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus?.()
      } else if (event.key === 'Tab') {
        setOpen(false)
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(menuRef.current, target) || containsNode(triggerRef.current, target)) return
      setOpen(false)
    }
    const onScroll = event => {
      if (containsNode(menuRef.current, event?.target)) return
      setOpen(false)
    }
    const onResize = () => {
      const rect = menuRef.current?.getBoundingClientRect?.()
      setPos(clampPopoverPosition(
        triggerRef.current,
        rect?.width > 0 ? rect.width : 280,
        rect?.height > 0 ? rect.height : 280,
      ))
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

  function handleSelect(nextValue) {
    setOpen(false)
    triggerRef.current?.focus?.()
    onChange?.(nextValue)
  }

  function handleTriggerKeyDown(event) {
    if (disabled || isImeComposing(event)) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openEdgeRef.current = event.key === 'ArrowUp' ? 'last' : 'first'
      setOpen(true)
    }
  }

  const menuStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-min-width': `${pos.minWidth}px`,
  }

  const renderItem = opt => {
    const selected = normalizedValue === opt.value
    return (
      <Button
        key={opt.value || '__default__'}
        size="sm"
        variant="ghost"
        staticScale
        role="menuitem"
        className="omx-perm-item"
        data-value={opt.value}
        data-selected={selected ? 'true' : undefined}
        aria-current={selected ? 'true' : undefined}
        data-danger={opt.danger ? 'true' : undefined}
        disabled={opt.disabled}
        onClick={() => handleSelect(opt.value)}
      >
        <span className="omx-perm-icon" aria-hidden="true">
          <PermissionIcon value={opt.value} danger={opt.danger} />
        </span>
        <span className="omx-perm-item-copy">
          <span className="omx-perm-item-name">{opt.label}</span>
          {opt.description && <span className="omx-perm-item-desc">{opt.description}</span>}
        </span>
        {selected && <IconCheckOutline16 size={13} aria-hidden="true" className="omx-perm-check" />}
      </Button>
    )
  }

  return (
    <>
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        size="default"
        variant="outline"
        staticScale
        className={['omx-perm-trigger', className].filter(Boolean).join(' ')}
        aria-label={resolvedAriaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-danger={selectedIsDanger ? 'true' : undefined}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen(prev => !prev) }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="omx-perm-trigger-content">
          {showDefaultBadge && !normalizedValue && (
            <span className="omx-perm-default-badge">{t('permBadgeDefault')}</span>
          )}
          <span className="omx-perm-icon" aria-hidden="true">
            <PermissionIcon value={normalizedValue} danger={selectedIsDanger} />
          </span>
          <span className="omx-perm-trigger-label">{triggerLabel}</span>
          <IconChevronDownOutlineRegular size={12} aria-hidden="true" className="omx-perm-chevron" />
        </span>
      </Button>

      {open && createPortalSafe(
        <div
          ref={menuRef}
          id={menuId}
          className="omx-perm-menu"
          role="menu"
          aria-label={resolvedAriaLabel}
          style={menuStyle}
          onKeyDown={event => {
            if (!isImeComposing(event)) stepMenuFocus(menuRef.current, event)
          }}
        >
          {includeDefault && renderItem({
            value: '',
            label: defaultLabel,
            description: t('permDescDefault'),
            danger: false,
            disabled: false,
          })}
          {safe.map(renderItem)}
          {danger.length > 0 && (
            <>
              <div className="omx-bot-ctx-sep" role="separator" />
              <div className="omx-perm-section-label" role="presentation">{t('permDangerSection')}</div>
              {danger.map(renderItem)}
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
