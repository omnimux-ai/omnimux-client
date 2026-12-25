// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react'
import { Button } from 'dsh-ui-kit'
import {
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'

function findScrollContainer(node) {
  let current = node?.parentElement ?? null
  while (current) {
    let overflowY = ''
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(current)
      overflowY = style?.overflowY ?? ''
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return current
      }
    }
    if (
      overflowY === ''
      && typeof current.scrollHeight === 'number'
      && typeof current.clientHeight === 'number'
      && current.scrollHeight > current.clientHeight
    ) {
      return current
    }
    current = current.parentElement ?? null
  }
  return node?.parentElement ?? null
}

/**
 * Sticky panel header that tracks scroll-under state using a zero-height sentinel
 * and scroll-container fallback. Returns a fragment so sticky positioning binds
 * directly to the panel's scrollable container instead of a short wrapper box.
 */
export function PanelStickyHeader({ children, className = '' }) {
  const sentinelRef = useRef(null)
  const [scrolledUnder, setScrolledUnder] = useState(false)

  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return undefined
    const scrollEl = findScrollContainer(sentinel)
    const syncFromScroll = () => {
      if (!scrollEl) return
      setScrolledUnder((scrollEl.scrollTop ?? 0) > 2)
    }
    syncFromScroll()

    let observer = null
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver(
        entries => {
          const entry = entries[0]
          if (entry) setScrolledUnder(!entry.isIntersecting || (scrollEl?.scrollTop ?? 0) > 2)
        },
        { root: scrollEl ?? null, threshold: 0 },
      )
      observer.observe(sentinel)
    }

    scrollEl?.addEventListener?.('scroll', syncFromScroll, { passive: true })
    return () => {
      observer?.disconnect?.()
      scrollEl?.removeEventListener?.('scroll', syncFromScroll)
    }
  }, [])

  const classes = ['omx-panel-sticky-head', className].filter(Boolean).join(' ')
  return <>
    <div ref={sentinelRef} className="omx-panel-sticky-sentinel" aria-hidden="true" />
    <div className={classes} data-scrolled-under={scrolledUnder ? 'true' : undefined}>
      {children}
    </div>
  </>
}

/**
 * Borderless section with optional collapsible header button and tabular count.
 * Header actions render as a sibling outside the trigger button to keep DOM valid.
 */
export function PanelSection({
  title,
  count,
  collapsible = false,
  defaultOpen = true,
  open: openProp,
  onToggle,
  actions,
  children,
  className = '',
}) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen)
  const isControlled = openProp !== undefined
  const isOpen = collapsible ? (isControlled ? openProp : innerOpen) : true

  function handleToggle() {
    if (!collapsible) return
    const next = !isOpen
    if (!isControlled) setInnerOpen(next)
    onToggle?.(next)
  }

  const classes = ['omx-panel-section', className].filter(Boolean).join(' ')
  const Chevron = isOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular

  return <section className={classes} data-open={isOpen ? 'true' : 'false'}>
    <div className="omx-panel-section-head">
      {collapsible ? (
        <Button
          size="xs"
          variant="ghost"
          staticScale
          className="omx-panel-section-trigger"
          aria-expanded={isOpen}
          onClick={handleToggle}
        >
          <Chevron size={12} aria-hidden="true" className="omx-panel-section-chevron" />
          <span className="omx-panel-section-title">{title}</span>
          {count !== undefined && count !== null && (
            <span className="omx-panel-section-count">{count}</span>
          )}
        </Button>
      ) : (
        <div className="omx-panel-section-label">
          <span className="omx-panel-section-title">{title}</span>
          {count !== undefined && count !== null && (
            <span className="omx-panel-section-count">{count}</span>
          )}
        </div>
      )}
      {actions && <div className="omx-panel-section-actions">{actions}</div>}
    </div>
    {isOpen && <div className="omx-panel-section-body">{children}</div>}
  </section>
}

/**
 * macOS-style inset grouped container for quiet form sections and metadata clusters.
 */
export function InsetGroup({ title, action, foot, children, className = '' }) {
  const classes = ['omx-inset-group', className].filter(Boolean).join(' ')
  return <section className={classes}>
    {(title || action) && (
      <div className="omx-inset-group-head">
        {title && <span className="omx-inset-group-title">{title}</span>}
        {action && <div className="omx-inset-group-action">{action}</div>}
      </div>
    )}
    <div className="omx-inset-group-card">
      {children}
    </div>
    {foot && <p className="omx-inset-group-foot">{foot}</p>}
  </section>
}

/**
 * Calm borderless 1-2 line row with hover fill and reveal-on-hover/focus actions.
 */
export function PanelCompactRow({
  icon,
  title,
  subtitle,
  meta,
  extra,
  actions,
  onOpen,
  active = false,
  dimmed = false,
  className = '',
  ...rest
}) {
  const classes = ['omx-panel-row', className].filter(Boolean).join(' ')
  const mainBody = <>
    {icon && <span className="omx-panel-row-icon" aria-hidden="true">{icon}</span>}
    <span className="omx-panel-row-copy">
      <span className="omx-panel-row-title-line">
        <span className="omx-panel-row-title">{title}</span>
        {meta}
      </span>
      {subtitle && <span className="omx-panel-row-sub">{subtitle}</span>}
    </span>
  </>

  return <div
    className={classes}
    data-active={active ? 'true' : undefined}
    data-dimmed={dimmed ? 'true' : undefined}
    data-has-icon={icon ? 'true' : undefined}
    {...rest}
  >
    <div className="omx-panel-row-body">
      {typeof onOpen === 'function' ? (
        <Button size="sm" variant="ghost" staticScale className="omx-panel-row-main" onClick={onOpen}>
          {mainBody}
        </Button>
      ) : (
        <div className="omx-panel-row-main">{mainBody}</div>
      )}
      {extra && <div className="omx-panel-row-extra">{extra}</div>}
    </div>
    {actions && <div className="omx-panel-row-actions">{actions}</div>}
  </div>
}
