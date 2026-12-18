import { SocialError } from '../errors.js'

export const SCREEN_TRUST = Object.freeze({
  AS_OBSERVED: 'as_observed',
  FOCUS_ONLY: 'focus_only',
  UNKNOWN: 'unknown',
})

export const BATCH_SUPPORTED_ACTIONS = Object.freeze([
  'tap',
  'type',
  'pasteboard',
  'enter',
  'swipe',
  'wait',
  'home',
  'launch_app',
])

function elementContainsPoint(el, x, y) {
  return (
    x >= el.x &&
    x <= el.x + el.width &&
    y >= el.y &&
    y <= el.y + el.height
  )
}

export function findElementAtPoint(elements = [], x, y) {
  let best = null
  let bestArea = Infinity
  for (const el of elements) {
    if (!elementContainsPoint(el, x, y)) continue
    const area = el.width * el.height
    if (area < bestArea) {
      best = el
      bestArea = area
    }
  }
  return best
}

export function isPointOnKeypad(elements = [], x, y) {
  const keys = elements.filter((el) => el?.isKey)
  if (keys.length === 0) return false
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const k of keys) {
    left = Math.min(left, k.x)
    top = Math.min(top, k.y)
    right = Math.max(right, k.x + k.width)
    bottom = Math.max(bottom, k.y + k.height)
  }
  if (x < left || x > right || y < top || y > bottom) return false
  const hit = findElementAtPoint(elements, x, y)
  if (!hit || hit.isKey) return true
  const hitInsideKeypad =
    hit.x >= left &&
    hit.y >= top &&
    hit.x + hit.width <= right &&
    hit.y + hit.height <= bottom
  return !hitInsideKeypad
}

export function normalizeBatchStep(rawStep, index) {
  if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
    throw new SocialError('invalid-input', `Batch action at index ${index} must be an object`)
  }
  const action = String(rawStep.action || rawStep.type || '').trim()
  if (!BATCH_SUPPORTED_ACTIONS.includes(action)) {
    throw new SocialError(
      'invalid-input',
      `Unsupported batch action "${action || 'empty'}" at index ${index} (allowed: ${BATCH_SUPPORTED_ACTIONS.join(', ')})`,
    )
  }

  switch (action) {
    case 'tap': {
      const hasIndex = rawStep.elementIndex !== undefined && rawStep.elementIndex !== null
      if (hasIndex) {
        const elementIndex = Number(rawStep.elementIndex)
        if (!Number.isInteger(elementIndex) || elementIndex < 1) {
          throw new SocialError('invalid-input', `tap at index ${index} requires a positive integer elementIndex`)
        }
        return { action: 'tap', elementIndex, gapMs: rawStep.gapMs }
      }
      const x = Number(rawStep.x)
      const y = Number(rawStep.y)
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
        throw new SocialError('invalid-input', `tap at index ${index} requires elementIndex or non-negative x and y`)
      }
      return { action: 'tap', x: Math.round(x), y: Math.round(y), gapMs: rawStep.gapMs }
    }
    case 'type': {
      const text = String(rawStep.text ?? rawStep.value ?? '')
      if (!text) {
        throw new SocialError('invalid-input', `type at index ${index} requires non-empty text`)
      }
      return { action: 'type', text }
    }
    case 'pasteboard': {
      const text = String(rawStep.text ?? rawStep.content ?? '')
      return { action: 'pasteboard', text }
    }
    case 'enter':
      return { action: 'enter' }
    case 'swipe': {
      const startX = Math.round(Number(rawStep.startX))
      const startY = Math.round(Number(rawStep.startY))
      const endX = Math.round(Number(rawStep.endX))
      const endY = Math.round(Number(rawStep.endY))
      if (![startX, startY, endX, endY].every((n) => Number.isFinite(n) && n >= 0)) {
        throw new SocialError('invalid-input', `swipe at index ${index} requires non-negative startX, startY, endX, endY`)
      }
      const durationMs = rawStep.durationMs != null
        ? Math.max(50, Math.min(3000, Math.round(Number(rawStep.durationMs) || 280)))
        : 280
      return { action: 'swipe', startX, startY, endX, endY, durationMs }
    }
    case 'wait': {
      const rawMs = Number(rawStep.durationMs ?? rawStep.ms ?? 250)
      const durationMs = Number.isFinite(rawMs) ? Math.max(0, Math.min(5000, Math.round(rawMs))) : 250
      return { action: 'wait', durationMs }
    }
    case 'home':
      return { action: 'home' }
    case 'launch_app': {
      const platform = rawStep.platform ? String(rawStep.platform).trim() : undefined
      const bundleId = rawStep.bundleId ? String(rawStep.bundleId).trim() : undefined
      if (!platform && !bundleId) {
        throw new SocialError('invalid-input', `launch_app at index ${index} requires platform or bundleId`)
      }
      return { action: 'launch_app', platform, bundleId }
    }
    default:
      throw new SocialError('invalid-input', `Unsupported batch action "${action}"`)
  }
}

export function resolveTapTarget(step, observation) {
  const elements = Array.isArray(observation?.elements) ? observation.elements : []
  if (step.elementIndex != null) {
    if (!observation) {
      throw new SocialError('conflict', 'No cached observation is available; call observe first before tapping by elementIndex', {
        reason: 'missing-observation',
      })
    }
    const el = elements.find((item) => item.index === step.elementIndex) || null
    if (!el) {
      throw new SocialError('invalid-input', `Element #${step.elementIndex} was not found in the current observation`)
    }
    return {
      x: el.centerX,
      y: el.centerY,
      element: el,
      bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
      elementIndex: step.elementIndex,
    }
  }
  const screen = observation?.screen
  if (screen && Number(screen.width) > 0 && Number(screen.height) > 0) {
    if (step.x < 0 || step.y < 0 || step.x > screen.width || step.y > screen.height) {
      throw new SocialError('invalid-input', `Tap coordinate (${step.x}, ${step.y}) is outside ${screen.width}x${screen.height} screen`)
    }
  }
  const el = findElementAtPoint(elements, step.x, step.y)
  return {
    x: step.x,
    y: step.y,
    element: el,
    bounds: null,
    elementIndex: null,
  }
}

export function permitsAction(trust, step) {
  if (trust === SCREEN_TRUST.AS_OBSERVED) return true
  if (trust === SCREEN_TRUST.FOCUS_ONLY) {
    return step.action === 'type' || step.action === 'pasteboard' || step.action === 'enter' || step.action === 'wait'
  }
  return false
}

export function nextTrustAfter(trust, step, observation, resolvedTarget = null) {
  switch (step.action) {
    case 'wait':
    case 'pasteboard':
      return trust
    case 'type':
      return SCREEN_TRUST.FOCUS_ONLY
    case 'enter':
    case 'swipe':
    case 'home':
    case 'launch_app':
      return SCREEN_TRUST.UNKNOWN
    case 'tap': {
      const elements = Array.isArray(observation?.elements) ? observation.elements : []
      if (resolvedTarget?.element?.isKey) return trust
      if (resolvedTarget?.elementIndex == null && resolvedTarget && isPointOnKeypad(elements, resolvedTarget.x, resolvedTarget.y)) {
        return trust
      }
      if (resolvedTarget?.element?.isTextInput) return SCREEN_TRUST.FOCUS_ONLY
      return SCREEN_TRUST.UNKNOWN
    }
    default:
      return SCREEN_TRUST.UNKNOWN
  }
}

/**
 * Plan a validated list of actions into executable chunks gated by 3-state ScreenTrust,
 * coalescing consecutive taps that stay under `as_observed` into single W3C touch batches.
 * @param {Array<object>} rawActions
 * @param {object|null} observation
 * @param {object} [options]
 * @returns {object}
 */
export function planBatchExecution(rawActions, observation, { maxActions = 16, maxTapsTogether = 8 } = {}) {
  if (!Array.isArray(rawActions) || rawActions.length === 0 || rawActions.length > maxActions) {
    throw new SocialError('invalid-input', `actions must be an array of 1 to ${maxActions} steps`)
  }
  const tapCap = Math.max(1, Math.min(20, Math.round(Number(maxTapsTogether) || 8)))
  const steps = rawActions.map((raw, i) => normalizeBatchStep(raw, i))

  let trust = SCREEN_TRUST.AS_OBSERVED
  const chunks = []
  let stopReason = 'completed'
  let stoppedAtIndex = null
  let plannedCount = 0

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (!permitsAction(trust, step)) {
      stopReason = 'screen_trust_lost'
      stoppedAtIndex = i
      break
    }

    if (step.action === 'tap') {
      const target = resolveTapTarget(step, observation)
      const afterTrust = nextTrustAfter(trust, step, observation, target)
      const lastChunk = chunks[chunks.length - 1]
      if (
        lastChunk &&
        lastChunk.kind === 'tap_group' &&
        lastChunk.items.length < tapCap &&
        trust === SCREEN_TRUST.AS_OBSERVED
      ) {
        lastChunk.items.push({ index: i, step, target })
      } else {
        chunks.push({ kind: 'tap_group', items: [{ index: i, step, target }] })
      }
      trust = afterTrust
      plannedCount += 1
      continue
    }

    chunks.push({ kind: 'single', index: i, step })
    trust = nextTrustAfter(trust, step, observation, null)
    plannedCount += 1
  }

  return {
    chunks,
    plannedCount,
    skippedCount: steps.length - plannedCount,
    finalTrust: trust,
    stopReason,
    stoppedAtIndex,
  }
}
