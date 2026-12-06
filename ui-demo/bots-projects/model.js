import { foregroundAddress, taskAddress, roomMemberAddress, resolveLogicalSession, pushThreadPart } from './vendor/threads.js'
import { mentionSpans, speakerOf, ALL_WORDS, nameProblem } from './vendor/mentions.js'
import { resolveUserInvite, classifyBotGroupSpeech } from './vendor/room-message.js'

// All entities and transcripts here are local examples. Only thread, mention, and room-message helpers come from DS Bot.
const projects = [
  { id: 'launch', label: '新品发布', path: 'projects/lantern-launch' },
  { id: 'media', label: '素材站', path: 'projects/media-library' },
]

const openingNames = { A: '场景开场', B: '产品开场' }

export const INSPECTOR_TABS = [
  { id: 'overview', label: '概览' },
  { id: 'tasks', label: '任务' },
  { id: 'memory', label: '记忆' },
  { id: 'segments', label: '分段' },
  { id: 'settings', label: '设置' },
]

export const LOCAL_ENGINES = [
  { id: 'default', label: 'DeepSeek Chat (云端)', effort: 'medium', efforts: ['low', 'medium', 'high'], isLocal: false, cliStatus: '已就绪' },
  { id: 'local-claude-code', label: 'Claude Code CLI', effort: '', efforts: [], isLocal: true, supportsProfiles: true, profileEnv: 'CLAUDE_CONFIG_DIR', version: '1.0.32', signInCmd: 'claude auth login', cliStatus: '已登录' },
  { id: 'local-codex-cli', label: 'Codex CLI', effort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'], isLocal: true, supportsProfiles: true, profileEnv: 'CODEX_HOME', version: '0.166.0', signInCmd: 'codex login', cliStatus: '已登录' },
  { id: 'local-cursor-cli', label: 'Cursor Agent', effort: '', efforts: [], isLocal: true, supportsProfiles: false, version: '2026.11', signInCmd: 'cursor-agent login', cliStatus: '未登录' },
  { id: 'local-gemini-cli', label: 'Gemini CLI', effort: 'medium', efforts: ['low', 'medium', 'high'], isLocal: true, supportsProfiles: false, version: '0.19.1', signInCmd: 'gemini', cliStatus: '已探测' },
]

function line(author, text, time, kind = 'normal', extra = {}) {
  return { author, text, time, kind, ...extra }
}

function buildFullTeamSeed(theme = 'light') {
  return {
    version: 2,
    theme,
    variant: 'after',
    selectedId: 'home',
    lastProject: 'checklist',
    afterId: 'home',
    folded: [],
    inspectorTab: 'overview',
    memoryScope: 'bot',
    memoryQuery: '',
    segmentQuery: '',
    sections: [
      { id: 'content-team', label: '内容创作团队', collapsed: false },
      { id: 'private-team', label: '独立审校', collapsed: false },
    ],
    mainBotIds: ['editor'],
    bots: {
      editor: {
        id: 'editor', name: '内容运营', role: '主编', tint: 'green', sectionId: 'content-team',
        model: 'default', effort: 'medium', workDir: 'projects/lantern-launch', extraDirs: ['projects/media-library'],
        instructions: '统筹新品短片排期、拆解任务给专家 Bot，并汇总决策给用户。',
        private: false, status: 'idle',
      },
      strategist: {
        id: 'strategist', name: '选题策划', role: '选题', tint: 'blue', sectionId: 'content-team',
        model: 'default', effort: 'medium', workDir: 'projects/lantern-launch', extraDirs: [],
        instructions: '提炼产品卖点与前 3 秒开场钩子。',
        private: false, status: 'idle',
      },
      writer: {
        id: 'writer', name: '文案编导', role: '编导', tint: 'amber', sectionId: 'content-team',
        model: 'default', effort: 'high', workDir: 'projects/lantern-launch', extraDirs: ['projects/media-library'],
        instructions: '编写口播脚本、分镜节奏与字幕规范。',
        private: false, status: 'waiting_work',
      },
      visual: {
        id: 'visual', name: '视觉编辑', role: '视觉', tint: 'violet', sectionId: 'content-team',
        model: 'local-claude-code', effort: 'high', workDir: 'projects/media-library', extraDirs: [],
        instructions: '借助本地 CLI 处理分镜草图与素材校色。',
        private: false, status: 'waiting_approval',
      },
      legal: {
        id: 'legal', name: '法务审校', role: '法务', tint: 'red', sectionId: 'private-team',
        model: 'default', effort: 'medium', workDir: 'private/legal-review', extraDirs: [],
        instructions: '仅在独立隐私目录审校宣传用语与合规边界。',
        private: true, status: 'idle',
      },
    },
    rooms: {
      'room-launch': {
        id: 'room-launch',
        name: '内容创作群',
        adminId: 'editor',
        mode: 'admin',
        sectionId: 'content-team',
        workDir: 'projects/lantern-launch',
        extraDirs: ['projects/media-library'],
        notice: '统一使用「露营灯秋夜篇」视觉规范，禁止虚构续航参数。',
        members: ['editor', 'strategist', 'writer', 'visual'],
        sessions: {
          editor: 'room-launch-editor',
          strategist: 'room-launch-strategist',
          writer: 'room-launch-writer',
          visual: 'room-launch-visual',
        },
        busyBots: ['writer'],
        pausedBots: [],
        goal: {
          title: '完成露营灯秋夜短片首期方案',
          status: 'active',
          stageIndex: 1,
          stages: [
            { name: '选题立项', status: 'done' },
            { name: '脚本分镜', status: 'active' },
            { name: '上线定稿', status: 'pending' },
          ],
        },
        tasks: [
          { id: 'gt-1', title: '输出 3 个首屏钩子备选', assignee: 'strategist', status: 'done', progress: '已完成 3 组方案' },
          { id: 'gt-2', title: '撰写 30 秒口播脚本', assignee: 'writer', status: 'running', progress: '第 2 幕润色中' },
        ],
        todos: [
          { id: 'td-1', text: '确认实拍色温 2700K 参数', done: true },
          { id: 'td-2', text: '补齐折叠结构特写镜头', done: false },
        ],
        ledger: [
          {
            seq: 1, who: '我', botId: undefined, time: '09:35',
            text: '@选题策划 @文案编导 今晚先定 30 秒短片的开场和分镜。',
            route: resolveUserInvite({
              members: [{ id: 'editor', name: '内容运营' }, { id: 'strategist', name: '选题策划' }, { id: 'writer', name: '文案编导' }, { id: 'visual', name: '视觉编辑' }],
              adminId: 'editor',
              mode: 'admin',
              mentions: { all: false, found: [{ id: 'strategist', name: '选题策划' }, { id: 'writer', name: '文案编导' }] },
            }),
          },
          {
            seq: 2, who: '选题策划', botId: 'strategist', time: '09:37',
            text: '我已整理 3 个钩子，@文案编导 可以优先用「帐篷微光」切入。',
            route: classifyBotGroupSpeech({}),
            zeroEcho: true,
          },
          {
            seq: 3, who: '文案编导', botId: 'writer', time: '09:39',
            text: '收到，脚本初稿已完成 80%，正在补第 2 幕折叠特写。',
            route: classifyBotGroupSpeech({ activeCallId: 'call-1', askedBy: 'editor' }),
          },
        ],
        roomReports: [
          { id: 'R1', time: '09:40', summary: '内容创作群阶段汇报：选题策划已交付 3 组钩子，文案编导推进至第 2 幕。' },
        ],
      },
    },
    projectNodes: [
      { id: 'checklist', label: '上线清单', kind: 'project', parent: 'launch' },
      { id: 'landing', label: '落地页文案', kind: 'project', parent: 'launch' },
      { id: 'footage', label: '夜景素材整理', kind: 'project', parent: 'media' },
      { id: 'catalog', label: '素材命名规范', kind: 'project', parent: 'media' },
    ],
    threads: {
      bots: {
        editor: {
          id: 'editor',
          sessionId: 'home-01',
          segments: [{ sessionId: 'home-00', endedAt: 1700000000000, note: '第 1 段完成了新品定位与受众对齐（露营家庭与轻户外玩家）。' }],
          tasks: [{ id: 'review', sessionId: 'review-01', segments: [], status: 'waiting_approval' }],
        },
        strategist: {
          id: 'strategist',
          sessionId: 'strat-01',
          segments: [{ sessionId: 'strat-00', endedAt: 1700000001000, note: '第 1 段调研了夜间盲操、帐篷照明两个高频痛点。' }],
          tasks: [],
        },
        writer: { id: 'writer', sessionId: 'writer-01', segments: [], tasks: [] },
        visual: { id: 'visual', sessionId: 'visual-01', segments: [], tasks: [] },
        legal: { id: 'legal', sessionId: 'legal-01', segments: [], tasks: [] },
      },
    },
    messages: {
      'home-00': [
        line('我', '先明确这次折叠露营灯的核心卖点。', '09:10'),
        line('内容运营', '定位已确认：主打夜间盲操开灯与口袋便携折叠体积。', '09:11'),
      ],
      'home-01': [
        line('我', '这周五上线折叠露营灯。先看短片的前 3 秒，再定剪辑方向。', '09:40'),
        line('内容运营', '我挑了两个能在 3 秒内看懂的镜头：一个从入夜的营地切入，一个直接拍灯怎么展开。', '09:41'),
        line('内容运营', '两版开场已放进评审，选好就按那一版剪。', '09:44', 'assignment'),
        line('内容运营', '同时已拉起内容创作群，并向选题策划与文案编导并行派活 #W1、#W2。', '09:45', 'report', { reportId: 'R1' }),
      ],
      'review-01': [
        line('内容运营', '给同一盏折叠灯试两种开场。前三秒只讲一件事，之后都接营地实拍。', '09:41'),
        line('开场评审', 'A 从帐篷内的暗处起镜，一盏灯点亮整桌。B 从手掌里的折叠灯起镜，拉开灯体后切全景。你想先让观众看到哪一幕？', '09:44'),
      ],
      'strat-00': [
        line('内容运营', '盘点竞品最常被吐槽的夜间开关问题。', '09:05'),
        line('选题策划', '实测夜间盲操按钮和调光档位是最容易演示的痛点。', '09:07'),
      ],
      'strat-01': [
        line('内容运营', '梳理露营灯首屏 3 秒痛点清单。', '09:42'),
        line('选题策划', '已产出 3 条痛点对比，推荐第 1 条夜间盲操场景。', '09:43'),
      ],
      'writer-01': [
        line('内容运营', '请编写 30 秒短片口播稿与分镜表。', '09:42'),
        line('文案编导', '正在撰写第 2 幕。需要确认口播风格：偏硬核参数对比，还是偏露营氛围叙事？', '09:44', 'ask_back', { workId: 'W2' }),
      ],
      'visual-01': [
        line('内容运营', '用本地 Claude Code CLI 输出两版开场分镜线稿与 LUT 参数。', '09:42'),
        line('视觉编辑', '分镜草图已完成，写入素材目录前等待一次目录审批。', '09:44'),
      ],
      'legal-01': [
        line('我', '检查「48 小时续航」宣传语在隐私目录的测试报告。', '09:20'),
        line('法务审校', '仅在低亮 15 流明档可标注 48 小时，须在字幕补充「实验室低亮档测试」。', '09:22'),
      ],
      checklist: [
        line('我', '周五发布折叠露营灯，上线前还有哪些素材要确认？', '09:31'),
        line('Agent', '产品图和规格表已齐。还要定短片开场、补夜景封面，再核一次落地页的续航数据。', '09:32'),
      ],
      landing: [
        line('我', '把折叠露营灯的首屏文案缩短。', '09:15'),
        line('Agent', '首屏可以写「把一盏营灯，收进口袋」。下一屏用实拍说明折叠后的尺寸。', '09:16'),
      ],
      footage: [
        line('我', '按镜头用途整理昨晚的营地素材。', '09:08'),
        line('Agent', '分成了营地全景、桌面照明和收纳特写。营地全景里有两个固定机位可以接片尾。', '09:09'),
      ],
      catalog: [
        line('Agent', '这批镜头沿用「场景_机位_序号」，例如 camp_wide_02。', '09:12'),
      ],
    },
    works: [
      { id: 'W1', from: 'editor', to: 'strategist', goal: '梳理露营灯首屏 3 秒痛点清单', status: 'done', result: '已产出 3 条痛点对比，推荐第 1 条夜间盲操。' },
      { id: 'W2', from: 'editor', to: 'writer', goal: '编写 30 秒短片口播稿与分镜表', status: 'waiting_work', question: '口播偏硬核参数对比，还是偏露营氛围叙事？', answer: '' },
      { id: 'W3', from: 'editor', to: 'visual', goal: '输出分镜草图并写入素材目录', status: 'stalled', reason: '等待确认是否复用旧版营地 LUT' },
    ],
    notes: [
      { id: 'note-1', from: 'editor', to: 'writer', text: '片尾字幕字号保持 14px 以上，不加促销倒计时。', time: '09:43', acked: false },
    ],
    approvals: [
      { id: 'appr-1', botId: 'visual', tool: 'omnimux_bot_approve_cli_action', title: '允许 Claude Code 执行写入 projects/media-library/storyboard.json', status: 'pending' },
    ],
    memories: {
      bots: {
        editor: [{ id: 'm-1', topic: '品牌口径', text: '折叠露营灯续航统一标称 48 小时低亮档', pinned: true, updatedAt: '09:30' }],
        strategist: [{ id: 'm-4', topic: '痛点排序', text: '夜间盲操开关优先级高于防泼水测试', pinned: false, updatedAt: '09:32' }],
        writer: [],
        visual: [],
        legal: [{ id: 'm-5', topic: '合规提示', text: '所有续航数值需加注实验室低亮档测试条件', pinned: true, updatedAt: '09:22' }],
      },
      groups: {
        'room-launch': [{ id: 'm-2', topic: '视觉规范', text: '暖光色温固定 2700K，禁止过度冷色调滤镜', pinned: false, updatedAt: '09:36' }],
      },
      team: [
        { id: 'm-3', topic: '命名约定', text: '镜头素材按 场景_机位_序号 命名，如 camp_wide_02', pinned: true, updatedAt: '09:12' },
      ],
    },
    memoryJournal: [
      { id: 'j-1', scope: 'bot', targetId: 'editor', action: 'remember', entry: { id: 'm-1', topic: '品牌口径', text: '折叠露营灯续航统一标称 48 小时低亮档', pinned: true, updatedAt: '09:30' }, undone: false },
    ],
    tidyBatches: [
      {
        id: 'tidy-1',
        time: '09:38',
        summary: '合并 2 条重复的色温说明并归档旧条目',
        scope: 'group',
        targetId: 'room-launch',
        removed: [{ id: 'm-old-1', topic: '旧色温备忘', text: '帐篷画面暖色调为主', pinned: false, updatedAt: '09:05' }],
        undone: false,
      },
    ],
    privateArchives: [
      { id: 'arch-1', botName: '旧法务专员', workDir: 'private/legacy-legal', sessionIds: ['priv-legacy-01'], deletedAt: '昨天 18:20' },
    ],
    localAgents: {
      refreshedAt: '09:42',
      profiles: [
        { route: 'local-claude-code@work', baseRoute: 'local-claude-code', id: 'work', name: '工作账号', profileEnv: 'CLAUDE_CONFIG_DIR', configDir: '~/.omnimux-profiles/claude-work', cliStatus: '已登录' },
      ],
      custom: [
        { id: 'agent-custom-1', route: 'local-acp-custom-1', name: '本地沙箱审查器', command: 'custom-acp', args: '--stdio --plan' },
      ],
      retiredProfiles: [],
    },
    choice: null,
    drafts: {},
    activities: [
      { time: '09:45', text: '主 Bot 并行委派 #W1、#W2' },
      { time: '09:44', text: '两版开场待选择' },
      { time: '09:41', text: '内容运营创建了开场评审' },
    ],
  }
}

export function createDemo(theme = 'light', mode = 'after') {
  const state = buildFullTeamSeed(theme)
  if (mode === 'empty') {
    state.variant = 'empty'
    state.sections = []
    state.mainBotIds = []
    state.bots = {}
    state.rooms = {}
    state.threads.bots = {}
    state.works = []
    state.notes = []
    state.approvals = []
    state.selectedId = 'checklist'
    state.afterId = 'checklist'
  } else if (mode === 'before') {
    state.variant = 'before'
    state.selectedId = 'checklist'
  }
  return state
}

function reviewTask(state) {
  return state.threads?.bots?.editor?.tasks?.find(task => task.id === 'review')
}

export function isMainBot(state, botId) {
  return (state.mainBotIds ?? []).includes(botId)
}

function nodesOf(state) {
  const out = []
  for (const bot of Object.values(state.bots ?? {})) {
    const thread = state.threads?.bots?.[bot.id]
    if (!thread) continue
    const homeId = bot.id === 'editor' ? 'home' : `bot:${bot.id}`
    out.push({
      id: homeId,
      botId: bot.id,
      label: bot.name,
      role: bot.role,
      tint: bot.tint,
      kind: 'home',
      parent: bot.id,
      sectionId: bot.sectionId,
      isMain: isMainBot(state, bot.id),
      private: Boolean(bot.private),
      isLocalCli: String(bot.model ?? '').startsWith('local-'),
      status: bot.status ?? 'idle',
    })
    for (const task of thread.tasks ?? []) {
      const statusLabel = task.id === 'review' ? (state.choice ? '已完成' : '等待选择') : (task.status === 'done' ? '已完成' : '进行中')
      out.push({
        id: task.id,
        botId: bot.id,
        label: task.title ?? (task.id === 'review' ? '开场评审' : task.id),
        kind: 'task',
        parent: bot.id,
        status: statusLabel,
      })
    }
  }
  for (const room of Object.values(state.rooms ?? {})) {
    out.push({
      id: `room:${room.id}`,
      roomId: room.id,
      label: room.name,
      kind: 'room',
      parent: room.sectionId,
      memberCount: room.members.length,
    })
  }
  out.push(...(state.projectNodes ?? []))
  return out
}

function liveSession(state, nodeId) {
  if (nodeId === 'home') return resolveLogicalSession(state.threads, foregroundAddress('editor'))
  if (nodeId?.startsWith('bot:')) return resolveLogicalSession(state.threads, foregroundAddress(nodeId.slice(4)))
  if (nodeId === 'review') return resolveLogicalSession(state.threads, taskAddress('review'))
  if (nodeId?.startsWith('room:')) return nodeId
  return state.projectNodes?.find(node => node.id === nodeId)?.id
}

function history(state, node) {
  if (!node) return []
  if (node.kind === 'project') return state.messages[node.id] ?? []
  if (node.kind === 'room') {
    const room = state.rooms?.[node.roomId]
    return (room?.ledger ?? []).map(entry => ({
      author: speakerOf(entry),
      botId: entry.botId,
      text: entry.text,
      time: entry.time,
      kind: entry.zeroEcho ? 'zero-echo' : 'normal',
      route: entry.route,
      zeroEcho: Boolean(entry.zeroEcho),
    }))
  }
  const thread = node.kind === 'home'
    ? state.threads?.bots?.[node.botId]
    : state.threads?.bots?.[node.botId]?.tasks?.find(t => t.id === node.id)
  if (!thread) return []
  const parts = (thread.segments ?? []).map(segment => segment.sessionId).concat(thread.sessionId)
  return parts.flatMap(id => state.messages[id] ?? [])
}

export function viewModel(state, transient = {}) {
  const nodes = nodesOf(state)
  let selected = nodes.find(node => node.id === state.selectedId)
  if (!selected) {
    selected = nodes.find(node => node.kind === 'project') ?? nodes[0]
  }
  const activeBot = selected?.botId ? state.bots?.[selected.botId] : undefined
  const activeRoom = selected?.kind === 'room' ? state.rooms?.[selected.roomId] : undefined
  const editorBot = state.bots?.editor
  return {
    theme: state.theme,
    variant: state.variant,
    folded: state.folded ?? [],
    inspectorTab: state.inspectorTab ?? 'overview',
    memoryScope: state.memoryScope ?? 'bot',
    memoryQuery: state.memoryQuery ?? '',
    segmentQuery: state.segmentQuery ?? '',
    nodes,
    projects,
    sections: state.sections ?? [],
    bots: Object.values(state.bots ?? {}),
    botsById: state.bots ?? {},
    mainBotIds: state.mainBotIds ?? [],
    rooms: Object.values(state.rooms ?? {}),
    selected,
    bot: editorBot ?? { id: 'editor', label: '内容运营' },
    activeBot,
    activeRoom,
    choice: state.choice,
    activities: state.activities ?? [],
    works: state.works ?? [],
    notes: state.notes ?? [],
    approvals: state.approvals ?? [],
    memories: state.memories ?? { bots: {}, groups: {}, team: [] },
    memoryJournal: state.memoryJournal ?? [],
    tidyBatches: state.tidyBatches ?? [],
    privateArchives: state.privateArchives ?? [],
    localAgents: state.localAgents ?? { refreshedAt: '09:40', profiles: [], custom: [], retiredProfiles: [] },
    localEngines: [
      ...LOCAL_ENGINES,
      ...(state.localAgents?.profiles ?? []).map(p => ({
        id: p.route,
        label: `${LOCAL_ENGINES.find(e => e.id === p.baseRoute)?.label ?? p.baseRoute} (${p.name})`,
        effort: '',
        efforts: LOCAL_ENGINES.find(e => e.id === p.baseRoute)?.efforts ?? [],
        isLocal: true,
        isProfile: true,
        cliStatus: p.cliStatus ?? '未登录',
      })),
      ...(state.localAgents?.custom ?? []).map(c => ({
        id: c.route,
        label: `${c.name} (自定义 ACP)`,
        effort: '',
        efforts: [],
        isLocal: true,
        isCustom: true,
        cliStatus: '已探测',
      })),
    ],
    messages: history(state, selected),
    segmentHits: readOwnChat(state, activeBot?.id ?? Object.keys(state.bots ?? {})[0] ?? 'editor', state.segmentQuery),
    draft: state.drafts?.[selected?.id] ?? '',
    part: (reviewTask(state)?.segments.length ?? 0) + 1,
    status: state.choice ? '已完成' : '等待选择',
    drawer: null,
    storageError: '',
    error: '',
    ...transient,
  }
}

export function selectNode(state, id) {
  const node = nodesOf(state).find(entry => entry.id === id)
  if (!node || (state.variant === 'before' && node.kind !== 'project')) return
  state.selectedId = id
  if (node.kind === 'project') state.lastProject = id
  if (state.variant === 'after') state.afterId = id
  const ancestors = [node.parent, node.kind === 'project' ? 'projects' : (node.kind === 'room' ? 'rooms' : 'bots')]
  state.folded = (state.folded ?? []).filter(key => !ancestors.includes(key))
}

export function selectVariant(state, variant) {
  if (!['before', 'after', 'empty'].includes(variant) || state.variant === variant) return
  if (variant === 'empty') {
    const fresh = createDemo(state.theme, 'empty')
    Object.assign(state, fresh)
    return
  }
  if (state.variant === 'empty' && variant === 'after') {
    const fresh = createDemo(state.theme, 'after')
    Object.assign(state, fresh)
    return
  }
  state.variant = variant
  if (variant === 'before') {
    selectNode(state, state.lastProject || 'checklist')
  } else {
    const fallback = nodesOf(state).find(n => n.id === state.afterId) ? state.afterId : (nodesOf(state).find(n => n.kind === 'home')?.id ?? state.lastProject)
    selectNode(state, fallback)
  }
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
  const text = (state.drafts?.[nodeId] ?? '').trim()
  if (!text) return ''
  const sessionId = liveSession(state, nodeId)
  if (!sessionId) return closedTaskMessage

  if (nodeId.startsWith('room:')) {
    const roomId = nodeId.slice(5)
    const room = state.rooms?.[roomId]
    if (!room) return closedTaskMessage
    const members = room.members.map(id => state.bots[id]).filter(Boolean)
    const spans = mentionSpans(text, members)
    const foundBots = spans.filter(s => s.bot).map(s => s.bot)
    const hasAll = spans.some(s => s.all)
    const route = resolveUserInvite({
      members,
      adminId: room.adminId,
      mode: room.mode,
      mentions: { all: hasAll, found: foundBots },
    })
    const seq = room.ledger.length + 1
    room.ledger.push({ seq, who: '我', botId: undefined, time, text, route })
    const targets = route.to.map(id => state.bots[id]).filter(Boolean)
    const first = targets[0] ?? members[0]
    if (first) {
      const replyRoute = classifyBotGroupSpeech({})
      room.ledger.push({
        seq: seq + 1,
        who: first.name,
        botId: first.id,
        time,
        text: `${targets.length > 1 ? `已按${route.reason === 'user_all' ? '全员' : '点名'}路由响应` : '收到'}：${text}`,
        route: replyRoute,
        zeroEcho: spans.length > 0,
      })
    }
    state.drafts[nodeId] = ''
    return ''
  }

  const messages = state.messages[sessionId] ??= []
  const project = state.projectNodes.find(node => node.id === nodeId)
  if (project && messages.length === 0) project.label = [...text].slice(0, 18).join('')
  messages.push(line('我', text, time))

  // Deliver any queued zero-wake notes on this Bot's real wake turn (D1 parity).
  const node = nodesOf(state).find(n => n.id === nodeId)
  if (node?.kind === 'home' && node.botId) {
    const pendingNotes = (state.notes ?? []).filter(n => n.to === node.botId && !n.acked)
    for (const note of pendingNotes) {
      note.acked = true
      messages.push(line(state.bots[note.from]?.name ?? '团队成员', `静默便签已随本次唤醒送达：${note.text}`, time, 'note'))
    }
  }

  if (nodeId === 'review') {
    messages.push(line('开场评审', '这条补充已记入开场评审。', time))
  } else if (nodeId === 'home') {
    messages.push(line('内容运营', '收到了，已记在我们的主对话里。', time))
  } else if (node?.kind === 'home') {
    const bot = state.bots[node.botId]
    messages.push(line(bot?.name ?? 'Bot', `收到，已按「${bot?.role ?? '专员'}」职责记入对话。`, time))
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

export function nextPart(state, time, targetId = 'review') {
  if (targetId === 'review') {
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
  const bot = state.bots?.[targetId]
  const thread = state.threads?.bots?.[targetId]
  if (!bot || !thread) return '找不到当前 Bot 会话，无法续段。'
  const oldSession = thread.sessionId
  const successor = `${targetId}-${String(thread.segments.length + 2).padStart(2, '0')}`
  const moved = pushThreadPart(thread, oldSession, successor, {
    sessionId: oldSession,
    endedAt: Date.now(),
    note: `第 ${thread.segments.length + 1} 段交接完成，承接 ${bot.name} 上下文。`,
  })
  if (!moved) return '无法切换新分段。'
  state.messages[successor] = [
    line(bot.name, `[Handoff] 已开启第 ${thread.segments.length + 1} 段，上一段交接笔记已存档。`, time, 'handoff'),
  ]
  state.activities.unshift({ time, text: `${bot.name} 续至第 ${thread.segments.length + 1} 段` })
  return ''
}

export function createDefaultMainBot(state, time = '09:40') {
  if (Object.keys(state.bots ?? {}).length > 0) return '团队中已有 Bot。'
  state.variant = 'after'
  state.sections = [{ id: 'content-team', label: '内容创作团队', collapsed: false }]
  const bot = {
    id: 'editor', name: '内容运营', role: '主编', tint: 'green', sectionId: 'content-team',
    model: 'default', effort: 'medium', workDir: 'projects/lantern-launch', extraDirs: [],
    instructions: '作为团队主 Bot 负责统筹建队、拆解任务与汇总进展。',
    private: false, status: 'idle',
  }
  state.bots = { editor: bot }
  state.mainBotIds = ['editor']
  state.threads.bots = { editor: { id: 'editor', sessionId: 'home-01', segments: [], tasks: [] } }
  state.messages['home-01'] = [
    line('内容运营', '我是默认主 Bot，已设为团队负责人。可以随时让我组建专员并拉群协作。', time),
  ]
  state.memories.bots = { editor: [] }
  state.selectedId = 'home'
  state.afterId = 'home'
  return ''
}

export function createBot(state, input = {}, time = '09:45') {
  const name = String(input.name ?? '').trim()
  const err = nameProblem(name)
  if (err) return err
  if (Object.values(state.bots ?? {}).some(b => b.name.toLowerCase() === name.toLowerCase())) {
    return `已存在同名 Bot「${name}」。`
  }
  const role = String(input.role ?? '专员').trim() || '专员'
  const isPrivate = Boolean(input.private)
  const isFirst = Object.keys(state.bots ?? {}).length === 0
  if (isFirst && isPrivate) return '首个 Bot 会自动设为 Main Bot，不能设为隐私 Bot。'
  if (isPrivate && input.isMain) return 'Main Bot 不可设为隐私 Bot。'
  if (isPrivate && Array.isArray(input.extraDirs) && input.extraDirs.length > 0) {
    return '隐私 Bot 不能配置额外可读目录。'
  }
  const id = String(input.id || `bot-${Date.now().toString(36)}-${Object.keys(state.bots ?? {}).length + 1}`)
  const workDir = String(input.workDir ?? (isPrivate ? `private/${id}` : 'projects/lantern-launch')).trim()
  if (isPrivate && !workDir) return '隐私 Bot 必须指定独占工作目录。'
  const extraDirs = isPrivate ? [] : (Array.isArray(input.extraDirs) ? input.extraDirs : [])
  if (isPrivate && hasOverlapPath(state, workDir, id)) {
    return '隐私 Bot 目录不能与团队、群聊或其他 Bot 目录重叠。'
  }
  if (!isPrivate && hasPrivateOverlap(state, [workDir, ...extraDirs], id)) {
    return '普通 Bot 目录不能与隐私 Bot 或隐私保护档案目录重叠。'
  }
  const fallbackSectionId = (state.sections ?? []).find(s => s.id !== 'private-team')?.id || 'content-team'
  const sectionId = isPrivate ? 'private-team' : (input.sectionId || fallbackSectionId)
  if (!state.sections.some(s => s.id === sectionId)) {
    state.sections.push({ id: sectionId, label: sectionId === 'private-team' ? '独立审校' : '内容创作团队', collapsed: false })
  }
  const bot = {
    id,
    name,
    role,
    tint: input.tint || (isPrivate ? 'red' : 'blue'),
    sectionId,
    model: input.model || 'default',
    effort: input.effort || 'medium',
    workDir,
    extraDirs,
    instructions: String(input.instructions ?? '按职责高质量完成团队协作。').trim(),
    private: isPrivate,
    status: 'idle',
  }
  state.variant = 'after'
  state.bots[id] = bot
  if (isFirst || (input.isMain && !isPrivate)) {
    if (!state.mainBotIds.includes(id)) state.mainBotIds.push(id)
  }
  const sessionId = id === 'editor' ? 'home-01' : `${id}-01`
  state.threads.bots[id] = { id, sessionId, segments: [], tasks: [] }
  state.messages[sessionId] = [
    line(name, `你好，我是${name}（${role}）。${input.brief ? `已收到简报：${input.brief}` : '随时可以开始工作。'}`, time),
  ]
  state.memories.bots[id] ??= []
  state.selectedId = id === 'editor' ? 'home' : `bot:${id}`
  state.afterId = state.selectedId
  state.activities.unshift({ time, text: `创建了 ${name}` })
  return ''
}

export function assembleContentTeam(state, time = '09:46') {
  if (!state.bots?.editor) createDefaultMainBot(state, time)
  const specs = [
    { id: 'strategist', name: '选题策划', role: '选题', tint: 'blue', model: 'default', workDir: 'projects/lantern-launch', instructions: '提炼产品卖点与前 3 秒开场钩子。' },
    { id: 'writer', name: '文案编导', role: '编导', tint: 'amber', model: 'default', workDir: 'projects/lantern-launch', instructions: '编写口播脚本与分镜表。' },
    { id: 'visual', name: '视觉编辑', role: '视觉', tint: 'violet', model: 'local-claude-code', workDir: 'projects/media-library', instructions: '处理分镜草图与素材校色。' },
  ]
  for (const spec of specs) {
    if (!state.bots[spec.id]) createBot(state, spec, time)
  }
  if (!state.rooms['room-launch']) {
    state.rooms['room-launch'] = {
      id: 'room-launch',
      name: '内容创作群',
      adminId: 'editor',
      mode: 'admin',
      sectionId: 'content-team',
      workDir: 'projects/lantern-launch',
      extraDirs: ['projects/media-library'],
      notice: '统一使用「露营灯秋夜篇」视觉规范，禁止虚构续航参数。',
      members: ['editor', 'strategist', 'writer', 'visual'],
      sessions: {
        editor: 'room-launch-editor',
        strategist: 'room-launch-strategist',
        writer: 'room-launch-writer',
        visual: 'room-launch-visual',
      },
      busyBots: [],
      pausedBots: [],
      goal: {
        title: '完成露营灯秋夜短片首期方案',
        status: 'active',
        stageIndex: 0,
        stages: [
          { name: '选题立项', status: 'active' },
          { name: '脚本分镜', status: 'pending' },
          { name: '上线定稿', status: 'pending' },
        ],
      },
      tasks: [],
      todos: [{ id: 'td-new-1', text: '对齐首期短片开场节奏', done: false }],
      ledger: [
        { seq: 1, who: '内容运营', botId: 'editor', time, text: '已拉齐选题策划、文案编导与视觉编辑，准备开始分工。', route: classifyBotGroupSpeech({}) },
      ],
      roomReports: [],
    }
  }
  state.selectedId = 'home'
  state.messages['home-01']?.push(line('内容运营', '已创建选题策划、文案编导、视觉编辑 3 位专家并建立「内容创作群」。', time))
  state.activities.unshift({ time, text: '主 Bot 完成团队组建与拉群' })
  return ''
}

export function delegateWork(state, toBotId, goal, time = '09:50') {
  const target = state.bots?.[toBotId]
  if (!target) return '找不到目标 Bot。'
  const id = `W${state.works.length + 1}`
  state.works.unshift({ id, from: 'editor', to: toBotId, goal, status: 'running', result: '' })
  target.status = 'running'
  state.activities.unshift({ time, text: `派活 #${id} 给 ${target.name}` })
  return ''
}

export function answerWork(state, workId, answer, time = '09:52') {
  const work = state.works.find(w => w.id === workId)
  const text = String(answer ?? '').trim()
  if (!work || !text) return '请输入回复内容。'
  work.answer = text
  work.status = 'done'
  work.result = `已按「${text}」完成修订并交付。`
  const target = state.bots?.[work.to]
  if (target) target.status = 'idle'
  const targetSession = state.threads?.bots?.[work.to]?.sessionId
  if (targetSession) {
    state.messages[targetSession]?.push(line('内容运营', `关于 #${work.id} 的回复：${text}`, time))
    state.messages[targetSession]?.push(line(target?.name ?? 'Bot', `收到，#${work.id} 已按要求定稿并回传主 Bot。`, time))
  }
  state.messages['home-01']?.push(line('内容运营', `工单 #${work.id}（${target?.name ?? work.to}）已结案：${work.result}`, time, 'report'))
  state.activities.unshift({ time, text: `回答并结案 #${work.id}` })
  return ''
}

export function resumeStalledWork(state, workId, time = '09:54') {
  const work = state.works.find(w => w.id === workId)
  if (!work) return '未找到对应工单。'
  work.status = 'done'
  work.result = '已恢复执行并输出最终交付物。'
  const bot = state.bots?.[work.to]
  if (bot && bot.status === 'waiting_approval') bot.status = 'idle'
  state.activities.unshift({ time, text: `恢复停滞工单 #${work.id}` })
  return ''
}

export function sendNote(state, toBotId, noteText, time = '09:53') {
  const target = state.bots?.[toBotId]
  const text = String(noteText ?? '').trim()
  if (!target || !text) return '请选择 Bot 并输入便签内容。'
  const id = `note-${state.notes.length + 1}`
  state.notes.unshift({ id, from: 'editor', to: toBotId, text, time, acked: false })
  state.activities.unshift({ time, text: `向 ${target.name} 留了零唤醒便签` })
  return ''
}

export function resolveApproval(state, approvalId, decision, time = '09:55') {
  const item = state.approvals.find(a => a.id === approvalId)
  if (!item || item.status !== 'pending') return ''
  item.status = decision === 'allow' ? 'allowed' : 'denied'
  const bot = state.bots?.[item.botId]
  if (bot && bot.status === 'waiting_approval') bot.status = 'idle'
  state.activities.unshift({ time, text: `${decision === 'allow' ? '允许' : '拒绝'}：${item.title}` })
  return ''
}

export function stopRoomBots(state, roomId, targetBotId = '', time = '09:56') {
  const room = state.rooms?.[roomId]
  if (!room) return ''
  if (targetBotId) {
    room.busyBots = room.busyBots.filter(id => id !== targetBotId)
    if (state.bots[targetBotId]) state.bots[targetBotId].status = 'idle'
    state.activities.unshift({ time, text: `已停止群成员 ${state.bots[targetBotId]?.name ?? targetBotId}` })
  } else {
    for (const id of room.busyBots) {
      if (state.bots[id]) state.bots[id].status = 'idle'
    }
    room.busyBots = []
    state.activities.unshift({ time, text: `已停止「${room.name}」全部活跃成员` })
  }
  return ''
}

export function advanceGroupGoal(state, roomId, time = '09:57') {
  const room = state.rooms?.[roomId]
  if (!room?.goal) return ''
  const stages = room.goal.stages
  const idx = room.goal.stageIndex
  if (stages[idx]) stages[idx].status = 'done'
  if (idx + 1 < stages.length) {
    room.goal.stageIndex = idx + 1
    stages[idx + 1].status = 'active'
    state.activities.unshift({ time, text: `群 Goal 推进至「${stages[idx + 1].name}」` })
  } else {
    room.goal.status = 'done'
    state.activities.unshift({ time, text: `群 Goal 已全部完成` })
  }
  return ''
}

export function toggleGroupTodo(state, roomId, todoId) {
  const room = state.rooms?.[roomId]
  const todo = room?.todos?.find(t => t.id === todoId)
  if (todo) todo.done = !todo.done
}

export function addGroupTodo(state, roomId, text) {
  const room = state.rooms?.[roomId]
  const clean = String(text ?? '').trim()
  if (!room || !clean) return
  room.todos.push({ id: `td-${room.todos.length + 1}`, text: clean, done: false })
}

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000
const SECRET_PATTERNS = [
  /\bsk-[a-zA-Z0-9_-]{12,}/,
  /\bghp_[a-zA-Z0-9]{12,}/,
  /\bapi[_-]?key\b/i,
  /\bBearer\s+\S{6,}/i,
  /\bAKIA[0-9A-Z]{8,}\b/,
  /-----BEGIN\s+(?:[A-Z0-9]+\s+)*PRIVATE\s+KEY-----/,
]

function normalizeMemoryText(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function rememberItem(state, scope, targetId, topic, text, time = '09:58', now = Date.now()) {
  const cleanText = String(text ?? '').trim()
  const cleanTopic = String(topic ?? '通用').trim() || '通用'
  if (!cleanText) return '记忆内容不能为空。'
  if (cleanText.length > 300) return '单条记忆不能超过 300 个字符。'
  if (SECRET_PATTERNS.some(pattern => pattern.test(cleanText))) {
    return '检测到疑似密钥或凭据，已阻止写入记忆。'
  }
  const list = scope === 'team'
    ? state.memories.team
    : (scope === 'group' ? (state.memories.groups[targetId] ??= []) : (state.memories.bots[targetId] ??= []))
  const normalized = normalizeMemoryText(cleanText)
  if (list.some(e => normalizeMemoryText(e.text) === normalized && (now - (typeof e.ts === 'number' ? e.ts : now)) <= FOURTEEN_DAYS_MS)) {
    return '14 天内已存在相同记忆条目，已跳过重复写入。'
  }
  const entry = {
    id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    topic: cleanTopic,
    text: cleanText,
    pinned: false,
    updatedAt: time,
    ts: now,
  }
  list.unshift(entry)
  state.memoryJournal.unshift({ id: `j-${state.memoryJournal.length + 1}`, scope, targetId, action: 'remember', entry, undone: false })
  return ''
}

export function forgetItem(state, scope, targetId, entryId) {
  const list = scope === 'team' ? state.memories.team : (scope === 'group' ? state.memories.groups[targetId] : state.memories.bots[targetId])
  if (!Array.isArray(list)) return ''
  const idx = list.findIndex(e => e.id === entryId)
  if (idx === -1) return ''
  const [removed] = list.splice(idx, 1)
  state.memoryJournal.unshift({ id: `j-${state.memoryJournal.length + 1}`, scope, targetId, action: 'forget', entry: removed, undone: false })
  return ''
}

export function undoMemoryChange(state, journalId) {
  const j = state.memoryJournal.find(item => item.id === journalId)
  if (!j || j.undone) return ''
  const list = j.scope === 'team'
    ? state.memories.team
    : (j.scope === 'group' ? (state.memories.groups[j.targetId] ??= []) : (state.memories.bots[j.targetId] ??= []))
  if (j.action === 'remember') {
    const idx = list.findIndex(e => e.id === j.entry.id)
    if (idx !== -1) list.splice(idx, 1)
  } else if (j.action === 'forget') {
    if (!list.some(e => e.id === j.entry.id)) list.unshift(j.entry)
  }
  j.undone = true
  return ''
}

export function undoTidyBatch(state, batchId) {
  const batch = state.tidyBatches.find(b => b.id === batchId)
  if (!batch || batch.undone) return ''
  const list = batch.scope === 'team'
    ? state.memories.team
    : (batch.scope === 'group' ? (state.memories.groups[batch.targetId] ??= []) : (state.memories.bots[batch.targetId] ??= []))
  for (const item of batch.removed ?? []) {
    if (!list.some(e => e.id === item.id)) list.push(item)
  }
  batch.undone = true
  return ''
}

export function readOwnChat(state, botId, query = '') {
  const thread = state.threads?.bots?.[botId]
  if (!thread) return []
  const q = String(query ?? '').trim().toLowerCase()
  const parts = [
    ...(thread.segments ?? []).map((seg, idx) => ({ part: idx + 1, sessionId: seg.sessionId, note: seg.note, current: false })),
    { part: (thread.segments ?? []).length + 1, sessionId: thread.sessionId, note: '当前分段', current: true },
  ]
  const hits = []
  for (const p of parts) {
    const msgs = state.messages?.[p.sessionId] ?? []
    msgs.forEach((msg, index) => {
      if (!q || msg.text.toLowerCase().includes(q) || msg.author.toLowerCase().includes(q)) {
        const around = msgs.slice(Math.max(0, index - 1), Math.min(msgs.length, index + 2)).map(m => `${m.author}: ${m.text}`)
        hits.push({ part: p.part, sessionId: p.sessionId, current: p.current, text: msg.text, time: msg.time, around })
      }
    })
  }
  return hits
}

function normalizePath(p) {
  const raw = String(p ?? '').replace(/\\/g, '/').trim()
  if (!raw) return ''
  const stack = []
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!raw.startsWith('/')) {
        stack.push('..')
      }
      continue
    }
    stack.push(seg)
  }
  return stack.length ? stack.join('/') : '.'
}

function pathsOverlap(a, b) {
  const pa = normalizePath(a)
  const pb = normalizePath(b)
  if (!pa || !pb) return false
  if (pa === '.' || pb === '.') return true
  return pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`)
}

function hasOverlapPath(state, candidateDir, selfBotId) {
  for (const bot of Object.values(state.bots ?? {})) {
    if (bot.id === selfBotId) continue
    if (pathsOverlap(candidateDir, bot.workDir)) return true
    if ((bot.extraDirs ?? []).some(d => pathsOverlap(candidateDir, d))) return true
  }
  for (const room of Object.values(state.rooms ?? {})) {
    if (pathsOverlap(candidateDir, room.workDir)) return true
    if ((room.extraDirs ?? []).some(d => pathsOverlap(candidateDir, d))) return true
  }
  for (const arch of state.privateArchives ?? []) {
    if (pathsOverlap(candidateDir, arch.workDir)) return true
  }
  return false
}

function hasPrivateOverlap(state, candidateDirs, selfBotId) {
  const dirs = (Array.isArray(candidateDirs) ? candidateDirs : [candidateDirs]).filter(Boolean)
  for (const dir of dirs) {
    for (const bot of Object.values(state.bots ?? {})) {
      if (bot.id === selfBotId || !bot.private) continue
      if (pathsOverlap(dir, bot.workDir)) return true
      if ((bot.extraDirs ?? []).some(d => pathsOverlap(dir, d))) return true
    }
    for (const arch of state.privateArchives ?? []) {
      if (pathsOverlap(dir, arch.workDir)) return true
    }
  }
  return false
}

export function getPrivacyBlocker(state, botId) {
  const botsById = state.botsById ?? state.bots ?? {}
  const bot = botsById[botId]
  if (!bot || bot.private) return ''
  if (isMainBot(state, botId)) return 'Main Bot 不可设为隐私 Bot。'
  const rooms = Array.isArray(state.rooms) ? state.rooms : Object.values(state.rooms ?? {})
  if (rooms.some(room => Array.isArray(room?.members) && room.members.includes(botId))) {
    return '群聊成员不可设为隐私 Bot，请先移出群聊。'
  }
  if (Array.isArray(bot.extraDirs) && bot.extraDirs.length > 0) {
    return '隐私 Bot 不能配置额外可读目录，请先移除附加目录。'
  }
  if (!String(bot.workDir ?? '').trim()) {
    return '隐私 Bot 必须指定独占工作目录。'
  }
  if (hasOverlapPath(state, bot.workDir, botId)) {
    return `当前目录「${bot.workDir}」与其他 Bot 或归档保护目录重叠，请先指定独占目录。`
  }
  return ''
}

export function togglePrivacy(state, botId) {
  const bot = state.bots?.[botId]
  if (!bot) return '找不到指定 Bot。'
  if (!bot.private) {
    const blocker = getPrivacyBlocker(state, botId)
    if (blocker) return blocker
    bot.private = true
    bot.extraDirs = []
    bot.sectionId = 'private-team'
    return ''
  }
  bot.private = false
  const fallbackSection = (state.sections ?? []).find(s => s.id !== 'private-team')
  if (fallbackSection) {
    bot.sectionId = fallbackSection.id
  } else {
    state.sections ??= []
    state.sections.unshift({ id: 'default-team', label: '团队成员', collapsed: false })
    bot.sectionId = 'default-team'
  }
  return ''
}

export function setBotEngine(state, botId, modelId, time = '09:58') {
  const bot = state.bots?.[botId]
  const allEngines = [
    ...LOCAL_ENGINES,
    ...(state.localAgents?.profiles ?? []).map(p => ({
      id: p.route,
      effort: '',
      efforts: LOCAL_ENGINES.find(e => e.id === p.baseRoute)?.efforts ?? [],
      isLocal: true,
    })),
    ...(state.localAgents?.custom ?? []).map(c => ({ id: c.route, effort: '', efforts: [], isLocal: true })),
  ]
  const engine = allEngines.find(e => e.id === modelId)
  if (!bot || !engine) return '未知模型或 CLI 引擎。'
  const prevEngine = bot.model ?? 'default'
  bot.model = engine.id
  bot.effort = (engine.efforts?.length ?? 0) > 0 ? (engine.effort || engine.efforts[0]) : ''
  if (engine.isLocal) {
    bot.extraDirs = []
  }
  if (prevEngine !== engine.id) {
    nextPart(state, time, botId)
    state.activities.unshift({ time, text: `${bot.name} 切换引擎为 ${engine.id} 并开启新分段` })
  }
  return ''
}

export function refreshLocalAgents(state, time = '09:58') {
  state.localAgents ??= { refreshedAt: time, profiles: [], custom: [], retiredProfiles: [] }
  state.localAgents.refreshedAt = time
  for (const p of state.localAgents.profiles ?? []) {
    if (p.cliStatus === '检测中') p.cliStatus = '已登录'
  }
  state.activities.unshift({ time, text: '已刷新本地 CLI 探测状态与登录核验' })
  return ''
}

export function addLocalProfile(state, { baseRoute, name, configDir }, time = '09:58') {
  const cleanName = String(name ?? '').trim()
  const base = LOCAL_ENGINES.find(e => e.id === baseRoute && e.supportsProfiles)
  if (!base) return '仅支持隔离目录的本地 CLI 可新增环境。'
  if (!cleanName || cleanName.length > 32) return '请输入 32 字以内的环境名称。'
  state.localAgents ??= { refreshedAt: time, profiles: [], custom: [], retiredProfiles: [] }
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `env-${(state.localAgents.profiles?.length ?? 0) + 1}`
  const route = `${baseRoute}@${slug}`
  if ((state.localAgents.profiles ?? []).some(p => p.route === route) || (state.localAgents.retiredProfiles ?? []).includes(route)) {
    return `隔离环境标识 ${route} 已被占用或已停用，不可重复使用。`
  }
  const cleanDir = String(configDir ?? '').trim() || `~/.omnimux-profiles/${slug}`
  if (cleanDir === '~' || cleanDir === '/' || cleanDir === '~/.claude' || cleanDir === '~/.codex' || (state.localAgents.profiles ?? []).some(p => p.configDir === cleanDir)) {
    return '隔离配置目录不得与全局配置目录或其他环境重叠。'
  }
  state.localAgents.profiles.push({
    route,
    baseRoute,
    id: slug,
    name: cleanName,
    profileEnv: base.profileEnv,
    configDir: cleanDir,
    cliStatus: '已配置',
  })
  return ''
}

export function removeLocalProfile(state, route) {
  state.localAgents ??= { refreshedAt: '09:58', profiles: [], custom: [], retiredProfiles: [] }
  state.localAgents.profiles = (state.localAgents.profiles ?? []).filter(p => p.route !== route)
  if (!state.localAgents.retiredProfiles.includes(route)) {
    state.localAgents.retiredProfiles.push(route)
  }
  return ''
}

export function addCustomLocalAgent(state, { name, command, args = '' }) {
  const cleanName = String(name ?? '').trim()
  const cleanCmd = String(command ?? '').trim()
  if (!cleanName || cleanName.length > 40) return '请输入 40 字以内的智能体名称。'
  if (!cleanCmd || /\s/.test(cleanCmd)) return '请输入不含空格的命令或可执行路径。'
  state.localAgents ??= { refreshedAt: '09:58', profiles: [], custom: [], retiredProfiles: [] }
  const idx = (state.localAgents.custom?.length ?? 0) + 2
  const id = `agent-custom-${idx}`
  state.localAgents.custom.push({
    id,
    route: `local-acp-custom-${idx}`,
    name: cleanName,
    command: cleanCmd,
    args: String(args ?? '').trim(),
  })
  return ''
}

export function removeCustomLocalAgent(state, id) {
  state.localAgents ??= { refreshedAt: '09:58', profiles: [], custom: [], retiredProfiles: [] }
  state.localAgents.custom = (state.localAgents.custom ?? []).filter(c => c.id !== id)
  return ''
}

export function deleteBot(state, botId, time = '09:59') {
  const bot = state.bots?.[botId]
  if (!bot) return '找不到指定 Bot。'
  const remainingMains = (state.mainBotIds ?? []).filter(id => id !== botId && state.bots?.[id] && !state.bots[id].private)
  if (isMainBot(state, botId) && Object.keys(state.bots).length > 1 && remainingMains.length === 0) {
    return '删除 Main Bot 前请先指定其他非隐私 Bot 为 Main Bot。'
  }
  if (bot.private) {
    const thread = state.threads?.bots?.[botId]
    const sessionIds = [
      ...(thread?.segments ?? []).map(s => s.sessionId),
      ...(thread?.sessionId ? [thread.sessionId] : []),
    ]
    state.privateArchives.unshift({
      id: `arch-${state.privateArchives.length + 1}`,
      botName: bot.name,
      workDir: bot.workDir,
      sessionIds,
      deletedAt: time,
    })
  }
  delete state.bots[botId]
  delete state.threads.bots[botId]
  state.mainBotIds = (state.mainBotIds ?? []).filter(id => id !== botId)
  for (const room of Object.values(state.rooms ?? {})) {
    room.members = room.members.filter(id => id !== botId)
  }
  if (Object.keys(state.bots).length === 0) {
    state.variant = 'empty'
    state.selectedId = state.lastProject || 'checklist'
  } else {
    const nextNode = nodesOf(state).find(n => n.kind === 'home') ?? nodesOf(state)[0]
    state.selectedId = nextNode?.id ?? 'checklist'
  }
  state.activities.unshift({ time, text: `已删除 ${bot.name}${bot.private ? '（目录已保留在隐私档案保护）' : ''}` })
  return ''
}

export function releasePrivateArchive(state, archiveId, confirmed = false) {
  if (!confirmed) return '需要二次确认才能解除隐私目录保护。'
  state.privateArchives = (state.privateArchives ?? []).filter(a => a.id !== archiveId)
  return ''
}
