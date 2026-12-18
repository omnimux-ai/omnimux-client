export const OBSERVE_EXCLUDED_ATTRIBUTES = Object.freeze([
  'nativeFrame',
  'nativeAccessibilityElement',
  'traits',
  'customActions',
  'minValue',
  'maxValue',
])

export const LISTED_ELEMENT_KINDS = new Set([
  'Button',
  'Key',
  'Cell',
  'Link',
  'Switch',
  'Toggle',
  'CheckBox',
  'RadioButton',
  'TextField',
  'SecureTextField',
  'SearchField',
  'TextView',
  'Slider',
  'Stepper',
  'PickerWheel',
  'Icon',
  'MenuItem',
  'MenuButton',
  'PopUpButton',
  'ToolbarButton',
  'ComboBox',
  'Tab',
  'DisclosureTriangle',
  'IncrementArrow',
  'DecrementArrow',
  'PageIndicator',
  'StaticText',
  'Image',
  'ProgressIndicator',
  'ActivityIndicator',
  'RatingIndicator',
  'ValueIndicator',
  'LevelIndicator',
  'SegmentedControl',
  'Alert',
  'Sheet',
])

const ON_OFF_KINDS = new Set(['Switch', 'Toggle', 'CheckBox', 'RadioButton'])

const VALUE_KINDS = new Set([
  'StaticText',
  'TextField',
  'SecureTextField',
  'SearchField',
  'TextView',
  'Slider',
  'Stepper',
  'PickerWheel',
  'PageIndicator',
  'ProgressIndicator',
  'RatingIndicator',
  'ValueIndicator',
  'LevelIndicator',
])

export const TEXT_INPUT_KINDS = new Set([
  'TextField',
  'SecureTextField',
  'SearchField',
  'TextView',
])

const MINIMUM_VISIBLE_SIDE = 4
const MAX_LABEL_CHARS = 120

export function normalizeElementKind(rawType) {
  const s = String(rawType || '').trim()
  if (!s) return ''
  return s.startsWith('XCUIElementType') ? s.slice('XCUIElementType'.length) : s
}

function parseBoolFlag(value, fallback = true) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = String(value).trim().toLowerCase()
  if (text === '1' || text === 'true' || text === 'yes') return true
  if (text === '0' || text === 'false' || text === 'no') return false
  return fallback
}

function parseNodeRect(node) {
  const rect = node?.rect
  if (rect && typeof rect === 'object') {
    const x = Number(rect.x)
    const y = Number(rect.y)
    const width = Number(rect.width)
    const height = Number(rect.height)
    if ([x, y, width, height].every(Number.isFinite)) {
      return { x, y, width, height }
    }
  }
  const frameText = typeof node?.frame === 'string' ? node.frame : ''
  const match = /\{\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\s*,\s*\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\}/.exec(frameText)
  if (!match) return null
  const x = Number(match[1])
  const y = Number(match[2])
  const width = Number(match[3])
  const height = Number(match[4])
  if (![x, y, width, height].every(Number.isFinite)) return null
  return { x, y, width, height }
}

function intersectRect(a, b) {
  if (!a || !b) return null
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const width = right - left
  const height = bottom - top
  if (width <= 0 || height <= 0) return null
  return { x: left, y: top, width, height }
}

function rectContains(outer, inner) {
  if (!outer || !inner) return false
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  )
}

function oneLine(text) {
  if (text === undefined || text === null) return ''
  return String(text).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function truncateText(text, maxChars = MAX_LABEL_CHARS) {
  if (!text || text.length <= maxChars) return text
  return `${text.slice(0, maxChars - 1)}…`
}

function displayLabelForNode(kind, rawLabel, rawValue) {
  if (ON_OFF_KINDS.has(kind)) {
    if (!rawLabel || !rawValue) return truncateText(rawLabel)
    const state = rawValue === '1' ? 'on' : rawValue === '0' ? 'off' : rawValue
    return truncateText(`${rawLabel} (${state})`)
  }
  if (VALUE_KINDS.has(kind) && rawValue && rawValue !== rawLabel) {
    return truncateText(rawLabel ? `${rawLabel} (${rawValue})` : rawValue)
  }
  return truncateText(rawLabel)
}

function saysWithin(text, containerLabel) {
  if (!text || !containerLabel) return false
  return (
    text === containerLabel ||
    containerLabel.startsWith(`${text}, `) ||
    containerLabel.endsWith(`, ${text}`) ||
    containerLabel.includes(`, ${text}, `)
  )
}

function resolveScreenSize(sourceTree, explicitScreen) {
  const sObj = explicitScreen?.screenSize && typeof explicitScreen.screenSize === 'object'
    ? explicitScreen.screenSize
    : explicitScreen
  const expW = Number(sObj?.width)
  const expH = Number(sObj?.height)
  if (Number.isFinite(expW) && expW > 0 && Number.isFinite(expH) && expH > 0) {
    return { x: 0, y: 0, width: expW, height: expH }
  }
  if (sourceTree && typeof sourceTree === 'object') {
    const rootRect = parseNodeRect(sourceTree)
    if (rootRect && rootRect.width > 0 && rootRect.height > 0) {
      return { x: 0, y: 0, width: rootRect.width, height: rootRect.height }
    }
  }
  return { x: 0, y: 0, width: 390, height: 844 }
}

/**
 * Format compact numbered screen elements into single-line text entries for prompts and inspection.
 * @param {Array<object>} elements
 * @returns {string}
 */
export function formatElementSummary(elements = []) {
  return elements
    .map((el) => {
      const name = (el.label || el.identifier || '').replace(/"/g, '\\"')
      const quoted = name ? ` "${name}"` : ''
      return `${el.index} ${el.kind}${quoted} at ${el.centerX},${el.centerY}`
    })
    .join('\n')
}

/**
 * Filter a WDA `/source?format=json` tree down to visible actionable/readable controls with 1-based indices.
 * @param {object} sourceTree
 * @param {object} [options]
 * @returns {object}
 */
export function extractElementList(sourceTree, { screen = null, maxElements = 200 } = {}) {
  const screenRect = resolveScreenSize(sourceTree, screen)
  const cap = Math.max(1, Math.min(500, Math.round(Number(maxElements) || 200)))
  const listed = []
  const seenKeys = new Set()
  let keyboardVisible = false
  let focusedElement = null
  let truncated = false

  function walk(node, ancestors) {
    if (!node || typeof node !== 'object') return
    const kind = normalizeElementKind(node.type)
    const rect = parseNodeRect(node)
    const visible = parseBoolFlag(node.isVisible, true)
    const enabled = parseBoolFlag(node.isEnabled, true)
    const focused = parseBoolFlag(node.isFocused, false)
    const inKeyboard = kind === 'Keyboard' || ancestors.some((a) => a.inKeyboard)

    if (kind === 'Keyboard' && visible && (!rect || (rect.width > 0 && rect.height > 0))) {
      keyboardVisible = true
    }

    let currentListedLabel = null
    if (!inKeyboard && visible && LISTED_ELEMENT_KINDS.has(kind) && rect) {
      const clipped = intersectRect(rect, screenRect)
      if (clipped && clipped.width >= MINIMUM_VISIBLE_SIDE && clipped.height >= MINIMUM_VISIBLE_SIDE) {
        const rawLabel = oneLine(node.label ?? node.name ?? '')
        const rawValue = oneLine(node.value ?? '')
        const identifier = oneLine(node.rawIdentifier ?? node.identifier ?? '')
        const label = displayLabelForNode(kind, rawLabel, rawValue)
        if (label || identifier) {
          const enclosing = ancestors.filter((a) => a.listedLabel && rectContains(a.rect, rect))
          const skipImage = kind === 'Image' && enclosing.length > 0
          const skipNestedText =
            kind === 'StaticText' &&
            Boolean(rawLabel) &&
            enclosing.some((a) => saysWithin(rawLabel, a.listedLabel))

          const rx = Math.round(clipped.x)
          const ry = Math.round(clipped.y)
          const rw = Math.round(clipped.width)
          const rh = Math.round(clipped.height)
          const dupKey = `${label}|${rx}|${ry}|${rw}|${rh}`

          if (!skipImage && !skipNestedText && !seenKeys.has(dupKey)) {
            if (listed.length >= cap) {
              truncated = true
            } else {
              seenKeys.add(dupKey)
              const entry = {
                index: listed.length + 1,
                kind,
                label,
                identifier,
                x: rx,
                y: ry,
                width: rw,
                height: rh,
                centerX: Math.round(clipped.x + clipped.width / 2),
                centerY: Math.round(clipped.y + clipped.height / 2),
                isKey: kind === 'Key',
                isTextInput: TEXT_INPUT_KINDS.has(kind),
                enabled,
                focused,
              }
              listed.push(entry)
              currentListedLabel = rawLabel || label
              if (focused && !focusedElement) {
                focusedElement = {
                  index: entry.index,
                  kind: entry.kind,
                  label: entry.label,
                  identifier: entry.identifier,
                }
              }
            }
          }
        }
      }
    }

    const children = Array.isArray(node.children) ? node.children : []
    if (children.length === 0) return
    const nextAncestors = [...ancestors, { rect, inKeyboard, listedLabel: currentListedLabel }]
    for (const child of children) {
      walk(child, nextAncestors)
    }
  }

  walk(sourceTree, [])

  return {
    screen: { width: Math.round(screenRect.width), height: Math.round(screenRect.height) },
    keyboardVisible,
    focusedElement,
    elements: listed,
    elementSummary: formatElementSummary(listed),
    truncated,
  }
}
