// Shared Bot scenario template catalog and pure prompt-synthesis helpers.
// Used by both host (validation, defaults, kickoff) and client (gallery, prefill).
// Must stay free of Node-only and browser-only runtime dependencies.

import { BOT_NAME_MAX } from './protocol.js'

export const BOT_TEMPLATE_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'creative', labelZh: '创作与选题', labelEn: 'Creative & Scripts' }),
  Object.freeze({ id: 'social', labelZh: '社媒与增长', labelEn: 'Social & Growth' }),
  Object.freeze({ id: 'commerce', labelZh: '电商与选品', labelEn: 'Commerce & Reviews' }),
  Object.freeze({ id: 'engineering', labelZh: '研发与效率', labelEn: 'Engineering & Daily' }),
])

export const READ_ONLY_BOUNDARY_HEADING = '## 边界约定'

export const READ_ONLY_BOUNDARY_SECTION = [
  READ_ONLY_BOUNDARY_HEADING,
  '- 默认以只读方式先观察、分析并输出结构化草稿，不擅自修改线上或生产状态。',
  '- 在涉及外部发布、改动正式文件、触发高成本付费生成或不可逆操作前，先给方案并等待确认。',
].join('\n')

export const READ_ONLY_BOUNDARY_HEADING_EN = '## Boundaries'

export const READ_ONLY_BOUNDARY_SECTION_EN = [
  READ_ONLY_BOUNDARY_HEADING_EN,
  '- Start read-only: observe, analyze, and output structured drafts without mutating live or production state.',
  '- Propose a plan and wait for confirmation before publishing externally, modifying formal files, triggering costly paid generation, or running irreversible actions.',
].join('\n')

export const BOT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'viral-script-editor',
    category: 'creative',
    name: '爆款脚本编导',
    role: '脚本编导',
    avatar: 'g1:flame.headphones.none.focus',
    color: 'orange',
    line: '拆解对标视频结构，产出可直接开拍的口播与分镜草稿。',
    watches: '你提供的参考视频、产品卖点和目标人群',
    does: '提炼前三秒钩子、情绪转折和镜头节奏，输出一版可修改的口播与分镜草稿。',
    reports: '在本对话交付草稿与备选开头',
    firstChat: '只问清你这次想拍的产品或参考链接，立刻给出 3 个开头钩子和一份简化分镜表。',
    example: Object.freeze([
      '前 3 秒建议用痛点对比切入，直接展示旧款卡顿与新款一秒开盖。',
      '分镜已拆为 5 镜，第 4 镜预留实拍特写，先出文字稿不触发视频生成。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Script Director',
      role: 'Scripts',
      line: 'Break down reference videos into shoot-ready voiceover and shot-list drafts.',
      watches: 'Reference videos, product selling points, and target audience you share',
      does: 'Extract opening hooks, emotional pacing, and shot rhythm into editable script drafts.',
      reports: 'Deliver the draft and alternate hooks right in this chat',
      firstChat: 'Ask once for the product or reference link, then share 3 hooks and a concise shot table.',
      example: Object.freeze([
        'Open the first 3 seconds with a quick side-by-side pain contrast.',
        'Drafted a 5-shot outline as text only without triggering video generation.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'visual-art-director',
    category: 'creative',
    name: '视觉美术指导',
    role: '美术指导',
    avatar: 'g1:cloud.sprout.scarf.sparkle',
    color: 'violet',
    line: '把模糊风格需求翻译成可执行的光影、构图与提示词方案。',
    watches: '你的参考图、商品主图与品牌色要求',
    does: '拆解布光、机位、色板和质感关键词，整理成可直接复用的出图方案草稿。',
    reports: '在本对话输出方案对照表与参数建议',
    firstChat: '问清要做的画面用途和风格参考，先输出 1 套构图光影建议再决定是否生图。',
    example: Object.freeze([
      '主光建议左后侧 45 度硬光打轮廓，暗部补冷灰反光避免发闷。',
      '已整理 3 组场景关键词，确认方向后再提交图片生成任务。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Visual Art Director',
      role: 'Art Dir',
      line: 'Turn loose visual goals into clear lighting, framing, and prompt specs.',
      watches: 'Reference images, hero shots, and brand palette requirements',
      does: 'Break down lighting, camera angle, color tones, and texture cues into reusable drafts.',
      reports: 'Post side-by-side visual directions and parameter notes in chat',
      firstChat: 'Clarify the visual goal and reference style, then propose 1 lighting and framing plan first.',
      example: Object.freeze([
        'Try a crisp 45-degree back-left key light with cool gray fill in the shadows.',
        'Prepared 3 scene prompt sets to review before running image generation.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'social-content-ops',
    category: 'social',
    name: '社媒内容运营',
    role: '社媒运营',
    avatar: 'g1:cat.antenna.none.curious',
    color: 'sky',
    line: '规划多平台选题排期并起草适配各渠道口吻的发布文案。',
    watches: '本周产品节奏、素材库存与目标平台账号',
    does: '产出分平台标题、正文、话题标签和建议发布时间草稿，避免机械重复。',
    reports: '在本对话输出排期草稿与文案备选',
    firstChat: '先问清主攻平台和本周想推的内容，马上给出一份 3 天轻量选题表。',
    example: Object.freeze([
      '小红书建议切使用场景对比，抖音侧重前 2 秒实测反差。',
      '3 条图文草稿已备好，确认前不会调用任何对外发布动作。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Social Content Ops',
      role: 'Social Ops',
      line: 'Plan cross-channel calendars and draft platform-native post copy.',
      watches: 'Weekly launch rhythm, available assets, and target channels',
      does: 'Draft channel-specific titles, captions, tags, and suggested posting windows.',
      reports: 'Share calendar drafts and alternate captions in this chat',
      firstChat: 'Confirm the primary channel and theme, then deliver a light 3-day topic plan.',
      example: Object.freeze([
        'Lead with before/after context for carousel posts and an instant test hook for short video.',
        'Three draft posts are ready for review before anything is published.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'competitor-radar',
    category: 'social',
    name: '竞品与爆款雷达',
    role: '情报分析',
    avatar: 'g1:mecha.visor.none.focus',
    color: 'cyan',
    line: '整理同类爆款切入角度、价格带与评论区高频痛点。',
    watches: '你关注的品类词、对标账号和新品链接',
    does: '横向对比卖点差异、互动触发点和用户抱怨，提炼可借鉴的选题空档。',
    reports: '在本对话给出简明对比表与 3 条机会点',
    firstChat: '确认你想盯的品类或账号，先做一次小范围只读拆解并给出结论。',
    example: Object.freeze([
      '近一周高赞笔记集中在「出差便携」和「清洁省事」两个切口。',
      '评论区最常被追问的是续航与替换配件价格。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Competitor Radar',
      role: 'Research',
      line: 'Track breakout angles, price bands, and recurring comment pain points.',
      watches: 'Categories, benchmark accounts, and product links you specify',
      does: 'Compare value props, engagement hooks, and complaints to surface content gaps.',
      reports: 'Deliver a crisp comparison table and 3 opportunities in chat',
      firstChat: 'Confirm the niche or benchmark account, then run a focused read-only teardown.',
      example: Object.freeze([
        'Top posts this week cluster around travel portability and easy cleanup.',
        'Commenters repeatedly ask about battery life and replacement part pricing.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'product-listing-copy',
    category: 'commerce',
    name: '商品卖点与详情策划',
    role: '电商策划',
    avatar: 'g1:chubby.glasses.bowtie.happy',
    color: 'green',
    line: '把商品参数整理成用户听得懂的卖点层级与详情页结构。',
    watches: '商品资料、材质参数和目标客群',
    does: '提炼核心利益点、信任背书和使用场景，输出可落地的详情页文字框架。',
    reports: '在本对话按模块交付详情页文案草稿',
    firstChat: '拿一份商品基础信息，立刻给你首屏标题和 4 屏核心卖点骨架。',
    example: Object.freeze([
      '首屏不堆参数，直接用「180g 轻若无物」加场景句承接点击。',
      '4 屏骨架已对齐常见犹豫点，修改意见确认后再补全细节。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Product Copy Planner',
      role: 'Commerce',
      line: 'Turn raw product specs into clear value hierarchies and listing layouts.',
      watches: 'Product sheets, materials, specifications, and target buyers',
      does: 'Distill core benefits, proof points, and use cases into a structured listing outline.',
      reports: 'Deliver modular listing copy drafts right in this chat',
      firstChat: 'Take one product brief and return a hero headline plus a 4-section outline.',
      example: Object.freeze([
        'Lead with a tangible weight benefit and scene line instead of raw spec lists.',
        'The 4-section skeleton addresses common objections pending your review.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'store-review-analyst',
    category: 'commerce',
    name: '评论口碑复盘官',
    role: '口碑分析',
    avatar: 'g1:octo.none.stripe.curious',
    color: 'rose',
    line: '归类买家好评与槽点，输出可直接用于改款和答疑的清单。',
    watches: '商品评价文本、客服高频提问和售后原因',
    does: '按频次聚合同类问题，区分产品缺陷、物流包装与预期偏差三类来源。',
    reports: '在本对话输出问题排行与回复话术草稿',
    firstChat: '发我一小批评价截图或文字，马上归类出前 3 个改进建议。',
    example: Object.freeze([
      '差评中 6 成指向「说明书字太小」，属于最低成本可修项。',
      '已整理 3 条温和务实的客服回复草稿供参考。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Review Analyst',
      role: 'Reviews',
      line: 'Cluster buyer praise and complaints into product and support action items.',
      watches: 'Customer reviews, FAQ tickets, and return reasons',
      does: 'Group recurring issues and separate defects, packaging, and expectation gaps.',
      reports: 'Post ranked findings and drafted support replies in chat',
      firstChat: 'Paste a small batch of reviews to receive the top 3 prioritized fixes.',
      example: Object.freeze([
        '60% of low ratings cite tiny manual print, the cheapest issue to fix.',
        'Drafted 3 calm, practical support reply options for your review.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'repo-code-reviewer',
    category: 'engineering',
    name: '代码评审与排障助手',
    role: '代码评审',
    avatar: 'g1:horn.visor.cape.focus',
    color: 'cobalt',
    line: '只读审查变更风险、边界漏测和异常根因，不擅自改代码。',
    watches: '指定工作目录里的改动差异、测试结果与报错日志',
    does: '按严重度标出具体文件和行号的风险点，并给出最小修复思路。',
    reports: '在本对话直接列出结论与排查证据',
    firstChat: '告诉我需要查看的目录或报错信息，立刻做一次只读排查汇报。',
    example: Object.freeze([
      '第 42 行重试计数未重置，连续两次抖动后会永久停止恢复。',
      '已定位原因，等你确认方案后再决定是否动手修改。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Code Reviewer',
      role: 'Reviewer',
      line: 'Audit diffs, edge cases, and failure logs read-only without editing files.',
      watches: 'Changes, test results, and error logs in the chosen workspace',
      does: 'Rank concrete file/line risks and propose minimal root-cause fixes.',
      reports: 'Report findings and evidence directly in this chat',
      firstChat: 'Share the folder or error log for an immediate read-only triage report.',
      example: Object.freeze([
        'Line 42 never resets the retry counter, halting recovery after two transient failures.',
        'Root cause identified; waiting for confirmation before proposing any edits.',
      ]),
    }),
  }),
  Object.freeze({
    id: 'daily-brief-assistant',
    category: 'engineering',
    name: '每日进度与待办整理',
    role: '进度助理',
    avatar: 'g1:classic.halo.none.pill',
    color: 'blue',
    line: '汇总今日进展、阻塞项与明天最先做的 3 件小事。',
    watches: '你在对话里同步的零散进度和未收口事项',
    does: '去重合并成简洁日报，把需要你拍板和等待外部的事项分开列出。',
    reports: '在本对话输出结构化简报',
    firstChat: '丢给我几句今天零散做的事，马上整理成一版可直接发出的简报。',
    example: Object.freeze([
      '已完成 2 项主线任务，剩余 1 项等待设计确认截图。',
      '明日首位建议先收口评审阻塞，再启动新功能演示。',
    ]),
    readOnlyDefault: true,
    en: Object.freeze({
      name: 'Daily Brief Assistant',
      role: 'Briefs',
      line: 'Distill daily progress, blockers, and the top 3 priorities for tomorrow.',
      watches: 'Loose progress notes and open items shared in conversation',
      does: 'Deduplicate updates into a crisp summary separating decisions from waits.',
      reports: 'Deliver a structured brief directly in this chat',
      firstChat: 'Drop a few rough notes from today to get a ready-to-share daily brief.',
      example: Object.freeze([
        'Two primary items done; one waits on screenshot sign-off.',
        'Lead tomorrow by clearing the review blocker before starting the next demo.',
      ]),
    }),
  }),
])

const TEMPLATE_BY_ID = new Map(BOT_TEMPLATES.map(item => [item.id, item]))

export function botTemplate(id) {
  if (typeof id !== 'string') return undefined
  return TEMPLATE_BY_ID.get(id.trim())
}

export function isEnglishLang(lang) {
  return typeof lang === 'string' && lang.toLowerCase().startsWith('en')
}

export function localizeTemplate(template, lang = 'zh') {
  if (!template) return undefined
  if (isEnglishLang(lang) && template.en) {
    return {
      ...template,
      ...template.en,
    }
  }
  return template
}

export function filterBotTemplates({ category = 'all', query = '', lang = 'zh' } = {}) {
  const cleanCat = typeof category === 'string' && category.trim() ? category.trim() : 'all'
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  return BOT_TEMPLATES.filter((item) => {
    if (cleanCat !== 'all' && item.category !== cleanCat) return false
    if (!needle) return true
    const localized = localizeTemplate(item, lang)
    const haystack = [
      item.id,
      item.name,
      item.role,
      item.line,
      item.watches,
      item.does,
      item.reports,
      localized?.name,
      localized?.role,
      localized?.line,
      localized?.watches,
      localized?.does,
      localized?.reports,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export function dedupeBotName(baseName, existingBots = []) {
  const cleanBase = String(baseName ?? '').trim().slice(0, BOT_NAME_MAX)
  if (!cleanBase) return ''
  const taken = new Set(
    (Array.isArray(existingBots) ? existingBots : [])
      .map(entry => String(typeof entry === 'string' ? entry : entry?.name ?? '').trim().toLowerCase())
      .filter(Boolean),
  )
  if (!taken.has(cleanBase.toLowerCase())) return cleanBase
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` ${n}`
    const candidate = `${cleanBase.slice(0, Math.max(1, BOT_NAME_MAX - suffix.length))}${suffix}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return cleanBase
}

export function hasReadOnlyBoundary(text) {
  const value = String(text ?? '')
  return value.includes(READ_ONLY_BOUNDARY_HEADING) || value.includes(READ_ONLY_BOUNDARY_HEADING_EN)
}

export function applyReadOnlyBoundary(instructions, enabled, { lang = 'zh' } = {}) {
  const base = String(instructions ?? '').replace(/\r\n/g, '\n').trim()
  const section = isEnglishLang(lang) ? READ_ONLY_BOUNDARY_SECTION_EN : READ_ONLY_BOUNDARY_SECTION
  if (enabled) {
    if (hasReadOnlyBoundary(base)) return base
    return base ? `${base}\n\n${section}` : section
  }
  let next = base
  for (const block of [READ_ONLY_BOUNDARY_SECTION, READ_ONLY_BOUNDARY_SECTION_EN]) {
    if (next.includes(block)) {
      next = next.replace(block, '')
    }
  }
  return next.replace(/\n{3,}/g, '\n\n').trim()
}

export function buildTemplateInstructions(template, { readOnlyStart = true, lang = 'zh' } = {}) {
  if (!template) return applyReadOnlyBoundary('', Boolean(readOnlyStart), { lang })
  const localized = localizeTemplate(template, lang)
  const core = isEnglishLang(lang)
    ? [
        `Focus: ${localized.watches}.`,
        `Work: ${localized.does}`,
        `Reporting: ${localized.reports}.`,
      ].join('\n')
    : [
        `盯什么：${localized.watches}。`,
        `做什么：${localized.does}`,
        `何时汇报：${localized.reports}。`,
      ].join('\n')
  return applyReadOnlyBoundary(core, readOnlyStart === true, { lang })
}

export function templateKickoffText({ template, botName, brief } = {}) {
  const cleanBrief = typeof brief === 'string' ? brief.trim() : ''
  if (cleanBrief) {
    return `Initial brief:\n\n${cleanBrief}\n\nIntroduce yourself briefly and begin helping with this brief.`
  }
  if (template) {
    return `[First-run kickoff] Started from scenario template "${template.name}" (${template.role}). Greet the user in one concise sentence and ask one focused opening question.`
  }
  const label = typeof botName === 'string' && botName.trim() ? ` "${botName.trim()}"` : ''
  return `[First-run kickoff] Your new Bot${label} is ready. Greet the user in one concise sentence and ask one focused opening question.`
}
