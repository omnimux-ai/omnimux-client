import { foregroundAddress, taskAddress, resolveLogicalSession, pushThreadPart } from './vendor/threads.js'

// All entities and transcripts here are local examples. Only the thread operations above come from DS Bot.
const projects = [
  { id: 'launch', label: '新品发布', path: 'projects/lantern-launch' },
  { id: 'media', label: '素材站', path: 'projects/media-library' },
]
const bot = { id: 'editor', label: '内容运营' }
const reviewAddress = taskAddress('review')
const homeAddress = foregroundAddress(bot.id)
const openingNames = { A: '场景开场', B: '产品开场' }

function line(author, text, time, kind = 'normal') {
  return { author, text, time, kind }
}

export function createDemo(theme = 'light') {
  return {
    version: 1, theme, variant: 'after', selectedId: 'home', lastProject: 'checklist', afterId: 'home', folded: [],
    projectNodes: [
      { id: 'checklist', label: '上线清单', kind: 'project', parent: 'launch' },
      { id: 'landing', label: '落地页文案', kind: 'project', parent: 'launch' },
      { id: 'footage', label: '夜景素材整理', kind: 'project', parent: 'media' },
      { id: 'catalog', label: '素材命名规范', kind: 'project', parent: 'media' },
    ],
    threads: { bots: { editor: { id: 'editor', sessionId: 'home-01', segments: [], tasks: [
      { id: 'review', sessionId: 'review-01', segments: [], status: 'waiting_approval' },
    ] } } },
    messages: {
      'home-01': [
        line('我', '这周五上线折叠露营灯。先看短片的前 3 秒，再定剪辑方向。', '09:40'),
        line('内容运营', '我挑了两个能在 3 秒内看懂的镜头：一个从入夜的营地切入，一个直接拍灯怎么展开。', '09:41'),
        line('内容运营', '两版开场已放进评审，选好就按那一版剪。', '09:44', 'assignment'),
      ],
      'review-01': [
        line('内容运营', '给同一盏折叠灯试两种开场。前三秒只讲一件事，之后都接营地实拍。', '09:41'),
        line('开场评审', 'A 从帐篷内的暗处起镜，一盏灯点亮整桌。B 从手掌里的折叠灯起镜，拉开灯体后切全景。你想先让观众看到哪一幕？', '09:44'),
      ],
      checklist: [
        line('我', '周五发布折叠露营灯，上线前还有哪些素材要确认？', '09:31'),
        line('Agent', '产品图和规格表已齐。还要定短片开场、补夜景封面，再核一次落地页的续航数据。', '09:32'),
      ],
      landing: [line('我', '把折叠露营灯的首屏文案缩短。', '09:15'), line('Agent', '首屏可以写「把一盏营灯，收进口袋」。下一屏用实拍说明折叠后的尺寸。', '09:16')],
      footage: [line('我', '按镜头用途整理昨晚的营地素材。', '09:08'), line('Agent', '分成了营地全景、桌面照明和收纳特写。营地全景里有两个固定机位可以接片尾。', '09:09')],
      catalog: [line('Agent', '这批镜头沿用「场景_机位_序号」，例如 camp_wide_02。', '09:12')],
    },
    choice: null, drafts: {}, activities: [
      { time: '09:44', text: '两版开场待选择' }, { time: '09:41', text: '内容运营创建了开场评审' },
    ],
  }
}

function reviewTask(state) {
  return state.threads.bots.editor.tasks.find(task => task.id === 'review')
}

function nodesOf(state) {
  return [
    { id: 'home', label: '主对话', kind: 'home', parent: bot.id },
    { id: 'review', label: '开场评审', kind: 'task', parent: bot.id, status: state.choice ? '已完成' : '等待选择' },
    ...state.projectNodes,
  ]
}

function liveSession(state, nodeId) {
  if (nodeId === 'home') return resolveLogicalSession(state.threads, homeAddress)
  if (nodeId === 'review') return resolveLogicalSession(state.threads, reviewAddress)
  return state.projectNodes.find(node => node.id === nodeId)?.id
}

function history(state, node) {
  if (node.kind === 'project') return state.messages[node.id] ?? []
  const thread = node.kind === 'home' ? state.threads.bots.editor : reviewTask(state)
  if (!thread) return []
  const parts = thread.segments.map(segment => segment.sessionId).concat(thread.sessionId)
  return parts.flatMap(id => state.messages[id] ?? [])
}

export function viewModel(state, transient = {}) {
  const nodes = nodesOf(state)
  const selected = nodes.find(node => node.id === state.selectedId)
  return {
    theme: state.theme, variant: state.variant, folded: state.folded, nodes, projects, selected, bot,
    choice: state.choice, activities: state.activities, messages: history(state, selected),
    draft: state.drafts[selected.id] ?? '', part: (reviewTask(state)?.segments.length ?? 0) + 1,
    status: state.choice ? '已完成' : '等待选择', drawer: null, storageError: '', error: '', ...transient,
  }
}

export function selectNode(state, id) {
  const node = nodesOf(state).find(entry => entry.id === id)
  if (!node || (state.variant === 'before' && node.kind !== 'project')) return
  state.selectedId = id
  if (node.kind === 'project') state.lastProject = id
  if (state.variant === 'after') state.afterId = id
  const ancestors = [node.parent, node.kind === 'project' ? 'projects' : 'bots']
  state.folded = state.folded.filter(key => !ancestors.includes(key))
}

export function selectVariant(state, variant) {
  if (!['before', 'after'].includes(variant) || state.variant === variant) return
  state.variant = variant
  selectNode(state, variant === 'before' ? state.lastProject : state.afterId)
}

export function newSession(state, projectId) {
  if (!projects.some(project => project.id === projectId)) return
  const empty = state.projectNodes.find(node => node.parent === projectId && !state.messages[node.id]?.length)
  if (empty) return selectNode(state, empty.id)
  const id = `session-${state.projectNodes.length + 1}`
  state.projectNodes.unshift({ id, label: '新会话', kind: 'project', parent: projectId })
  state.messages[id] = []
  selectNode(state, id)
}

const closedTaskMessage = '这项任务已结束或已移除。消息没有发送，可以复制草稿或返回主对话。'

export function sendDraft(state, time) {
  const nodeId = state.selectedId
  const text = (state.drafts[nodeId] ?? '').trim()
  if (!text) return ''
  const sessionId = liveSession(state, nodeId)
  if (!sessionId) return closedTaskMessage
  const messages = state.messages[sessionId] ??= []
  const project = state.projectNodes.find(node => node.id === nodeId)
  if (project && messages.length === 0) project.label = [...text].slice(0, 18).join('')
  messages.push(line('我', text, time))
  if (nodeId === 'review') {
    messages.push(line('开场评审', '这条补充已记入开场评审。', time))
  } else if (nodeId === 'home') {
    messages.push(line('内容运营', '收到了，已记在我们的主对话里。', time))
  } else {
    messages.push(line('Agent', '已记入这条项目会话。', time))
  }
  state.drafts[nodeId] = ''
  return ''
}

export function chooseOpening(state, choice, time) {
  if (!Object.hasOwn(openingNames, choice) || state.choice) return ''
  const sessionId = liveSession(state, 'review')
  const homeSession = liveSession(state, 'home')
  if (!sessionId || !homeSession) return closedTaskMessage
  const title = `${choice} / ${openingNames[choice]}`
  state.messages[sessionId].push(line('我', `采用 ${title}。`, time, 'decision'))
  state.messages[homeSession].push(line('内容运营', `开场评审已完成，短片采用${openingNames[choice]}。`, time, 'decision'))
  state.activities.unshift({ time, text: `已采用${openingNames[choice]}` })
  state.choice = choice
  reviewTask(state).status = 'done'
  return ''
}

export function nextPart(state, time) {
  const sessionId = liveSession(state, 'review')
  if (!sessionId) return closedTaskMessage
  const current = reviewTask(state)
  const successor = `review-${String(current.segments.length + 2).padStart(2, '0')}`
  const moved = pushThreadPart(state.threads.bots.editor, sessionId, successor, { sessionId, endedAt: Date.now() })
  if (!moved) return '找不到任务的当前会话，无法继续分段。'
  state.messages[successor] = []
  state.activities.unshift({ time, text: `开场评审续至第 ${current.segments.length + 1} 段` })
  return ''
}
