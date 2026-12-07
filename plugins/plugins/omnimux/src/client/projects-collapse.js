export const PROJECTS_COLLAPSE_STYLE_ID = 'omnimux-projects-collapse-style'
export const PROJECTS_COLLAPSE_STORAGE_KEY = 'omnimux:sidebar:projects-collapsed'
export const PROJECTS_HEADER_SELECTOR = '[data-sidebar-workspace-header]'
export const PROJECTS_LIST_SELECTOR = '[data-sidebar-list-area]'
export const PROJECTS_TOGGLE_ATTR = 'data-omnimux-projects-toggle'
export const PROJECTS_ENHANCED_ATTR = 'data-omnimux-projects-enhanced'
export const PROJECTS_COLLAPSED_ATTR = 'data-omnimux-projects-collapsed'

const PROJECTS_LABEL_ATTR = 'data-omnimux-projects-label'
const SVG_NS = 'http://www.w3.org/2000/svg'

export const PROJECTS_COLLAPSE_CSS = `
${PROJECTS_HEADER_SELECTOR}[${PROJECTS_ENHANCED_ATTR}="1"] > span[class*="sectionLabel"] {
  display: none;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] {
  order: -1;
  flex: none;
  max-width: 55%;
  min-width: 0;
  appearance: none;
  display: inline-flex;
  align-items: center;
  text-align: start;
  gap: 7px;
  min-height: 29px;
  padding: 4px 6px;
  margin-left: -4px;
  border: 0;
  border-radius: var(--dsw-radius-xs, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"][hidden] {
  display: none;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"]:hover {
  background: var(--dsw-alias-bg-module-platform);
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"]:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: -2px;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] > svg {
  flex: none;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"][aria-expanded="false"] > svg {
  transform: rotate(-90deg);
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] > [${PROJECTS_LABEL_ATTR}="1"] {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

${PROJECTS_HEADER_SELECTOR}:has([class*="searchExpanded"]) [${PROJECTS_TOGGLE_ATTR}="1"] {
  max-width: 0;
  padding-inline: 0;
  margin: 0;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}

html:has([data-sidebar-collapsed]) [${PROJECTS_TOGGLE_ATTR}="1"],
[class*="rail"] [${PROJECTS_TOGGLE_ATTR}="1"] {
  display: none;
}

[${PROJECTS_COLLAPSED_ATTR}="true"][${PROJECTS_COLLAPSED_ATTR}="true"]:not([class*="rail"]) > ${PROJECTS_LIST_SELECTOR}${PROJECTS_LIST_SELECTOR} {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  ${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] > svg {
    transition: none;
  }
}
`

function isElement(node) {
  return Boolean(node) && typeof node === 'object' && node.nodeType === 1
}

function readPersistedCollapsed(win) {
  try {
    return win?.localStorage?.getItem(PROJECTS_COLLAPSE_STORAGE_KEY) === '1'
  } catch (error) {
    console.debug?.('[omnimux:projects-collapse] readPersistedCollapsed failed', error)
    return false
  }
}

function writePersistedCollapsed(win, collapsed) {
  try {
    win?.localStorage?.setItem(PROJECTS_COLLAPSE_STORAGE_KEY, collapsed ? '1' : '0')
  } catch (error) {
    console.debug?.('[omnimux:projects-collapse] writePersistedCollapsed failed', error)
  }
}

function setAttrIfChanged(el, name, value) {
  if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value)
  }
}

function removeAttrIfPresent(el, name) {
  if (el.hasAttribute(name)) {
    el.removeAttribute(name)
  }
}

function buildTooltipText(doc, label, collapsed) {
  const cleanLabel = (label || '').trim() || 'Projects'
  const lang = doc?.documentElement?.lang?.toLowerCase?.() ?? ''
  const isZh = /[\u4e00-\u9fff]/.test(cleanLabel) || lang.startsWith('zh')
  if (isZh) {
    return `${collapsed ? '展开' : '折叠'} ${cleanLabel}`
  }
  return `${collapsed ? 'Expand' : 'Collapse'} ${cleanLabel}`
}

function findDirectChildByClassToken(parent, tagName, token) {
  if (!isElement(parent)) return null
  for (const child of parent.children) {
    if (tagName && child.tagName !== tagName) continue
    if (typeof child.className === 'string' && child.className.includes(token)) {
      return child
    }
  }
  return null
}

function findListArea(root) {
  if (!isElement(root)) return null
  for (const child of root.children) {
    if (child.hasAttribute('data-sidebar-list-area')) return child
  }
  return root.querySelector(PROJECTS_LIST_SELECTOR)
}

function createChevronSvg(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.5')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'M2.5 4.25L6 7.75L9.5 4.25')
  svg.appendChild(path)
  return svg
}

function createToggleButton(doc) {
  const btn = doc.createElement('button')
  btn.type = 'button'
  btn.setAttribute(PROJECTS_TOGGLE_ATTR, '1')
  btn.appendChild(createChevronSvg(doc))
  const textSpan = doc.createElement('span')
  textSpan.setAttribute(PROJECTS_LABEL_ATTR, '1')
  btn.appendChild(textSpan)
  return btn
}

export function ensureProjectsCollapseStyles(doc = document) {
  const head = doc.head ?? doc.documentElement
  if (!head) return undefined
  let style = doc.getElementById(PROJECTS_COLLAPSE_STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = PROJECTS_COLLAPSE_STYLE_ID
    style.textContent = PROJECTS_COLLAPSE_CSS
    head.appendChild(style)
  } else if (style.textContent !== PROJECTS_COLLAPSE_CSS) {
    style.textContent = PROJECTS_COLLAPSE_CSS
  }
  return style
}

export function installProjectsCollapse(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return () => {}
  const win = doc.defaultView
  ensureProjectsCollapseStyles(doc)

  let collapsed = readPersistedCollapsed(win)
  let disposed = false
  let syncing = false
  let idSeq = 0
  const boundHeaders = new WeakMap()

  function setCollapsed(next) {
    const nextVal = Boolean(next)
    if (collapsed !== nextVal) {
      collapsed = nextVal
      writePersistedCollapsed(win, collapsed)
    }
    syncAll()
  }

  function bindHeader(header) {
    if (boundHeaders.has(header)) return boundHeaders.get(header)
    const state = {
      prevSearchExpanded: Boolean(header.querySelector('[class*="searchExpanded"]')),
      onClick: event => {
        const target = event?.target
        if (!isElement(target)) return
        const btn = target.closest('button')
        if (!isElement(btn)) return
        if (btn.hasAttribute(PROJECTS_TOGGLE_ATTR)) {
          setCollapsed(!collapsed)
          return
        }
        const inActions = Boolean(btn.closest('[class*="headerActions"]'))
        const inSearch = Boolean(btn.closest('[class*="searchSlot"]'))
        if (collapsed && (inSearch || (inActions && btn.getAttribute('aria-haspopup') !== 'menu'))) {
          setCollapsed(false)
        }
      },
    }
    header.addEventListener('click', state.onClick)
    boundHeaders.set(header, state)
    return state
  }

  function syncHeader(header) {
    const state = bindHeader(header)
    const root = header.parentElement
    const listArea = findListArea(root)
    const labelSpan = findDirectChildByClassToken(header, 'SPAN', 'sectionLabel')
    const searchExpanded = Boolean(header.querySelector('[class*="searchExpanded"]'))

    if (searchExpanded && !state.prevSearchExpanded && collapsed) {
      collapsed = false
      writePersistedCollapsed(win, false)
    }
    state.prevSearchExpanded = searchExpanded

    let btn = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
    if (!btn) {
      btn = createToggleButton(doc)
      header.appendChild(btn)
    } else if (btn.parentElement === header && header.lastElementChild !== btn) {
      // Keep the synthetic button as the trailing DOM child so React's positional insertions
      // onto its preceding children stay isolated; CSS `order: -1` places it visually first.
      header.appendChild(btn)
    }

    if (!labelSpan) {
      if (!btn.hidden) btn.hidden = true
      removeAttrIfPresent(header, PROJECTS_ENHANCED_ATTR)
      if (root) removeAttrIfPresent(root, PROJECTS_COLLAPSED_ATTR)
      return
    }

    if (btn.hidden) btn.hidden = false
    setAttrIfChanged(header, PROJECTS_ENHANCED_ATTR, '1')

    const textSpan = btn.querySelector(`[${PROJECTS_LABEL_ATTR}="1"]`)
    const labelText = (labelSpan.textContent || '').trim()
    if (textSpan && textSpan.textContent !== labelText) {
      textSpan.textContent = labelText
    }

    const tooltip = buildTooltipText(doc, labelText, collapsed)
    setAttrIfChanged(btn, 'aria-label', tooltip)
    setAttrIfChanged(btn, 'title', tooltip)
    setAttrIfChanged(btn, 'aria-expanded', String(!collapsed))

    if (listArea) {
      if (!listArea.id) {
        idSeq += 1
        listArea.id = `omx-projects-list-${idSeq}`
      }
      setAttrIfChanged(btn, 'aria-controls', listArea.id)
    } else {
      removeAttrIfPresent(btn, 'aria-controls')
    }

    if (root) {
      setAttrIfChanged(root, PROJECTS_COLLAPSED_ATTR, String(collapsed))
    }
  }

  function syncAll() {
    if (disposed || syncing) return
    syncing = true
    try {
      const headers = doc.querySelectorAll(PROJECTS_HEADER_SELECTOR)
      for (const header of headers) {
        syncHeader(header)
      }
    } finally {
      syncing = false
    }
  }

  syncAll()

  const MutationObs = win?.MutationObserver ?? globalThis.MutationObserver
  let observer
  if (typeof MutationObs === 'function' && doc.body) {
    observer = new MutationObs(() => {
      syncAll()
    })
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
      attributeFilter: ['class', 'lang', 'data-sidebar-collapsed'],
    })
  }

  return () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    for (const header of doc.querySelectorAll(PROJECTS_HEADER_SELECTOR)) {
      const state = boundHeaders.get(header)
      if (state) {
        header.removeEventListener('click', state.onClick)
        boundHeaders.delete(header)
      }
      removeAttrIfPresent(header, PROJECTS_ENHANCED_ATTR)
      const btn = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
      btn?.remove()
      if (header.parentElement) {
        removeAttrIfPresent(header.parentElement, PROJECTS_COLLAPSED_ATTR)
      }
    }
    doc.getElementById(PROJECTS_COLLAPSE_STYLE_ID)?.remove()
  }
}
