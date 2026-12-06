import {
  createDemo,
  viewModel,
  selectNode,
  selectVariant,
  newSession,
  sendDraft,
  chooseOpening,
  nextPart,
  createDefaultMainBot,
  createBot,
  assembleContentTeam,
  answerWork,
  resumeStalledWork,
  sendNote,
  resolveApproval,
  stopRoomBots,
  advanceGroupGoal,
  toggleGroupTodo,
  addGroupTodo,
  rememberItem,
  forgetItem,
  undoMemoryChange,
  undoTidyBatch,
  togglePrivacy,
  setBotEngine,
  refreshLocalAgents,
  addLocalProfile,
  removeLocalProfile,
  addCustomLocalAgent,
  removeCustomLocalAgent,
  deleteBot,
  releasePrivateArchive,
} from './model.js'
import { renderWorkbench } from './view.js'

const root = document.querySelector('#app')
const storageKey = 'omnimux.demo.bots-projects.v2'
const systemTheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
const transient = {
  drawer: null,
  modal: null,
  teamSettingsTab: 'privacy',
  createForm: null,
  mentionOpen: false,
  mentionQuery: '',
  mentionIndex: 0,
  mentionAnchorCaret: null,
  pendingDraftCaret: null,
  storageError: '',
  error: '',
}
const scrollPositions = new Map()
let state = createDemo(systemTheme, 'after')

function loadSnapshot(raw) {
  const saved = JSON.parse(raw)
  if (saved?.version !== 2) throw new Error('Unsupported demo version')
  const vm = viewModel(saved)
  if (!['after', 'before', 'empty'].includes(vm.variant) || !Array.isArray(vm.messages) || !Array.isArray(vm.activities)) {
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

function positionPopover() {
  const pop = root.querySelector('.wb-popover')
  const composer = root.querySelector('.wb-composer')
  const wb = root.querySelector('.wb')
  if (!pop || !composer || !wb) return
  const cRect = composer.getBoundingClientRect()
  const wRect = wb.getBoundingClientRect()
  const left = Math.max(12, Math.min(cRect.left - wRect.left, wRect.width - pop.offsetWidth - 12))
  const bottom = Math.max(12, wRect.bottom - cRect.top + 8)
  pop.style.left = `${left}px`
  pop.style.bottom = `${bottom}px`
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
  if (transient.modal) {
    const desktop = root.querySelector('.wb-desktop')
    const header = root.querySelector('header.wb-window')
    if (desktop) desktop.inert = true
    if (header) header.inert = true
  }
  positionPopover()
  const pane = root.querySelector('[data-chat-scroll]')
  if (pane) pane.scrollTop = scrollPositions.get(state.selectedId) ?? 0
}

function currentTime() {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
}

function visibleButtons(container = root) {
  return [...container.querySelectorAll('button:not(:disabled), [href], summary, input, textarea, [tabindex="0"]')]
    .filter(element => element.getClientRects().length && !element.closest('[inert]'))
}

function findButton(action, id) {
  return visibleButtons().find(button => button.dataset.action === action && (button.dataset.id ?? '') === id)
}

function drawerFocus() {
  const panel = root.querySelector(`[data-drawer-panel="${transient.drawer}"]`)
  return panel ? visibleButtons(panel) : []
}

function detectMention(value, caret) {
  if (!state.selectedId?.startsWith('room:')) {
    transient.mentionOpen = false
    transient.mentionQuery = ''
    transient.mentionAnchorCaret = null
    return
  }
  const before = value.slice(0, caret ?? value.length)
  const m = before.match(/(?:^|\s)@([^\s@]{0,20})$/)
  if (m) {
    transient.mentionOpen = true
    transient.mentionQuery = m[1]
    transient.mentionIndex = 0
    transient.mentionAnchorCaret = caret ?? value.length
  } else {
    transient.mentionOpen = false
    transient.mentionQuery = ''
    transient.mentionAnchorCaret = null
  }
}

function insertMention(name) {
  const draft = state.drafts[state.selectedId] ?? ''
  const editor = root.querySelector('#draft')
  const caret = document.activeElement?.id === 'draft'
    ? (editor?.selectionStart ?? draft.length)
    : (transient.mentionAnchorCaret ?? editor?.selectionStart ?? draft.length)
  const before = draft.slice(0, caret)
  const after = draft.slice(caret)
  const prefix = /@[^\s@]{0,20}$/.test(before)
    ? before.replace(/@[^\s@]{0,20}$/, `@${name} `)
    : `${before}${before && !before.endsWith(' ') ? ' ' : ''}@${name} `
  state.drafts[state.selectedId] = prefix + after
  transient.mentionOpen = false
  transient.mentionQuery = ''
  transient.mentionIndex = 0
  transient.mentionAnchorCaret = null
  transient.pendingDraftCaret = prefix.length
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
      transient.mentionOpen = false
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
      transient.modal = null
      transient.mentionOpen = false
      break
    case 'theme':
      state.theme = state.theme === 'light' ? 'dark' : 'light'
      break
    case 'drawer':
      transient.drawer = id === 'close' || oldDrawer === id ? null : id
      break
    case 'tab':
      state.inspectorTab = id
      break
    case 'part':
      transient.error = nextPart(state, time, id)
      break
    case 'decision':
      transient.error = chooseOpening(state, id, time)
      break
    case 'send':
      transient.mentionOpen = false
      transient.error = sendDraft(state, time)
      break
    case 'trigger-mention': {
      const editor = root.querySelector('#draft')
      const draft = state.drafts[state.selectedId] ?? ''
      transient.mentionOpen = !transient.mentionOpen
      transient.mentionQuery = ''
      transient.mentionIndex = 0
      transient.mentionAnchorCaret = transient.mentionOpen ? (editor?.selectionStart ?? draft.length) : null
      break
    }
    case 'pick-mention':
      insertMention(id)
      break
    case 'create-default-main':
      transient.error = createDefaultMainBot(state, time)
      break
    case 'assemble-team':
      transient.error = assembleContentTeam(state, time)
      break
    case 'answer-work': {
      const input = root.querySelector(`#ask-back-${id}`)
      transient.error = answerWork(state, id, input?.value ?? '', time)
      break
    }
    case 'resume-work':
      transient.error = resumeStalledWork(state, id, time)
      break
    case 'send-note': {
      const input = root.querySelector('#quick-note-text')
      transient.error = sendNote(state, id, input?.value ?? '补一句同步便签', time)
      if (!transient.error && input) input.value = ''
      break
    }
    case 'approve': {
      const [aid, decision] = id.split(':')
      transient.error = resolveApproval(state, aid, decision, time)
      break
    }
    case 'stop-room-bot': {
      const [rid, bid] = id.split(':')
      stopRoomBots(state, rid, bid, time)
      break
    }
    case 'stop-room-all':
      stopRoomBots(state, id, '', time)
      break
    case 'advance-goal':
      advanceGroupGoal(state, id, time)
      break
    case 'toggle-todo': {
      const [rid, tid] = id.split(':')
      toggleGroupTodo(state, rid, tid)
      break
    }
    case 'add-todo': {
      const input = root.querySelector('#new-todo-text')
      addGroupTodo(state, id, input?.value ?? '')
      if (input) input.value = ''
      break
    }
    case 'memory-scope':
      state.memoryScope = id
      break
    case 'remember': {
      const [scope, targetId] = id.split(':')
      const input = root.querySelector('#memory-add-text')
      transient.error = rememberItem(state, scope, targetId, '工作备忘', input?.value ?? '', time)
      if (!transient.error && input) input.value = ''
      break
    }
    case 'forget': {
      const [scope, targetId, entryId] = id.split(':')
      forgetItem(state, scope, targetId, entryId)
      break
    }
    case 'undo-memory':
      undoMemoryChange(state, id)
      break
    case 'undo-tidy':
      undoTidyBatch(state, id)
      break
    case 'toggle-privacy':
      transient.error = togglePrivacy(state, id)
      break
    case 'set-engine': {
      const [bid, eid] = id.split(':')
      transient.error = setBotEngine(state, bid, eid, time)
      break
    }
    case 'team-settings-tab':
      transient.teamSettingsTab = id === 'localAgents' ? 'localAgents' : 'privacy'
      break
    case 'refresh-local-agents':
      transient.error = refreshLocalAgents(state, time)
      break
    case 'copy-signin':
      navigator.clipboard?.writeText?.(id)?.catch?.(() => {})
      state.activities.unshift({ time, text: `已复制登录命令：${id}` })
      break
    case 'add-local-profile': {
      const input = root.querySelector('#demo-profile-name')
      transient.error = addLocalProfile(state, { baseRoute: id, name: input?.value ?? 'research' }, time)
      if (!transient.error && input) input.value = ''
      break
    }
    case 'remove-local-profile':
      transient.error = removeLocalProfile(state, id)
      break
    case 'add-custom-agent': {
      const nameInput = root.querySelector('#demo-custom-name')
      const cmdInput = root.querySelector('#demo-custom-cmd')
      transient.error = addCustomLocalAgent(state, { name: nameInput?.value ?? '', command: cmdInput?.value ?? '' })
      if (!transient.error) {
        if (nameInput) nameInput.value = ''
        if (cmdInput) cmdInput.value = ''
      }
      break
    }
    case 'remove-custom-agent':
      transient.error = removeCustomLocalAgent(state, id)
      break
    case 'open-modal':
      if (id === 'create-bot') {
        const isFirst = Object.keys(state.bots ?? {}).length === 0
        transient.createForm = {
          name: '数据复盘',
          role: '复盘',
          workDir: 'projects/lantern-launch',
          extraDirsText: '',
          instructions: '追踪上线首周点击与转化数据，产出日报。',
          isMain: isFirst,
          isPrivate: false,
        }
        transient.modal = { type: 'create-bot' }
      } else if (id === 'team-settings') transient.modal = { type: 'team-settings' }
      else if (id.startsWith('release:')) transient.modal = { type: 'confirm-release', archiveId: id.slice(8) }
      else if (id.startsWith('delete-bot:')) transient.modal = { type: 'confirm-delete-bot', botId: id.slice(11) }
      break
    case 'toggle-create-main': {
      const form = transient.createForm ??= {}
      form.name = root.querySelector('#form-bot-name')?.value ?? form.name ?? ''
      form.role = root.querySelector('#form-bot-role')?.value ?? form.role ?? ''
      form.workDir = root.querySelector('#form-bot-dir')?.value ?? form.workDir ?? ''
      form.extraDirsText = root.querySelector('#form-bot-extra')?.value ?? form.extraDirsText ?? ''
      form.instructions = root.querySelector('#form-bot-inst')?.value ?? form.instructions ?? ''
      form.isMain = Boolean(root.querySelector('#form-bot-main')?.checked)
      if (form.isMain) form.isPrivate = false
      break
    }
    case 'toggle-create-priv': {
      const form = transient.createForm ??= {}
      form.name = root.querySelector('#form-bot-name')?.value ?? form.name ?? ''
      form.role = root.querySelector('#form-bot-role')?.value ?? form.role ?? ''
      form.workDir = root.querySelector('#form-bot-dir')?.value ?? form.workDir ?? ''
      form.extraDirsText = root.querySelector('#form-bot-extra')?.value ?? form.extraDirsText ?? ''
      form.instructions = root.querySelector('#form-bot-inst')?.value ?? form.instructions ?? ''
      const nextPriv = Boolean(root.querySelector('#form-bot-priv')?.checked)
      form.isPrivate = nextPriv
      if (nextPriv) {
        form.isMain = false
        form.extraDirsText = ''
        if (form.workDir === 'projects/lantern-launch') form.workDir = 'private/data-review'
      } else if (form.workDir === 'private/data-review') {
        form.workDir = 'projects/lantern-launch'
      }
      break
    }
    case 'close-modal':
      transient.modal = null
      transient.createForm = null
      break
    case 'submit-create-bot': {
      const name = root.querySelector('#form-bot-name')?.value ?? ''
      const role = root.querySelector('#form-bot-role')?.value ?? ''
      const workDir = root.querySelector('#form-bot-dir')?.value ?? ''
      const extraRaw = root.querySelector('#form-bot-extra')?.value ?? ''
      const instructions = root.querySelector('#form-bot-inst')?.value ?? ''
      const priv = Boolean(root.querySelector('#form-bot-priv')?.checked)
      const isMain = Boolean(root.querySelector('#form-bot-main')?.checked)
      const extraDirs = priv ? [] : extraRaw.split(',').map(s => s.trim()).filter(Boolean)
      transient.error = createBot(state, { name, role, workDir, extraDirs, instructions, isMain, private: priv }, time)
      if (!transient.error) {
        transient.modal = null
        transient.createForm = null
      }
      break
    }
    case 'confirm-delete-bot':
      transient.error = deleteBot(state, id, time)
      if (!transient.error) transient.modal = null
      break
    case 'confirm-release-archive':
      transient.error = releasePrivateArchive(state, id, true)
      if (!transient.error) transient.modal = null
      break
    case 'reset':
      state = createDemo(state.theme, 'after')
      transient.drawer = null
      transient.modal = null
      transient.mentionOpen = false
      scrollPositions.clear()
      break
    default:
      return
  }
  if ((action === 'send' || action === 'decision' || action === 'answer-work') && !transient.error) {
    scrollPositions.set(state.selectedId, Number.MAX_SAFE_INTEGER)
  }
  save()
  paint()

  let focus
  if (action === 'drawer') focus = transient.drawer ? drawerFocus()[0] : findButton('drawer', oldDrawer)
  else if (action === 'open-modal') focus = root.querySelector('.wb-modal input, .wb-modal button')
  else if (action === 'send' || action === 'new-session' || action === 'pick-mention' || (oldDrawer && action === 'select')) focus = root.querySelector('#draft')
  else focus = findButton(action, id)
  if (!focus && oldDrawer) focus = drawerFocus()[0]
  focus?.focus({ preventScroll: true })
  if (action === 'pick-mention' && focus?.id === 'draft') {
    const pos = transient.pendingDraftCaret ?? focus.value.length
    transient.pendingDraftCaret = null
    focus.setSelectionRange(pos, pos)
  }
}

root.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]')
  if (button && !button.disabled) act(button.dataset.action, button.dataset.id)
})

root.addEventListener('change', event => {
  const input = event.target.closest('input[type="checkbox"][data-action]')
  if (input) act(input.dataset.action, input.dataset.id)
})

root.addEventListener('input', event => {
  const target = event.target
  if (transient.createForm && target.id?.startsWith('form-bot-')) {
    if (target.id === 'form-bot-name') transient.createForm.name = target.value
    else if (target.id === 'form-bot-role') transient.createForm.role = target.value
    else if (target.id === 'form-bot-dir') transient.createForm.workDir = target.value
    else if (target.id === 'form-bot-extra') transient.createForm.extraDirsText = target.value
    else if (target.id === 'form-bot-inst') transient.createForm.instructions = target.value
    return
  }
  if (target.id === 'memory-search') {
    const pos = target.selectionStart
    state.memoryQuery = target.value
    paint()
    const el = root.querySelector('#memory-search')
    if (el) { el.focus(); el.setSelectionRange(pos, pos) }
    return
  }
  if (target.id === 'segment-search') {
    const pos = target.selectionStart
    state.segmentQuery = target.value
    paint()
    const el = root.querySelector('#segment-search')
    if (el) { el.focus(); el.setSelectionRange(pos, pos) }
    return
  }
  if (target.id !== 'draft') return
  state.drafts[state.selectedId] = target.value
  const wasMentionOpen = transient.mentionOpen
  const prevQuery = transient.mentionQuery
  detectMention(target.value, target.selectionStart)
  const previousError = transient.storageError
  save()
  if (transient.storageError !== previousError || transient.mentionOpen !== wasMentionOpen || transient.mentionQuery !== prevQuery) {
    const offset = target.selectionStart
    paint()
    const editor = root.querySelector('#draft')
    if (editor) {
      editor.focus()
      editor.setSelectionRange(offset, offset)
    }
  }
  const send = root.querySelector('button[data-action="send"]')
  if (send) send.disabled = !state.drafts[state.selectedId].trim()
})

root.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return
  if (transient.mentionOpen && event.target.id === 'draft') {
    const items = [...root.querySelectorAll('.wb-popover-item')]
    const start = event.target.selectionStart ?? event.target.value.length
    const end = event.target.selectionEnd ?? start
    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault()
      transient.mentionIndex = (transient.mentionIndex + 1) % items.length
      paint()
      const editor = root.querySelector('#draft')
      if (editor) {
        editor.focus()
        editor.setSelectionRange(start, end)
      }
      return
    }
    if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault()
      transient.mentionIndex = (transient.mentionIndex - 1 + items.length) % items.length
      paint()
      const editor = root.querySelector('#draft')
      if (editor) {
        editor.focus()
        editor.setSelectionRange(start, end)
      }
      return
    }
    if (event.key === 'Enter' && items.length) {
      event.preventDefault()
      const picked = items[transient.mentionIndex] ?? items[0]
      if (picked) act('pick-mention', picked.dataset.id)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      transient.mentionOpen = false
      transient.mentionAnchorCaret = null
      paint()
      const editor = root.querySelector('#draft')
      if (editor) {
        editor.focus()
        editor.setSelectionRange(start, end)
      }
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && event.target.id === 'draft') {
    event.preventDefault()
    if (state.drafts[state.selectedId]?.trim()) act('send')
  }
  if (event.key === 'Escape' && transient.modal) {
    event.preventDefault()
    act('close-modal')
    return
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
  positionPopover()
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
