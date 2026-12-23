import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateAppSocialPlan } from '../../catalog/skills/app-social-video/scripts/validate_app_social_plan.mjs'
import { resolveDomainsForSkill } from '../../../omnimux/src/tools/domains.js'
import {
  CONCRETE_TOOL_REF_RE,
  NON_TOOL_IDENTIFIERS,
  collectRegisteredRuntimeTools,
} from '../../../../scripts/verify-skill-hygiene.mjs'
import {
  MAX_SKILL_BYTES,
  MAX_SKILL_LINES,
} from '../../../../scripts/verify-skill-quality.mjs'

const MARKET_ROOT = resolve(fileURLToPath(import.meta.url), '../../..')
const PLUGINS_ROOT = resolve(MARKET_ROOT, '../..')
const SKILL_DIR = join(MARKET_ROOT, 'catalog/skills/app-social-video')
const VALIDATOR_PATH = join(SKILL_DIR, 'scripts/validate_app_social_plan.mjs')
const MIDDLE_DOT = '\u00b7'

function makeVideoPlan(overrides = {}) {
  return {
    schemaVersion: '1.0',
    mode: 'social-video',
    productionTier: 'faceless',
    distributionChannel: 'tiktok-organic',
    language: 'zh',
    aspectRatio: '9:16',
    title: 'SnapMeal 热量扫描冷启动短视频',
    app: {
      name: 'SnapMeal',
      brand: 'SnapMeal Studio',
      category: '健康饮食',
      monetizationModel: 'trial-subscription',
      realUiAssets: ['assets/snapmeal-scan-home.png', 'assets/snapmeal-result.mp4'],
      forbiddenClaims: ['根治糖尿病', '包瘦十斤'],
    },
    visualPayoff2s: '对准便当盒拍照，1.5 秒内屏幕标出米饭与鸡胸肉估算热量卡',
    benchmarks: [
      {
        id: 'bm-01',
        platform: 'tiktok',
        sourceUrl: 'https://example.com/tiktok/1001',
        plays: 240000,
        likeRatePct: 2.8,
        boostSuspected: false,
        borrowedCraft: '0.8 秒先展示识别结果页再倒切手指点击拍照键',
      },
      {
        id: 'bm-02',
        platform: 'instagram',
        sourceUrl: 'https://example.com/reels/2002',
        plays: 180000,
        likeRatePct: 0.3,
        boostSuspected: true,
        borrowedCraft: '单屏只突出 1 个数字卡减少阅读负担',
        trapWarning: '赞播比低于 0.5%，疑似付费助推，仅借构图骨架，不把总播放当自然冷启动预期',
      },
    ],
    evidence: [
      {
        id: 'ev-01',
        claim: '实测从打开相机到弹出营养成分卡片约 2 秒',
        source: '真机录屏 assets/snapmeal-result.mp4 时间码',
        verified: true,
      },
      {
        id: 'ev-02',
        claim: '支持 7 天试用后按月订阅，可在系统设置取消',
        source: 'App Store 产品内购配置表',
        verified: true,
      },
    ],
    hooks: [
      {
        id: 'hook-01',
        angle: 'friction-contrast',
        durationSec: 2.5,
        visualHook: '手写算热量便签摊满桌面，随后硬切手机对焦界面',
        overlayText: '还在逐克搜食材？',
        speechText: '还在逐克搜热量？',
        showsDenseAppUi: false,
        uiFidelity: 'none',
        hasVisibleLipSync: false,
        forbidMouthMovement: true,
        videoPrompt: 'Overhead desk shot of notebook messy with food notes, crisp natural light, no talking, mouth closed',
        evidenceIds: [],
      },
      {
        id: 'hook-02',
        angle: 'payoff-first',
        durationSec: 2.0,
        visualHook: '首帧直接放大真实识别结果卡片弹出瞬间',
        overlayText: '拍一张直接出明细',
        speechText: '拍一下就能看清。',
        showsDenseAppUi: true,
        uiFidelity: 'motion-code-ui',
        evidenceIds: ['ev-01'],
      },
      {
        id: 'hook-03',
        angle: 'common-mistake',
        durationSec: 3.0,
        visualHook: '手指连续在多个旧表格页面来回切换的轻实拍片段',
        overlayText: '记饮食别再填长表',
        speechText: '记一顿饭其实不用填表。',
        showsDenseAppUi: true,
        uiFidelity: 'real-screen-recording',
        evidenceIds: ['ev-01'],
      },
    ],
    coreDemoShots: [
      {
        shotId: 'demo-01',
        durationSec: 4.0,
        action: '打开拍照页对准便当盒轻点快门',
        showsDenseAppUi: true,
        uiFidelity: 'real-screen-recording',
        isPayoffShot: true,
        overlayText: '实机录屏演示',
        speechText: '打开相机对准午餐拍一张。',
        evidenceIds: ['ev-01'],
      },
      {
        shotId: 'demo-02',
        durationSec: 5.0,
        action: '60fps 局部推镜高亮热量明细卡与估算标签',
        showsDenseAppUi: true,
        uiFidelity: 'motion-code-ui',
        overlayText: '估算参考，支持手动微调',
        speechText: '几秒就列出食材和热量估算。',
        evidenceIds: ['ev-01'],
      },
      {
        shotId: 'demo-03',
        durationSec: 3.5,
        action: '切回真实设置页说明试用与订阅规则',
        showsDenseAppUi: true,
        uiFidelity: 'real-screenshot-overlay',
        overlayText: '含试用与订阅，随时可取消',
        speechText: '支持试用后再决定是否订阅。',
        evidenceIds: ['ev-02'],
      },
    ],
    visualPayoffAtSec: 1.5,
    closingCta: '想试拍一顿午餐，可以在商店搜 SnapMeal 查看详情。',
    canvasPlan: {
      workspaceTitle: 'SnapMeal 社媒短视频画布',
      maxParallel: 4,
      maxPoints: 80,
      pilotHookId: 'hook-01',
    },
    clipPlan: {
      useMotionCodeUi: true,
      exportConfirmed: false,
      loudnessTargetLufs: -14,
      deliverCleanVariant: true,
    },
    ...overrides,
  }
}

function makeCarouselPlan(overrides = {}) {
  return {
    schemaVersion: '1.0',
    mode: 'launch-carousel',
    productionTier: 'faceless',
    distributionChannel: 'xiaohongshu',
    language: 'zh',
    aspectRatio: '3:4',
    title: '减脂餐估算 5 个实用习惯图文轮播',
    app: {
      name: 'SnapMeal',
      brand: 'SnapMeal Studio',
      category: '健康饮食',
      monetizationModel: 'freemium',
      realUiAssets: ['assets/snapmeal-result.png'],
      forbiddenClaims: ['治愈肥胖'],
    },
    visualPayoff2s: '第 4 页展示一张便当拍照后的拆解结果截图对比',
    benchmarks: [
      {
        id: 'bm-c1',
        platform: 'xiaohongshu',
        sourceUrl: 'https://example.com/xhs/3001',
        plays: 95000,
        likeRatePct: 3.6,
        boostSuspected: false,
        borrowedCraft: '前 2 页纯痛点清单引发收藏，第 4 页才自然亮出工具截图',
      },
      {
        id: 'bm-c2',
        platform: 'tiktok',
        sourceUrl: 'https://example.com/tiktok/3002',
        plays: 120000,
        likeRatePct: 2.1,
        boostSuspected: false,
        borrowedCraft: '第 6 页提供可保存速查卡明显拉高收藏比',
      },
    ],
    evidence: [
      {
        id: 'ev-c1',
        claim: '基础拍照识别支持每日免费次数，进阶统计需订阅',
        source: '应用定价说明页',
        verified: true,
      },
    ],
    carousel: {
      appFirstEntrySlide: 4,
      saveOrShareTrigger: '第 6 页提供一张可保存的日常餐盘分量速查表',
      slides: [
        { slideNumber: 1, role: 'cover-hook', headline: '外卖减脂总估错？先避开这 3 个误区', showsApp: false, uiFidelity: 'none' },
        { slideNumber: 2, role: 'pain-point', headline: '只看主食不看酱汁，误差往往最大', showsApp: false, uiFidelity: 'none' },
        { slideNumber: 3, role: 'method', headline: '用拳头与手掌粗估碳水、蛋白与油脂', showsApp: false, uiFidelity: 'none' },
        { slideNumber: 4, role: 'tool-entry', headline: '懒得手算时我改用 SnapMeal 辅助核对', body: '实拍午餐截图展示基础识别功能', showsApp: true, showsDenseAppUi: true, uiFidelity: 'real-screenshot-overlay', evidenceIds: ['ev-c1'] },
        { slideNumber: 5, role: 'proof-caveat', headline: '记住估算不是称重，酱料记得手动补', showsApp: true, showsDenseAppUi: true, uiFidelity: 'real-screenshot-overlay', evidenceIds: ['ev-c1'] },
        { slideNumber: 6, role: 'summary-save', headline: '保存这张日常餐盘速查卡，明天点餐直接看', showsApp: false, uiFidelity: 'none' },
      ],
    },
    canvasPlan: {
      workspaceTitle: 'SnapMeal 启动轮播',
      maxParallel: 3,
    },
    clipPlan: {
      useMotionCodeUi: false,
      exportConfirmed: false,
      loudnessTargetLufs: -14,
    },
    ...overrides,
  }
}

function runCli(plan) {
  const dir = mkdtempSync(join(tmpdir(), 'app-social-video-test-'))
  try {
    const file = join(dir, 'plan.json')
    writeFileSync(file, JSON.stringify(plan, null, 2), 'utf8')
    return spawnSync(process.execPath, [VALIDATOR_PATH, '--plan', file, '--json'], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('app-social-video: 技能包资产完备、长度合规、零中点与零外部泄露', () => {
  const skillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  const lineCount = skillMd.split(/\r?\n/).length
  const byteSize = Buffer.byteLength(skillMd, 'utf8')
  assert.ok(lineCount <= MAX_SKILL_LINES, `SKILL.md 行数 ${lineCount} 超过上限 ${MAX_SKILL_LINES}`)
  assert.ok(byteSize <= MAX_SKILL_BYTES, `SKILL.md 字节数 ${byteSize} 超过上限 ${MAX_SKILL_BYTES}`)
  assert.ok(lineCount <= 100, `SKILL.md 行数 ${lineCount} 超出目标 100 行`)

  const meta = readFileSync(join(SKILL_DIR, 'meta.yaml'), 'utf8')
  assert.match(meta, /origin:\s*first-party/)
  assert.match(meta, /license:\s*MIT/)
  assert.match(meta, /owner:\s*omnimux-market/)

  const schema = JSON.parse(readFileSync(join(SKILL_DIR, 'schemas/app-social-video-plan.schema.json'), 'utf8'))
  assert.deepEqual(schema.properties.mode.enum, ['social-video', 'evergreen-paid', 'launch-carousel'])

  const refFiles = readdirSync(join(SKILL_DIR, 'references')).sort()
  assert.deepEqual(refFiles, [
    '01-app-brief-and-paywall-truth.md',
    '02-benchmark-and-boost-audit.md',
    '03-modular-hooks-and-carousel-spec.md',
    '04-canvas-dag-and-ui-motion.md',
    '05-clip-assembly-qa-and-growth.md',
    'desktop-runtime-binding.md',
  ])

  const allDocs = [skillMd, meta, ...refFiles.map((f) => readFileSync(join(SKILL_DIR, 'references', f), 'utf8'))]
  for (const content of allDocs) {
    assert.equal(content.includes(MIDDLE_DOT), false, '文档正文不得包含中点分隔符')
    assert.doesNotMatch(content, /stringers\.io|STRINGERS_API_KEY|WorkBuddy|\/Users\/|~\/\.claude|~\/\.codex|hypit|salpx/i)
  }
  for (const f of refFiles) {
    assert.ok(skillMd.includes(`references/${f}`), `SKILL.md 必须引用 references/${f}`)
  }
})

test('app-social-video: SKILL.md 与全部 references 引用工具均真实注册', () => {
  const registered = collectRegisteredRuntimeTools(PLUGINS_ROOT)
  const refFiles = readdirSync(join(SKILL_DIR, 'references'))
  const texts = [
    readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8'),
    ...refFiles.map((f) => readFileSync(join(SKILL_DIR, 'references', f), 'utf8')),
  ]
  const unknown = new Set()
  for (const text of texts) {
    CONCRETE_TOOL_REF_RE.lastIndex = 0
    for (const m of text.matchAll(CONCRETE_TOOL_REF_RE)) {
      const token = m[1]
      if (NON_TOOL_IDENTIFIERS.has(token)) continue
      if (!registered.has(token)) unknown.add(token)
    }
  }
  assert.deepEqual([...unknown], [], `发现未在运行时注册的工具引用: ${[...unknown].join(', ')}`)
})

test('app-social-video: 目录登记、推荐清单、精选快照、工具域映射与跨技能分工一致', () => {
  const catalog = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/index.json'), 'utf8'))
  const rec = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/skill-recommendations.json'), 'utf8'))
  const snapshot = JSON.parse(readFileSync(resolve(PLUGINS_ROOT, 'packages/client-shared/src/skills/featured-skills.json'), 'utf8'))

  const item = catalog.items.find((i) => i.id === 'sk-omx-app-social-video')
  assert.ok(item, 'catalog/index.json 必须包含 sk-omx-app-social-video')
  assert.equal(item.skill, 'app-social-video')
  assert.equal(item.scenario, 'scene-video')
  assert.equal(item.origin, 'first-party')
  assert.equal(item.license, 'MIT')
  assert.equal(item.owner, 'omnimux-market')
  assert.equal(item.recommended, true)
  assert.equal(item.isHot, false)
  assert.equal(item.isNew, false)
  assert.equal(item.badge, '')

  assert.ok(rec.featuredSkills.includes('sk-omx-app-social-video'))
  assert.ok(snapshot.skills.some((s) => s.id === 'sk-omx-app-social-video'))
  assert.equal(snapshot.skills.filter((s) => s.isHot).length, 5)
  assert.equal(snapshot.skills.filter((s) => s.isNew).length, 5)

  assert.deepEqual(
    resolveDomainsForSkill('app-social-video'),
    ['products', 'assets', 'inspiration', 'workflow', 'clip', 'media_gen', 'social_data', 'analytics'],
  )

  const sellingMd = readFileSync(join(MARKET_ROOT, 'catalog/skills/create-selling-video/SKILL.md'), 'utf8')
  assert.match(sellingMd, /app-social-video/)
})

test('validate_app_social_plan: 三种合法模式与否定语境边界均通过', () => {
  const socialPlan = makeVideoPlan()
  assert.equal(validateAppSocialPlan(socialPlan).ok, true, JSON.stringify(validateAppSocialPlan(socialPlan).errors))
  assert.equal(runCli(socialPlan).status, 0)

  const paidPlan = makeVideoPlan({
    mode: 'evergreen-paid',
    distributionChannel: 'meta-paid',
    coreDemoShots: [
      ...makeVideoPlan().coreDemoShots,
      {
        shotId: 'demo-04',
        durationSec: 12.0,
        action: '补足多餐次对比演示与取消订阅路径说明',
        showsDenseAppUi: true,
        uiFidelity: 'real-screen-recording',
        overlayText: '透明订阅条款',
        speechText: '也能回看每天的记录，需要时可以在设置里取消。',
        evidenceIds: ['ev-02'],
      },
    ],
  })
  assert.equal(validateAppSocialPlan(paidPlan).ok, true, JSON.stringify(validateAppSocialPlan(paidPlan).errors))
  assert.equal(runCli(paidPlan).status, 0)

  const carouselPlan = makeCarouselPlan()
  assert.equal(validateAppSocialPlan(carouselPlan).ok, true, JSON.stringify(validateAppSocialPlan(carouselPlan).errors))
  assert.equal(runCli(carouselPlan).status, 0)

  // Negation context on hard-paywall & negative prompt must not false-positive
  const edgeOk = makeVideoPlan({
    app: { ...makeVideoPlan().app, monetizationModel: 'hard-paywall' },
  })
  edgeOk.closingCta = '本应用并非免费，支持评估后订阅。'
  edgeOk.hooks[0].videoPrompt = 'Overhead desk shot, no talking, mouth closed. NEGATIVE PROMPT: burn subtitles, 100% effective'
  edgeOk.coreDemoShots[0].speechText = '包装上没写包瘦十斤，只帮你做记录。'
  edgeOk.benchmarks = [edgeOk.benchmarks[0]]
  edgeOk.benchmarkExemptionReason = '当前品类离线环境仅检出1条有效公开样本，后续补采'
  assert.equal(validateAppSocialPlan(edgeOk).ok, true, JSON.stringify(validateAppSocialPlan(edgeOk).errors))

  // Spanish accented words & natural lowercase "Meet me" must not false-positive
  const esPlan = makeVideoPlan({
    language: 'es',
    hooks: makeVideoPlan().hooks.map((h, i) => (
      i === 0 ? { ...h, durationSec: 2.0, speechText: 'rápido nutrición corazón acción mañana' } : h
    )),
  })
  assert.equal(validateAppSocialPlan(esPlan).ok, true, JSON.stringify(validateAppSocialPlan(esPlan).errors))

  const meetPlan = makeVideoPlan()
  meetPlan.hooks[0].overlayText = 'Meet me at the gym at 6am'
  assert.equal(validateAppSocialPlan(meetPlan).ok, true, JSON.stringify(validateAppSocialPlan(meetPlan).errors))

  // Hyphenated "-free" adjectives & mid-string Avoid block must not false-positive
  const hyphenFreePlan = makeVideoPlan({
    app: { ...makeVideoPlan().app, monetizationModel: 'hard-paywall' },
  })
  hyphenFreePlan.closingCta = 'Ad-free, hands-free sugar-free meal logging.'
  hyphenFreePlan.hooks[0].videoPrompt = 'hand shot, no talking. Avoid: blur. Warm sunlight.'
  hyphenFreePlan.hooks[0].forbidMouthMovement = false
  assert.equal(validateAppSocialPlan(hyphenFreePlan).ok, true, JSON.stringify(validateAppSocialPlan(hyphenFreePlan).errors))
})

test('validate_app_social_plan: 双向证伪拦截全部 10 类缺陷与评审回归边界', () => {
  const cases = [
    {
      name: '1a. 缺少必需字段或非法枚举',
      mutate: (p) => { p.canvasPlan = { workspaceTitle: '', maxParallel: 99 } },
      code: 'schema-invalid-value',
    },
    {
      name: '1b. 未知字段与渠道模式错配',
      base: makeCarouselPlan,
      mutate: (p) => { p.distributionChannel = 'meta-paid'; p.typoField = true },
      code: 'schema-invalid-value',
    },
    {
      name: '1c. NaN 数值与非法 likeRatePct 类型',
      mutate: (p) => { p.visualPayoffAtSec = Number.NaN; p.benchmarks[0].likeRatePct = '0.1' },
      code: 'schema-invalid-value',
    },
    {
      name: '2. 未解析占位符',
      mutate: (p) => { p.title = '待补 {{appName}}' },
      code: 'unresolved-placeholder',
    },
    {
      name: '3a. 竞品样本不足且无豁免原因',
      mutate: (p) => { p.benchmarks = [p.benchmarks[0]]; delete p.benchmarkExemptionReason },
      code: 'insufficient-benchmarks',
    },
    {
      name: '3b. 疑似投流或低赞播比缺少预警',
      mutate: (p) => { p.benchmarks[1].trapWarning = '' },
      code: 'boost-trap-unacknowledged',
    },
    {
      name: '4a. 硬付费墙承诺免费',
      mutate: (p) => {
        p.app.monetizationModel = 'hard-paywall'
        p.hooks[0].speechText = '完全免费！'
      },
      code: 'paywall-promise-mismatch',
    },
    {
      name: '4b. 买断制承诺英文 free（单字「无」不得误触豁免）',
      mutate: (p) => {
        p.app.monetizationModel = 'one-time-paid'
        p.closingCta = '无广告，Download SnapMeal for free!'
      },
      code: 'paywall-promise-mismatch',
    },
    {
      name: '4c. 跨分句否定与宽泛词不得绕过付费墙检查',
      mutate: (p) => {
        p.app.monetizationModel = 'hard-paywall'
        p.closingCta = "Don't wait! 100% free today"
        p.hooks[0].speechText = '不含广告，免费使用'
      },
      code: 'paywall-promise-mismatch',
    },
    {
      name: '5a. 未核验证据引用',
      mutate: (p) => { p.evidence[0].verified = false },
      code: 'unverified-evidence-ref',
    },
    {
      name: '5b. 独立 4.9★ 与 4.8星评分无证据必须拦截',
      mutate: (p) => { p.hooks[0].overlayText = '4.9★' },
      code: 'unverified-evidence-ref',
    },
    {
      name: '5b2. 独立 4.8星评分无证据必须拦截',
      mutate: (p) => { p.hooks[0].overlayText = '4.8星评分' },
      code: 'unverified-evidence-ref',
    },
    {
      name: '5c. 禁止功效或禁用词（含跨分句否定防绕过）',
      mutate: (p) => { p.coreDemoShots[0].speechText = '不是吹牛，100%有效！' },
      code: 'forbidden-compliance-claim',
    },
    {
      name: '5d. NEGATIVE PROMPT 后切回 Positive 不得吞掉违规',
      mutate: (p) => { p.hooks[0].videoPrompt = 'no talking. NEGATIVE PROMPT: blurry. Positive: burn subtitles, guaranteed results' },
      code: 'broll-or-subtitle-guard',
    },
    {
      name: '5e. Avoid 句尾接普通正向文本不得吞掉违规',
      mutate: (p) => { p.hooks[0].videoPrompt = 'hand shot, no talking. Avoid: blur. Also burn subtitles and 100% effective' },
      code: 'broll-or-subtitle-guard',
    },
    {
      name: '6. 宣传册式慢热开场钩子',
      mutate: (p) => { p.hooks[0].overlayText = 'Tired of manual tracking? Meet SnapMeal!' },
      code: 'generic-brochure-hook',
    },
    {
      name: '7a. 钩子数量越界（少于 3 条）',
      mutate: (p) => { p.hooks = p.hooks.slice(0, 2) },
      code: 'modular-hook-demo-contract',
    },
    {
      name: '7b. 视觉爽点晚于 3 秒',
      mutate: (p) => { p.visualPayoffAtSec = 4.2 },
      code: 'modular-hook-demo-contract',
    },
    {
      name: '8a. 密集 App UI 禁止 ai-generated-ui 与 none',
      mutate: (p) => { p.coreDemoShots[1].uiFidelity = 'ai-generated-ui' },
      code: 'ai-hallucinated-ui-forbidden',
    },
    {
      name: '8a2. 密集 App UI 禁止 none',
      mutate: (p) => { p.hooks[1].uiFidelity = 'none' },
      code: 'ai-hallucinated-ui-forbidden',
    },
    {
      name: '8b. NEGATIVE PROMPT 里的 no talking 不得满足闭嘴守卫',
      mutate: (p) => {
        p.hooks[0].forbidMouthMovement = false
        p.hooks[0].videoPrompt = 'Person facing camera. NEGATIVE PROMPT: no talking'
      },
      code: 'broll-or-subtitle-guard',
    },
    {
      name: '9a. 轮播首屏过早露出或品牌泄露',
      base: makeCarouselPlan,
      mutate: (p) => { p.carousel.slides[0].headline = 'SnapMeal 立即下载'; p.carousel.appFirstEntrySlide = 1 },
      code: 'carousel-delayed-entry-contract',
    },
    {
      name: '9a2. 轮播第 2 页提前露出且单字豁免不得放行',
      base: makeCarouselPlan,
      mutate: (p) => {
        p.carousel.appFirstEntrySlide = 4
        p.carousel.allowEarlyEntryReason = 'x'
        p.carousel.slides[1].showsApp = true
        p.carousel.slides[1].headline = 'SnapMeal 立即下载'
      },
      code: 'carousel-delayed-entry-contract',
    },
    {
      name: '9b. 轮播缺少保存或转发触发',
      base: makeCarouselPlan,
      mutate: (p) => { p.carousel.saveOrShareTrigger = '' },
      code: 'carousel-delayed-entry-contract',
    },
    {
      name: '10a. 口播语速超上限',
      mutate: (p) => {
        p.hooks[0].durationSec = 2.0
        p.hooks[0].speechText = '你今天还在一个字一个字地手动统计每天午餐的热量和各种营养成分吗'
      },
      code: 'dialogue-speed-overflow',
    },
    {
      name: '10b. 外部接口/本机路径/Linux home/中点污染',
      mutate: (p) => { p.title = 'SnapMeal · /home/demo/video.mp4 via stringers.io' },
      code: 'prompt-contamination-leak',
    },
  ]

  for (const tc of cases) {
    const plan = tc.base ? tc.base() : makeVideoPlan()
    tc.mutate(plan)
    const report = validateAppSocialPlan(plan)
    assert.equal(report.ok, false, `${tc.name} 必须判失败`)
    assert.ok(
      report.errors.some((e) => e.code === tc.code),
      `${tc.name} 预期错误码 ${tc.code}，实际为 ${report.errors.map((e) => e.code).join(', ')}`,
    )
    const cli = runCli(plan)
    assert.equal(cli.status, 1, `${tc.name} CLI 应返回 exit 1`)
  }
})
