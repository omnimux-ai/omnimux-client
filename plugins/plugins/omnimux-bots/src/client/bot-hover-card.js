/**
 * Pure geometry, pointer grace-corridor, timestamp, and subtitle helpers
 * for the Bots sidebar rows and hover preview card.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

export const HOVER_OPEN_DELAY_MS = 360
export const HOVER_CLOSE_DELAY_MS = 140
export const HOVER_CARD_WIDTH = 304
export const HOVER_CARD_GAP = 8
export const VIEWPORT_MARGIN = 8
export const INSTRUCTION_FALLBACK_MAX = 60

const EXIT_PAD_DEFAULT = 6

function cross(origin, a, b) {
  return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x)
}

function convexHull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const buildHalf = list => {
    const hull = []
    for (const point of list) {
      while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) {
        hull.pop()
      }
      hull.push(point)
    }
    hull.pop()
    return hull
  }
  const lower = buildHalf(sorted)
  const upper = buildHalf([...sorted].reverse())
  return [...lower, ...upper]
}

/**
 * Return true when the pointer stays inside the convex hull formed by
 * the padded exit point from a sidebar row and the hover card bounding box.
 */
export function inHoverCardGraceArea(pointer, exit, cardRect, exitPad = EXIT_PAD_DEFAULT) {
  if (!pointer || !exit || !cardRect) return false
  if (
    !Number.isFinite(pointer.x)
    || !Number.isFinite(pointer.y)
    || !Number.isFinite(exit.x)
    || !Number.isFinite(exit.y)
    || !Number.isFinite(cardRect.left)
    || !Number.isFinite(cardRect.right)
    || !Number.isFinite(cardRect.top)
    || !Number.isFinite(cardRect.bottom)
  ) {
    return false
  }
  if (
    pointer.x >= cardRect.left
    && pointer.x <= cardRect.right
    && pointer.y >= cardRect.top
    && pointer.y <= cardRect.bottom
  ) {
    return true
  }
  const hull = convexHull([
    { x: exit.x - exitPad, y: exit.y - exitPad },
    { x: exit.x + exitPad, y: exit.y - exitPad },
    { x: exit.x + exitPad, y: exit.y + exitPad },
    { x: exit.x - exitPad, y: exit.y + exitPad },
    { x: cardRect.left, y: cardRect.top },
    { x: cardRect.right, y: cardRect.top },
    { x: cardRect.right, y: cardRect.bottom },
    { x: cardRect.left, y: cardRect.bottom },
  ])
  if (hull.length < 3) return false
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    if (cross(a, b, pointer) < 0) return false
  }
  return true
}

/**
 * Compute fixed viewport coordinates for the sidebar hover preview card.
 * Prefers the right side of the anchor row, flips left when space is tight,
 * and falls back cleanly below or above on narrow viewports.
 */
export function computeHoverCardPosition(anchorRect, cardSize, viewport) {
  const vw = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280
  const vh = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 800
  const width = Math.min(HOVER_CARD_WIDTH, Math.max(0, vw - VIEWPORT_MARGIN * 2))
  const measuredH = Number.isFinite(cardSize?.height) && cardSize.height > 0
    ? Math.min(cardSize.height, Math.max(80, vh - VIEWPORT_MARGIN * 2))
    : 120
  const hasAnchor = anchorRect && (anchorRect.width > 0 || anchorRect.height > 0)
  if (!hasAnchor) {
    return { top: 56, left: Math.max(VIEWPORT_MARGIN, Math.min(248, vw - width - VIEWPORT_MARGIN)), width }
  }

  const rightSpace = vw - anchorRect.right - HOVER_CARD_GAP - VIEWPORT_MARGIN
  const leftSpace = anchorRect.left - HOVER_CARD_GAP - VIEWPORT_MARGIN
  if (rightSpace >= width) {
    const left = anchorRect.right + HOVER_CARD_GAP
    const top = Math.max(VIEWPORT_MARGIN, Math.min(anchorRect.top, vh - measuredH - VIEWPORT_MARGIN))
    return { top, left, width }
  }
  if (leftSpace >= width) {
    const left = anchorRect.left - width - HOVER_CARD_GAP
    const top = Math.max(VIEWPORT_MARGIN, Math.min(anchorRect.top, vh - measuredH - VIEWPORT_MARGIN))
    return { top, left, width }
  }

  const left = Math.max(VIEWPORT_MARGIN, Math.min(anchorRect.left, vw - width - VIEWPORT_MARGIN))
  let top = anchorRect.bottom + HOVER_CARD_GAP
  if (top + measuredH > vh - VIEWPORT_MARGIN && anchorRect.top - measuredH - HOVER_CARD_GAP >= VIEWPORT_MARGIN) {
    top = anchorRect.top - measuredH - HOVER_CARD_GAP
  } else if (top + measuredH > vh - VIEWPORT_MARGIN) {
    top = Math.max(VIEWPORT_MARGIN, vh - measuredH - VIEWPORT_MARGIN)
  }
  return { top, left, width }
}

/**
 * Compact relative timestamp for sidebar rows (e.g. `刚刚`, `5分`, `2时`, `26天`).
 */
export function formatShortRelativeTime(ts, t, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffMin = Math.max(0, Math.floor((now - ts) / 60_000))
  if (diffMin < 1) return t('sidebarJustNow')
  if (diffMin < 60) return t('sidebarShortMins', { count: diffMin })
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t('sidebarShortHours', { count: diffHour })
  return t('sidebarShortDays', { count: Math.floor(diffHour / 24) })
}

/**
 * Full relative timestamp for hover preview cards (e.g. `刚刚`, `5 分钟前`, `26 天前`).
 */
export function formatFullRelativeTime(ts, t, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffMin = Math.max(0, Math.floor((now - ts) / 60_000))
  if (diffMin < 1) return t('sidebarJustNow')
  if (diffMin < 60) return t('sidebarMinsAgo', { count: diffMin })
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t('sidebarHoursAgo', { count: diffHour })
  return t('sidebarDaysAgo', { count: Math.floor(diffHour / 24) })
}

function firstInstructionLine(raw) {
  if (typeof raw !== 'string') return ''
  const line = raw
    .split(/\r?\n/u)
    .map(part => part.trim())
    .find(Boolean)
  if (!line) return ''
  const chars = Array.from(line)
  return chars.length > INSTRUCTION_FALLBACK_MAX
    ? `${chars.slice(0, INSTRUCTION_FALLBACK_MAX).join('')}…`
    : line
}

/**
 * Derive the secondary line shown inside a two-line Bot sidebar card.
 * Priority: pending approvals -> running status -> latest message -> role -> instructions first line.
 */
export function resolveBotSidebarSubtitle({
  bot,
  activity,
  liveStatus,
  hasUrgent = false,
  displayUrgent = 0,
  runningCount = 0,
  t,
} = {}) {
  if (hasUrgent) {
    return { text: t('sidebarPendingCount', { count: displayUrgent > 0 ? displayUrgent : 1 }), urgent: true }
  }
  if (liveStatus === 'running') {
    return {
      text: runningCount > 1 ? t('sidebarRunningTasks', { count: runningCount }) : t('running'),
      urgent: false,
    }
  }
  const preview = typeof activity?.lastMessagePreview === 'string'
    ? activity.lastMessagePreview.trim()
    : ''
  if (preview) {
    return { text: preview, urgent: false }
  }
  const roleLabel = typeof bot?.role === 'string' ? bot.role.trim() : ''
  if (roleLabel) {
    return { text: roleLabel, urgent: false }
  }
  const fallback = firstInstructionLine(bot?.instructions)
  if (fallback) {
    return { text: fallback, urgent: false }
  }
  return { text: '', urgent: false }
}
