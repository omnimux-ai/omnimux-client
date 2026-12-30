export const PROJECTS_COLLAPSE_STYLE_ID = 'omnimux-projects-collapse-style'
export const PROJECTS_COLLAPSE_STORAGE_KEY = 'omnimux:sidebar:projects-collapsed'
export const PROJECTS_HEADER_SELECTOR = '[data-sidebar-workspace-header]'
export const PROJECTS_LIST_SELECTOR = '[data-sidebar-list-area]'
export const PROJECTS_TOGGLE_ATTR = 'data-omnimux-projects-toggle'
export const PROJECTS_NEW_SESSION_ATTR = 'data-omnimux-projects-new-session'
export const TOP_NEW_SESSION_HIDDEN_ATTR = 'data-omnimux-top-new-session-hidden'
export const PROJECTS_ENHANCED_ATTR = 'data-omnimux-projects-enhanced'
export const PROJECTS_COLLAPSED_ATTR = 'data-omnimux-projects-collapsed'
export const BOTS_HIDDEN_STORAGE_KEY = 'omnimux:sidebar:bots-hidden'
export const BOTS_VISIBILITY_EVENT = 'omnimux:bots-visibility-changed'
export const BOTS_HIDDEN_ATTR = 'data-omnimux-bots-hidden'
export const BOTS_RESTORE_ATTR = 'data-omnimux-bots-restore'

const PROJECTS_LABEL_ATTR = 'data-omnimux-projects-label'
const NAV_RAIL_ACTIVE_ATTR = 'data-omnimux-nav-rail-active'
const SVG_NS = 'http://www.w3.org/2000/svg'
const NEW_CHAT_PATH_D = 'M8.00003 0.3237C3.76075 0.3237 0.32373 3.76072 0.32373 8C0.32373 9.17603 0.589121 10.2922 1.0632 11.2901L1.35291 11.8989L2.5705 11.3205L2.28079 10.7117C1.89079 9.89074 1.67301 8.97167 1.67301 8C1.67301 4.50546 4.50549 1.67298 8.00003 1.67298C11.4946 1.67298 14.3271 4.50546 14.3271 8C14.3271 11.4945 11.4946 14.327 8.00003 14.327C7.28473 14.327 6.76077 14.277 6.29621 14.1487C5.83857 14.0224 5.40441 13.8109 4.88514 13.4488C4.12569 12.919 3.03778 12.7316 2.141 13.2978L2.12682 13.307L2.11264 13.3171L1.34886 13.854L1.79659 15.188L2.86122 14.4384C3.19068 14.2305 3.68325 14.2542 4.11326 14.5539C4.72789 14.9826 5.30042 15.2724 5.93762 15.4484C6.56803 15.6224 7.22776 15.6763 8.00003 15.6763C12.2393 15.6763 15.6763 12.2393 15.6763 8C15.6763 3.76072 12.2393 0.3237 8.00003 0.3237ZM7.32033 4.82535V7.32536H4.82538V8.67464H7.32033V11.1747H8.6696V8.67464H11.1747V7.32536H8.6696V4.82535H7.32033Z'
const NEW_SESSION_ARIA_LABELS = Object.freeze([
  '新建会话',
  '新会话',
  '新对话',
  '新建对话',
  'New session',
  'New Session',
  'New chat',
  'New Chat',
])

export const PROJECTS_COLLAPSE_CSS = `
${PROJECTS_HEADER_SELECTOR}[${PROJECTS_ENHANCED_ATTR}="1"] > span[class*="sectionLabel"] {
  display: none;
}

[class*="newSessionRow"][${TOP_NEW_SESSION_HIDDEN_ATTR}="1"][${TOP_NEW_SESSION_HIDDEN_ATTR}="1"],
.omnimux-sidebar-inline-row[${TOP_NEW_SESSION_HIDDEN_ATTR}="1"][${TOP_NEW_SESSION_HIDDEN_ATTR}="1"] {
  display: none;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] {
  order: -1;
  flex: 0 1 auto;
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

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"] {
  order: 1;
  flex: none;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  overflow: hidden;
  transition:
    max-width 180ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    width 180ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    opacity 120ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"][hidden] {
  display: none;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"]:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"]:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"] > svg {
  flex: none;
}

${PROJECTS_HEADER_SELECTOR}:has([class*="searchExpanded"]) [${PROJECTS_NEW_SESSION_ATTR}="1"] {
  max-width: 0;
  width: 0;
  padding: 0;
  margin: 0;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}

html:has([data-sidebar-collapsed]) [${PROJECTS_TOGGLE_ATTR}="1"],
[class*="rail"] [${PROJECTS_TOGGLE_ATTR}="1"],
html:has([data-sidebar-collapsed]) [${PROJECTS_NEW_SESSION_ATTR}="1"],
[class*="rail"] [${PROJECTS_NEW_SESSION_ATTR}="1"] {
  display: none;
}

[${PROJECTS_COLLAPSED_ATTR}="true"][${PROJECTS_COLLAPSED_ATTR}="true"]:not([class*="rail"]) > ${PROJECTS_LIST_SELECTOR}${PROJECTS_LIST_SELECTOR} {
  display: none;
}

[data-sidebar-scrollport]:has(.omx-sidebar-split) {
  grid-template-rows: 8px max-content 2px minmax(208px, 1fr);
  align-content: stretch;
}

[data-sidebar-scrollport]:has(.omx-sidebar-split):has([${PROJECTS_COLLAPSED_ATTR}="true"]) {
  grid-template-rows: 8px max-content 2px minmax(124px, 1fr);
}

html[${NAV_RAIL_ACTIVE_ATTR}="1"] [data-sidebar-scrollport]:has(.omx-sidebar-split) {
  grid-template-rows: 0px max-content 0px minmax(208px, 1fr);
  align-content: stretch;
}

html[${NAV_RAIL_ACTIVE_ATTR}="1"] [data-sidebar-scrollport]:has(.omx-sidebar-split):has([${PROJECTS_COLLAPSED_ATTR}="true"]) {
  grid-template-rows: 0px max-content 0px minmax(124px, 1fr);
}

.omx-sidebar-split {
  flex: 1 1 0%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.omx-sidebar-split > .omx-sidebar-bots-pane {
  flex: 0 1 auto;
  min-height: 0;
  max-height: var(--omnimux-sidebar-bots-max, 40%);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.omx-sidebar-split[data-omnimux-split-custom="1"] > .omx-sidebar-bots-pane {
  flex: 0 0 auto;
  height: var(--omnimux-sidebar-bots-height);
  max-height: none;
}

.omx-sidebar-split > .omx-sidebar-projects-pane {
  flex: 1 1 0%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.omx-sidebar-split > .omx-sidebar-projects-pane > div[class*="root"]:not([class*="rail"]) {
  flex: 1 1 0%;
  min-height: 0;
  height: 100%;
  max-height: none;
}

.omx-sidebar-split > .omx-sidebar-split-handle {
  position: relative;
  flex: none;
  height: 9px;
  margin: -4px 0;
  z-index: 2;
  cursor: row-resize;
  touch-action: none;
  display: flex;
  align-items: center;
  outline: none;
}

.omx-sidebar-split > .omx-sidebar-split-handle::before {
  content: "";
  display: block;
  width: 100%;
  height: 1px;
  background: var(--dsw-alias-border-l2);
  transition:
    height var(--omnimux-motion-dur-fast, 120ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    background var(--omnimux-motion-dur-fast, 120ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-sidebar-split > .omx-sidebar-split-handle:hover::before,
.omx-sidebar-split > .omx-sidebar-split-handle:focus-visible::before,
.omx-sidebar-split > .omx-sidebar-split-handle[data-dragging="true"]::before {
  height: 2px;
  background: var(--dsw-alias-state-business-primary);
}

.omx-sidebar-split:has([data-omnimux-bots-collapsed="true"]) > .omx-sidebar-bots-pane {
  flex: none;
  height: auto;
  max-height: none;
}

.omx-sidebar-split:has([data-omnimux-bots-collapsed="true"]) > .omx-sidebar-split-handle {
  display: none;
}

.omx-sidebar-split:has([data-omnimux-bots-collapsed="true"]) > .omx-sidebar-projects-pane {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.omx-sidebar-split[${BOTS_HIDDEN_ATTR}="true"] > .omx-sidebar-bots-pane,
.omx-sidebar-split[${BOTS_HIDDEN_ATTR}="true"] > .omx-sidebar-split-handle,
.omx-sidebar-split:has([${BOTS_HIDDEN_ATTR}="true"]) > .omx-sidebar-bots-pane,
.omx-sidebar-split:has([${BOTS_HIDDEN_ATTR}="true"]) > .omx-sidebar-split-handle {
  display: none;
}

.omx-sidebar-bots-restore-bar {
  flex: none;
  margin-top: auto;
  padding: 6px 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.omx-sidebar-bots-restore-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--dsw-radius-xs, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.omx-sidebar-bots-restore-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-sidebar-bots-restore-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: -2px;
}

.omx-sidebar-split:has([${PROJECTS_COLLAPSED_ATTR}="true"]) > .omx-sidebar-split-handle {
  display: none;
}

.omx-sidebar-split:has([${PROJECTS_COLLAPSED_ATTR}="true"]) > .omx-sidebar-projects-pane {
  flex: none;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.omx-sidebar-split:has([${PROJECTS_COLLAPSED_ATTR}="true"]) > .omx-sidebar-projects-pane > div[class*="root"]:not([class*="rail"]) {
  flex: none;
  height: auto;
  max-height: none;
}

.omx-sidebar-split:has([${PROJECTS_COLLAPSED_ATTR}="true"]):not(:has([data-omnimux-bots-collapsed="true"])) > .omx-sidebar-bots-pane {
  flex: 0 1 auto;
  height: auto;
  max-height: none;
}

.omx-sidebar-split[${BOTS_HIDDEN_ATTR}="true"] > .omx-sidebar-projects-pane,
.omx-sidebar-split:has([${BOTS_HIDDEN_ATTR}="true"]) > .omx-sidebar-projects-pane {
  border-top: 0;
}

@media (prefers-reduced-motion: reduce) {
  ${PROJECTS_HEADER_SELECTOR} [${PROJECTS_TOGGLE_ATTR}="1"] > svg,
  ${PROJECTS_HEADER_SELECTOR} [${PROJECTS_NEW_SESSION_ATTR}="1"],
  .omx-sidebar-split > .omx-sidebar-split-handle::before {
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

function createNewSessionSvg(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', NEW_CHAT_PATH_D)
  path.setAttribute('fill', 'currentColor')
  svg.appendChild(path)
  return svg
}

function createNewSessionButton(doc) {
  const btn = doc.createElement('button')
  btn.type = 'button'
  btn.setAttribute(PROJECTS_NEW_SESSION_ATTR, '1')
  btn.appendChild(createNewSessionSvg(doc))
  return btn
}

function isEligibleOfficialNewSession(btn) {
  if (!isElement(btn) || btn.tagName !== 'BUTTON') return false
  if (btn.hasAttribute('data-omnimux-topbar-new-session')) return false
  if (btn.hasAttribute(PROJECTS_NEW_SESSION_ATTR)) return false
  if (btn.closest('#omnimux-sidebar-new-menu, [role="treeitem"]')) return false
  const cls = typeof btn.className === 'string' ? btn.className : String(btn.className ?? '')
  if (/(?:^|\s)(?:[\w-]*_)?brand(?:\s|$)/.test(cls)) return false
  return true
}

function findOfficialNewSessionInScope(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return null
  for (const el of scope.querySelectorAll('button[class*="newSession"]')) {
    if (isEligibleOfficialNewSession(el)) return el
  }
  for (const el of scope.querySelectorAll('[class*="newSessionRow"] button, .omnimux-sidebar-inline-row button')) {
    if (isEligibleOfficialNewSession(el)) return el
  }
  for (const label of NEW_SESSION_ARIA_LABELS) {
    for (const el of scope.querySelectorAll(`button[aria-label="${label}"]`)) {
      if (isEligibleOfficialNewSession(el)) return el
    }
  }
  return null
}

function findTopNewSessionRow(officialBtn) {
  if (!isElement(officialBtn)) return null
  return officialBtn.closest('[class*="newSessionRow"]') ?? officialBtn.closest('.omnimux-sidebar-inline-row')
}

function defaultNewSessionLabel(doc) {
  const lang = doc?.documentElement?.lang?.toLowerCase?.() ?? ''
  return lang.startsWith('zh') ? '新对话' : 'New session'
}

function triggerOfficialClick(el, win) {
  if (!isElement(el) || el.disabled) return false
  let triggeredViaReactProps = false
  try {
    const propKey = Object.keys(el).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'))
    if (propKey && typeof el[propKey]?.onClick === 'function') {
      const MouseEv = win?.MouseEvent ?? globalThis.MouseEvent
      const nativeEvent = typeof MouseEv === 'function'
        ? new MouseEv('click', { bubbles: true, cancelable: true })
        : { type: 'click' }
      el[propKey].onClick({
        preventDefault: () => {},
        stopPropagation: () => {},
        nativeEvent,
        target: el,
        currentTarget: el,
      })
      triggeredViaReactProps = true
    }
  } catch (error) {
    console.debug?.('[omnimux:projects-collapse] reactProps onClick trigger failed', error)
  }
  if (triggeredViaReactProps) return true
  try {
    if (typeof el.click === 'function') {
      el.click()
      return true
    }
    const MouseEv = win?.MouseEvent ?? globalThis.MouseEvent
    if (typeof MouseEv === 'function') {
      return el.dispatchEvent(new MouseEv('click', { bubbles: true, cancelable: true }))
    }
  } catch (error) {
    console.debug?.('[omnimux:projects-collapse] DOM click trigger failed', error)
  }
  return false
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
  let observer
  const boundHeaders = new WeakMap()
  const hiddenRows = new Set()

  function resolveSidebarScope(header) {
    return (
      header.closest('[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface')
      ?? header.closest('[data-slot="root"]')
      ?? doc
    )
  }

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
        if (btn.hasAttribute(PROJECTS_NEW_SESSION_ATTR)) {
          const official = findOfficialNewSessionInScope(resolveSidebarScope(header))
          if (official) {
            triggerOfficialClick(official, win)
          }
          return
        }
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
    const scope = resolveSidebarScope(header)
    const officialNewBtn = labelSpan ? findOfficialNewSessionInScope(scope) : null
    const topNewRow = officialNewBtn ? findTopNewSessionRow(officialNewBtn) : null

    if (searchExpanded && !state.prevSearchExpanded && collapsed) {
      collapsed = false
      writePersistedCollapsed(win, false)
    }
    state.prevSearchExpanded = searchExpanded

    let btn = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
    if (!btn) {
      btn = createToggleButton(doc)
      header.appendChild(btn)
    }

    let newSessionBtn = header.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`)
    if (!newSessionBtn && officialNewBtn) {
      newSessionBtn = createNewSessionButton(doc)
      header.appendChild(newSessionBtn)
    }

    // Maintain trailing DOM order [..., toggleBtn, newSessionBtn] without mutating already-ordered nodes.
    if (newSessionBtn) {
      if (btn.parentElement !== header || btn.nextElementSibling !== newSessionBtn) {
        header.appendChild(btn)
      }
      if (newSessionBtn.parentElement !== header || header.lastElementChild !== newSessionBtn) {
        header.appendChild(newSessionBtn)
      }
    } else if (btn.parentElement === header && header.lastElementChild !== btn) {
      // Keep the synthetic button as the trailing DOM child so React's positional insertions
      // onto its preceding children stay isolated; CSS `order: -1` places it visually first.
      header.appendChild(btn)
    }

    if (!labelSpan) {
      if (!btn.hidden) btn.hidden = true
      if (newSessionBtn && !newSessionBtn.hidden) newSessionBtn.hidden = true
      removeAttrIfPresent(header, PROJECTS_ENHANCED_ATTR)
      if (root) removeAttrIfPresent(root, PROJECTS_COLLAPSED_ATTR)
      return { activeRow: null }
    }

    if (btn.hidden) btn.hidden = false
    setAttrIfChanged(header, PROJECTS_ENHANCED_ATTR, '1')

    if (newSessionBtn) {
      if (!officialNewBtn) {
        if (!newSessionBtn.hidden) newSessionBtn.hidden = true
      } else {
        if (newSessionBtn.hidden) newSessionBtn.hidden = false
        const ariaLabel = (officialNewBtn.getAttribute('aria-label') || '').trim() || defaultNewSessionLabel(doc)
        const shortcuts = (officialNewBtn.getAttribute('aria-keyshortcuts') || '').trim()
        setAttrIfChanged(newSessionBtn, 'aria-label', ariaLabel)
        setAttrIfChanged(newSessionBtn, 'title', ariaLabel)
        if (shortcuts) {
          setAttrIfChanged(newSessionBtn, 'aria-keyshortcuts', shortcuts)
        } else {
          removeAttrIfPresent(newSessionBtn, 'aria-keyshortcuts')
        }
        const nextDisabled = Boolean(officialNewBtn.disabled)
        if (Boolean(newSessionBtn.disabled) !== nextDisabled) {
          newSessionBtn.disabled = nextDisabled
        }
      }
    }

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

    return { activeRow: topNewRow }
  }

  function syncAll() {
    if (disposed || syncing) return
    syncing = true
    try {
      const headers = doc.querySelectorAll(PROJECTS_HEADER_SELECTOR)
      const activeRows = new Set()
      for (const header of headers) {
        const res = syncHeader(header)
        if (res?.activeRow) activeRows.add(res.activeRow)
      }
      for (const row of activeRows) {
        setAttrIfChanged(row, TOP_NEW_SESSION_HIDDEN_ATTR, '1')
        hiddenRows.add(row)
      }
      for (const row of hiddenRows) {
        if (!activeRows.has(row)) {
          removeAttrIfPresent(row, TOP_NEW_SESSION_HIDDEN_ATTR)
          hiddenRows.delete(row)
        }
      }
    } finally {
      observer?.takeRecords?.()
      syncing = false
    }
  }

  syncAll()

  const MutationObs = win?.MutationObserver ?? globalThis.MutationObserver
  if (typeof MutationObs === 'function' && doc.body) {
    observer = new MutationObs(() => {
      syncAll()
    })
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
      attributeFilter: ['class', 'lang', 'data-sidebar-collapsed', 'aria-label', 'aria-keyshortcuts', 'disabled'],
    })
  }

  return () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    for (const row of hiddenRows) {
      removeAttrIfPresent(row, TOP_NEW_SESSION_HIDDEN_ATTR)
    }
    hiddenRows.clear()
    for (const row of doc.querySelectorAll(`[${TOP_NEW_SESSION_HIDDEN_ATTR}="1"]`)) {
      removeAttrIfPresent(row, TOP_NEW_SESSION_HIDDEN_ATTR)
    }
    for (const header of doc.querySelectorAll(PROJECTS_HEADER_SELECTOR)) {
      const state = boundHeaders.get(header)
      if (state) {
        header.removeEventListener('click', state.onClick)
        boundHeaders.delete(header)
      }
      removeAttrIfPresent(header, PROJECTS_ENHANCED_ATTR)
      const btn = header.querySelector(`[${PROJECTS_TOGGLE_ATTR}="1"]`)
      btn?.remove()
      const newBtn = header.querySelector(`[${PROJECTS_NEW_SESSION_ATTR}="1"]`)
      newBtn?.remove()
      if (header.parentElement) {
        removeAttrIfPresent(header.parentElement, PROJECTS_COLLAPSED_ATTR)
      }
    }
    doc.getElementById(PROJECTS_COLLAPSE_STYLE_ID)?.remove()
  }
}
