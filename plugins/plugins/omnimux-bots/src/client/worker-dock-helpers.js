export const WORKER_DOCK_OPEN_DELAY = 150
export const WORKER_DOCK_CLOSE_DELAY = 240

const GLYPH_TIER = Object.freeze({
  ask: 0,
  failed: 1,
  running: 2,
  queued: 3,
  done: 4,
})

export function workerDockItemGlyph(item) {
  if (!item || typeof item !== 'object') return 'queued'
  if (item.status === 'waiting_approval' || item.askState === 'awaiting-answer') return 'ask'
  if (item.status === 'failed') return 'failed'
  if (item.status === 'running') return 'running'
  if (item.status === 'done') return 'done'
  return 'queued'
}

export function workerDockPillGlyph(tasks = [], works = [], approvals = []) {
  if (Array.isArray(approvals) && approvals.length > 0) return 'ask'
  let best = 'done'
  for (const item of [...(tasks ?? []), ...(works ?? [])]) {
    const next = workerDockItemGlyph(item)
    if (GLYPH_TIER[next] < GLYPH_TIER[best]) best = next
  }
  return best
}

function itemTimestamp(item) {
  const candidates = [item?.turnStartedAt, item?.updatedAt, item?.startedAt, item?.createdAt]
  for (const value of candidates) {
    if (Number.isFinite(value) && value > 0) return value
  }
  return 0
}

function itemStableId(item) {
  return String(item?.id ?? item?.workId ?? '')
}

export function compareWorkerDockItems(a, b) {
  const tierDiff = GLYPH_TIER[workerDockItemGlyph(a)] - GLYPH_TIER[workerDockItemGlyph(b)]
  if (tierDiff !== 0) return tierDiff
  const tsDiff = itemTimestamp(b) - itemTimestamp(a)
  if (tsDiff !== 0) return tsDiff
  const idA = itemStableId(a)
  const idB = itemStableId(b)
  if (idA < idB) return -1
  if (idA > idB) return 1
  return 0
}

export function computeCenteredDockPopoverPosition(triggerRect, popoverHeight, viewport) {
  const vw = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280
  const vh = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 800
  const width = Math.min(480, Math.max(280, vw - 16))
  const rect = triggerRect ?? {}
  const hasRect = Boolean(rect.top || rect.bottom || rect.left || rect.right || rect.width)
  const centerX = hasRect && Number.isFinite(rect.left)
    ? rect.left + (Number.isFinite(rect.width) ? rect.width / 2 : 0)
    : vw / 2
  const left = Math.max(8, Math.min(Math.round(centerX - width / 2), vw - width - 8))
  const anchorTop = hasRect && Number.isFinite(rect.top) && rect.top > 0
    ? rect.top
    : Math.max(120, vh - 72)
  const availableAbove = Math.max(120, anchorTop - 16)
  const maxHeight = Math.min(360, Math.floor(vh * 0.55), availableAbove)
  const measured = Number.isFinite(popoverHeight) && popoverHeight > 0
    ? popoverHeight
    : Math.min(maxHeight, 260)
  const usedHeight = Math.min(maxHeight, measured)
  const top = Math.max(8, Math.min(anchorTop - usedHeight - 8, vh - usedHeight - 8))
  return { top, left, width, maxHeight }
}

export function computeScrollFadeState(scrollTop, clientHeight, scrollHeight) {
  const top = scrollTop > 1
  const bottom = scrollTop + clientHeight < scrollHeight - 1
  if (top && bottom) return 'both'
  if (top) return 'top'
  if (bottom) return 'bottom'
  return 'none'
}

export function nextWorkerDockListIndex(key, currentIndex, length) {
  if (!Number.isInteger(length) || length <= 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  if (key === 'ArrowDown') return Math.min(length - 1, Math.max(0, currentIndex + 1))
  if (key === 'ArrowUp') return currentIndex <= 0 ? 'pill' : currentIndex - 1
  return null
}
