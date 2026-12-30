/**
 * Right-click and options context menu for Bots, Groups, and Folders in the sidebar.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, IconCheckOutline16, createPortalSafe } from 'dsh-ui-kit/controls'
import { IconChevronRightOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { focusFirstFocusable, stepMenuFocus } from './a11y-helpers.js'
import { SECTION_COLORS } from '../protocol.js'
import {
  ArrowDownGlyph,
  ArrowUpGlyph,
  FolderInputGlyph,
  FolderMinusGlyph,
  FolderPlusGlyph,
  PinGlyph,
  PinOffGlyph,
} from './BotFolderCard.jsx'

const SECTION_COLOR_KEYS = Object.freeze({
  blue: 'colorBlue',
  orange: 'colorOrange',
  green: 'colorGreen',
  violet: 'colorViolet',
  rose: 'colorRose',
})

const SECTION_COLOR_OPTIONS = Object.freeze([
  { id: '', key: 'colorNone' },
  ...SECTION_COLORS.map(id => ({ id, key: SECTION_COLOR_KEYS[id] ?? id })),
])

function pinMoveShortcut(dir) {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '')
  const arrow = dir < 0 ? '↑' : '↓'
  return isMac ? `⌥${arrow}` : `Alt+${arrow}`
}

function clampMenuPosition(x, y, width = 244, height = 300) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const safeW = Math.min(width, Math.max(160, vw - 16))
  const safeH = Math.min(height, Math.max(120, vh - 16))
  return {
    left: Math.max(8, Math.min(x, vw - safeW - 8)),
    top: Math.max(8, Math.min(y, vh - safeH - 8)),
  }
}

function computeSubmenuPosition(anchorEl, subWidth = 224, subHeight = 240) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = anchorEl?.getBoundingClientRect?.()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { left: 224, top: 64 }
  }
  const fitsRight = rect.right + 4 + subWidth <= vw - 8
  const left = fitsRight
    ? rect.right + 4
    : Math.max(8, rect.left - subWidth - 4)
  const top = Math.max(8, Math.min(rect.top - 4, vh - Math.min(subHeight, vh - 16) - 8))
  return { left, top }
}

/**
 * Keyboard-navigable macOS-style portaled context menu aligned with Orca ordering,
 * cascading folder move submenu (New folder / conditional Remove from folder / folder list),
 * and inline folder color palette.
 */
export function SidebarContextMenu({
  menu,
  sections = [],
  readOnly = false,
  canDeleteGroup = true,
  canRenameGroup = true,
  canRemoveMain = true,
  onClose,
  onRenameBot,
  onRenameGroup,
  onHideBots,
  onTogglePinEntry,
  onShiftPin,
  onMoveBotToSection,
  onMoveGroupToSection,
  onNewSectionWithEntry,
  onNewTask,
  onToggleMain,
  onStopBot,
  onCopyId,
  onDeleteBot,
  onDeleteGroup,
  onRenameSection,
  onNewBotInSection,
  onAddMembersToSection,
  onChangeSectionColor,
  onMoveSection,
  onDeleteSection,
  t,
}) {
  const menuRef = useRef(null)
  const submenuRef = useRef(null)
  const moveTriggerRef = useRef(null)
  const submenuFocusRequestedRef = useRef(false)
  const [submenuOpen, setSubmenuOpen] = useState(false)
  const [pos, setPos] = useState(() => clampMenuPosition(menu?.x ?? 24, menu?.y ?? 24))
  const [subPos, setSubPos] = useState({ left: 224, top: 64 })

  useEffect(() => {
    submenuFocusRequestedRef.current = false
    setSubmenuOpen(false)
  }, [menu?.kind, menu?.id, menu?.x, menu?.y])

  useLayoutEffect(() => {
    if (!menu) return
    const rect = menuRef.current?.getBoundingClientRect?.()
    setPos(clampMenuPosition(
      menu.x,
      menu.y,
      rect?.width > 0 ? rect.width : 244,
      rect?.height > 0 ? rect.height : 300,
    ))
  }, [menu?.kind, menu?.id, menu?.x, menu?.y, sections.length])

  useLayoutEffect(() => {
    if (!submenuOpen) return
    const rect = submenuRef.current?.getBoundingClientRect?.()
    setSubPos(computeSubmenuPosition(
      moveTriggerRef.current,
      rect?.width > 0 ? rect.width : 224,
      rect?.height > 0 ? rect.height : 240,
    ))
  }, [submenuOpen, sections.length])

  useEffect(() => {
    if (!menu) return undefined
    focusFirstFocusable(menuRef.current)
    return undefined
  }, [menu?.kind, menu?.id, menu?.x, menu?.y])

  useEffect(() => {
    if (!menu) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (submenuOpen) {
          setSubmenuOpen(false)
          moveTriggerRef.current?.focus?.()
          return
        }
        const restoreEl = menu.triggerEl
        onClose?.()
        restoreEl?.focus?.()
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (menuRef.current?.contains(target) || submenuRef.current?.contains(target)) return
      onClose?.()
    }
    const onResize = () => onClose?.()
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', onResize)
    }
  }, [menu, submenuOpen, onClose])

  useEffect(() => {
    if (submenuOpen && submenuFocusRequestedRef.current) {
      submenuFocusRequestedRef.current = false
      focusFirstFocusable(submenuRef.current)
    }
  }, [submenuOpen])

  if (!menu) return null

  const closeAndRestore = (restore = false) => {
    const restoreEl = menu.triggerEl
    onClose?.()
    if (restore) restoreEl?.focus?.()
  }

  function handleMenuKeyDown(event) {
    if (event.key === 'ArrowRight' && !readOnly && moveTriggerRef.current && document.activeElement === moveTriggerRef.current) {
      event.preventDefault()
      if (submenuOpen && submenuRef.current) {
        focusFirstFocusable(submenuRef.current)
        return
      }
      submenuFocusRequestedRef.current = true
      setSubmenuOpen(true)
      return
    }
    stepMenuFocus(menuRef.current, event)
  }

  function handleSubmenuKeyDown(event) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setSubmenuOpen(false)
      moveTriggerRef.current?.focus?.()
      return
    }
    stepMenuFocus(submenuRef.current, event)
  }

  const menuStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
  }
  const subStyle = {
    '--omnimux-bots-popover-top': `${subPos.top}px`,
    '--omnimux-bots-popover-left': `${subPos.left}px`,
  }

  const sortedSections = [...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const currentSectionId = menu.kind === 'bot'
    ? (menu.bot?.sectionId ?? '')
    : (menu.kind === 'group' ? (menu.room?.sectionId ?? '') : '')
  const entryKey = menu.entryKey ?? (
    menu.kind === 'bot' && menu.bot
      ? `bot:${menu.bot.id}`
      : (menu.kind === 'group' && menu.room
        ? `group:${menu.room.id}`
        : (menu.kind === 'section' && menu.section ? `section:${menu.section.id}` : ''))
  )
  const isPinned = Boolean(menu.isPinned)
  const pinIndex = Number.isInteger(menu.pinIndex) ? menu.pinIndex : -1
  const pinCount = Number.isInteger(menu.pinCount) ? menu.pinCount : 0
  const unpinnedFolderIndex = Number.isInteger(menu.unpinnedFolderIndex) ? menu.unpinnedFolderIndex : (menu.sectionIndex ?? -1)
  const unpinnedFolderCount = Number.isInteger(menu.unpinnedFolderCount) ? menu.unpinnedFolderCount : sortedSections.length

  const showSubmenu = !readOnly && submenuOpen && (menu.kind === 'bot' || menu.kind === 'group')

  const menuLabel = menu.kind === 'bot'
    ? (menu.bot?.name || t('bots'))
    : menu.kind === 'group'
      ? (menu.room?.name || t('createGroup'))
      : menu.kind === 'botsSection'
        ? t('sidebarTitle')
        : (menu.section?.name || t('createSection'))

  const renderPinItems = (onHoverAway) => (
    <>
      <Button
        size="sm"
        variant="ghost"
        role="menuitem"
        className="omx-bot-ctx-item"
        disabled={readOnly}
        onMouseEnter={onHoverAway}
        onClick={() => {
          onTogglePinEntry?.(entryKey)
          closeAndRestore(false)
        }}
      >
        <span className="omx-bot-ctx-item-label">
          {isPinned ? <PinOffGlyph size={14} /> : <PinGlyph size={14} />}
          <span>{t(isPinned ? 'unpinBot' : 'pinBot')}</span>
        </span>
      </Button>

      {isPinned && pinIndex !== -1 && (
        <>
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="omx-bot-ctx-item"
            disabled={readOnly || pinIndex <= 0}
            onMouseEnter={onHoverAway}
            onClick={() => {
              onShiftPin?.(entryKey, -1)
              closeAndRestore(false)
            }}
          >
            <span className="omx-bot-ctx-item-label">
              <ArrowUpGlyph size={13} />
              <span>{t('moveItemUp')}</span>
            </span>
            <span className="omx-bot-ctx-kbd">{pinMoveShortcut(-1)}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="omx-bot-ctx-item"
            disabled={readOnly || pinIndex >= pinCount - 1}
            onMouseEnter={onHoverAway}
            onClick={() => {
              onShiftPin?.(entryKey, 1)
              closeAndRestore(false)
            }}
          >
            <span className="omx-bot-ctx-item-label">
              <ArrowDownGlyph size={13} />
              <span>{t('moveItemDown')}</span>
            </span>
            <span className="omx-bot-ctx-kbd">{pinMoveShortcut(1)}</span>
          </Button>
        </>
      )}
    </>
  )

  return createPortalSafe(
    <>
      <div
        ref={menuRef}
        className="omx-bot-context-menu"
        role="menu"
        aria-label={menuLabel}
        style={menuStyle}
        onKeyDown={handleMenuKeyDown}
      >
        {menu.kind === 'botsSection' && (
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="omx-bot-ctx-item"
            onClick={() => {
              onHideBots?.()
              closeAndRestore(false)
            }}
          >
            <span>{t('hideBotsSection')}</span>
          </Button>
        )}

        {menu.kind === 'bot' && menu.bot && (
          <>
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onRenameBot?.(menu.bot)
                closeAndRestore(false)
              }}
            >
              <span>{t('renameEntry')}</span>
              <span className="omx-bot-ctx-kbd">F2</span>
            </Button>

            {renderPinItems(() => setSubmenuOpen(false))}

            <Button
              ref={moveTriggerRef}
              size="sm"
              variant="ghost"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={showSubmenu}
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onMouseEnter={() => {
                if (!readOnly) {
                  submenuFocusRequestedRef.current = false
                  setSubmenuOpen(true)
                }
              }}
              onClick={() => {
                if (readOnly) return
                submenuFocusRequestedRef.current = !submenuOpen
                setSubmenuOpen(prev => !prev)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <FolderInputGlyph size={14} />
                <span>{t('moveToSection')}</span>
              </span>
              <IconChevronRightOutlineRegular size={12} aria-hidden="true" />
            </Button>

            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onNewTask?.(menu.bot)
                closeAndRestore(false)
              }}
            >
              <span>{t('createTask')}</span>
            </Button>

            {menu.bot.private !== true && (
              <Button
                size="sm"
                variant="ghost"
                role="menuitem"
                className="omx-bot-ctx-item"
                disabled={readOnly || (menu.isMain && !canRemoveMain)}
                onMouseEnter={() => setSubmenuOpen(false)}
                onClick={() => {
                  onToggleMain?.(menu.bot, !menu.isMain)
                  closeAndRestore(true)
                }}
              >
                <span>{t(menu.isMain ? 'removeMainBot' : 'setMainBot')}</span>
              </Button>
            )}

            {menu.isRunning && (
              <Button
                size="sm"
                variant="ghost"
                role="menuitem"
                className="omx-bot-ctx-item"
                disabled={readOnly}
                onMouseEnter={() => setSubmenuOpen(false)}
                onClick={() => {
                  onStopBot?.(menu.bot)
                  closeAndRestore(true)
                }}
              >
                <span>{t('stopBotAction')}</span>
              </Button>
            )}

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onCopyId?.(menu.bot.id)
                closeAndRestore(true)
              }}
            >
              <span>{t('copyBotId')}</span>
            </Button>

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item omx-bot-ctx-danger"
              disabled={readOnly}
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onDeleteBot?.(menu.bot)
                closeAndRestore(false)
              }}
            >
              <span>{t('deleteBot')}</span>
            </Button>
          </>
        )}

        {menu.kind === 'group' && menu.room && (
          <>
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly || !canRenameGroup}
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onRenameGroup?.(menu.room)
                closeAndRestore(false)
              }}
            >
              <span>{t('renameEntry')}</span>
              <span className="omx-bot-ctx-kbd">F2</span>
            </Button>

            {renderPinItems(() => setSubmenuOpen(false))}

            <Button
              ref={moveTriggerRef}
              size="sm"
              variant="ghost"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={showSubmenu}
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onMouseEnter={() => {
                if (!readOnly) {
                  submenuFocusRequestedRef.current = false
                  setSubmenuOpen(true)
                }
              }}
              onClick={() => {
                if (readOnly) return
                submenuFocusRequestedRef.current = !submenuOpen
                setSubmenuOpen(prev => !prev)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <FolderInputGlyph size={14} />
                <span>{t('moveToSection')}</span>
              </span>
              <IconChevronRightOutlineRegular size={12} aria-hidden="true" />
            </Button>

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onCopyId?.(menu.room.id)
                closeAndRestore(true)
              }}
            >
              <span>{t('copyGroupId')}</span>
            </Button>

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item omx-bot-ctx-danger"
              disabled={readOnly || !canDeleteGroup}
              onMouseEnter={() => setSubmenuOpen(false)}
              onClick={() => {
                onDeleteGroup?.(menu.room)
                closeAndRestore(false)
              }}
            >
              <span>{t('deleteGroup')}</span>
            </Button>
          </>
        )}

        {menu.kind === 'section' && menu.section && (
          <>
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onClick={() => {
                onTogglePinEntry?.(entryKey)
                closeAndRestore(false)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                {isPinned ? <PinOffGlyph size={14} /> : <PinGlyph size={14} />}
                <span>{t(isPinned ? 'unpinBot' : 'pinBot')}</span>
              </span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onClick={() => {
                onNewBotInSection?.(menu.section)
                closeAndRestore(false)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <IconPlusOutlineRegular size={14} />
                <span>{t('newBotShort')}</span>
              </span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onClick={() => {
                onAddMembersToSection?.(menu.section)
                closeAndRestore(false)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <FolderPlusGlyph size={14} />
                <span>{t('addEntriesToSection')}</span>
              </span>
            </Button>

            <div className="omx-bot-ctx-colors" role="group" aria-label={t('sectionColor')}>
              {SECTION_COLOR_OPTIONS.map(opt => {
                const selected = (menu.section.color ?? '') === opt.id
                return (
                  <button /* exempt-ui01: compact circular color swatch matches DESIGN.md §9 hit-area pattern */
                    key={opt.id || 'none'}
                    type="button"
                    className="omx-bot-ctx-swatch"
                    data-color={opt.id || 'none'}
                    aria-label={t(opt.key)}
                    title={t(opt.key)}
                    aria-pressed={selected}
                    disabled={readOnly}
                    onClick={() => {
                      onChangeSectionColor?.(menu.section, opt.id || null)
                      closeAndRestore(true)
                    }}
                  />
                )
              })}
            </div>

            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onClick={() => {
                onRenameSection?.(menu.section)
                closeAndRestore(false)
              }}
            >
              <span>{t('renameSection')}</span>
              <span className="omx-bot-ctx-kbd">F2</span>
            </Button>

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly || (isPinned ? pinIndex <= 0 : unpinnedFolderIndex <= 0)}
              onClick={() => {
                if (isPinned) onShiftPin?.(entryKey, -1)
                else onMoveSection?.(menu.section.id, -1)
                closeAndRestore(false)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <ArrowUpGlyph size={13} />
                <span>{t('moveItemUp')}</span>
              </span>
              {isPinned && <span className="omx-bot-ctx-kbd">{pinMoveShortcut(-1)}</span>}
            </Button>

            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly || (isPinned ? (pinIndex === -1 || pinIndex >= pinCount - 1) : (unpinnedFolderIndex === -1 || unpinnedFolderIndex >= unpinnedFolderCount - 1))}
              onClick={() => {
                if (isPinned) onShiftPin?.(entryKey, 1)
                else onMoveSection?.(menu.section.id, 1)
                closeAndRestore(false)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <ArrowDownGlyph size={13} />
                <span>{t('moveItemDown')}</span>
              </span>
              {isPinned && <span className="omx-bot-ctx-kbd">{pinMoveShortcut(1)}</span>}
            </Button>

            <div className="omx-bot-ctx-sep" role="separator" />
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item omx-bot-ctx-danger"
              disabled={readOnly}
              onClick={() => {
                onDeleteSection?.(menu.section)
                closeAndRestore(false)
              }}
            >
              <span>{t('deleteSection')}</span>
            </Button>
          </>
        )}
      </div>

      {showSubmenu && (
        <div
          ref={submenuRef}
          className="omx-bot-context-submenu"
          role="menu"
          aria-label={t('moveToSection')}
          style={subStyle}
          onKeyDown={handleSubmenuKeyDown}
        >
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="omx-bot-ctx-item"
            disabled={readOnly}
            onClick={() => {
              const targetId = menu.kind === 'bot' ? menu.bot?.id : menu.room?.id
              onNewSectionWithEntry?.(targetId)
              closeAndRestore(false)
            }}
          >
            <span className="omx-bot-ctx-item-label">
              <FolderPlusGlyph size={14} />
              <span>{t('createSection')}</span>
            </span>
          </Button>
          {currentSectionId !== '' && (
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="omx-bot-ctx-item"
              disabled={readOnly}
              onClick={() => {
                if (menu.kind === 'bot') onMoveBotToSection?.(menu.bot, null)
                else onMoveGroupToSection?.(menu.room, null)
                closeAndRestore(true)
              }}
            >
              <span className="omx-bot-ctx-item-label">
                <FolderMinusGlyph size={14} />
                <span>{t('removeFromSection')}</span>
              </span>
            </Button>
          )}
          {sortedSections.length > 0 && <div className="omx-bot-ctx-sep" role="separator" />}
          {sortedSections.map(sec => {
            const checked = currentSectionId === sec.id
            return (
              <Button
                key={sec.id}
                size="sm"
                variant="ghost"
                role="menuitemcheckbox"
                aria-checked={checked}
                className="omx-bot-ctx-item"
                disabled={readOnly || checked}
                onClick={() => {
                  if (menu.kind === 'bot') onMoveBotToSection?.(menu.bot, sec.id)
                  else onMoveGroupToSection?.(menu.room, sec.id)
                  closeAndRestore(true)
                }}
              >
                <span className="omx-bot-ctx-item-label">
                  {sec.color && <span className="omx-bot-section-dot" data-color={sec.color} aria-hidden="true" />}
                  <span>{sec.name}</span>
                </span>
                {checked && <IconCheckOutline16 size={13} aria-hidden="true" />}
              </Button>
            )
          })}
        </div>
      )}
    </>,
    document.body,
  )
}
