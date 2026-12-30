/**
 * Canonical aspect ratio wireframe geometry shared by SVG and CSS renderers
 * across Infinite Canvas and Media Viewer.
 *
 * Pure neutral ESM: zero external dependencies.
 */

const DEFAULT_VIEWBOX = '0 0 24 24'
const DEFAULT_RX = 2
const DEFAULT_RY = 2
const DEFAULT_STROKE_WIDTH = 1.5

export const DEFAULT_ASPECT_RATIO_GEOMETRY = Object.freeze({
  ratio: '16:9',
  label: '16:9',
  width: 22,
  height: 12.4,
  rectWidth: 22,
  rectHeight: 12.4,
  x: 1,
  y: 5.8,
  rx: DEFAULT_RX,
  ry: DEFAULT_RY,
  strokeWidth: DEFAULT_STROKE_WIDTH,
  isDashed: false,
  viewBox: DEFAULT_VIEWBOX,
})

export const ASPECT_RATIO_GEOMETRIES = Object.freeze({
  '16:9': DEFAULT_ASPECT_RATIO_GEOMETRY,
  '9:16': Object.freeze({
    ratio: '9:16',
    label: '9:16',
    width: 12.4,
    height: 22,
    rectWidth: 12.4,
    rectHeight: 22,
    x: 5.8,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '1:1': Object.freeze({
    ratio: '1:1',
    label: '1:1',
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '4:3': Object.freeze({
    ratio: '4:3',
    label: '4:3',
    width: 20,
    height: 15,
    rectWidth: 20,
    rectHeight: 15,
    x: 2,
    y: 4.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '3:4': Object.freeze({
    ratio: '3:4',
    label: '3:4',
    width: 15,
    height: 20,
    rectWidth: 15,
    rectHeight: 20,
    x: 4.5,
    y: 2,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '3:2': Object.freeze({
    ratio: '3:2',
    label: '3:2',
    width: 21,
    height: 14,
    rectWidth: 21,
    rectHeight: 14,
    x: 1.5,
    y: 5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '2:3': Object.freeze({
    ratio: '2:3',
    label: '2:3',
    width: 14,
    height: 21,
    rectWidth: 14,
    rectHeight: 21,
    x: 5,
    y: 1.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '5:4': Object.freeze({
    ratio: '5:4',
    label: '5:4',
    width: 19.5,
    height: 15.6,
    rectWidth: 19.5,
    rectHeight: 15.6,
    x: 2.25,
    y: 4.2,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '4:5': Object.freeze({
    ratio: '4:5',
    label: '4:5',
    width: 15.6,
    height: 19.5,
    rectWidth: 15.6,
    rectHeight: 19.5,
    x: 4.2,
    y: 2.25,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '2:1': Object.freeze({
    ratio: '2:1',
    label: '2:1',
    width: 22,
    height: 11,
    rectWidth: 22,
    rectHeight: 11,
    x: 1,
    y: 6.5,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '1:2': Object.freeze({
    ratio: '1:2',
    label: '1:2',
    width: 11,
    height: 22,
    rectWidth: 11,
    rectHeight: 22,
    x: 6.5,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '21:9': Object.freeze({
    ratio: '21:9',
    label: '21:9',
    width: 22,
    height: 9.4,
    rectWidth: 22,
    rectHeight: 9.4,
    x: 1,
    y: 7.3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  '9:21': Object.freeze({
    ratio: '9:21',
    label: '9:21',
    width: 9.4,
    height: 22,
    rectWidth: 9.4,
    rectHeight: 22,
    x: 7.3,
    y: 1,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    isDashed: false,
    viewBox: DEFAULT_VIEWBOX,
  }),
  auto: Object.freeze({
    ratio: 'auto',
    label: '自适应',
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    strokeDasharray: '2 2',
    isDashed: true,
    viewBox: DEFAULT_VIEWBOX,
  }),
  adaptive: Object.freeze({
    ratio: 'adaptive',
    label: '自适应',
    width: 18,
    height: 18,
    rectWidth: 18,
    rectHeight: 18,
    x: 3,
    y: 3,
    rx: DEFAULT_RX,
    ry: DEFAULT_RY,
    strokeWidth: DEFAULT_STROKE_WIDTH,
    strokeDasharray: '2 2',
    isDashed: true,
    viewBox: DEFAULT_VIEWBOX,
  }),
})

export const SUPPORTED_ASPECT_RATIOS = Object.freeze(Object.keys(ASPECT_RATIO_GEOMETRIES))

const NUMERIC_RATIO_RE = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/

/** @param {number} value */
function round1(value) {
  return Math.round(value * 10) / 10
}

/**
 * Resolve SVG wireframe geometry inside a 24x24 viewBox.
 * Dynamic `W:H` ratios are clamped to `[1/3, 3]` and centered.
 * @param {string} ratio
 */
export function getAspectRatioGeometry(ratio) {
  if (!ratio) return DEFAULT_ASPECT_RATIO_GEOMETRY
  const normalized = String(ratio).trim().toLowerCase()
  if (normalized === 'auto' || normalized === 'adaptive' || normalized === '自适应') {
    return ASPECT_RATIO_GEOMETRIES.auto
  }
  const preset = (Object.prototype.hasOwnProperty.call(ASPECT_RATIO_GEOMETRIES, ratio) ? ASPECT_RATIO_GEOMETRIES[ratio] : undefined)
    ?? (Object.prototype.hasOwnProperty.call(ASPECT_RATIO_GEOMETRIES, normalized) ? ASPECT_RATIO_GEOMETRIES[normalized] : undefined)
  if (preset) return preset

  const match = NUMERIC_RATIO_RE.exec(String(ratio))
  if (match) {
    const rawW = Number(match[1])
    const rawH = Number(match[2])
    if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0) {
      const clampedRatio = Math.min(3, Math.max(1 / 3, rawW / rawH))
      const isSquare = Math.abs(clampedRatio - 1) < 1e-6
      const maxSide = isSquare ? 18 : 22
      const width = isSquare ? 18 : (clampedRatio > 1 ? maxSide : Math.max(6, round1(maxSide * clampedRatio)))
      const height = isSquare ? 18 : (clampedRatio > 1 ? Math.max(6, round1(maxSide / clampedRatio)) : maxSide)
      return {
        ratio: String(ratio).trim(),
        label: String(ratio).trim(),
        width,
        height,
        rectWidth: width,
        rectHeight: height,
        x: round1((24 - width) / 2),
        y: round1((24 - height) / 2),
        rx: DEFAULT_RX,
        ry: DEFAULT_RY,
        strokeWidth: DEFAULT_STROKE_WIDTH,
        isDashed: false,
        viewBox: DEFAULT_VIEWBOX,
      }
    }
  }
  return DEFAULT_ASPECT_RATIO_GEOMETRY
}

/**
 * Derive pixel box dimensions for CSS wireframes inside a square container.
 * Guarantees crisp non-collapsed dimensions for every preset and arbitrary `W:H`.
 * @param {string} ratio
 * @param {number} [boxSize]
 * @returns {{ width: number, height: number, isDashed: boolean }}
 */
export function getAspectRatioCssBox(ratio, boxSize = 20) {
  const geo = getAspectRatioGeometry(ratio)
  if (geo.isDashed) {
    return {
      width: Math.round(boxSize * 0.8),
      height: Math.round(boxSize * 0.6),
      isDashed: true,
    }
  }
  const scale = boxSize / 22
  return {
    width: Math.max(6, Math.round(geo.width * scale)),
    height: Math.max(6, Math.round(geo.height * scale)),
    isDashed: false,
  }
}
