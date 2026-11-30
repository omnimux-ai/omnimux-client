import { createDemo, viewModel, selectNode, selectVariant, newSession, sendDraft, chooseOpening, nextPart } from './model.js'
import { renderWorkbench } from './view.js'

const root = document.querySelector('#app')
const storageKey = 'omnimux.demo.bots-projects.v1'
const systemTheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
const transient = { drawer: null, storageError: '', error: '' }
const scrollPositions = new Map()
let state = createDemo(systemTheme)

function loadSnapshot(raw) {
  const saved = JSON.parse(raw)
  if (saved?.version !== 1) throw new Error('Unsupported demo version')
  // Reading the active view also checks the selected thread and session history.
  const vm = viewModel(saved)
  if (!['after', 'before'].includes(vm.variant) || !Array.isArray(vm.messages) || !Array.isArray(vm.activities)) {
    throw new Error('Incomplete demo state')
  }
  return saved
}

try {
  const raw = localStorage.getItem(storageKey)
  if (raw !== null) state = loadSnapshot(raw)
} catch {
  transient.storageError = '无法读取上次保存的演示，已打开初始样例。'
}

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state))
    transient.storageError = ''
  } catch {
    transient.storageError = '浏览器无法保存本次更改。请在允许本地存储的浏览器中打开此文件。'
  }
}

function paint() {
  document.documentElement.dataset.theme = state.theme
  document.body.toggleAttribute('data-ds-dark-theme', state.theme === 'dark')
  document.documentElement.style.colorScheme = state.theme
  renderWorkbench(root, viewModel(state, transient))
  if (transient.drawer) {
    const panel = root.querySelector(`[data-drawer-panel="${transient.drawer}"]`)
    for (const element of root.querySelectorAll('header.wb-window, .wb-rail, main, [data-drawer-panel]')) {
      if (element !== panel) element.inert = true
    }
  }
  const pane = root.querySelector('[data-chat-scroll]')
  if (pane) pane.scrollTop = scrollPositions.get(state.selectedId) ?? 0
}

function currentTime() {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
}

function visibleButtons(container = root) {
  return [...container.querySelectorAll('button:not(:disabled), [href], summary, textarea, [tabindex="0"]')]
    .filter(element => element.getClientRects().length && !element.closest('[inert]'))
}

function findButton(action, id) {
  return visibleButtons().find(button => button.dataset.action === action && (button.dataset.id ?? '') === id)
}

function drawerFocus() {
  const panel = root.querySelector(`[data-drawer-panel="${transient.drawer}"]`)
  return panel ? visibleButtons(panel) : []
}

function act(action, id = '') {
  const oldDrawer = transient.drawer
  const pane = root.querySelector('[data-chat-scroll]')
  if (pane) scrollPositions.set(state.selectedId, pane.scrollTop)
  transient.error = ''
  const time = currentTime()
  switch (action) {
    case 'select':
      selectNode(state, id)
      transient.drawer = null
      break
    case 'fold':
      state.folded = state.folded.includes(id) ? state.folded.filter(key => key !== id) : [...state.folded, id]
      break
    case 'new-session':
      newSession(state, id)
      transient.drawer = null
      break
    case 'variant':
      selectVariant(state, id)
      transient.drawer = null
      break
    case 'theme':
      state.theme = state.theme === 'light' ? 'dark' : 'light'
      break
    case 'drawer':
      transient.drawer = id === 'close' || oldDrawer === id ? null : id
      break
    case 'part':
      transient.error = nextPart(state, time)
      break
    case 'decision':
      transient.error = chooseOpening(state, id, time)
      break
    case 'send':
      transient.error = sendDraft(state, time)
      break
    case 'reset':
      if (!window.confirm('重置此演示的会话、草稿和开场选择？')) return
      state = createDemo(state.theme)
      transient.drawer = null
      scrollPositions.clear()
      break
    default:
      return
  }
  if ((action === 'send' || action === 'decision') && !transient.error) scrollPositions.set(state.selectedId, Number.MAX_SAFE_INTEGER)
  save()
  paint()
  let focus
  if (action === 'drawer') focus = transient.drawer ? drawerFocus()[0] : findButton('drawer', oldDrawer)
  else if (action === 'send' || action === 'new-session' || (oldDrawer && action === 'select')) focus = root.querySelector('#draft')
  else focus = findButton(action, id)
  if (!focus && oldDrawer) focus = drawerFocus()[0]
  focus?.focus({ preventScroll: true })
}

root.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]')
  if (button && !button.disabled) act(button.dataset.action, button.dataset.id)
})

root.addEventListener('input', event => {
  if (event.target.id !== 'draft') return
  state.drafts[state.selectedId] = event.target.value
  const previousError = transient.storageError
  save()
  if (transient.storageError !== previousError) {
    const offset = event.target.selectionStart
    paint()
    const editor = root.querySelector('#draft')
    editor.focus()
    editor.setSelectionRange(offset, offset)
  }
  const send = root.querySelector('button[data-action="send"]')
  if (send) send.disabled = !state.drafts[state.selectedId].trim()
})

root.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey && event.target.id === 'draft') {
    event.preventDefault()
    if (state.drafts[state.selectedId]?.trim()) act('send')
  }
  if (event.key === 'Escape' && transient.drawer) {
    event.preventDefault()
    act('drawer', 'close')
  }
  if (event.key === 'Tab' && transient.drawer) {
    const focusable = drawerFocus()
    const first = focusable[0]
    const last = focusable.at(-1)
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }
})

window.addEventListener('resize', () => {
  if (!transient.drawer) return
  const button = root.querySelector(`button[data-action="drawer"][data-id="${transient.drawer}"]`)
  if (button && !button.getClientRects().length) act('drawer', 'close')
})

window.addEventListener('storage', event => {
  if (event.key !== storageKey || !event.newValue) return
  try {
    state = loadSnapshot(event.newValue)
    transient.error = ''
    paint()
  } catch {
    transient.storageError = '其他窗口保存的演示版本无法读取。'
    paint()
  }
})

paint()
