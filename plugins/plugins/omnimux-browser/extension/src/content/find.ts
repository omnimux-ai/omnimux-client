/**
 * Query-based element locator for `browser_snapshot { query }`.
 * Locates any element by text, selector, or role and returns a unique selector.
 *
 * @module
 */

import { accessibleName } from './extract.ts'

export interface LocatorQuery {
  text?: string
  selector?: string
  role?: string
  includeHidden?: boolean
  limit?: number
}

export interface FoundElement {
  element: Element
  selector: string
  visible: boolean
  editable: boolean
  focusable: boolean
  label: string
  role: string
}

const MAX_SCANNED_ELEMENTS = 20_000
const LABEL_MAX_CHARS = 80
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30

const SKIPPED_TAGS = new Set([
  'html',
  'head',
  'body',
  'script',
  'style',
  'meta',
  'link',
  'title',
  'noscript',
  'template',
])

export function roleOfElement(el: Element): string {
  const explicit = el.getAttribute('role')
  if (explicit !== null && explicit.trim() !== '') return explicit.trim()
  if (el instanceof HTMLAnchorElement) return el.hasAttribute('href') ? 'link' : 'generic'
  if (el instanceof HTMLButtonElement) return 'button'
  if (el instanceof HTMLInputElement) {
    switch (el.type) {
      case 'checkbox': return 'checkbox'
      case 'radio': return 'radio'
      case 'button':
      case 'submit':
      case 'reset': return 'button'
      case 'range': return 'slider'
      case 'search': return 'searchbox'
      default: return 'textbox'
    }
  }
  if (el instanceof HTMLTextAreaElement) return 'textbox'
  if (el instanceof HTMLSelectElement) return 'combobox'
  if (el instanceof HTMLElement && el.isContentEditable) return 'textbox'
  if (/^h[1-6]$/i.test(el.tagName)) return 'heading'
  if (el instanceof HTMLImageElement) return 'img'
  return 'generic'
}

function hasContentEditableAttr(el: Element): boolean {
  const attr = el.getAttribute('contenteditable')
  return attr === '' || attr === 'true' || attr === 'plaintext-only'
}

export function isFocusableElement(el: Element): boolean {
  if (!(el instanceof HTMLElement)) {
    return el.hasAttribute('tabindex') || hasContentEditableAttr(el)
  }
  if (el.isContentEditable === true || hasContentEditableAttr(el)) return true
  if (el instanceof HTMLInputElement) return !el.disabled
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly
  if (el instanceof HTMLSelectElement || el instanceof HTMLButtonElement) return !el.disabled
  if (el.getAttribute('tabindex') !== null) return Number(el.getAttribute('tabindex')) >= 0
  return el.hasAttribute('href')
}

export function isEditableElement(el: Element): boolean {
  if (el instanceof HTMLInputElement) return !el.disabled && !el.readOnly && el.type !== 'checkbox' && el.type !== 'radio'
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly
  return el instanceof HTMLElement && (el.isContentEditable === true || hasContentEditableAttr(el))
}

function isRendered(el: Element): boolean {
  const style = getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
}

export function uniqueSelectorFor(el: Element): string {
  if (el.id !== '') {
    const byId = `#${cssEscape(el.id)}`
    try {
      if (document.querySelectorAll(byId).length === 1) return byId
    } catch {
      // Fall through to structural path.
    }
  }
  const parts: string[] = []
  let node: Element | null = el
  while (node !== null) {
    if (node === document.documentElement) {
      parts.unshift('html')
      break
    }
    if (node.id !== '') {
      const byId = `#${cssEscape(node.id)}`
      try {
        if (document.querySelectorAll(byId).length === 1) {
          parts.unshift(byId)
          break
        }
      } catch {
        // Keep walking.
      }
    }
    const parent: Element | null = node.parentElement
    if (parent === null) {
      parts.unshift(node.tagName.toLowerCase())
      break
    }
    const position = [...parent.children].indexOf(node) + 1
    parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${position})`)
    node = parent
  }
  return parts.join(' > ')
}

function normalizedText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function matchesText(el: Element, needle: string): boolean {
  const labels = [
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
    el.getAttribute('placeholder') ?? '',
    el.getAttribute('alt') ?? '',
    el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '',
  ]
  for (const label of labels) {
    if (label.toLowerCase().includes(needle)) return true
  }
  const text = normalizedText(el)
  return text.length > 0 && text.length <= 200 && text.toLowerCase().includes(needle)
}

export class LocatorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LocatorError'
  }
}

export function parseLocatorQuery(value: unknown): LocatorQuery {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new LocatorError('query must be an object with text, selector, role, includeHidden, and limit.')
  }
  const record = value as Record<string, unknown>
  const text = typeof record.text === 'string' && record.text !== '' ? record.text : undefined
  const selector = typeof record.selector === 'string' && record.selector !== '' ? record.selector : undefined
  const role = typeof record.role === 'string' && record.role !== '' ? record.role : undefined
  if (text !== undefined && selector !== undefined) {
    throw new LocatorError('query.text and query.selector are mutually exclusive.')
  }
  if (text === undefined && selector === undefined && role === undefined) {
    throw new LocatorError('query needs at least one of text, selector, or role.')
  }
  const limit = record.limit === undefined ? DEFAULT_LIMIT : record.limit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new LocatorError(`query.limit must be an integer between 1 and ${MAX_LIMIT}.`)
  }
  return {
    ...(text === undefined ? {} : { text }),
    ...(selector === undefined ? {} : { selector }),
    ...(role === undefined ? {} : { role }),
    ...(record.includeHidden === true ? { includeHidden: true } : {}),
    limit,
  }
}

const MAX_MATCHES = 200

function candidates(query: LocatorQuery): Element[] {
  if (query.selector !== undefined) {
    try {
      return [...document.querySelectorAll(query.selector)]
    } catch {
      throw new LocatorError(`query.selector is not a valid CSS selector: ${query.selector}`)
    }
  }
  const matched: Element[] = []
  const needle = query.text?.toLowerCase()
  let scanned = 0
  for (const el of document.querySelectorAll('*')) {
    if (matched.length >= MAX_MATCHES || scanned >= MAX_SCANNED_ELEMENTS) break
    scanned += 1
    if (SKIPPED_TAGS.has(el.tagName.toLowerCase())) continue
    if (query.role !== undefined && roleOfElement(el) !== query.role) continue
    if (needle !== undefined && !matchesText(el, needle)) continue
    matched.push(el)
  }
  return matched
}

function dedupeNested(matches: Element[]): Element[] {
  const semantic = new Set(matches.filter((el) => isFocusableElement(el) || isEditableElement(el)))
  return matches.filter((el) => {
    const semanticDescendant = [...semantic].some((control) => control !== el && el.contains(control))
    if (semantic.has(el)) return !semanticDescendant
    const semanticAncestor = [...semantic].some((control) => control !== el && control.contains(el))
    if (semanticAncestor) return false
    return !matches.some((other) => other !== el && el.contains(other))
  })
}

export function findElements(query: LocatorQuery): FoundElement[] {
  const limit = query.limit ?? DEFAULT_LIMIT
  const found: FoundElement[] = []
  for (const el of dedupeNested(candidates(query))) {
    const visible = isRendered(el)
    if (!visible && query.includeHidden !== true) continue
    found.push({
      element: el,
      selector: uniqueSelectorFor(el),
      visible,
      editable: isEditableElement(el),
      focusable: isFocusableElement(el),
      label: accessibleName(el),
      role: roleOfElement(el),
    })
  }
  found.sort((left, right) => Number(right.visible) - Number(left.visible))
  return found.slice(0, limit)
}

export function renderFound(found: FoundElement[], query: LocatorQuery, indexOf: (el: Element) => number | undefined): string {
  const description = query.selector !== undefined
    ? `selector "${query.selector}"`
    : query.text !== undefined
      ? `text "${query.text}"`
      : `role "${query.role ?? ''}"`
  if (found.length === 0) {
    return `No elements matched ${description}. Call browser_snapshot without query for the page inventory, or loosen includeHidden.`
  }
  const lines = [`Found ${found.length} element(s) matching ${description}:`]
  for (const item of found) {
    const index = indexOf(item.element)
    const identity = index === undefined ? '-' : `[${index}]`
    const state = [
      item.visible ? undefined : 'hidden',
      item.editable ? 'editable' : undefined,
      item.focusable ? 'focusable' : undefined,
    ].filter((value) => value !== undefined).join('/')
    const label = item.label.length > LABEL_MAX_CHARS ? `${item.label.slice(0, LABEL_MAX_CHARS - 1)}…` : item.label
    lines.push(`  ${identity} ${item.role} "${label}", selector=${item.selector}${state === '' ? '' : ` (${state})`}`)
  }
  lines.push('Click by index when one is present, otherwise by selector.')
  return lines.join('\n')
}
