import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from 'dsh-ui-kit/button'

export const ACTIVE_CARD_SELECTOR = '[data-approval-key], [data-question-card], [data-omnimux-composer-card]'

function resolveLabel(t) {
  if (typeof t === 'function') {
    const val = t('needsYouIsland.label')
    if (typeof val === 'string' && val && val !== 'needsYouIsland.label') return val
  }
  return '等你确认'
}

function isRectInViewport(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false
  const rect = el.getBoundingClientRect()
  const vw = window.innerWidth || document.documentElement?.clientWidth || 0
  const vh = window.innerHeight || document.documentElement?.clientHeight || 0
  if (rect.width === 0 && rect.height === 0) return false
  return rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw
}

/**
 * Compact floating indicator rendered on `shell.overlay` only when an active
 * confirmation or creative-question card exists in the DOM and is scrolled out
 * of view. Clicking smoothly scrolls to and focuses the pending card.
 */
export function NeedsYouIsland({ t }) {
  const [offscreenTarget, setOffscreenTarget] = useState(null)

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined

    let disposed = false
    let intersectionObserver = null
    let observed = new Set()
    const visibility = new Map()
    let scheduled = false

    const evaluate = () => {
      if (disposed) return
      const cards = Array.from(document.querySelectorAll(ACTIVE_CARD_SELECTOR))
      if (cards.length === 0) {
        setOffscreenTarget(null)
        return
      }
      const anyVisible = cards.some((el) => {
        if (visibility.has(el)) return visibility.get(el) === true
        return isRectInViewport(el)
      })
      setOffscreenTarget(anyVisible ? null : cards[0])
    }

    const syncObserved = () => {
      if (disposed) return
      const cards = new Set(document.querySelectorAll(ACTIVE_CARD_SELECTOR))
      if (typeof IntersectionObserver === 'function') {
        if (!intersectionObserver) {
          intersectionObserver = new IntersectionObserver(
            (entries) => {
              if (disposed) return
              for (const entry of entries) {
                visibility.set(entry.target, Boolean(entry.isIntersecting))
              }
              evaluate()
            },
            { threshold: 0.15 },
          )
        }
        for (const el of observed) {
          if (!cards.has(el)) {
            intersectionObserver.unobserve(el)
            visibility.delete(el)
          }
        }
        for (const el of cards) {
          if (!observed.has(el)) {
            intersectionObserver.observe(el)
          }
        }
      } else {
        for (const el of observed) {
          if (!cards.has(el)) visibility.delete(el)
        }
        for (const el of cards) {
          visibility.set(el, isRectInViewport(el))
        }
      }
      observed = cards
      evaluate()
    }

    const scheduleSync = () => {
      if (scheduled || disposed) return
      scheduled = true
      const run = () => {
        scheduled = false
        syncObserved()
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(run)
      } else {
        queueMicrotask(run)
      }
    }

    syncObserved()

    const mutationObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(scheduleSync)
      : null
    mutationObserver?.observe(document.body, { childList: true, subtree: true })

    const onViewportChange = () => {
      if (typeof IntersectionObserver !== 'function') {
        for (const el of observed) {
          visibility.set(el, isRectInViewport(el))
        }
      }
      evaluate()
    }
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)

    return () => {
      disposed = true
      mutationObserver?.disconnect()
      intersectionObserver?.disconnect()
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
      observed.clear()
      visibility.clear()
    }
  }, [])

  if (!offscreenTarget || typeof document === 'undefined' || !document.body) {
    return null
  }

  const label = resolveLabel(t)

  return createPortal(
    <Button
      variant="secondary"
      shape="pill"
      className="omx-nyi-island"
      data-needs-you-island="true"
      aria-label={label}
      leadingIcon={<span className="omx-nyi-dot" aria-hidden="true" />}
      onClick={() => {
        offscreenTarget.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        offscreenTarget.focus?.({ preventScroll: true })
      }}
    >
      <span className="omx-nyi-text">{label}</span>
    </Button>,
    document.body,
  )
}
