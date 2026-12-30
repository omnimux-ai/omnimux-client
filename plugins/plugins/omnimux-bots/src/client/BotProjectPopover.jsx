/**
 * Dashed "+ Link to a project" pill with searchable workspace & custom folder popover.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  IconButton,
  IconCheckOutline16,
  IconCloseOutline16,
  IconPlusOutline16,
  InputField,
  createPortalSafe,
} from 'dsh-ui-kit/controls'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { containsNode, isImeComposing } from './a11y-helpers.js'

function tailOfPath(dirPath) {
  const clean = String(dirPath ?? '').trim().replace(/[\\/]+$/u, '')
  if (!clean) return ''
  const parts = clean.split(/[\\/]/u).filter(Boolean)
  return parts[parts.length - 1] || clean
}

function clampPopoverPos(anchorEl, popW = 296, popH = 300) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = anchorEl?.getBoundingClientRect?.()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { left: 16, top: 80, width: Math.min(popW, Math.max(220, vw - 24)) }
  }
  const width = Math.min(popW, Math.max(220, vw - 24))
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  const spaceBelow = vh - rect.bottom - 12
  const top = spaceBelow >= Math.min(popH, 200) || rect.top < 200
    ? Math.max(12, Math.min(rect.bottom + 6, vh - Math.min(popH, vh - 24) - 12))
    : Math.max(12, rect.top - Math.min(popH, vh - 24) - 6)
  return { left, top, width }
}

export function BotProjectPopover({
  workspaceId = '',
  workDir = '',
  workspaces = [],
  isPrivate = false,
  disabled = false,
  onSelectStandalone,
  onSelectWorkspace,
  onSelectCustomDir,
  t,
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [customMode, setCustomMode] = useState(false)
  const [customDraft, setCustomDraft] = useState(workDir || '')
  const [pos, setPos] = useState({ left: 16, top: 80, width: 296 })
  const triggerRef = useRef(null)
  const popRef = useRef(null)
  const popId = useId()
  const canPickNativeFolder = hasDesktopFilePicker()

  useEffect(() => {
    setCustomDraft(workDir || '')
  }, [workDir])

  const selectedWorkspace = useMemo(
    () => (workspaceId && workspaceId !== '__custom__' ? workspaces.find(w => w.value === workspaceId) : undefined),
    [workspaces, workspaceId],
  )
  const isCustomLinked = !selectedWorkspace && Boolean(String(workDir ?? '').trim())
  const isLinked = Boolean(selectedWorkspace || isCustomLinked)
  const chipLabel = selectedWorkspace
    ? selectedWorkspace.label
    : (isCustomLinked ? tailOfPath(workDir) : t('linkToProject'))

  const filteredWorkspaces = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return workspaces
    return workspaces.filter(item =>
      String(item.label ?? '').toLowerCase().includes(q) || String(item.value ?? '').toLowerCase().includes(q),
    )
  }, [workspaces, query])

  useLayoutEffect(() => {
    if (!open) return
    const rect = popRef.current?.getBoundingClientRect?.()
    setPos(clampPopoverPos(triggerRef.current, rect?.width || 296, rect?.height || 280))
  }, [open, filteredWorkspaces.length, customMode])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setCustomMode(false)
        triggerRef.current?.focus?.({ preventScroll: true })
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(popRef.current, target) || containsNode(triggerRef.current, target)) return
      setOpen(false)
      setCustomMode(false)
    }
    const onResize = () => {
      const rect = popRef.current?.getBoundingClientRect?.()
      setPos(clampPopoverPos(triggerRef.current, rect?.width || 296, rect?.height || 280))
    }
    const onScroll = event => {
      if (containsNode(popRef.current, event?.target)) return
      const tr = triggerRef.current?.getBoundingClientRect?.()
      if (tr && tr.width > 0 && tr.height > 0 && (tr.bottom <= 0 || tr.top >= window.innerHeight || tr.right <= 0 || tr.left >= window.innerWidth)) {
        setOpen(false)
        setCustomMode(false)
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

  async function pickFolder() {
    if (!canPickNativeFolder) return
    const res = await requestFilePicker(
      { kind: 'directory', multiple: false, prompt: t('workDir') },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (res?.ok && res.body?.path) {
      setCustomDraft(res.body.path)
      onSelectCustomDir?.(res.body.path)
      setOpen(false)
      setCustomMode(false)
      triggerRef.current?.focus?.()
    }
  }

  function applyCustom() {
    const clean = customDraft.trim()
    if (!clean) return
    onSelectCustomDir?.(clean)
    setOpen(false)
    setCustomMode(false)
    triggerRef.current?.focus?.()
  }

  const popStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-width': `${pos.width}px`,
  }

  return (
    <div className="omx-project-pill-wrap">
      {isLinked ? (
        <span className="omx-project-chip">
          <Button
            ref={triggerRef}
            type="button"
            size="xs"
            variant="ghost"
            staticScale
            className="omx-project-chip-trigger"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? popId : undefined}
            title={selectedWorkspace ? selectedWorkspace.label : workDir}
            disabled={disabled}
            onClick={() => {
              if (disabled) return
              setCustomMode(isPrivate)
              setOpen(prev => !prev)
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 4.2a1.2 1.2 0 0 1 1.2-1.2h3.1l1.4 1.6h5.1A1.2 1.2 0 0 1 14 5.8v6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
            </svg>
            <span className="omx-project-chip-label">{chipLabel}</span>
          </Button>
          {!isPrivate && (
            <IconButton
              type="button"
              size="xs"
              variant="ghost"
              className="omx-project-chip-remove"
              aria-label={t('unlinkProject')}
              disabled={disabled}
              onClick={() => onSelectStandalone?.()}
            >
              <IconCloseOutline16 size={11} />
            </IconButton>
          )}
        </span>
      ) : (
        <Button
          ref={triggerRef}
          type="button"
          size="xs"
          variant="ghost"
          staticScale
          className="omx-project-pill-dashed"
          leadingIcon={<IconPlusOutline16 size={13} />}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popId : undefined}
          disabled={disabled}
          onClick={() => {
            if (disabled) return
            setCustomMode(isPrivate)
            setOpen(prev => !prev)
          }}
        >
          {t('linkToProject')}
        </Button>
      )}

      {open && createPortalSafe(
        <div
          ref={popRef}
          id={popId}
          className="omx-project-popover"
          role="dialog"
          aria-label={t('linkToProject')}
          style={popStyle}
        >
          {!customMode ? (
            <>
              {workspaces.length > 0 && (
                <div className="omx-project-pop-search">
                  <input
                    type="search"
                    value={query}
                    placeholder={t('projectSearchPlaceholder')}
                    aria-label={t('projectSearchPlaceholder')}
                    onChange={event => setQuery(event.target.value)}
                  />
                </div>
              )}
              <div className="omx-project-pop-list" role="menu">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  staticScale
                  role="menuitemradio"
                  aria-checked={!isLinked}
                  className="omx-project-pop-item"
                  disabled={isPrivate}
                  onClick={() => {
                    onSelectStandalone?.()
                    setOpen(false)
                    triggerRef.current?.focus?.()
                  }}
                >
                  <span className="omx-project-pop-item-label omx-project-pop-muted">{t('projectStandalone')}</span>
                  {!isLinked && <IconCheckOutline16 size={13} aria-hidden="true" />}
                </Button>

                {filteredWorkspaces.map(item => {
                  const selected = selectedWorkspace?.value === item.value
                  return (
                    <Button
                      key={item.value}
                      type="button"
                      size="sm"
                      variant="ghost"
                      staticScale
                      role="menuitemradio"
                      aria-checked={selected}
                      className="omx-project-pop-item"
                      disabled={isPrivate}
                      onClick={() => {
                        onSelectWorkspace?.(item.value)
                        setOpen(false)
                        triggerRef.current?.focus?.()
                      }}
                    >
                      <span className="omx-project-pop-item-label">{item.label}</span>
                      {selected && <IconCheckOutline16 size={13} aria-hidden="true" />}
                    </Button>
                  )
                })}

                {workspaces.length > 0 && filteredWorkspaces.length === 0 && (
                  <div className="omx-project-pop-empty">{t('projectSearchEmpty')}</div>
                )}
              </div>

              <div className="omx-project-pop-footer">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  staticScale
                  className="omx-project-pop-item"
                  onClick={() => setCustomMode(true)}
                >
                  <span className="omx-project-pop-item-label">{t('projectCustomDirOption')}</span>
                </Button>
              </div>
            </>
          ) : (
            <div className="omx-project-pop-custom">
              <InputField
                label={t('workDir')}
                placeholder={t('workDirPlaceholder')}
                value={customDraft}
                onChange={event => setCustomDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !isImeComposing(event)) {
                    event.preventDefault()
                    applyCustom()
                  }
                }}
              />
              <div className="omx-project-pop-custom-actions">
                {canPickNativeFolder && (
                  <Button type="button" size="xs" variant="outline" onClick={() => void pickFolder()}>
                    {t('browseFolder')}
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    if (isPrivate) {
                      setOpen(false)
                      triggerRef.current?.focus?.()
                    } else {
                      setCustomMode(false)
                    }
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button type="button" size="xs" variant="primary" disabled={!customDraft.trim()} onClick={applyCustom}>
                  {t('applyCustomDir')}
                </Button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
