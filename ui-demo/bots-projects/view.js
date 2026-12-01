// The offline shell owns state and event delegation. Everything from its model is text.
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

const strokes = {
  home: '<path d="m3 10 7-6.5 7 6.5M5.3 9v7.3h3.2v-4.5h3v4.5h3.2V9"/>',
  folder: '<path d="M2.7 6.1c0-.9.7-1.6 1.6-1.6h3.5l2 2h5.9c.9 0 1.6.7 1.6 1.6v6.1c0 .9-.7 1.6-1.6 1.6H4.3c-.9 0-1.6-.7-1.6-1.6z"/>',
  tiles: '<rect x="3.1" y="3.1" width="5.6" height="5.6" rx="1.5"/><rect x="11.3" y="3.1" width="5.6" height="5.6" rx="1.5"/><rect x="3.1" y="11.3" width="5.6" height="5.6" rx="1.5"/><rect x="11.3" y="11.3" width="5.6" height="5.6" rx="1.5"/>',
  layers: '<path d="m3 7.2 7-4 7 4-7 4zM3 10.1l7 4 7-4M3 13.2l7 4 7-4"/>',
  chat: '<path d="M4.3 3.9h11.4c1 0 1.8.8 1.8 1.8V12c0 1-.8 1.8-1.8 1.8H9.2L4.5 17v-3.2h-.2c-1 0-1.8-.8-1.8-1.8V5.7c0-1 .8-1.8 1.8-1.8Z"/>',
  task: '<rect x="4" y="3.5" width="12" height="13.5" rx="2"/><path d="M7.5 7.3h5M7.5 10.4h5M7.5 13.4h3"/>',
  robot: '<rect x="2.7" y="6" width="14.6" height="10.7" rx="3.4"/><path d="M10 3v3M7 10.6v1.5m6-1.5v1.5"/>',
  chevron: '<path d="m7.6 4.9 5 5-5 5"/>', down: '<path d="m5.2 7.8 4.8 4.8 4.8-4.8"/>',
  plus: '<path d="M10 4.3v11.4M4.3 10h11.4"/>', close: '<path d="m5 5 10 10m0-10L5 15"/>',
  send: '<path d="M10 15.8V4.5m-5 5 5-5 5 5"/>', arrow: '<path d="M3.7 10h12.6m-4.7-4.7 4.7 4.7-4.7 4.7"/>',
  check: '<path d="m4 10 3.5 3.5 8-8"/>', sun: '<circle cx="10" cy="10" r="3.3"/><path d="M10 1.7v1.6m0 13.4v1.6m8.3-8.3h-1.6m-13.4 0H1.7m14.2-5.9-1.2 1.2m-9.4 9.4-1.2 1.2m11.8 0-1.2-1.2M5.3 5.3 4.1 4.1"/>',
  moon: '<path d="M15.9 12.5A7 7 0 0 1 7.5 3.8a6.9 6.9 0 1 0 8.4 8.7Z"/>',
  reset: '<path d="M3.7 8.2a6.4 6.4 0 1 1 .6 5M3.2 4.2v4.3h4.4"/>',
  nav: '<rect x="2.6" y="3.7" width="14.8" height="12.6" rx="2"/><path d="M7.7 4.2v11.6"/>',
  detail: '<rect x="2.6" y="3.7" width="14.8" height="12.6" rx="2"/><path d="M12.3 4.2v11.6"/>',
  person: '<circle cx="10" cy="7.4" r="2.8"/><path d="M4.5 16c.5-2.7 2.5-4.3 5.5-4.3s5 1.6 5.5 4.3"/>',
  film: '<rect x="3" y="3.8" width="14" height="12.4" rx="1.7"/><path d="M3.5 7.7h13m-10.6-4 2.6 4m2.9-4 2.6 4"/>',
  branch: '<circle cx="5.5" cy="4.4" r="1.7"/><circle cx="5.5" cy="15.6" r="1.7"/><circle cx="14.4" cy="5.7" r="1.7"/><path d="M5.5 6.1v7.8m.2-2.6c5.3 0 8.7-.5 8.7-3.9"/>',
  history: '<circle cx="10" cy="10" r="6.6"/><path d="M10 5.9v4.4l3 1.8"/>',
  inspiration: '<rect x="3" y="3.4" width="9.5" height="13.2" rx="2"/><path d="m12.5 8.1 4.5-2v7.8l-4.5-2"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="4.3" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="15.7" cy="10" r="1.2"/></g>',
};
function icon(name) {
  return `<svg class="wb-ico" aria-hidden="true" focusable="false" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">${strokes[name]}</svg>`;
}
function action(name, id = '') {
  return `type="button" data-action="${html(name)}" data-id="${html(id)}"`;
}
function iconButton(name, id, glyph, label, classes = '', extra = '') {
  return `<button ${action(name, id)} class="wb-icon-btn ${classes}" aria-label="${html(label)}" title="${html(label)}" ${extra}>${icon(glyph)}</button>`;
}
function badge(status, closed) {
  return `<span class="wb-state ${closed ? 'is-done' : ''}"><i aria-hidden="true"></i>${html(status)}</span>`;
}
function windowBar(vm) {
  const dark = vm.theme === 'dark';
  return `<header class="wb-window"><div class="wb-traffic" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="wb-brand">OmniMux</div><span class="wb-window-name">工作台</span>
    <div class="wb-demo" role="group" aria-label="演示控件"><div class="wb-switch" role="group" aria-label="工作台版本">
      ${[['before', '改动前'], ['after', '双会话']].map(([id, label]) => `<button ${action('variant', id)} aria-pressed="${vm.variant === id}">${label}</button>`).join('')}</div>
      ${iconButton('reset', '', 'reset', '重置演示')}${iconButton('theme', 'toggle', dark ? 'sun' : 'moon', dark ? '切换到亮色主题' : '切换到暗色主题')}</div></header>`;
}
function rail(vm) {
  const before = vm.variant === 'before';
  const home = before ? vm.nodes.find(node => node.kind === 'project') : vm.nodes.find(node => node.id === 'home');
  return `<nav class="wb-rail" aria-label="应用导航"><div class="wb-monogram" aria-label="OmniMux"><span></span><span></span></div>
    ${home ? iconButton('select', home.id, 'home', '首页', 'wb-rail-home', 'aria-current="page"') : `<span class="wb-rail-home">${icon('home')}</span>`}
    ${[['folder', '项目'], ['tiles', '技能专家'], ['layers', '资产库'], ['inspiration', '灵感社区'], ['more', '更多']].map(([glyph, label]) => `<span class="wb-rail-sample" role="img" aria-label="${label}（展示）" title="${label}（展示）">${icon(glyph)}</span>`).join('')}
    <span class="wb-rail-user" aria-label="我" title="我">${icon('person')}</span></nav>`;
}
function nodeRow(vm, node) {
  const current = vm.selected.id === node.id;
  return `<button ${action('select', node.id)} class="wb-node" ${current ? 'aria-current="page"' : ''} title="${html(node.label)}">${icon(node.kind === 'task' ? 'task' : 'chat')}<span class="wb-ellipsis">${html(node.label)}</span>${node.id === 'review' ? `<i class="wb-node-state ${vm.choice ? 'is-done' : ''}" aria-label="${html(vm.status)}"></i>` : ''}</button>`;
}
function foldButton(vm, id, label, glyph, count) {
  const open = !vm.folded.includes(id);
  return `<button ${action('fold', id)} class="wb-fold ${glyph ? 'wb-branch' : 'wb-group'}" aria-expanded="${open}" aria-controls="tree-${html(id)}" title="${html(label)}">${glyph ? `<span class="wb-branch-icon ${glyph === 'robot' ? 'is-bot' : ''}">${icon(glyph)}</span>` : ''}<span class="wb-ellipsis">${html(label)}</span>${count != null ? `<small>${html(count)}</small>` : ''}<span class="wb-fold-indicator">${icon(open ? 'down' : 'chevron')}</span></button>`;
}
function projectBranch(vm, project) {
  const rows = vm.nodes.filter(node => node.kind === 'project' && node.parent === project.id);
  return `<div class="wb-tree-folder"><div class="wb-branch-row">${foldButton(vm, project.id, project.label, 'folder')}${iconButton('new-session', project.id, 'plus', `在${project.label}新建会话`, 'wb-create')}</div>
    <div class="wb-children" id="tree-${html(project.id)}" ${vm.folded.includes(project.id) ? 'hidden' : ''}>${rows.map(node => nodeRow(vm, node)).join('') || '<span class="wb-no-sessions">暂无会话</span>'}</div></div>`;
}
function sidebar(vm) {
  const after = vm.variant === 'after';
  const botNodes = vm.nodes.filter(node => node.kind === 'home' || node.kind === 'task');
  return `<aside id="wb-nav" data-drawer-panel="nav" class="wb-sidebar" aria-label="会话导航" ${vm.drawer === 'nav' ? 'role="dialog" aria-modal="true"' : ''}><div class="wb-panel-heading"><h2>会话</h2>${iconButton('drawer', 'close', 'close', '关闭导航', 'wb-close')}</div><nav class="wb-tree" aria-label="会话树">
    ${after ? `<section>${foldButton(vm, 'bots', 'Bots', null, 1)}<div id="tree-bots" ${vm.folded.includes('bots') ? 'hidden' : ''}>
      <div class="wb-branch-row"><button ${action('select', 'home')} class="wb-fold wb-branch" title="${html(`打开${vm.bot.label}的主对话`)}" aria-label="${html(`打开${vm.bot.label}的主对话`)}"><span class="wb-branch-icon is-bot">${icon('robot')}</span><span class="wb-ellipsis">${html(vm.bot.label)}</span></button>${iconButton('fold', vm.bot.id, vm.folded.includes(vm.bot.id) ? 'chevron' : 'down', `${vm.folded.includes(vm.bot.id) ? '展开' : '折叠'}${vm.bot.label}会话`, 'wb-tree-toggle', `aria-expanded="${!vm.folded.includes(vm.bot.id)}" aria-controls="tree-${html(vm.bot.id)}"`)}</div><div class="wb-children" id="tree-${html(vm.bot.id)}" ${vm.folded.includes(vm.bot.id) ? 'hidden' : ''}>${botNodes.map(node => nodeRow(vm, node)).join('')}</div></div></section>` : ''}
    <section>${foldButton(vm, 'projects', after ? '项目' : '工作区', null, vm.projects.length)}<div id="tree-projects" ${vm.folded.includes('projects') ? 'hidden' : ''}>${vm.projects.map(project => projectBranch(vm, project)).join('')}</div></section>
    </nav><div class="wb-local">${icon('layers')} 离线演示</div></aside>`;
}

// Two original storyboard stills. Geometry and palette are local to the offline demo.
const pine = '<path d="m0 0-4 11 2-.6-5.8 9.2 3.2-1.1-7 10.6 8.8-1.9-.4 7.5h2.5l-.3-7.5 8.5 1.7-6.8-10.5 3.1 1.2-5.2-9 1.8.5z"/>';
function trees(specs) {
  return specs.map(([x, y, scale]) => `<g transform="translate(${x} ${y}) scale(${scale})">${pine}</g>`).join('');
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
    <path class="foreground" d="m0 94 25-1 25 4 32-1 43 9 39 4 30-4 21-1 16-4 37-1 32-9v24H0Z"/></svg>`;
}
function lantern() {
  return `<svg class="wb-art wb-product" viewBox="0 0 300 114" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <rect width="300" height="114" class="paper"/><g class="draft-grid" fill="none" stroke-width=".65"><path d="M0 18h300M0 41h300M0 64h300M0 87h300M0 110h300M16 0v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114m23-114v114"/></g>
    <g class="measure" fill="none" stroke-width=".9"><path d="M98 15v81m-5-81h10m-10 81h10m88-52h22l12-10h19m-34 42h20l7 7h20"/><circle cx="191" cy="44" r="1.8"/><circle cx="210" cy="76" r="1.8"/></g>
    <ellipse class="shadow" cx="163" cy="101" rx="49" ry="3"/><g transform="rotate(-7 160 60)" stroke-linejoin="round">
    <path class="rim-line" fill="none" stroke-width="4" d="M145 30v-8c0-9 7-15 15-15s15 6 15 15v8"/>
    <path class="lamp-core" d="M132 31h55l-2 10 4 4-4 5 4 5-4 5 4 5-4 5 4 5-4 5 2 10h-57l2-10-4-5 4-5-4-5 4-5-4-5 4-5-4-5 4-4z"/>
    <g class="fold-lines" fill="none" stroke-width="1.3"><path d="m132 41 26 5 27-5m-57 4 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 5 27-5m-57 5 30 5 31-5m-57 5 26 4 27-4"/></g>
    <g class="caps"><rect x="129" y="27" width="60" height="10" rx="4"/><rect x="128" y="86" width="62" height="11" rx="4"/></g><path class="rim-light" fill="none" stroke-width="1.4" d="M134 30h49m-51 60h53"/><rect class="lamp-core" x="153" y="90" width="11" height="3" rx="1.4"/></g></svg>`;
}
function taskCard(vm, review) {
  const finished = Boolean(vm.choice);
  return `<button ${action('select', 'review')} class="wb-task-card" aria-label="打开任务：${html(review.label)}">
    <span class="wb-task-mark">${icon(finished ? 'check' : 'branch')}</span><span class="wb-task-summary"><small>${finished ? '已完成的任务' : '正在做的任务'}</small><strong>${html(review.label)}</strong></span><span class="wb-task-tail">${badge(vm.status, finished)}${icon('chevron')}</span></button>`;
}
function conversation(vm, project) {
  const current = vm.selected;
  const inProject = current.kind === 'project';
  const isTask = current.kind === 'task';
  const owner = inProject ? project?.label : vm.bot.label;
  const review = vm.nodes.find(node => node.id === 'review');
  const entries = vm.messages.map(message => {
    const mine = message.author === '我';
    const assignment = message.kind === 'assignment' && current.kind === 'home' && review;
    return `<li class="wb-mail"><div class="wb-avatar ${mine ? 'is-me' : 'is-editor'}" aria-hidden="true">${mine ? icon('person') : icon('robot')}</div>
      <div class="wb-mail-body"><header><strong>${html(message.author)}</strong><time>${html(message.time)}</time></header><p>${html(message.text)}</p>${assignment ? taskCard(vm, review) : ''}</div></li>`;
  }).join('');
  const target = current.kind === 'home' ? vm.bot.label : current.label;
  return `<main class="wb-main"><header class="wb-chat-header"><div class="wb-breadcrumb">${iconButton('drawer','nav','nav','打开会话导航','wb-nav-toggle','aria-controls="wb-nav"')}
    <span>${inProject ? (vm.variant === 'before' ? '工作区' : '项目') : 'Bots'}</span>${icon('chevron')}<span class="wb-ellipsis">${html(owner)}</span></div>
    <div class="wb-title"><h1>${html(current.label)}</h1>${isTask && current.id === 'review' ? badge(vm.status, Boolean(vm.choice)) : ''}${iconButton('drawer','detail','detail','打开详情','wb-detail-toggle','aria-controls="wb-detail"')}</div></header>
    <div class="wb-chat-scroll" data-chat-scroll tabindex="0" aria-label="对话记录"><div class="wb-paper"><div class="wb-log-heading"><h2>对话记录</h2><span>${html(vm.messages.length)} 条</span></div>
    ${entries ? `<ol class="wb-mail-list">${entries}</ol>` : '<p class="wb-empty">还没有消息。</p>'}</div></div>
    <div class="wb-compose-space"><div class="wb-composer"><label class="wb-sr" for="draft">消息草稿</label><textarea id="draft" rows="2" placeholder="输入消息…">${html(vm.draft)}</textarea>
    <div class="wb-compose-tools"><span class="wb-recipient">${icon(inProject ? 'chat' : 'robot')}<span class="wb-ellipsis">${html(target)}</span></span><div class="wb-compose-actions">
    ${isTask && !vm.choice && current.status !== '已完成' && vm.status !== '已完成' ? `<button ${action('part', current.id)} class="wb-continue" title="开始当前任务的下一段">${icon('branch')}续段${Number(vm.part) > 1 ? `<small>第 ${html(vm.part)} 段</small>` : ''}</button>` : ''}
    <button ${action('send')} class="wb-send" title="发送消息" aria-label="发送消息" ${String(vm.draft ?? '').trim() ? '' : 'disabled'}>${icon('send')}</button></div></div></div></div></main>`;
}
const boards = [
  { key: 'A', title: '场景开场', shot: '傍晚的营地', copy: '帐篷隐入暮色，桌上的一盏灯先亮起来。', art: landscape },
  { key: 'B', title: '产品开场', shot: '手里的微光', copy: '手指提起灯柄，折叠灯罩逐层展开，暖光透出。', art: lantern },
];
function storyboard(board, choice) {
  const chosen = choice === board.key;
  return `<article class="wb-board ${chosen ? 'is-chosen' : ''}"><div class="wb-board-head"><span class="wb-version">${board.key}</span><h4>${board.title}</h4>${chosen ? `<span class="wb-adopted">${icon('check')}已采用</span>` : ''}</div>
    <div class="wb-still">${board.art()}<span class="wb-shot-caption">${board.shot}</span><i aria-hidden="true"></i></div><div class="wb-shot-copy"><p>${board.copy}</p>
    ${!choice ? `<button ${action('decision', board.key)} class="wb-adopt" aria-label="采用 ${board.key} 版，${board.title}">采用 ${board.key} 版${icon('arrow')}</button>` : ''}</div></article>`;
}
function activity(vm) {
  if (!vm.activities.length) return '';
  return `<section class="wb-history"><h3>${icon('history')}任务动态</h3><ol>${vm.activities.map(entry => `<li><time>${html(entry.time)}</time><span>${html(entry.text)}</span></li>`).join('')}</ol></section>`;
}
function inspector(vm, project) {
  const isProject = vm.selected.kind === 'project';
  let content;
  if (isProject) {
    const rows = vm.nodes.filter(node => node.kind === 'project' && node.parent === project?.id);
    content = `<div class="wb-project-insight"><span class="wb-project-icon">${icon('folder')}</span><h3>${html(project?.label)}</h3><p class="wb-path">${html(project?.path)}</p></div><section class="wb-project-sessions"><h3>项目会话</h3>${rows.map(node => nodeRow(vm, node)).join('')}${project ? `<button ${action('new-session', project.id)} class="wb-add-session">${icon('plus')}新建会话</button>` : ''}</section>`;
  } else {
    content = `<div class="wb-brief-head"><div class="wb-brief-meta"><span>${icon('film')}投放短片</span>${badge(vm.status, Boolean(vm.choice))}</div><h3>折叠露营灯</h3><p>开场分镜 / 前 3 秒</p></div><div class="wb-boards">${boards.map(board => storyboard(board, vm.choice)).join('')}</div>${activity(vm)}`;
  }
  return `<aside class="wb-detail" id="wb-detail" data-drawer-panel="detail" aria-label="${isProject ? '项目详情' : '内容决策'}" ${vm.drawer === 'detail' ? 'role="dialog" aria-modal="true"' : ''}><div class="wb-panel-heading"><h2>${icon(isProject ? 'folder' : 'detail')}${isProject ? '项目详情' : '内容决策'}</h2>${iconButton('drawer', 'close', 'close', '关闭详情', 'wb-close')}</div><div class="wb-detail-scroll" tabindex="0" aria-label="详情内容">${content}</div></aside>`;
}
export function renderWorkbench(root, vm) {
  const project = vm.projects.find(item => item.id === vm.selected.parent);
  const drawer = ['nav', 'detail'].includes(vm.drawer) ? vm.drawer : '';
  const errors = [vm.error, vm.storageError].filter(Boolean);
  root.innerHTML = `<div class="wb" data-drawer="${drawer}">${windowBar(vm)}<div class="wb-desktop">${rail(vm)}${sidebar(vm)}${conversation(vm, project)}
    ${drawer ? `<button ${action('drawer', 'close')} class="wb-scrim" aria-label="关闭抽屉"></button>` : ''}${inspector(vm, project)}</div>
    ${errors.length ? `<div class="wb-errors" role="alert">${errors.map(error => `<p>${html(error)}</p>`).join('')}</div>` : ''}</div>`;
}
