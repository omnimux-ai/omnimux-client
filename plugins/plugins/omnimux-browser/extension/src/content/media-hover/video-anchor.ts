/**
 * Video-only capsule anchoring: keep the pill off the player's own controls.
 *
 * A video's bottom-left corner belongs to the player's play control, so the
 * video pill hugs the top-right corner instead. Two things keep it there
 * cleanly, and this module owns both:
 *
 * 1. a fixed inset pair ({@link VIDEO_ANCHOR_SPEC}) measured from the media's
 *    top-right corner to the pill's top-right corner, and
 * 2. one bounded hit test that reads a *measured* top-right control (a help or
 *    "more" button some players park there), so the pill steps left of it
 *    instead of covering it.
 *
 * The probe is cheap and cached: it runs once per media element per
 * {@link VIDEO_ANCHOR_SPEC.cacheMs}, never once per scroll frame.
 *
 * @module
 */

import { CAPSULE_SPEC, IMAGE_ANCHOR_POLICY, MEDIA_OVERLAY_HOST_ID, VIDEO_ANCHOR_SPEC } from './messages.ts'
import { measureElement } from './payload.ts'
import type { AnchorRect, CapsuleAnchorPolicy, MediaKind } from './types.ts'

/** What one probe learned about the control in a media's top-right corner. */
export interface ControlProbe {
  /** Left edge of the control sitting under the probe point, in viewport px. */
  controlLeft: number
  /** `false` when nothing control-shaped was under the probe point. */
  measured: boolean
}

/** The probe result for a media element with no readable corner control. */
export const UNMEASURED_CONTROL: ControlProbe = {
  controlLeft: 0,
  measured: false,
}

/**
 * Everything that counts as a control rather than as content.
 *
 * The tag/role filter is what makes this safe: an `<img>` or a card is never a
 * control no matter how small CSS made it, so the guard can never mistake a
 * shrunken thumbnail for a button.
 */
const CONTROL_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
].join(', ')

/**
 * Whether an element is a control small enough to be one button rather than a
 * whole card.
 *
 * @param element - Candidate element, usually the result of a hit test.
 */
export function isControlSizedElement(element: Element): boolean {
  if (!element.matches(CONTROL_SELECTOR)) return false
  const metric = measureElement(element)
  const max = VIDEO_ANCHOR_SPEC.controlMaxSize
  if (metric.width <= 0 || metric.height <= 0) return false
  return metric.width <= max && metric.height <= max
}

/**
 * Resolves a hit element or its nearest control ancestor when it is sized like
 * a single corner/player button rather than a full-card wrapper.
 */
export function findControlSizedElement(element: Element): Element | null {
  const control = element.matches(CONTROL_SELECTOR) ? element : element.closest(CONTROL_SELECTOR)
  if (control === null) return null
  return isControlSizedElement(control) ? control : null
}

/**
 * Bounded probe offsets (inset from top-right) covering the default capsule and
 * halo footprint so off-centre corner buttons (e.g. X's Remove icon) are caught.
 */
const CORNER_PROBE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [VIDEO_ANCHOR_SPEC.probeInsetX, VIDEO_ANCHOR_SPEC.probeInsetY],
  [14, 14],
  [36, 24],
  [24, 36],
  [14, 32],
]

/** Maximum chained probes used to step past adjacent top-right button clusters. */
const MAX_STEP_LEFT_PROBES = 2

/** Offsets relative to a stepped-left capsule's right edge covering its footprint. */
const STEP_LEFT_PROBE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [CAPSULE_SPEC.collapsedWidth / 2, VIDEO_ANCHOR_SPEC.probeInsetY],
  [CAPSULE_SPEC.collapsedWidth, VIDEO_ANCHOR_SPEC.probeInsetY],
  [CAPSULE_SPEC.collapsedWidth / 2, 32],
]

interface ControlBounds {
  left: number
  right: number
  top: number
  bottom: number
}

function extractCornerControl(media: Element, rect: AnchorRect, hit: Element | null): ControlBounds | null {
  if (hit === null) return null
  // A player with no custom chrome reports the video element itself; that is
  // "no control found", not "a control the size of the whole frame".
  if (hit === media || media.contains(hit) || hit.contains(media)) return null
  const control = findControlSizedElement(hit)
  if (control === null || control === media || media.contains(control) || control.contains(media)) return null

  const box = control.getBoundingClientRect()
  if (box.right <= rect.left || box.left >= rect.right) return null
  if (box.bottom <= rect.top || box.top >= rect.bottom) return null
  return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }
}

/**
 * Walks the paint stack at `(x, y)` inside `media`, skipping overlay nodes and
 * non-control siblings until either a corner control or the media plane is hit.
 */
function probeStackAt(media: Element, rect: AnchorRect, x: number, y: number): ControlBounds | null {
  if (typeof document === 'undefined') return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (x <= rect.left || x >= rect.right || y <= rect.top || y >= rect.bottom) return null

  if (typeof document.elementsFromPoint === 'function') {
    for (const hit of document.elementsFromPoint(x, y)) {
      if (isOverlayNode(hit)) continue
      if (hit === media || hit.contains(media)) break
      const found = extractCornerControl(media, rect, hit)
      if (found !== null) return found
    }
    return null
  }
  if (typeof document.elementFromPoint !== 'function') return null
  const hit = document.elementFromPoint(x, y)
  if (!(hit instanceof Element) || isOverlayNode(hit)) return null
  return extractCornerControl(media, rect, hit)
}

/**
 * Hit tests the media's top-right corner for a player control.
 *
 * When an explicit `hitTest` stub is supplied, probes the single canonical
 * point `(right - probeInsetX, top + probeInsetY)` while resolving nested
 * control descendants (`<svg>`, `<path>`, wrapper `<div>`) to their enclosing
 * control. When omitted (the live document path), inspects the `elementsFromPoint`
 * stack across {@link CORNER_PROBE_OFFSETS} and steps past adjacent clusters.
 *
 * @param media - The media element being anchored.
 * @param rect - The media element's current bounding rect.
 * @param hitTest - Optional single-point hit test, or `null` outside a document.
 */
export function probeCornerControl(
  media: Element,
  rect: AnchorRect,
  hitTest?: ((x: number, y: number) => Element | null) | null,
): ControlProbe {
  if (hitTest === null) return UNMEASURED_CONTROL

  if (hitTest !== undefined) {
    const x = rect.right - VIDEO_ANCHOR_SPEC.probeInsetX
    const y = rect.top + VIDEO_ANCHOR_SPEC.probeInsetY
    if (x <= rect.left || y >= rect.bottom) return UNMEASURED_CONTROL

    let hit: Element | null
    try {
      hit = hitTest(x, y)
    } catch (error) {
      console.debug('[omnimux-browser] probeCornerControl hitTest failed:', error)
      return UNMEASURED_CONTROL
    }
    const found = extractCornerControl(media, rect, hit)
    return found === null ? UNMEASURED_CONTROL : { controlLeft: found.left, measured: true }
  }

  let leftmost: number | null = null
  for (const [insetX, insetY] of CORNER_PROBE_OFFSETS) {
    const found = probeStackAt(media, rect, rect.right - insetX, rect.top + insetY)
    if (found !== null && (leftmost === null || found.left < leftmost)) {
      leftmost = found.left
    }
  }
  if (leftmost === null) return UNMEASURED_CONTROL

  for (let step = 0; step < MAX_STEP_LEFT_PROBES; step += 1) {
    const nextRight = leftmost - VIDEO_ANCHOR_SPEC.minClearance
    if (rect.right - nextRight >= VIDEO_ANCHOR_SPEC.offsetXRange[1]) break
    let stepLeft: number | null = null
    for (const [offsetLeft, offsetTop] of STEP_LEFT_PROBE_OFFSETS) {
      const adjacent = probeStackAt(
        media,
        rect,
        nextRight - offsetLeft,
        rect.top + offsetTop,
      )
      if (adjacent !== null && adjacent.left < leftmost && (stepLeft === null || adjacent.left < stepLeft)) {
        stepLeft = adjacent.left
      }
    }
    if (stepLeft === null) break
    leftmost = stepLeft
  }

  return { controlLeft: leftmost, measured: true }
}

/**
 * Resolves the anchor policy for one media element.
 *
 * An image keeps {@link IMAGE_ANCHOR_POLICY} verbatim. A video hugs the
 * top-right corner, stepping left of a measured corner control; the right
 * inset is clamped into its band so no probe result can push the pill toward
 * the middle of the frame.
 *
 * @param rect - The media element's current bounding rect.
 * @param kind - Media kind resolved by the detector.
 * @param probe - Control probe for this element; defaults to "unmeasured".
 */
export function resolveCapsuleAnchor(
  rect: AnchorRect,
  kind: MediaKind,
  probe: ControlProbe = UNMEASURED_CONTROL,
): CapsuleAnchorPolicy {
  if (kind !== 'video') return imageAnchorPolicy()

  const [minX, maxX] = VIDEO_ANCHOR_SPEC.offsetXRange
  const measuredX = probe.measured
    ? (rect.right - probe.controlLeft) + VIDEO_ANCHOR_SPEC.minClearance
    : VIDEO_ANCHOR_SPEC.offsetX

  return {
    corner: 'top-right',
    offsetX: clamp(measuredX, minX, maxX),
    offsetY: VIDEO_ANCHOR_SPEC.offsetY,
    overflow: 'clamp',
  }
}

/**
 * Per-element control probe with a short-lived cache.
 *
 * One shared instance lives on the overlay: the same player is probed once and
 * then reused across every scroll frame the pointer generates, and a resized
 * media invalidates its own entry.
 */
export class VideoAnchorProbe {
  private readonly cache = new WeakMap<
    Element,
    { probe: ControlProbe; at: number; width: number; height: number; right: number; topVisible: boolean }
  >()
  private readonly hitTest: ((x: number, y: number) => Element | null) | null | undefined
  private readonly now: () => number

  constructor(
    hitTest?: ((x: number, y: number) => Element | null) | null,
    now: () => number = () => Date.now(),
  ) {
    this.hitTest = hitTest
    this.now = now
  }

  /**
   * Returns the control probe for a media element, measuring at most once per
   * {@link VIDEO_ANCHOR_SPEC.cacheMs}.
   */
  probe(media: Element, rect: AnchorRect): ControlProbe {
    const at = this.now()
    const width = rect.right - rect.left
    const height = rect.bottom - rect.top
    const topVisible = rect.top + VIDEO_ANCHOR_SPEC.probeInsetY >= 0
    const cached = this.cache.get(media)
    if (cached !== undefined
      && at - cached.at < VIDEO_ANCHOR_SPEC.cacheMs
      && cached.width === width
      && cached.height === height
      && cached.right === rect.right
      && cached.topVisible === topVisible) {
      return cached.probe
    }
    const probe = probeCornerControl(media, rect, this.hitTest)
    this.cache.set(media, { probe, at, width, height, right: rect.right, topVisible })
    return probe
  }
}

function imageAnchorPolicy(): CapsuleAnchorPolicy {
  // A copy, so a caller cannot mutate the shared spec through the policy.
  return { ...IMAGE_ANCHOR_POLICY }
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min
  if (value < min) return min
  if (value > max) return max
  return value
}

/** Whether a hit belongs to the overlay: its host, or a node inside its shadow tree. */
function isOverlayNode(node: Element): boolean {
  if (node.id === MEDIA_OVERLAY_HOST_ID) return true
  if (node.closest(`#${MEDIA_OVERLAY_HOST_ID}`) !== null) return true
  const root = node.getRootNode()
  return typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && root.host.id === MEDIA_OVERLAY_HOST_ID
}
