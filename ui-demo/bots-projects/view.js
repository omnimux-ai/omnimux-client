import { INSPECTOR_TABS, LOCAL_ENGINES, getPrivacyBlocker, isMainBot } from './model.js'
import { mentionSpans } from './vendor/mentions.js'

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char])
}

const strokes = {
  home: '<path d="m3 10 7-6.5 7 6.5M5.3 9v7.3h3.2v-4.5h3v4.5h3.2V9"/>',
  folder: '<path d="M2.7 6.1c0-.9.7-1.6 1.6-1.6h3.5l2 2h5.9c.9 0 1.6.7 1.6 1.6v6.1c0 .9-.7 1.6-1.6 1.6H4.3c-.9 0-1.6-.7-1.6-1.6z"/>',
  tiles: '<rect x="3.1" y="3.1" width="5.6" height="5.6" rx="1.5"/><rect x="11.3" y="3.1" width="5.6" height="5.6" rx="1.5"/><rect x="3.1" y="11.3" width="5.6" height="5.6" rx="1.5"/><rect x="11.3" y="11.3" width="5.6" height="5.6" rx="1.5"/>',
  layers: '<path d="m3 7.2 7-4 7 4-7 4zM3 10.1l7 4 7-4M3 13.2l7 4 7-4"/>',
  chat: '<path d="M4.3 3.9h11.4c1 0 1.8.8 1.8 1.8V12c0 1-.8 1.8-1.8 1.8H9.2L4.5 17v-3.2h-.2c-1 0-1.8-.8-1.8-1.8V5.7c0-1 .8-1.8 1.8-1.8Z"/>',
  group: '<circle cx="7.5" cy="7.5" r="2.3"/><circle cx="13.2" cy="8.2" r="1.9"/><path d="M3.2 15.5c.5-2.2 2.1-3.4 4.3-3.4s3.8 1.2 4.3 3.4M12 12.6c1.9 0 3.3 1 3.8 2.9"/>',
  task: '<rect x="4" y="3.5" width="12" height="13.5" rx="2"/><path d="M7.5 7.3h5M7.5 10.4h5M7.5 13.4h3"/>',
  robot: '<rect x="2.7" y="6" width="14.6" height="10.7" rx="3.4"/><path d="M10 3v3M7 10.6v1.5m6-1.5v1.5"/>',
  lock: '<rect x="4.5" y="9" width="11" height="7.5" rx="1.8"/><path d="M6.8 9V6.8a3.2 3.2 0 0 1 6.4 0V9"/>',
  terminal: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="m6.5 8.5 2.5 2-2.5 2M10.5 12.5h3"/>',
  chevron: '<path d="m7.6 4.9 5 5-5 5"/>',
  down: '<path d="m5.2 7.8 4.8 4.8 4.8-4.8"/>',
  plus: '<path d="M10 4.3v11.4M4.3 10h11.4"/>',
  close: '<path d="m5 5 10 10m0-10L5 15"/>',
  send: '<path d="M10 15.8V4.5m-5 5 5-5 5 5"/>',
  arrow: '<path d="M3.7 10h12.6m-4.7-4.7 4.7 4.7-4.7 4.7"/>',
  check: '<path d="m4 10 3.5 3.5 8-8"/>',
  sun: '<circle cx="10" cy="10" r="3.3"/><path d="M10 1.7v1.6m0 13.4v1.6m8.3-8.3h-1.6m-13.4 0H1.7m14.2-5.9-1.2 1.2m-9.4 9.4-1.2 1.2m11.8 0-1.2-1.2M5.3 5.3 4.1 4.1"/>',
  moon: '<path d="M15.9 12.5A7 7 0 0 1 7.5 3.8a6.9 6.9 0 1 0 8.4 8.7Z"/>',
  reset: '<path d="M3.7 8.2a6.4 6.4 0 1 1 .6 5M3.2 4.2v4.3h4.4"/>',
  nav: '<rect x="2.6" y="3.7" width="14.8" height="12.6" rx="2"/><path d="M7.7 4.2v11.6"/>',
  detail: '<rect x="2.6" y="3.7" width="14.8" height="12.6" rx="2"/><path d="M12.3 4.2v11.6"/>',
  person: '<circle cx="10" cy="7.4" r="2.8"/><path d="M4.5 16c.5-2.7 2.5-4.3 5.5-4.3s5 1.6 5.5 4.3"/>',
  film: '<rect x="3" y="3.8" width="14" height="12.4" rx="1.7"/><path d="M3.5 7.7h13m-10.6-4 2.6 4m2.9-4 2.6 4"/>',
  branch: '<circle cx="5.5" cy="4.4" r="1.7"/><circle cx="5.5" cy="15.6" r="1.7"/><circle cx="14.4" cy="5.7" r="1.7"/><path d="M5.5 6.1v7.8m.2-2.6c5.3 0 8.7-.5 8.7-3.9"/>',
  history: '<circle cx="10" cy="10" r="6.6"/><path d="M10 5.9v4.4l3 1.8"/>',
  inspiration: '<rect x="3" y="3.4" width="9.5" height="13.2" rx="2"/><path d="m12.5 8.1 4.5-2v7.8l-4.5-2"/>',
  settings: '<circle cx="10" cy="10" r="2.6"/><path d="M10 3.2v1.6m0 10.4v1.6M3.2 10h1.6m10.4 0h1.6m-2-4.8 1.1-1.1m-9.8 9.8 1.1-1.1m8.7 0 1.1 1.1M5.2 5.2l1.1 1.1"/>',
  undo: '<path d="M4.5 8.2H12a3.8 3.8 0 1 1 0 7.6H8.5"/><path d="M7.2 5.3 4.2 8.2l3 2.9"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="4.3" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="15.7" cy="10" r="1.2"/></g>',
}

function icon(name) {
  return `<svg class="wb-ico" aria-hidden="true" focusable="false" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">${strokes[name] ?? strokes.chat}</svg>`
}

function action(name, id = '', extra = '') {
  return `type="button" data-action="${html(name)}" data-id="${html(id)}" ${extra}`
}

function iconButton(name, id, glyph, label, classes = '', extra = '') {
  return `<button ${action(name, id, extra)} class="wb-icon-btn ${classes}" aria-label="${html(label)}" title="${html(label)}">${icon(glyph)}</button>`
}

function badge(status, closed) {
  return `<span class="wb-state ${closed ? 'is-done' : ''}"><i aria-hidden="true"></i>${html(status)}</span>`
}

function statusDotClass(status) {
  if (status === 'running') return 'is-running'
  if (status === 'waiting_approval' || status === 'waiting_work') return 'is-warn'
  if (status === 'done') return 'is-done'
  return 'is-idle'
}

function windowBar(vm) {
  const dark = vm.theme === 'dark'
  return `<header class="wb-window"><div class="wb-traffic" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="wb-brand">OmniMux</div><span class="wb-window-name">工作台</span>
    <div class="wb-demo" role="group" aria-label="演示控件">
      <div class="wb-switch" role="group" aria-label="工作台视图">
        ${[['before', '改动前'], ['empty', '空态'], ['after', '完整团队']].map(([id, label]) => `<button ${action('variant', id)} aria-pressed="${vm.variant === id}">${label}</button>`).join('')}
      </div>
      ${vm.variant === 'after' ? `<button ${action('open-modal', 'team-settings')} class="wb-top-btn" aria-label="团队设置">${icon('settings')}<span>团队设置</span></button>` : ''}
      ${iconButton('reset', '', 'reset', '重置演示')}
      ${iconButton('theme', 'toggle', dark ? 'sun' : 'moon', dark ? '切换到亮色主题' : '切换到暗色主题')}
    </div></header>`
}

function rail(vm) {
  const before = vm.variant === 'before'
  const home = before
    ? vm.nodes.find(node => node.kind === 'project')
    : (vm.nodes.find(node => node.id === 'home') ?? vm.nodes.find(node => node.kind === 'project'))
  return `<nav class="wb-rail" aria-label="应用导航"><div class="wb-monogram" aria-label="OmniMux"><span></span><span></span></div>
    ${home ? iconButton('select', home.id, 'home', '首页', 'wb-rail-home', 'aria-current="page"') : `<span class="wb-rail-home">${icon('home')}</span>`}
    ${[['folder', '项目'], ['tiles', '技能专家'], ['layers', '资产库'], ['inspiration', '灵感社区'], ['more', '更多']].map(([glyph, label]) => `<span class="wb-rail-sample" role="img" aria-label="${label}" title="${label}">${icon(glyph)}</span>`).join('')}
    <span class="wb-rail-user" aria-label="当前账户" title="当前账户">${icon('person')}</span></nav>`
}

function nodeRow(vm, node) {
  const current = vm.selected?.id === node.id
  const glyph = node.kind === 'task' ? 'task' : (node.kind === 'room' ? 'group' : 'chat')
  return `<button ${action('select', node.id)} class="wb-node" ${current ? 'aria-current="page"' : ''} title="${html(node.label)}">
    ${icon(glyph)}<span class="wb-ellipsis">${html(node.label)}</span>
    ${node.id === 'review' ? `<i class="wb-node-state ${vm.choice ? 'is-done' : ''}" aria-label="${html(vm.status)}"></i>` : ''}
    ${node.kind === 'room' ? `<small class="wb-count-pill">${html(node.memberCount)}</small>` : ''}
  </button>`
}

function foldButton(vm, id, label, glyph, count) {
  const open = !vm.folded.includes(id)
  return `<button ${action('fold', id)} class="wb-fold ${glyph ? 'wb-branch' : 'wb-group'}" aria-expanded="${open}" aria-controls="tree-${html(id)}" title="${html(label)}">${glyph ? `<span class="wb-branch-icon ${glyph === 'robot' ? 'is-bot' : ''}">${icon(glyph)}</span>` : ''}<span class="wb-ellipsis">${html(label)}</span>${count != null ? `<small>${html(count)}</small>` : ''}<span class="wb-fold-indicator">${icon(open ? 'down' : 'chevron')}</span></button>`
}

function botBranch(vm, botNode) {
  const tasks = vm.nodes.filter(n => n.kind === 'task' && n.botId === botNode.botId)
  const folded = vm.folded.includes(botNode.botId)
  const current = vm.selected?.id === botNode.id
  return `<div class="wb-tree-folder">
    <div class="wb-branch-row">
      <button ${action('select', botNode.id)} class="wb-fold wb-branch wb-bot-row" ${current ? 'aria-current="page"' : ''} title="${html(botNode.label)}">
        <span class="wb-branch-icon is-bot is-tint-${html(botNode.tint || 'green')}">${icon(botNode.private ? 'lock' : (botNode.isLocalCli ? 'terminal' : 'robot'))}</span>
        <span class="wb-bot-label"><span class="wb-ellipsis">${html(botNode.label)}</span>${botNode.isMain ? '<span class="wb-tag is-main">主</span>' : ''}${botNode.private ? '<span class="wb-tag is-priv">隐私</span>' : ''}${botNode.isLocalCli ? '<span class="wb-tag is-cli">CLI</span>' : ''}</span>
        <i class="wb-node-state ${statusDotClass(botNode.status)}" aria-label="${html(botNode.status)}"></i>
      </button>
      ${tasks.length ? iconButton('fold', botNode.botId, folded ? 'chevron' : 'down', `${folded ? '展开' : '折叠'}${botNode.label}任务`, 'wb-tree-toggle', `aria-expanded="${!folded}" aria-controls="tree-${html(botNode.botId)}"`) : ''}
    </div>
    ${tasks.length ? `<div class="wb-children" id="tree-${html(botNode.botId)}" ${folded ? 'hidden' : ''}>${tasks.map(t => nodeRow(vm, t)).join('')}</div>` : ''}
  </div>`
}

function projectBranch(vm, project) {
  const rows = vm.nodes.filter(node => node.kind === 'project' && node.parent === project.id)
  return `<div class="wb-tree-folder"><div class="wb-branch-row">${foldButton(vm, project.id, project.label, 'folder')}${iconButton('new-session', project.id, 'plus', `在${project.label}新建会话`, 'wb-create')}</div>
    <div class="wb-children" id="tree-${html(project.id)}" ${vm.folded.includes(project.id) ? 'hidden' : ''}>${rows.map(node => nodeRow(vm, node)).join('') || '<span class="wb-no-sessions">暂无会话</span>'}</div></div>`
}

function sidebar(vm) {
  const after = vm.variant === 'after'
  const empty = vm.variant === 'empty'
  const botNodes = vm.nodes.filter(node => node.kind === 'home')
  const roomNodes = vm.nodes.filter(node => node.kind === 'room')

  let botsSection = ''
  if (empty) {
    botsSection = `<section class="wb-empty-bots">
      <div class="wb-group-row"><span class="wb-group-title">Bots</span></div>
      <div class="wb-onboard-card">
        <p>启用后可在此创建团队成员，普通项目会话保持独立。</p>
        <div class="wb-onboard-actions">
          <button ${action('create-default-main')} class="wb-btn-primary">创建默认主 Bot</button>
          <button ${action('open-modal', 'create-bot')} class="wb-btn-secondary">自定义创建</button>
        </div>
      </div>
    </section>`
  } else if (after) {
    const sections = vm.sections.length ? vm.sections : [{ id: 'content-team', label: '内容创作团队' }]
    const grouped = sections.map(sec => {
      const members = botNodes.filter(b => b.sectionId === sec.id)
      if (!members.length) return ''
      const secKey = `sec:${sec.id}`
      const isOpen = !vm.folded.includes(secKey)
      return `<div class="wb-section-block">
        <button ${action('fold', secKey)} class="wb-section-head" aria-expanded="${isOpen}">
          <span>${html(sec.label)}</span>${icon(isOpen ? 'down' : 'chevron')}
        </button>
        <div class="wb-section-body" ${isOpen ? '' : 'hidden'}>${members.map(b => botBranch(vm, b)).join('')}</div>
      </div>`
    }).join('')

    botsSection = `<section>
      <div class="wb-group-row">${foldButton(vm, 'bots', 'Bots', null, botNodes.length)}${iconButton('open-modal', 'create-bot', 'plus', '新建 Bot', 'wb-create')}</div>
      <div id="tree-bots" ${vm.folded.includes('bots') ? 'hidden' : ''}>${grouped}</div>
    </section>
    <section>
      <div class="wb-group-row">${foldButton(vm, 'rooms', '群聊', null, roomNodes.length)}</div>
      <div id="tree-rooms" ${vm.folded.includes('rooms') ? 'hidden' : ''}>${roomNodes.map(r => nodeRow(vm, r)).join('') || '<span class="wb-no-sessions">暂无群聊</span>'}</div>
    </section>`
  }

  return `<aside id="wb-nav" data-drawer-panel="nav" class="wb-sidebar" aria-label="会话导航" ${vm.drawer === 'nav' ? 'role="dialog" aria-modal="true"' : ''}>
    <div class="wb-panel-heading"><h2>会话</h2>${iconButton('drawer', 'close', 'close', '关闭导航', 'wb-close')}</div>
    <nav class="wb-tree" aria-label="会话树">
      ${botsSection}
      <section>${foldButton(vm, 'projects', vm.variant === 'before' ? '工作区' : '项目', null, vm.projects.length)}<div id="tree-projects" ${vm.folded.includes('projects') ? 'hidden' : ''}>${vm.projects.map(project => projectBranch(vm, project)).join('')}</div></section>
    </nav>
    <div class="wb-local">${icon('layers')} 离线演示</div>
  </aside>`
}

const pine = '<path d="m0 0-4 11 2-.6-5.8 9.2 3.2-1.1-7 10.6 8.8-1.9-.4 7.5h2.5l-.3-7.5 8.5 1.7-6.8-10.5 3.1 1.2-5.2-9 1.8.5z"/>'
function trees(specs) {
  return specs.map(([x, y, scale]) => `<g transform="translate(${x} ${y}) scale(${scale})">${pine}</g>`).join('')
}
function landscape() {
  return `<svg class="wb-art wb-scene" viewBox="0 0 300 114" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <rect width="300" height="114" class="sky"/><circle cx="204" cy="31" r="15" class="sun"/>
    <path class="haze" d="M0 60 28 49l16 2 26-13 22 7 27-11 18 7 24-5 27 8 21-4 16 5 23-7 52 7v69H0z"/>
    <path class="ridge" d="M0 48 23 39l21 8 29 14 19-3 16 4 17-4 11 5 19-3 22 4 33-11 12 2 17-9 12 1 25-15 24-10v91H0Z"/>
    <g class="distant">${trees([[0,42,1],[8,49,.9],[19,40,1.2],[34,54,.7],[45,48,.9],[55,56,.8],[69,54,.8],[79,58,.7],[93,58,.6],[240,58,.7],[252,52,.75],[264,47,.9],[279,43,1],[288,41,1.2],[297,45,1.1]])}</g>
    <path class="water" d="M0 74q56-8 112-2t188-8v50H0Z"/><path class="ripples" fill="none" d="m38 78 24-.4m14 4 40-1m25 2 27-.6m-58-4 17-.4m51-8 28 .2m-47 5 21-1"/>
    <path class="bank" d="M0 80q46 9 71 10t66-6q26-7 54-4t53-10l56 5v39H0Z"/>
    <g class="tent-outline" stroke-width="1.3" stroke-linejoin="round"><path class="tent-side" d="m143 94 18-29 26 6 14 22-25 4Z"/><path class="tent-face" d="m143 94 18-29 17 32Z"/><path class="tent-door" d="m151 94 10-18 8 20Z"/></g>
    <path class="ripples" fill="none" d="m140 97 4-6m54-2 5 6m-44-30 4-3"/><g class="forest">${trees([[0,2,2.68],[20,21,2.01],[36,46,1.3],[267,51,1.3],[286,24,2.35],[301,13,2.8]])}</g>
    <path class="foreground" d="m0 94 25-1 25 4 32-1 43 9 39 4 30-4 21-1 16-4 37-1 32-9v24H0Z"/></svg>`
}
function lantern() {
  return `<svg class="wb-art wb-product" viewBox="0 0 300 114" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <rect width="300" height="114" class="paper"/><g class="draft-grid" fill="none" stroke-width=".65"><path d="M0 18h300M0 41h300M0 64h300M0 87h300M0 110h300M16 0v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114"/></g>
    <g class="measure" fill="none" stroke-width=".9"><path d="M98 15v81m-5-81h10m-10 81h10m88-52h22l12-10h19m-34 42h20l7 7h20"/><circle cx="191" cy="44" r="1.8"/><circle cx="210" cy="76" r="1.8"/></g>
    <ellipse class="shadow" cx="163" cy="101" rx="49" ry="3"/><g transform="rotate(-7 160 60)" stroke-linejoin="round">
    <path class="rim-line" fill="none" stroke-width="4" d="M145 30v-8c0-9 7-15 15-15s15 6 15 15v8"/>
    <path class="lamp-core" d="M132 31h55l-2 10 4 4-4 5 4 5-4 5 4 5-4 5 4 5-4 5 2 10h-57l2-10-4-5 4-5-4-5 4-5-4-5 4-5-4-5 4-4z"/>
    <g class="fold-lines" fill="none" stroke-width="1.3"><path d="m132 41 26 5 27-5m-57 4 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 4 27-4"/></g>
    <g class="caps"><rect x="129" y="27" width="60" height="10" rx="4"/><rect x="128" y="86" width="62" height="11" rx="4"/></g><path class="rim-light" fill="none" stroke-width="1.4" d="M134 30h49m-51 60h53"/><rect class="lamp-core" x="153" y="90" width="11" height="3" rx="1.4"/></g></svg>`
}

function renderMentionText(text, members) {
  const spans = mentionSpans(text, members)
  if (!spans.length) return html(text)
  let cursor = 0
  const chunks = []
  for (const span of spans) {
    if (span.start > cursor) chunks.push(html(text.slice(cursor, span.start)))
    chunks.push(`<mark class="wb-mention">${html(text.slice(span.start, span.end))}</mark>`)
    cursor = span.end
  }
  if (cursor < text.length) chunks.push(html(text.slice(cursor)))
  return chunks.join('')
}

function taskCard(vm, review) {
  const finished = Boolean(vm.choice)
  return `<button ${action('select', 'review')} class="wb-task-card" aria-label="打开任务：${html(review.label)}">
    <span class="wb-task-mark">${icon(finished ? 'check' : 'branch')}</span><span class="wb-task-summary"><small>${finished ? '已完成的任务' : '正在做的任务'}</small><strong>${html(review.label)}</strong></span><span class="wb-task-tail">${badge(vm.status, finished)}${icon('chevron')}</span></button>`
}

function taskHeaderBar(vm) {
  if (vm.variant !== 'after' || vm.selected?.kind === 'project') return ''
  const pendingApprovals = vm.approvals.filter(a => a.status === 'pending')
  const stalledWorks = vm.works.filter(w => w.status === 'stalled')
  const activeWorks = vm.works.filter(w => w.status !== 'done')
  if (!pendingApprovals.length && !activeWorks.length) return ''

  const approvalChip = pendingApprovals.map(a => `<div class="wb-bar-item is-warn">
    <span>待审批：${html(a.title)}</span>
    <div class="wb-bar-actions">
      <button ${action('approve', `${a.id}:allow`)} class="wb-mini-btn is-primary">允许一次</button>
      <button ${action('approve', `${a.id}:deny`)} class="wb-mini-btn">拒绝</button>
    </div>
  </div>`).join('')

  const stalledChip = stalledWorks.map(w => `<div class="wb-bar-item">
    <span>停滞暂停 #${html(w.id)}：${html(w.reason || w.goal)}</span>
    <button ${action('resume-work', w.id)} class="wb-mini-btn is-primary">继续</button>
  </div>`).join('')

  const countPill = activeWorks.length
    ? `<span class="wb-bar-summary">${icon('branch')}并行工单 ${html(activeWorks.length)} 项</span>`
    : ''

  return `<div class="wb-task-header-bar" aria-label="后台任务栏">${countPill}${stalledChip}${approvalChip}</div>`
}

function conversation(vm, project) {
  const current = vm.selected
  const inProject = current.kind === 'project'
  const isTask = current.kind === 'task'
  const isRoom = current.kind === 'room'
  const owner = inProject ? project?.label : (isRoom ? '群聊' : (vm.activeBot?.name ?? vm.bot.name ?? 'Bots'))
  const review = vm.nodes.find(node => node.id === 'review')
  const roomMembers = isRoom ? vm.activeRoom.members.map(id => vm.botsById[id]).filter(Boolean) : []

  const entries = vm.messages.map(message => {
    const mine = message.author === '我'
    const assignment = message.kind === 'assignment' && current.id === 'home' && review
    const askBack = message.kind === 'ask_back'
    const workObj = askBack ? vm.works.find(w => w.id === message.workId) : null
    const bodyHtml = isRoom ? renderMentionText(message.text, roomMembers) : html(message.text)

    let extraCard = ''
    if (assignment) extraCard = taskCard(vm, review)
    if (askBack && workObj && workObj.status === 'waiting_work') {
      extraCard = `<div class="wb-inline-card">
        <div class="wb-inline-card-head"><strong>阻塞反问 #${html(workObj.id)}</strong><span>等待回复</span></div>
        <p>${html(workObj.question)}</p>
        <div class="wb-inline-form">
          <input type="text" id="ask-back-${html(workObj.id)}" class="wb-inline-input" placeholder="输入回复以恢复工单…" value="偏露营氛围叙事，前 3 秒先给帐篷微光。">
          <button ${action('answer-work', workObj.id)} class="wb-btn-primary">回复并恢复</button>
        </div>
      </div>`
    }
    if (message.kind === 'report' && message.reportId) {
      const rep = vm.rooms?.[0]?.roomReports?.find(r => r.id === message.reportId)
      if (rep) {
        extraCard = `<div class="wb-inline-card is-subtle">
          <div class="wb-inline-card-head"><strong>群汇报 ${html(rep.id)}</strong><time>${html(rep.time)}</time></div>
          <p>${html(rep.summary)}</p>
        </div>`
      }
    }
    if (message.kind === 'note') {
      extraCard = '<span class="wb-tag is-note">零唤醒便签已送达</span>'
    }

    return `<li class="wb-mail"><div class="wb-avatar ${mine ? 'is-me' : 'is-editor'}" aria-hidden="true">${mine ? icon('person') : icon('robot')}</div>
      <div class="wb-mail-body"><header><strong>${html(message.author)}</strong><time>${html(message.time)}</time>${message.zeroEcho ? '<span class="wb-tag is-zero">仅展示不唤醒</span>' : ''}</header><p>${bodyHtml}</p>${extraCard}</div></li>`
  }).join('')

  let roomBanner = ''
  if (isRoom && vm.activeRoom) {
    const busy = vm.activeRoom.busyBots.map(id => vm.botsById[id]).filter(Boolean)
    roomBanner = `<div class="wb-room-strip">
      <div class="wb-room-members">
        ${roomMembers.map(m => `<span class="wb-member-chip ${vm.activeRoom.busyBots.includes(m.id) ? 'is-busy' : ''}">
          ${html(m.name)}${vm.activeRoom.adminId === m.id ? '<small>管</small>' : ''}
          ${vm.activeRoom.busyBots.includes(m.id) ? `<button ${action('stop-room-bot', `${vm.activeRoom.id}:${m.id}`)} class="wb-chip-stop" aria-label="停止 ${html(m.name)}">停止</button>` : ''}
        </span>`).join('')}
      </div>
      ${busy.length ? `<button ${action('stop-room-all', vm.activeRoom.id)} class="wb-btn-danger-outline">全部停止</button>` : ''}
    </div>`
  }

  let soloTeamBanner = ''
  if (vm.variant === 'after' && current.id === 'home' && vm.bots.length === 1 && !vm.rooms.length) {
    soloTeamBanner = `<div class="wb-inline-card">
      <div class="wb-inline-card-head"><strong>主 Bot 就绪</strong><span>一键建队</span></div>
      <p>当前仅有主 Bot「内容运营」。让主 Bot 创建选题策划、文案编导与视觉编辑并拉群协作。</p>
      <button ${action('assemble-team')} class="wb-btn-primary">生成 3 位专家并建群</button>
    </div>`
  }

  const target = isRoom ? vm.activeRoom.name : (current.kind === 'home' ? (vm.activeBot?.name ?? current.label) : current.label)
  const canContinue = isTask && !vm.choice && current.status !== '已完成' && vm.status !== '已完成'
  const canBotContinue = vm.variant === 'after' && current.kind === 'home' && current.botId
  const goal = isRoom ? vm.activeRoom?.goal : null
  const activeStage = goal?.stages?.[goal.stageIndex]

  return `<main class="wb-main">
    <header class="wb-chat-header">
      <div class="wb-breadcrumb">${iconButton('drawer', 'nav', 'nav', '打开会话导航', 'wb-nav-toggle', 'aria-controls="wb-nav"')}
        <span>${inProject ? (vm.variant === 'before' ? '工作区' : '项目') : (isRoom ? '群聊' : 'Bots')}</span>${icon('chevron')}<span class="wb-ellipsis">${html(owner)}</span>
      </div>
      <div class="wb-title">
        <h1>${html(current.label)}</h1>
        ${isTask && current.id === 'review' ? badge(vm.status, Boolean(vm.choice)) : ''}
        ${goal ? `<span class="wb-goal-pill">Goal：${html(activeStage?.name ?? '已完成')}</span>` : ''}
        ${iconButton('drawer', 'detail', 'detail', '打开详情', 'wb-detail-toggle', 'aria-controls="wb-detail"')}
      </div>
      ${roomBanner}
      ${taskHeaderBar(vm)}
    </header>
    <div class="wb-chat-scroll" data-chat-scroll tabindex="0" aria-label="对话记录">
      <div class="wb-paper">
        <div class="wb-log-heading"><h2>对话记录</h2><span>共 ${html(vm.messages.length)} 条</span></div>
        ${soloTeamBanner}
        ${entries ? `<ol class="wb-mail-list">${entries}</ol>` : '<p class="wb-empty">还没有消息。</p>'}
      </div>
    </div>
    <div class="wb-compose-space">
      <div class="wb-composer">
        <label class="wb-sr" for="draft">消息草稿</label>
        <textarea id="draft" rows="2" placeholder="${isRoom ? '输入消息，键入 @ 提及群成员…' : '输入消息…'}">${html(vm.draft)}</textarea>
        <div class="wb-compose-tools">
          <span class="wb-recipient">${icon(inProject ? 'chat' : (isRoom ? 'group' : 'robot'))}<span class="wb-ellipsis">${html(target)}</span></span>
          <div class="wb-compose-actions">
            ${isRoom ? `<button ${action('trigger-mention')} class="wb-continue" title="提及群成员">@ 成员</button>` : ''}
            ${canContinue ? `<button ${action('part', current.id)} class="wb-continue" title="开始当前任务的下一段">${icon('branch')}续段${Number(vm.part) > 1 ? `<small>第 ${html(vm.part)} 段</small>` : ''}</button>` : ''}
            ${canBotContinue ? `<button ${action('part', current.botId)} class="wb-continue" title="切换至下一对话分段">${icon('branch')}换段</button>` : ''}
            <button ${action('send')} class="wb-send" title="发送消息" aria-label="发送消息" ${String(vm.draft ?? '').trim() ? '' : 'disabled'}>${icon('send')}</button>
          </div>
        </div>
      </div>
    </div>
  </main>`
}

const boards = [
  { key: 'A', title: '场景开场', shot: '傍晚的营地', copy: '帐篷隐入暮色，桌上的一盏灯先亮起来。', art: landscape },
  { key: 'B', title: '产品开场', shot: '手里的微光', copy: '手指提起灯柄，折叠灯罩逐层展开，暖光透出。', art: lantern },
]

function storyboard(board, choice) {
  const chosen = choice === board.key
  return `<article class="wb-board ${chosen ? 'is-chosen' : ''}"><div class="wb-board-head"><span class="wb-version">${board.key}</span><h4>${board.title}</h4>${chosen ? `<span class="wb-adopted">${icon('check')}已采用</span>` : ''}</div>
    <div class="wb-still">${board.art()}<span class="wb-shot-caption">${board.shot}</span><i aria-hidden="true"></i></div><div class="wb-shot-copy"><p>${board.copy}</p>
    ${!choice ? `<button ${action('decision', board.key)} class="wb-adopt" aria-label="采用 ${board.key} 版，${board.title}">采用 ${board.key} 版${icon('arrow')}</button>` : ''}</div></article>`
}

function activity(vm) {
  if (!vm.activities.length) return ''
  return `<section class="wb-history"><h3>${icon('history')}任务动态</h3><ol>${vm.activities.map(entry => `<li><time>${html(entry.time)}</time><span>${html(entry.text)}</span></li>`).join('')}</ol></section>`
}

function inspectorOverview(vm) {
  if (vm.selected.kind === 'room' && vm.activeRoom) {
    const room = vm.activeRoom
    const goal = room.goal
    return `<div class="wb-insp-group">
      <div class="wb-meta-card">
        <h3>${html(room.name)}</h3>
        <p class="wb-muted">${html(room.notice)}</p>
        <div class="wb-kv"><span>回复模式</span><strong>${room.mode === 'admin' ? '管理员先答' : '全员并行'}</strong></div>
        <div class="wb-kv"><span>群目录</span><strong>${html(room.workDir)}</strong></div>
      </div>
      ${goal ? `<section class="wb-subsec">
        <div class="wb-subsec-head"><h4>阶段目标</h4>${goal.status !== 'done' ? `<button ${action('advance-goal', room.id)} class="wb-mini-btn is-primary">推进阶段</button>` : '<span class="wb-tag is-main">已达成</span>'}</div>
        <p class="wb-muted">${html(goal.title)}</p>
        <ol class="wb-stage-list">${goal.stages.map(s => `<li class="is-${s.status}">${html(s.name)}<span>${s.status === 'done' ? '完成' : (s.status === 'active' ? '当前' : '待办')}</span></li>`).join('')}</ol>
      </section>` : ''}
      <section class="wb-subsec">
        <h4>群任务</h4>
        ${room.tasks.map(t => `<div class="wb-work-row"><strong>${html(t.title)}</strong><span>${html(vm.botsById[t.assignee]?.name ?? t.assignee)}</span><small>${html(t.progress)}</small></div>`).join('') || '<p class="wb-muted">暂无群任务</p>'}
      </section>
      <section class="wb-subsec">
        <h4>共享待办</h4>
        ${room.todos.map(td => `<label class="wb-todo-row"><input type="checkbox" ${action('toggle-todo', `${room.id}:${td.id}`)} ${td.done ? 'checked' : ''}><span class="${td.done ? 'is-done' : ''}">${html(td.text)}</span></label>`).join('')}
        <div class="wb-inline-form">
          <input type="text" id="new-todo-text" class="wb-inline-input" placeholder="新增共享待办…">
          <button ${action('add-todo', room.id)} class="wb-mini-btn">添加</button>
        </div>
      </section>
    </div>`
  }

  const bot = vm.activeBot ?? vm.bots[0]
  if (!bot) return ''
  const engine = LOCAL_ENGINES.find(e => e.id === bot.model)
  return `<div class="wb-insp-group">
    <div class="wb-meta-card">
      <div class="wb-meta-head"><strong>${html(bot.name)}</strong><span class="wb-tag">${html(bot.role)}</span>${isMainBot(vm, bot.id) ? '<span class="wb-tag is-main">Main</span>' : ''}</div>
      <p class="wb-muted">${html(bot.instructions)}</p>
      <div class="wb-kv"><span>运行引擎</span><strong>${html(engine?.label ?? bot.model)}</strong></div>
      <div class="wb-kv"><span>主目录</span><strong>${html(bot.workDir)}</strong></div>
      <div class="wb-kv"><span>额外目录</span><strong>${html((bot.extraDirs ?? []).join(', ') || '无')}</strong></div>
    </div>
    ${vm.selected.id === 'review' ? `<div class="wb-brief-head"><div class="wb-brief-meta"><span>${icon('film')}投放短片</span>${badge(vm.status, Boolean(vm.choice))}</div><h3>折叠露营灯</h3><p>开场分镜 / 前 3 秒</p></div><div class="wb-boards">${boards.map(board => storyboard(board, vm.choice)).join('')}</div>` : ''}
    ${activity(vm)}
  </div>`
}

function inspectorTasks(vm) {
  const showBoards = vm.selected.kind === 'task' || vm.selected.id === 'home'
  return `<div class="wb-insp-group">
    <section class="wb-subsec">
      <h4>1v1 协作工单</h4>
      ${vm.works.map(w => `<div class="wb-work-row">
        <div class="wb-work-top"><strong>#${html(w.id)} ${html(vm.botsById[w.to]?.name ?? w.to)}</strong><span class="wb-tag">${w.status === 'done' ? '已结案' : (w.status === 'waiting_work' ? '待回复' : (w.status === 'stalled' ? '停滞暂停' : '运行中'))}</span></div>
        <p>${html(w.goal)}</p>
        ${w.status === 'stalled' ? `<button ${action('resume-work', w.id)} class="wb-mini-btn is-primary">继续执行</button>` : ''}
        ${w.result ? `<small class="wb-muted">${html(w.result)}</small>` : ''}
      </div>`).join('') || '<p class="wb-muted">暂无委派工单</p>'}
    </section>
    <section class="wb-subsec">
      <h4>零唤醒便签</h4>
      ${vm.notes.map(n => `<div class="wb-work-row"><strong>给 ${html(vm.botsById[n.to]?.name ?? n.to)}</strong><p>${html(n.text)}</p><small>${n.acked ? '已随唤醒送达' : '未唤醒待送达'}</small></div>`).join('') || '<p class="wb-muted">暂无便签</p>'}
      ${vm.bots.length > 1 ? `<div class="wb-inline-form">
        <input type="text" id="quick-note-text" class="wb-inline-input" placeholder="给文案编导留静默便签…">
        <button ${action('send-note', 'writer')} class="wb-mini-btn">留便签</button>
      </div>` : ''}
    </section>
    ${showBoards ? `<section class="wb-subsec"><h4>开场分镜评审</h4><div class="wb-boards">${boards.map(board => storyboard(board, vm.choice)).join('')}</div></section>` : ''}
  </div>`
}

function inspectorMemory(vm) {
  const scope = vm.memoryScope
  const botId = vm.activeBot?.id ?? vm.bots[0]?.id ?? 'editor'
  const roomId = vm.activeRoom?.id ?? vm.rooms[0]?.id ?? 'room-launch'
  const targetId = scope === 'team' ? 'team' : (scope === 'group' ? roomId : botId)
  const rawList = scope === 'team'
    ? vm.memories.team
    : (scope === 'group' ? (vm.memories.groups[roomId] ?? []) : (vm.memories.bots[botId] ?? []))
  const q = vm.memoryQuery.trim().toLowerCase()
  const items = q ? rawList.filter(e => e.text.toLowerCase().includes(q) || e.topic.toLowerCase().includes(q)) : rawList

  return `<div class="wb-insp-group">
    <div class="wb-seg-bar" role="group" aria-label="记忆作用域">
      ${[['bot', '个人'], ['group', '群聊'], ['team', '团队']].map(([id, label]) => `<button ${action('memory-scope', id)} aria-pressed="${scope === id}">${label}</button>`).join('')}
    </div>
    <input type="search" id="memory-search" class="wb-search-input" placeholder="检索记忆条目…" value="${html(vm.memoryQuery)}">
    <div class="wb-inline-form">
      <input type="text" id="memory-add-text" class="wb-inline-input" placeholder="新增一条团队或角色记忆…">
      <button ${action('remember', `${scope}:${targetId}`)} class="wb-mini-btn is-primary">记住</button>
    </div>
    <div class="wb-mem-list">
      ${items.map(e => `<div class="wb-work-row">
        <div class="wb-work-top"><strong>${html(e.topic)}</strong><button ${action('forget', `${scope}:${targetId}:${e.id}`)} class="wb-link-btn">遗忘</button></div>
        <p>${html(e.text)}</p>
      </div>`).join('') || '<p class="wb-muted">当前作用域暂无匹配记忆。</p>'}
    </div>
    <section class="wb-subsec">
      <h4>变更撤销</h4>
      ${vm.memoryJournal.filter(j => !j.undone).slice(0, 3).map(j => `<div class="wb-journal-row">
        <span>${j.action === 'remember' ? '写入' : '删除'}「${html(j.entry.topic)}」</span>
        <button ${action('undo-memory', j.id)} class="wb-mini-btn">${icon('undo')}撤销</button>
      </div>`).join('') || '<p class="wb-muted">暂无可撤销单条记录</p>'}
      ${vm.tidyBatches.filter(b => !b.undone).map(b => `<div class="wb-journal-row">
        <span>整理批次：${html(b.summary)}</span>
        <button ${action('undo-tidy', b.id)} class="wb-mini-btn">${icon('undo')}整批撤销</button>
      </div>`).join('')}
    </section>
  </div>`
}

function inspectorSegments(vm) {
  const botId = vm.activeBot?.id ?? vm.bots[0]?.id ?? 'editor'
  const hits = vm.segmentHits ?? []
  return `<div class="wb-insp-group">
    <div class="wb-subsec-head"><h4>跨段检索</h4><button ${action('part', botId)} class="wb-mini-btn">新建分段</button></div>
    <input type="search" id="segment-search" class="wb-search-input" placeholder="搜索历史分段内容（如 盲操 / 露营）…" value="${html(vm.segmentQuery)}">
    <div class="wb-mem-list">
      ${hits.slice(0, 6).map(hit => `<div class="wb-work-row">
        <div class="wb-work-top"><strong>第 ${html(hit.part)} 段</strong><small>${hit.current ? '当前段' : '历史归档'}</small></div>
        <p>${html(hit.text)}</p>
        <small class="wb-muted">上下文：${html(hit.around.join(' / '))}</small>
      </div>`).join('') || '<p class="wb-muted">未检索到匹配对话片段。</p>'}
    </div>
  </div>`
}

function inspectorSettings(vm) {
  const bot = vm.activeBot ?? vm.bots[0]
  if (!bot) return ''
  const blocker = getPrivacyBlocker(vm, bot.id)
  const engines = vm.localEngines ?? LOCAL_ENGINES
  const activeEngine = engines.find(e => e.id === bot.model)
  return `<div class="wb-insp-group">
    <section class="wb-subsec">
      <h4>模型与本地 CLI</h4>
      <p class="wb-muted">切换模型与本地 CLI 引擎时将自动开启新对话分段；本地 CLI 模式清空额外目录。</p>
      <div class="wb-engine-list">
        ${engines.map(e => `<button ${action('set-engine', `${bot.id}:${e.id}`)} class="wb-engine-opt ${bot.model === e.id ? 'is-active' : ''}">
          <span>${html(e.label)}</span><small>${html(e.cliStatus)}</small>
        </button>`).join('')}
      </div>
      ${activeEngine?.isLocal && bot.private ? '<p class="wb-muted">安全明示：隐私 Bot 的内置文件与 Shell 隔离不覆盖本地 CLI 自带工具。</p>' : ''}
    </section>
    <section class="wb-subsec">
      <h4>隐私隔离边界</h4>
      <p class="wb-muted">团队内 Agent 隔离边界（非 OS 级沙箱），开启后禁任 Main Bot、禁入群并禁用额外目录。</p>
      <div class="wb-kv"><span>当前状态</span><strong>${bot.private ? '已开启隐私隔离' : '普通团队成员'}</strong></div>
      <button ${action('toggle-privacy', bot.id)} class="wb-btn-secondary" ${blocker ? `disabled title="${html(blocker)}"` : ''}>${bot.private ? '关闭隐私模式' : '开启隐私模式'}</button>
      ${blocker ? `<p class="wb-muted">${html(blocker)}</p>` : ''}
    </section>
    <section class="wb-subsec">
      <div class="wb-subsec-head">
        <h4>隐私目录保护</h4>
        <button ${action('open-modal', 'team-settings')} class="wb-mini-btn">打开团队设置</button>
      </div>
      <p class="wb-muted">${vm.privateArchives.length ? `当前有 ${html(vm.privateArchives.length)} 条隐私保护记录，请在团队设置中二次确认解除。` : '暂无已删隐私保护记录。'}</p>
    </section>
    <section class="wb-subsec">
      <button ${action('open-modal', `delete-bot:${bot.id}`)} class="wb-btn-danger-outline">删除 ${html(bot.name)}</button>
    </section>
  </div>`
}

function inspector(vm, project) {
  const isProject = vm.selected?.kind === 'project'
  const isRoom = vm.selected?.kind === 'room'
  let content = ''
  if (isProject) {
    const rows = vm.nodes.filter(node => node.kind === 'project' && node.parent === project?.id)
    content = `<div class="wb-project-insight"><span class="wb-project-icon">${icon('folder')}</span><h3>${html(project?.label)}</h3><p class="wb-path">${html(project?.path)}</p></div><section class="wb-project-sessions"><h3>项目会话</h3>${rows.map(node => nodeRow(vm, node)).join('')}${project ? `<button ${action('new-session', project.id)} class="wb-add-session">${icon('plus')}新建会话</button>` : ''}</section>`
  } else {
    const tab = vm.inspectorTab || 'overview'
    const tabsBar = `<div class="wb-tabs" role="tablist" aria-label="详情视图">${INSPECTOR_TABS.map(t => `<button ${action('tab', t.id)} role="tab" aria-selected="${tab === t.id}">${t.label}</button>`).join('')}</div>`
    let body = ''
    if (tab === 'overview') body = inspectorOverview(vm)
    else if (tab === 'tasks') body = inspectorTasks(vm)
    else if (tab === 'memory') body = inspectorMemory(vm)
    else if (tab === 'segments') body = inspectorSegments(vm)
    else body = inspectorSettings(vm)
    content = `${tabsBar}<div class="wb-tab-panel">${body}</div>`
  }

  const panelTitle = isProject ? '项目详情' : (isRoom ? '群聊详情' : 'Bot 详情')
  const panelIcon = isProject ? 'folder' : (isRoom ? 'group' : 'detail')
  return `<aside class="wb-detail" id="wb-detail" data-drawer-panel="detail" aria-label="${panelTitle}" ${vm.drawer === 'detail' ? 'role="dialog" aria-modal="true"' : ''}>
    <div class="wb-panel-heading"><h2>${icon(panelIcon)}${panelTitle}</h2>${iconButton('drawer', 'close', 'close', '关闭详情', 'wb-close')}</div>
    <div class="wb-detail-scroll" tabindex="0" aria-label="详情内容">${content}</div>
  </aside>`
}

function portalOverlay(vm) {
  const parts = []
  if (vm.mentionOpen && vm.activeRoom) {
    const members = vm.activeRoom.members.map(id => vm.botsById[id]).filter(Boolean)
    const q = (vm.mentionQuery ?? '').toLowerCase()
    const list = [
      { id: 'all', name: '所有人', role: '全员通知' },
      ...members.map(m => ({ id: m.id, name: m.name, role: m.role })),
    ].filter(item => !q || item.name.toLowerCase().includes(q))
    if (list.length) {
      parts.push(`<div class="wb-popover" role="listbox" aria-label="提及成员">
        ${list.map((item, idx) => `<button ${action('pick-mention', item.name)} role="option" aria-selected="${idx === (vm.mentionIndex ?? 0)}" class="wb-popover-item ${idx === (vm.mentionIndex ?? 0) ? 'is-active' : ''}">
          <strong>@${html(item.name)}</strong><span>${html(item.role)}</span>
        </button>`).join('')}
      </div>`)
    }
  }

  if (vm.modal) {
    let dialog = ''
    if (vm.modal.type === 'create-bot') {
      const isFirst = vm.bots.length === 0
      const form = vm.createForm ?? {
        name: '数据复盘',
        role: '复盘',
        workDir: 'projects/lantern-launch',
        extraDirsText: '',
        instructions: '追踪上线首周点击与转化数据，产出日报。',
        isMain: isFirst,
        isPrivate: false,
      }
      const isPriv = !isFirst && Boolean(form.isPrivate)
      const isMain = isFirst ? true : (!isPriv && Boolean(form.isMain))
      dialog = `<div class="wb-modal" role="dialog" aria-modal="true" aria-label="自定义创建 Bot">
        <div class="wb-modal-head"><h3>自定义创建 Bot</h3>${iconButton('close-modal', '', 'close', '关闭弹窗')}</div>
        <div class="wb-modal-body">
          <label class="wb-field"><span>名称</span><input id="form-bot-name" type="text" value="${html(form.name)}" placeholder="输入 Bot 名称"></label>
          <label class="wb-field"><span>角色短标</span><input id="form-bot-role" type="text" value="${html(form.role)}" placeholder="2 到 4 字角色"></label>
          <label class="wb-field"><span>工作目录</span><input id="form-bot-dir" type="text" value="${html(form.workDir)}" placeholder="${isPriv ? '输入独立隐私目录路径' : '输入工作目录路径'}"></label>
          <label class="wb-field"><span>额外可读目录</span><input id="form-bot-extra" type="text" value="${html(isPriv ? '' : form.extraDirsText)}" placeholder="多个目录用逗号分隔" ${isPriv ? 'disabled' : ''}>${isPriv ? '<small class="wb-muted">隐私模式禁用额外可读目录</small>' : ''}</label>
          <label class="wb-field"><span>指令</span><textarea id="form-bot-inst" rows="2">${html(form.instructions)}</textarea></label>
          <label class="wb-check"><input id="form-bot-main" type="checkbox" data-action="toggle-create-main" ${isMain ? 'checked' : ''} ${(isFirst || isPriv) ? 'disabled' : ''}><span>设为团队 Main Bot</span></label>
          ${isFirst ? '<p class="wb-muted">首个 Bot 自动设为 Main Bot，不能设为隐私模式。</p>' : ''}
          <label class="wb-check"><input id="form-bot-priv" type="checkbox" data-action="toggle-create-priv" ${isPriv ? 'checked' : ''} ${isFirst ? 'disabled' : ''}><span>启用隐私隔离模式</span></label>
          ${isPriv ? '<p class="wb-muted">已锁定专属目录模式，禁用 Main Bot、入群与额外可读目录。</p>' : ''}
        </div>
        <div class="wb-modal-foot">
          <button ${action('close-modal')} class="wb-btn-secondary">取消</button>
          <button ${action('submit-create-bot')} class="wb-btn-primary">创建 Bot</button>
        </div>
      </div>`
    } else if (vm.modal.type === 'team-settings') {
      const tsTab = vm.teamSettingsTab === 'localAgents' ? 'localAgents' : 'privacy'
      const la = vm.localAgents ?? { refreshedAt: '', profiles: [], custom: [] }
      dialog = `<div class="wb-modal" role="dialog" aria-modal="true" aria-label="团队设置">
        <div class="wb-modal-head"><h3>团队设置</h3>${iconButton('close-modal', '', 'close', '关闭弹窗')}</div>
        <div class="wb-tabs wb-tabs-two" role="tablist" aria-label="团队设置分栏">
          <button ${action('team-settings-tab', 'privacy')} role="tab" aria-selected="${tsTab === 'privacy'}">隐私保护</button>
          <button ${action('team-settings-tab', 'localAgents')} role="tab" aria-selected="${tsTab === 'localAgents'}">本地智能体</button>
        </div>
        <div class="wb-modal-body">
          ${tsTab === 'privacy' ? `<section class="wb-subsec">
            <h4>已删除隐私 Bot 保护档案</h4>
            ${vm.privateArchives.map(a => `<div class="wb-work-row">
              <div class="wb-work-top"><strong>${html(a.botName)}</strong><button ${action('open-modal', `release:${a.id}`)} class="wb-mini-btn">解除保护</button></div>
              <small>${html(a.workDir)}（保留 ${html(a.sessionIds.length)} 个历史会话，删除于 ${html(a.deletedAt)}）</small>
            </div>`).join('') || '<p class="wb-muted">当前无受保护的已删隐私档案。</p>'}
          </section>` : `<section class="wb-subsec">
            <div class="wb-subsec-head">
              <h4>已检测本地 CLI</h4>
              <button ${action('refresh-local-agents')} class="wb-mini-btn">刷新探测${la.refreshedAt ? `（${html(la.refreshedAt)}）` : ''}</button>
            </div>
            ${LOCAL_ENGINES.filter(e => e.isLocal).map(e => `<div class="wb-work-row">
              <div class="wb-work-top"><strong>${html(e.label)} ${html(e.version ?? '')}</strong><small>${html(e.cliStatus)}</small></div>
              <div class="wb-work-top"><small>登录命令：${html(e.signInCmd)}</small><button ${action('copy-signin', e.signInCmd)} class="wb-link-btn">复制命令</button></div>
            </div>`).join('')}
          </section>
          <section class="wb-subsec">
            <h4>隔离环境 Profile（Claude / Codex）</h4>
            <div class="wb-inline-form">
              <input type="text" id="demo-profile-name" class="wb-inline-input" placeholder="输入环境名称，如 research">
              <button ${action('add-local-profile', 'local-codex-cli')} class="wb-mini-btn is-primary">新增环境</button>
            </div>
            ${(la.profiles ?? []).map(p => `<div class="wb-work-row">
              <div class="wb-work-top"><strong>${html(p.route)}</strong><button ${action('remove-local-profile', p.route)} class="wb-link-btn">移除</button></div>
              <small>${html(p.profileEnv)} = ${html(p.configDir)}</small>
            </div>`).join('') || '<p class="wb-muted">暂无隔离环境。</p>'}
          </section>
          <section class="wb-subsec">
            <h4>自定义 ACP 智能体</h4>
            <div class="wb-inline-form">
              <input type="text" id="demo-custom-name" class="wb-inline-input" placeholder="名称">
              <input type="text" id="demo-custom-cmd" class="wb-inline-input" placeholder="命令">
              <button ${action('add-custom-agent')} class="wb-mini-btn">添加</button>
            </div>
            ${(la.custom ?? []).map(c => `<div class="wb-work-row">
              <div class="wb-work-top"><strong>${html(c.name)} (${html(c.route)})</strong><button ${action('remove-custom-agent', c.id)} class="wb-link-btn">删除</button></div>
              <small>${html(c.command)} ${html(c.args)}</small>
            </div>`).join('')}
          </section>`}
        </div>
        <div class="wb-modal-foot"><button ${action('close-modal')} class="wb-btn-primary">完成</button></div>
      </div>`
    } else if (vm.modal.type === 'confirm-release') {
      const arch = vm.privateArchives.find(a => a.id === vm.modal.archiveId)
      dialog = `<div class="wb-modal is-compact" role="alertdialog" aria-modal="true" aria-label="解除隐私目录保护">
        <div class="wb-modal-head"><h3>解除「${html(arch?.botName ?? '')}」目录保护？</h3>${iconButton('close-modal', '', 'close', '关闭弹窗')}</div>
        <div class="wb-modal-body"><p class="wb-muted">解除后其他 Bot 将可访问目录「${html(arch?.workDir ?? '')}」，原磁盘文件不会被删除。</p></div>
        <div class="wb-modal-foot">
          <button ${action('close-modal')} class="wb-btn-secondary">取消</button>
          <button ${action('confirm-release-archive', arch?.id ?? '')} class="wb-btn-danger">解除目录保护</button>
        </div>
      </div>`
    } else if (vm.modal.type === 'confirm-delete-bot') {
      const bot = vm.botsById[vm.modal.botId]
      dialog = `<div class="wb-modal is-compact" role="alertdialog" aria-modal="true" aria-label="删除 Bot">
        <div class="wb-modal-head"><h3>删除「${html(bot?.name ?? '')}」？</h3>${iconButton('close-modal', '', 'close', '关闭弹窗')}</div>
        <div class="wb-modal-body"><p class="wb-muted">${bot?.private ? '删除隐私 Bot 后将自动保留目录与会话 ID 至隐私保护档案，原磁盘文件不删。' : '删除后关联历史归档保留，正在运行的任务将同步停止。'}</p></div>
        <div class="wb-modal-foot">
          <button ${action('close-modal')} class="wb-btn-secondary">取消</button>
          <button ${action('confirm-delete-bot', bot?.id ?? '')} class="wb-btn-danger">删除 Bot</button>
        </div>
      </div>`
    }
    if (dialog) parts.push(`<div class="wb-modal-backdrop">${dialog}</div>`)
  }
  return parts.join('')
}

export function renderWorkbench(root, vm) {
  const project = vm.projects.find(item => item.id === vm.selected?.parent)
  const drawer = ['nav', 'detail'].includes(vm.drawer) ? vm.drawer : ''
  const errors = [vm.error, vm.storageError].filter(Boolean)
  root.innerHTML = `<div class="wb" data-drawer="${drawer}">${windowBar(vm)}<div class="wb-desktop">${rail(vm)}${sidebar(vm)}${conversation(vm, project)}
    ${drawer ? `<button ${action('drawer', 'close')} class="wb-scrim" aria-label="关闭抽屉"></button>` : ''}${inspector(vm, project)}</div>
    ${portalOverlay(vm)}
    ${errors.length ? `<div class="wb-errors" role="alert">${errors.map(error => `<p>${html(error)}</p>`).join('')}</div>` : ''}</div>`
}
