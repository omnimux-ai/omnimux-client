import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from 'dsh-ui-kit'

function channelLabel(channelType, groupName, t) {
  if (channelType === 'official') return t('failureRecovery.channelOfficial')
  if (channelType === 'byok') return t('failureRecovery.channelByok')
  if (channelType === 'local-cli') return t('failureRecovery.channelLocalCli')
  return groupName
}

/**
 * Portaled compact grouped alternate-model selector for `TurnFailureRecoveryCard`.
 * Uses a solid surface (`--dsw-alias-bg-layer-2`) with zero `backdrop-filter`
 * to satisfy the popover anti-transparency gate.
 */
export function MoreModelsPopover({
  open,
  anchorRef,
  groups = [],
  t,
  onSelect,
  onClose,
}) {
  const [query, setQuery] = useState('')
  const [pos, setPos] = useState({ left: 16, top: 120 })
  const popRef = useRef(null)
  const searchRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    setQuery('')
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose?.()
        anchorRef?.current?.focus?.()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [anchorRef, onClose, open])

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined
    const place = () => {
      const pop = popRef.current
      const anchor = anchorRef?.current
      const vw = window.innerWidth
      const vh = window.innerHeight
      const width = pop?.offsetWidth || Math.min(320, vw - 24)
      const height = pop?.offsetHeight || 320
      if (!anchor) {
        setPos({
          left: Math.max(12, Math.round((vw - width) / 2)),
          top: Math.max(12, Math.round((vh - height) / 3)),
        })
        return
      }
      const rect = anchor.getBoundingClientRect()
      let left = rect.left
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      if (left < 12) left = 12
      let top = rect.bottom + 6
      if (top + height > vh - 12) {
        top = Math.max(12, rect.top - height - 6)
      }
      setPos({ left: Math.round(left), top: Math.round(top) })
    }
    place()
    searchRef.current?.focus?.()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchorRef, open])

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const out = []
    for (const group of groups) {
      const ch = channelLabel(group.channelType, group.name, t)
      const items = (group.items || []).filter((item) => {
        if (!q) return true
        return item.name.toLowerCase().includes(q)
          || item.model.toLowerCase().includes(q)
          || ch.toLowerCase().includes(q)
      })
      if (items.length > 0) {
        out.push({ ...group, label: ch, items })
      }
    }
    return out
  }, [groups, query, t])

  if (!open || typeof document === 'undefined' || !document.body) return null

  return createPortal(
    <>
      <div
        className="omx-fr-popover-backdrop"
        onClick={() => onClose?.()}
        aria-hidden="true"
      />
      <div
        ref={popRef}
        className="omx-fr-popover"
        role="dialog"
        aria-label={t('failureRecovery.moreModelsAria')}
        style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      >
        <div className="omx-fr-popover-search-wrap">
          <input
            ref={searchRef}
            type="search"
            className="omx-fr-popover-search"
            placeholder={t('failureRecovery.searchModels')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="omx-fr-popover-list">
          {filteredGroups.length === 0 ? (
            <div className="omx-fr-popover-empty">{t('failureRecovery.noMatchingModels')}</div>
          ) : filteredGroups.map((group) => (
            <div key={group.id} className="omx-fr-popover-group">
              <div className="omx-fr-popover-group-title">{group.label}</div>
              {group.items.map((item) => (
                <Button
                  key={item.key}
                  variant="ghost"
                  size="sm"
                  className="omx-fr-popover-item"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return
                    onSelect?.(item)
                  }}
                >
                  <span className="omx-fr-popover-item-name">{item.name}</span>
                  {item.disabled ? (
                    <span className="omx-fr-popover-item-error">{t('failureRecovery.failedModelTag')}</span>
                  ) : null}
                </Button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>,
    document.body,
  )
}
