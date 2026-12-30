import { DEFAULT_BOT_COLORS } from '../protocol.js'

export const WOOL_DEFS_ID = 'omx-wool-defs'
export const WOOL_FILTER_COLORS = DEFAULT_BOT_COLORS

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h = 0
  let s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break
      case g: h = (b - r) / d + 2; break
      case b: h = (r - g) / d + 4; break
    }
    h *= 60
  }
  return [h, s, l]
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360
  s = Math.max(0, Math.min(1, s))
  l = Math.max(0, Math.min(1, l))
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ]
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

function mixHsl(a, b, weightA) {
  const ha = rgbToHsl(...a)
  const hb = rgbToHsl(...b)
  let dh = hb[0] - ha[0]
  if (dh > 180) dh -= 360
  if (dh < -180) dh += 360
  return hslToRgb(
    ha[0] + dh * (1 - weightA),
    ha[1] * weightA + hb[1] * (1 - weightA),
    ha[2] * weightA + hb[2] * (1 - weightA),
  )
}

const STATIC_TOKENS = {
  green500: [34, 197, 94],
  green400: [78, 209, 126],
  violet400: [167, 139, 250],
  violet600: [124, 58, 237],
  amber400: [247, 173, 49],
  amber500: [245, 158, 11],
  amber600: [221, 134, 41],
  red400: [242, 90, 90],
  red500: [239, 68, 68],
  neutral500: [127, 130, 135],
  neutral700: [60, 60, 61],
  neutral850: [33, 33, 35],
  neutralBluish600: [129, 133, 140],
}

const BOT_COLOR_RGB = {
  light: {
    deepseek: mixHsl(STATIC_TOKENS.green500, STATIC_TOKENS.violet600, 0.30),
    blue: mixHsl(STATIC_TOKENS.green500, STATIC_TOKENS.violet600, 0.40),
    violet: STATIC_TOKENS.violet400,
    orange: STATIC_TOKENS.amber500,
    green: STATIC_TOKENS.green500,
    magenta: STATIC_TOKENS.violet600,
    cyan: mixHsl(STATIC_TOKENS.green500, STATIC_TOKENS.violet600, 0.58),
    red: STATIC_TOKENS.red500,
    yellow: STATIC_TOKENS.amber400,
    brown: STATIC_TOKENS.amber600,
    gray: STATIC_TOKENS.neutral500,
    black: STATIC_TOKENS.neutral850,
    aurora: STATIC_TOKENS.green400,
    charcoal: STATIC_TOKENS.neutral700,
    graphite: STATIC_TOKENS.neutralBluish600,
    rose: STATIC_TOKENS.red400,
    sky: mixHsl(STATIC_TOKENS.green400, STATIC_TOKENS.violet400, 0.44),
    tangerine: mixRgb(STATIC_TOKENS.red500, STATIC_TOKENS.amber400, 0.42),
    cobalt: mixHsl(STATIC_TOKENS.green500, STATIC_TOKENS.violet600, 0.22),
  },
}
BOT_COLOR_RGB.dark = {
  ...BOT_COLOR_RGB.light,
  black: [88, 64, 96],
  charcoal: [108, 96, 118],
  graphite: [132, 136, 148],
  cobalt: mixHsl(STATIC_TOKENS.green500, STATIC_TOKENS.violet400, 0.26),
}

const DARK_NEUTRAL_COATS = {
  black: [[48, 50, 62], [82, 86, 104], [128, 132, 150], [182, 186, 200], [232, 234, 240]],
  charcoal: [[58, 60, 72], [96, 100, 116], [144, 148, 164], [194, 198, 210], [238, 240, 246]],
  graphite: [[64, 70, 84], [106, 112, 128], [156, 162, 178], [204, 208, 220], [242, 244, 250]],
}

const PRESET_COATS = {
  green: [[6, 75, 68], [19, 133, 106], [34, 191, 145], [82, 234, 177], [190, 255, 222]],
  violet: [[44, 20, 98], [82, 52, 158], [135, 99, 223], [177, 150, 247], [224, 215, 255]],
  orange: [[128, 34, 29], [189, 65, 27], [250, 118, 43], [255, 173, 81], [255, 230, 166]],
  blue: [[8, 19, 40], [22, 46, 86], [38, 80, 138], [88, 138, 198], [176, 212, 248]],
  black: [[7, 9, 16], [21, 24, 34], [48, 49, 60], [82, 85, 98], [152, 155, 170]],
}

function buildWoolRamp(rgb, colorId, theme) {
  if (theme === 'dark' && DARK_NEUTRAL_COATS[colorId]) return DARK_NEUTRAL_COATS[colorId]
  if (PRESET_COATS[colorId]) return PRESET_COATS[colorId]
  const [h, s, l] = rgbToHsl(...rgb)
  const isNeutral = s < 0.14
  const isWarm = h >= 18 && h <= 65
  const shShift = isNeutral ? 0 : (isWarm ? -16 : 12)
  const midL = Math.max(0.24, Math.min(0.68, l * 0.96))
  return [
    hslToRgb(h + shShift, Math.min(0.92, s * 1.15), Math.max(0.06, midL * 0.28)),
    hslToRgb(h + shShift * 0.6, Math.min(0.92, s * 1.08), Math.max(0.12, midL * 0.62)),
    hslToRgb(h, s, midL),
    hslToRgb(h, Math.max(0, s * 0.85), Math.min(0.88, midL + (1 - midL) * 0.42)),
    hslToRgb(h + (isWarm ? 8 : -4), Math.max(0, s * 0.45), Math.min(0.96, midL + (1 - midL) * 0.78)),
  ]
}

function filterNodeMarkup(theme, colorId) {
  const rgb = BOT_COLOR_RGB[theme][colorId]
  const ramp = buildWoolRamp(rgb, colorId, theme)
  const tables = ['R', 'G', 'B'].map((ch, idx) =>
    `<feFunc${ch} type="table" tableValues="${ramp.map(stop => (stop[idx] / 255).toFixed(3)).join(' ')}"/>`,
  ).join('')
  return `<filter id="omx-wool-${theme}-${colorId}" color-interpolation-filters="sRGB"><feComponentTransfer>${tables}<feFuncA type="identity"/></feComponentTransfer></filter>`
}

/** Build the single shared SVG `<defs>` markup for all 19 colors across light and dark themes. */
export function buildWoolDefsMarkup() {
  const filters = []
  for (const theme of ['light', 'dark']) {
    for (const colorId of WOOL_FILTER_COLORS) {
      filters.push(filterNodeMarkup(theme, colorId))
    }
  }
  const gradients = [
    '<linearGradient id="omx-wool-button" x2="5%" y2="100%">'
      + '<stop offset="0%" stop-color="rgb(255, 253, 241)"/>' // exempt-ui03: SVG 纽扣眼立体渐变高光停靠点
      + '<stop offset="52%" stop-color="rgb(247, 238, 219)"/>' // exempt-ui03: SVG 纽扣眼立体渐变主色停靠点
      + '<stop offset="100%" stop-color="rgb(213, 200, 178)"/>' // exempt-ui03: SVG 纽扣眼立体渐变阴影停靠点
      + '</linearGradient>',
    '<linearGradient id="omx-wool-button-dark" x2="5%" y2="100%">'
      + '<stop offset="0%" stop-color="rgb(88, 81, 90)"/>' // exempt-ui03: SVG 深色纽扣眼立体渐变高光停靠点
      + '<stop offset="52%" stop-color="rgb(53, 47, 55)"/>' // exempt-ui03: SVG 深色纽扣眼立体渐变主色停靠点
      + '<stop offset="100%" stop-color="rgb(33, 28, 37)"/>' // exempt-ui03: SVG 深色纽扣眼立体渐变阴影停靠点
      + '</linearGradient>',
    '<radialGradient id="omx-wool-glow-running" cx="50%" cy="50%" r="50%">'
      + '<stop offset="0%" stop-color="rgb(140, 240, 210)" stop-opacity="0.95"/>' // exempt-ui03: SVG 运行态头顶光晕核心
      + '<stop offset="45%" stop-color="rgb(55, 200, 156)" stop-opacity="0.45"/>' // exempt-ui03: SVG 运行态头顶光晕过渡
      + '<stop offset="100%" stop-color="rgb(55, 200, 156)" stop-opacity="0"/>' // exempt-ui03: SVG 运行态头顶光晕边缘
      + '</radialGradient>',
    '<radialGradient id="omx-wool-glow-waitingApproval" cx="50%" cy="50%" r="50%">'
      + '<stop offset="0%" stop-color="rgb(254, 240, 138)" stop-opacity="1"/>' // exempt-ui03: SVG 待确认头顶光晕核心
      + '<stop offset="45%" stop-color="rgb(245, 158, 11)" stop-opacity="0.54"/>' // exempt-ui03: SVG 待确认头顶光晕过渡
      + '<stop offset="100%" stop-color="rgb(245, 158, 11)" stop-opacity="0"/>' // exempt-ui03: SVG 待确认头顶光晕边缘
      + '</radialGradient>',
    '<radialGradient id="omx-wool-glow-done" cx="50%" cy="50%" r="50%">'
      + '<stop offset="0%" stop-color="rgb(187, 247, 208)" stop-opacity="0.98"/>' // exempt-ui03: SVG 完成态头顶光晕核心
      + '<stop offset="45%" stop-color="rgb(34, 197, 94)" stop-opacity="0.45"/>' // exempt-ui03: SVG 完成态头顶光晕过渡
      + '<stop offset="100%" stop-color="rgb(34, 197, 94)" stop-opacity="0"/>' // exempt-ui03: SVG 完成态头顶光晕边缘
      + '</radialGradient>',
    '<radialGradient id="omx-wool-glow-failed" cx="50%" cy="50%" r="50%">'
      + '<stop offset="0%" stop-color="rgb(254, 202, 202)" stop-opacity="0.98"/>' // exempt-ui03: SVG 失败态头顶光晕核心
      + '<stop offset="45%" stop-color="rgb(239, 68, 68)" stop-opacity="0.54"/>' // exempt-ui03: SVG 失败态头顶光晕过渡
      + '<stop offset="100%" stop-color="rgb(239, 68, 68)" stop-opacity="0"/>' // exempt-ui03: SVG 失败态头顶光晕边缘
      + '</radialGradient>',
  ]
  return `<defs>${filters.join('')}${gradients.join('')}</defs>`
}

/** Remove the shared wool filter SVG node if present. */
export function disposeWoolFilterDefs(doc = globalThis.document) {
  const existing = doc?.getElementById?.(WOOL_DEFS_ID)
  existing?.remove?.()
}

/**
 * Mount the shared wool filter `<svg>` singleton idempotently onto `doc.body`.
 * No-ops safely during SSR or when `doc.body` is unavailable.
 */
export function ensureWoolFilterDefs(doc = globalThis.document, { managed = false } = {}) {
  if (!doc?.body || typeof doc.createElementNS !== 'function') {
    return managed ? () => {} : null
  }
  let svg = doc.getElementById?.(WOOL_DEFS_ID) ?? null
  if (!svg) {
    svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('id', WOOL_DEFS_ID)
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    svg.setAttribute('width', '0')
    svg.setAttribute('height', '0')
    svg.style.position = 'fixed'
    svg.style.width = '0'
    svg.style.height = '0'
    svg.style.overflow = 'hidden'
    svg.style.pointerEvents = 'none'
    svg.innerHTML = buildWoolDefsMarkup()
    doc.body.appendChild(svg)
  }
  return managed ? () => disposeWoolFilterDefs(doc) : svg
}
