/**
 * Orca-aligned top Pinned header and 54px two-line Bot folder card components.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { Button, IconButton, InputField } from 'dsh-ui-kit/controls'
import {
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconPlusOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { SECTION_NAME_MAX } from '../protocol.js'
import { isImeComposing } from './a11y-helpers.js'

export const SECTION_COLOR_KEYS = Object.freeze({
  blue: 'colorBlue',
  orange: 'colorOrange',
  green: 'colorGreen',
  violet: 'colorViolet',
  rose: 'colorRose',
})

export function FolderLayersGlyph({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8 2.2 5.8 2.9L8 8 2.2 5.1 8 2.2Z" />
      <path d="m2.2 8 5.8 2.9L13.8 8M2.2 10.9 8 13.8l5.8-2.9" />
    </svg>
  )
}

export function FolderMinusGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z" />
      <path d="M6 9h4" />
    </svg>
  )
}

export function FolderPlusGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z" />
      <path d="M8 7.2v3.6M6.2 9h3.6" />
    </svg>
  )
}

export function FolderInputGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z" />
    </svg>
  )
}

export function EllipsisGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.2" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.8" cy="8" r="1.25" />
    </svg>
  )
}

export function PinGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2.5 13.5 6.5l-2 2-1.5 4-4-4-3 3 3-3-4-4 4-1.5 2-2Z" />
    </svg>
  )
}

export function PinOffGlyph({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 2l12 12M9.5 2.5 13.5 6.5l-1.5 1.5M7 9l-4 4M5 7 3.5 5.5l4-1.5" />
    </svg>
  )
}

export function ArrowUpGlyph({ size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 13V3M4 7l4-4 4 4" />
    </svg>
  )
}

export function ArrowDownGlyph({ size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 3v10M4 9l4 4 4-4" />
    </svg>
  )
}

export function BotPinnedHeader({
  listedCount = 0,
  folded = false,
  pendingCount = 0,
  onToggleFold,
  onOpenAttention,
  t,
}) {
  if (listedCount <= 0) return null
  const Chevron = folded ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
  return (
    <div
      className="omx-bot-pins-header"
      data-bot-pins-header="true"
      data-collapsed={folded ? 'true' : 'false'}
    >
      <button /* exempt-ui01: pinned section header matches Orca 28px toggle row with dsw tokens */
        type="button"
        className="omx-bot-pins-toggle"
        aria-expanded={!folded}
        onClick={onToggleFold}
      >
        <span>{t('pinnedSectionTitle')}</span>
        {folded && <span className="omx-bot-pins-count">{listedCount}</span>}
        <span className="omx-bot-pins-chevron" aria-hidden="true">
          <Chevron size={12} />
        </span>
      </button>
      {folded && pendingCount > 0 && (
        <button /* exempt-ui01: compact numeric attention badge opens AttentionInbox */
          type="button"
          className="omx-bot-urgent-badge omx-bot-urgent-badge-btn"
          data-pins-urgent={pendingCount}
          title={t('sidebarPendingCount', { count: pendingCount })}
          aria-label={t('sidebarPendingCount', { count: pendingCount })}
          onClick={onOpenAttention}
        >
          {pendingCount}
        </button>
      )}
    </div>
  )
}

export function BotFolderCard({
  section,
  allMembers = [],
  isCollapsed = false,
  isPinned = false,
  pendingCount = 0,
  isMenuOpen = false,
  readOnly = false,
  isRenaming = false,
  renamingValue = '',
  renameInputRef,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onToggleFold,
  onOpenContextMenu,
  onOpenMoreMenu,
  onKeyDownFolder,
  dropPosition,
  dropInside = false,
  dropRejected = false,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  t,
}) {
  const Chevron = isCollapsed ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
  const hasGroup = allMembers.some(entry => entry?.kind === 'group')
  const count = allMembers.length
  const countLabel = hasGroup
    ? t(count === 1 ? 'folderItemCountOne' : 'folderItemCount', { count })
    : t(count === 1 ? 'folderBotCountOne' : 'folderBotCount', { count })

  return (
    <div
      className="omx-bot-row-wrap omx-bot-section-block"
      data-row-kind="section"
      data-section-id={section.id}
      data-bot-folder={section.id}
      data-color={section.color || undefined}
      data-collapsed={isCollapsed ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : undefined}
      data-drop-position={dropPosition}
      data-drop-inside={dropInside ? 'true' : undefined}
      data-drop-rejected={dropRejected ? 'true' : undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div
        className="omx-bot-line omx-bot-section-head"
        data-menu-open={isMenuOpen ? 'true' : undefined}
        draggable={!readOnly && !isRenaming}
        onDragStart={readOnly || isRenaming ? undefined : onDragStart}
        onDragEnd={onDragEnd}
        onContextMenu={onOpenContextMenu}
      >
        {isRenaming ? (
          <div className="omx-bot-inline-rename-wrap" data-row-kind="section">
            <span className="omx-bot-folder-icon-tile" data-color={section.color || undefined} aria-hidden="true">
              <FolderLayersGlyph size={18} />
            </span>
            <div className="omx-bot-row-body">
              <InputField
                ref={renameInputRef}
                className="omx-bot-inline-rename-input omx-bot-section-rename-input"
                aria-label={t('inlineRenameLabel')}
                maxLength={SECTION_NAME_MAX}
                value={renamingValue}
                onClick={event => event.stopPropagation()}
                onChange={event => onRenameChange?.(event.target.value)}
                onKeyDown={event => {
                  if (isImeComposing(event)) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    onRenameCommit?.(true)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    onRenameCancel?.()
                  }
                }}
                onBlur={() => onRenameCommit?.(false)}
              />
            </div>
          </div>
        ) : (
          <>
            <button /* exempt-ui01: 54px two-line folder card aligns with Bot/Group rows using dsw tokens */
              type="button"
              className="omx-bot-folder-toggle omx-bot-section-toggle"
              data-section-id={section.id}
              data-focus-key={`section:${section.id}`}
              aria-expanded={!isCollapsed}
              onClick={onToggleFold}
              onKeyDown={onKeyDownFolder}
            >
              <span className="omx-bot-folder-icon-tile" data-color={section.color || undefined} aria-hidden="true">
                <FolderLayersGlyph size={18} />
              </span>
              <span className="omx-bot-row-body">
                <span className="omx-bot-row-top">
                  <span className="omx-bot-row-name">{section.name}</span>
                  {pendingCount > 0 && (
                    <span
                      className="omx-bot-urgent-badge"
                      data-section-urgent={section.id}
                      title={t('sidebarPendingCount', { count: pendingCount })}
                      aria-label={t('sidebarPendingCount', { count: pendingCount })}
                    >
                      {pendingCount}
                    </span>
                  )}
                </span>
                <span className="omx-bot-row-sub">{countLabel}</span>
              </span>
            </button>
            <span className="omx-bot-row-end-controls">
              <IconButton
                size="xs"
                variant="ghost"
                className="omx-bot-fold-btn"
                aria-label={t(isCollapsed ? 'expand' : 'collapse', { name: section.name })}
                title={t(isCollapsed ? 'expand' : 'collapse', { name: section.name })}
                onClick={event => {
                  event.stopPropagation()
                  onToggleFold?.()
                }}
              >
                <Chevron size={13} />
              </IconButton>
              <IconButton
                size="xs"
                variant="ghost"
                className="omx-bot-fold-btn"
                data-folder-more={section.id}
                aria-label={t('folderOptionsLabel', { name: section.name })}
                title={t('folderOptionsLabel', { name: section.name })}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                onClick={event => {
                  event.stopPropagation()
                  onOpenMoreMenu?.(event, section)
                }}
              >
                <EllipsisGlyph size={14} />
              </IconButton>
            </span>
          </>
        )}
      </div>
    </div>
  )
}

export function BotFolderEmptyRow({
  section,
  isFiltered = false,
  showFilterHint = true,
  readOnly = false,
  onAddMembers,
  t,
}) {
  if (isFiltered && !showFilterHint) return null
  return (
    <div className="omx-bot-folder-member" data-bot-parent-folder={section.id}>
      {isFiltered ? (
        <p className="omx-bot-folder-empty-hint">{t('folderFilterEmpty')}</p>
      ) : (
        <Button
          size="xs"
          variant="ghost"
          className="omx-bot-folder-add-btn"
          disabled={readOnly}
          onClick={() => onAddMembers?.(section)}
        >
          <IconPlusOutlineRegular size={13} />
          <span>{t('addEntriesToSection')}</span>
        </Button>
      )}
    </div>
  )
}
