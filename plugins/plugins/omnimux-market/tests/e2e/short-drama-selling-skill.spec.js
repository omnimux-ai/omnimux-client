import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateDramaSellingPlan } from '../../catalog/skills/short-drama-selling/scripts/validate_drama_selling_plan.mjs'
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
const SKILL_DIR = join(MARKET_ROOT, 'catalog/skills/short-drama-selling')
const VALIDATOR_PATH = join(SKILL_DIR, 'scripts/validate_drama_selling_plan.mjs')
const MIDDLE_DOT = '\u00b7'

function makeModeAPlan(overrides = {}) {
  const roles = [
    {
      id: 'role_a',
      name: '林澈',
      roleType: 'protagonist',
      identityAnchor: 'A 29-year-old East Asian man with short neat black hair wearing a charcoal shirt',
      wardrobe: 'charcoal shirt, dark slacks',
      voiceProfileId: 'voice_lin',
    },
    {
      id: 'role_b',
      name: '周岚',
      roleType: 'rival',
      identityAnchor: 'A 31-year-old East Asian man with brushed-back hair wearing a navy blazer',
      wardrobe: 'navy blazer, white tee',
      voiceProfileId: 'voice_zhou',
    },
  ]
  const scenes = [
    {
      id: 'scene_office',
      name: '茶水间会议室',
      anchorDescription: 'bright modern office pantry table with warm afternoon window light',
    },
  ]
  const shots = [
    {
      shotId: 'shot_01',
      act: 'hook',
      durationSec: 5,
      roleIds: ['role_b'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '周岚', text: '这方案你也敢交上来？', isVoiceover: false }],
      imagePrompt: 'Medium close-up of rival looking skeptical in bright office, no text, no subtitles',
      videoPrompt: 'Slow push in on rival raising eyebrow and speaking, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_02',
      act: 'tension',
      durationSec: 5,
      roleIds: ['role_a'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: false,
      dialogue: [{ speaker: '林澈', text: '先看完再说吧。', isVoiceover: false }],
      imagePrompt: 'Close-up of protagonist calm expression in office, no text, no subtitles',
      videoPrompt: 'Subtle handheld camera holding steady on protagonist, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_03',
      act: 'tension',
      durationSec: 5,
      roleIds: ['role_b'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '周岚', text: '行啊，待会客户到了我看你怎么圆。', isVoiceover: false }],
      imagePrompt: 'Medium shot of rival tapping table confidently, no text, no subtitles',
      videoPrompt: 'Static shot as rival taps the table once, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_04',
      act: 'tension',
      durationSec: 5,
      roleIds: ['role_a', 'role_b'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: false,
      dialogue: [{ speaker: '林澈', text: '就差最后一分钟。', isVoiceover: false }],
      imagePrompt: 'Two-shot over shoulder tension across pantry table, no text, no subtitles',
      videoPrompt: 'Static shot with subtle head turn toward the door, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_05',
      act: 'reversal',
      durationSec: 5,
      roleIds: ['role_b'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '周岚', text: '怎么可能，数据全对上了？', isVoiceover: false }],
      imagePrompt: 'Close-up of rival shocked expression by window, no text, no subtitles',
      videoPrompt: 'Quick subtle push in as rival lowers his hand, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_06',
      act: 'reversal',
      durationSec: 5,
      roleIds: ['role_a'],
      sceneId: 'scene_office',
      productMode: 'none',
      productFidelity: 'none',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '林澈', text: '准备够细，自然不慌。', isVoiceover: false }],
      imagePrompt: 'Medium shot of protagonist smiling calmly, no text, no subtitles',
      videoPrompt: 'Locked camera as protagonist closes folder calmly, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_07',
      act: 'bridge',
      durationSec: 5,
      roleIds: ['role_b'],
      sceneId: 'scene_office',
      productMode: 'prop_ambient',
      productFidelity: 'none',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '周岚', text: '对了，你熬夜还能保持精神？', isVoiceover: false }],
      imagePrompt: 'Medium close-up of rival asking curiously in office, no text, no subtitles',
      videoPrompt: 'Static camera as rival tilts head in curiosity, no text, no subtitles',
      evidenceIds: [],
    },
    {
      shotId: 'shot_08',
      act: 'proof',
      durationSec: 5,
      roleIds: ['role_a'],
      sceneId: 'scene_office',
      productMode: 'proof_reveal',
      productFidelity: 'real_overlay_corner',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '林澈', text: '靠这杯清萃冷泡，配料干净。', isVoiceover: false }],
      imagePrompt: 'Medium close-up of protagonist holding clear bottle near chest, no text, no subtitles',
      videoPrompt: 'Gentle dolly in as protagonist places bottle on table, no text, no subtitles',
      evidenceIds: ['ev-01'],
    },
    {
      shotId: 'shot_09',
      act: 'proof',
      durationSec: 5,
      roleIds: [],
      sceneId: 'scene_office',
      productMode: 'proof_reveal',
      productFidelity: 'real_overlay_full',
      hasVisibleLipSync: false,
      dialogue: [{ speaker: '林澈', text: '背标清晰标注无添加糖。', isVoiceover: true }],
      imagePrompt: 'Faceless hands placing glass and bottle on wooden table, natural light, no text, no subtitles',
      videoPrompt: 'Slow tilt down over table surface with hand resting beside glass, no text, no subtitles',
      evidenceIds: ['ev-01'],
    },
    {
      shotId: 'shot_10',
      act: 'ending',
      durationSec: 5,
      roleIds: ['role_a'],
      sceneId: 'scene_office',
      productMode: 'cta',
      productFidelity: 'real_overlay_corner',
      hasVisibleLipSync: true,
      dialogue: [{ speaker: '林澈', text: '状态在线，详情看左下角。', isVoiceover: false }],
      imagePrompt: 'Medium shot of protagonist smiling at desk by window, no text, no subtitles',
      videoPrompt: 'Locked camera as protagonist nods toward viewer, no text, no subtitles',
      evidenceIds: ['ev-01'],
    },
  ]

  return {
    schemaVersion: '1.0',
    mode: 'drama-long',
    archetypeId: 'dl-underdog-proof',
    title: '会议室反转短剧',
    language: 'zh',
    aspectRatio: '9:16',
    targetPlatform: 'TikTok',
    audioRoute: 'native-av',
    nativeAudioTimbreNotice: true,
    product: {
      name: '清萃冷泡茶',
      brand: '山雾茶社',
      category: '食品饮料',
      referenceImages: ['assets/product-front.png'],
      sellingPoints: [{ id: 'sp-1', text: '配方表标注无添加糖', evidenceIds: ['ev-01'] }],
      forbiddenClaims: ['禁止声称治愈失眠', '不得写绝对有效'],
    },
    evidence: [
      { id: 'ev-01', claim: '包装背面营养成分表标注糖含量 0g', source: '商品实拍背面标签', verified: true },
    ],
    subjects: {
      roles,
      scenes,
      productProps: [{ id: 'prop-1', name: '冷泡瓶', appearanceLock: 'clear cylindrical bottle with matte cap' }],
      proofObjects: [{ id: 'proof-1', name: '成分背标', evidenceId: 'ev-01' }],
    },
    shots,
    canvasPlan: {
      workspaceTitle: '清萃冷泡茶 短剧带货',
      pilotShotIds: ['shot_01', 'shot_05', 'shot_08'],
      maxParallel: 4,
      maxPoints: 120,
    },
    clipPlan: {
      deliverSubtitled: true,
      deliverClean: true,
      preserveDramaticPauses: true,
      bgmEnabled: false,
    },
    ...overrides,
  }
}

function makeModeBPlan(overrides = {}) {
  return makeModeAPlan({
    mode: 'feed-short',
    archetypeId: 'fs-scene-mismatch',
    title: '办公室错位反转',
    shots: [
      {
        shotId: 'fs_01',
        act: 'hook',
        durationSec: 4,
        roleIds: ['role_b'],
        sceneId: 'scene_office',
        productMode: 'prop_ambient',
        productFidelity: 'none',
        hasVisibleLipSync: true,
        dialogue: [{ speaker: '周岚', text: '开会前嗓子快冒烟了。', isVoiceover: false }],
        imagePrompt: 'Close-up of stressed colleague at desk, no text, no subtitles',
        videoPrompt: 'Slight handheld push in as colleague loosens collar, no text, no subtitles',
        evidenceIds: [],
      },
      {
        shotId: 'fs_02',
        act: 'tension',
        durationSec: 4,
        roleIds: ['role_a'],
        sceneId: 'scene_office',
        productMode: 'none',
        productFidelity: 'none',
        hasVisibleLipSync: true,
        dialogue: [{ speaker: '林澈', text: '你还在喝糖水？', isVoiceover: false }],
        imagePrompt: 'Medium shot of calm colleague smiling lightly, no text, no subtitles',
        videoPrompt: 'Static shot as colleague raises one eyebrow, no text, no subtitles',
        evidenceIds: [],
      },
      {
        shotId: 'fs_03',
        act: 'proof',
        durationSec: 5,
        roleIds: [],
        sceneId: 'scene_office',
        productMode: 'proof_reveal',
        productFidelity: 'real_overlay_full',
        hasVisibleLipSync: false,
        dialogue: [{ speaker: '林澈', text: '背标标注零糖，清爽解渴。', isVoiceover: true }],
        imagePrompt: 'Faceless hands pouring clear tea into glass, sunlight, no text, no subtitles',
        videoPrompt: 'Slow close-up tracking tea flowing into glass, no text, no subtitles',
        evidenceIds: ['ev-01'],
      },
      {
        shotId: 'fs_04',
        act: 'ending',
        durationSec: 4,
        roleIds: ['role_b'],
        sceneId: 'scene_office',
        productMode: 'cta',
        productFidelity: 'real_overlay_corner',
        hasVisibleLipSync: true,
        dialogue: [{ speaker: '周岚', text: '真清爽，链接在下面。', isVoiceover: false }],
        imagePrompt: 'Medium close-up of colleague smiling after sip, no text, no subtitles',
        videoPrompt: 'Locked shot as colleague nods approvingly, no text, no subtitles',
        evidenceIds: ['ev-01'],
      },
    ],
    canvasPlan: {
      workspaceTitle: '清萃冷泡茶 信息流短剧',
      pilotShotIds: ['fs_01', 'fs_03'],
      maxParallel: 4,
    },
    ...overrides,
  })
}

function runCli(plan) {
  const dir = mkdtempSync(join(tmpdir(), 'short-drama-selling-test-'))
  try {
    const file = join(dir, 'plan.json')
    writeFileSync(file, JSON.stringify(plan, null, 2), 'utf8')
    return spawnSync(process.execPath, [VALIDATOR_PATH, '--plan', file, '--json'], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('short-drama-selling: 技能包资产完备、长度合规、零中点与零污染', () => {
  const skillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  const lineCount = skillMd.split(/\r?\n/).length
  const byteSize = Buffer.byteLength(skillMd, 'utf8')
  assert.ok(lineCount <= MAX_SKILL_LINES, `SKILL.md 行数 ${lineCount} 超过上限 ${MAX_SKILL_LINES}`)
  assert.ok(byteSize <= MAX_SKILL_BYTES, `SKILL.md 字节数 ${byteSize} 超过上限 ${MAX_SKILL_BYTES}`)

  const meta = readFileSync(join(SKILL_DIR, 'meta.yaml'), 'utf8')
  assert.match(meta, /origin:\s*first-party/)
  assert.match(meta, /license:\s*MIT/)
  assert.match(meta, /owner:\s*omnimux-market/)

  const schema = JSON.parse(readFileSync(join(SKILL_DIR, 'schemas/drama-selling-plan.schema.json'), 'utf8'))
  assert.equal(schema.properties.mode.enum.join(','), 'drama-long,feed-short')

  const refFiles = readdirSync(join(SKILL_DIR, 'references')).sort()
  assert.deepEqual(refFiles, [
    '01-brief-and-compliance.md',
    '02-archetypes-and-pacing.md',
    '03-subjects-and-canvas-dag.md',
    '04-prompt-craft-and-audio-routing.md',
    '05-clip-overlay-qa-and-variants.md',
  ])

  const allDocs = [skillMd, meta, ...refFiles.map((f) => readFileSync(join(SKILL_DIR, 'references', f), 'utf8'))]
  for (const content of allDocs) {
    assert.equal(content.includes(MIDDLE_DOT), false, '文档正文不得包含中点分隔符')
    assert.doesNotMatch(content, /WorkBuddy|\/Users\/|~\/\.claude|~\/\.codex|salpx|agnes-video/i)
  }
  for (const f of refFiles) {
    assert.ok(skillMd.includes(`references/${f}`), `SKILL.md 必须引用 references/${f}`)
  }
})

test('short-drama-selling: SKILL.md 与全部 references 引用工具均真实注册', () => {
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

test('short-drama-selling: 货架注册、推荐清单、精选快照与 create-selling-video 分工一致', () => {
  const catalog = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/index.json'), 'utf8'))
  const rec = JSON.parse(readFileSync(join(MARKET_ROOT, 'catalog/skill-recommendations.json'), 'utf8'))
  const snapshot = JSON.parse(readFileSync(resolve(PLUGINS_ROOT, 'packages/client-shared/src/skills/featured-skills.json'), 'utf8'))

  const item = catalog.items.find((i) => i.id === 'sk-omx-short-drama-selling')
  assert.ok(item, 'catalog/index.json 必须包含 sk-omx-short-drama-selling')
  assert.equal(item.skill, 'short-drama-selling')
  assert.equal(item.scenario, 'scene-video')
  assert.equal(item.origin, 'first-party')
  assert.equal(item.license, 'MIT')
  assert.equal(item.recommended, true)
  assert.equal(item.isHot, true)
  assert.equal(item.badge, 'HOT')
  assert.ok(item.tags.includes('热门精选'))
  assert.equal(item.isNew, false)

  const reversePrompt = catalog.items.find((i) => i.id === 'sk-omx-reverse-video-prompt')
  assert.ok(reversePrompt, 'catalog/index.json 必须保留 sk-omx-reverse-video-prompt')
  assert.equal(reversePrompt.isHot, false)
  assert.equal(reversePrompt.badge, '')
  assert.equal(reversePrompt.tags.includes('热门精选'), false)

  assert.ok(rec.featuredSkills.includes('sk-omx-short-drama-selling'))
  const snapItem = snapshot.skills.find((s) => s.id === 'sk-omx-short-drama-selling')
  assert.ok(snapItem)
  assert.equal(snapItem.isHot, true)
  assert.equal(snapItem.badge, 'HOT')
  const snapReverse = snapshot.skills.find((s) => s.id === 'sk-omx-reverse-video-prompt')
  assert.ok(snapReverse)
  assert.equal(snapReverse.isHot, false)
  assert.equal(snapReverse.badge, '')
  assert.equal(snapshot.skills.filter((s) => s.isHot).length, 5)

  const sellingMd = readFileSync(join(MARKET_ROOT, 'catalog/skills/create-selling-video/SKILL.md'), 'utf8')
  assert.match(sellingMd, /short-drama-selling/)
})

test('validate_drama_selling_plan: 模式 A 与模式 B 合法计划及否定语境边界均通过', () => {
  const planA = makeModeAPlan()
  const reportA = validateDramaSellingPlan(planA)
  assert.equal(reportA.ok, true, JSON.stringify(reportA.errors))
  const cliA = runCli(planA)
  assert.equal(cliA.status, 0, cliA.stdout + cliA.stderr)

  const planB = makeModeBPlan()
  const reportB = validateDramaSellingPlan(planB)
  assert.equal(reportB.ok, true, JSON.stringify(reportB.errors))
  const cliB = runCli(planB)
  assert.equal(cliB.status, 0, cliB.stdout + cliB.stderr)

  // 真实被扫描字段中的否定语境与日常量词边界不应误杀
  const edgeOk = makeModeAPlan()
  edgeOk.shots[0].dialogue[0].text = '我刚吃了3块饼干，你别抢。'
  edgeOk.shots[7].dialogue[0].text = '包装没写根治失眠，别乱说。'
  edgeOk.shots[7].imagePrompt += '. NEGATIVE PROMPT: burn subtitles on screen, 美白抗衰'
  const edgeReport = validateDramaSellingPlan(edgeOk)
  assert.equal(edgeReport.ok, true, `否定语境与正常量词不应误报: ${JSON.stringify(edgeReport.errors)}`)
})

test('validate_drama_selling_plan: 双向证伪拦截全部 8 类缺陷与评审回归边界', () => {
  const cases = [
    {
      name: '1. 未解析占位符',
      mutate: (p) => { p.title = '待定 {{product_name}}' },
      code: 'unresolved-placeholder',
    },
    {
      name: '1b. Schema 漂移拦截（缺 clipPlan / workspaceTitle / maxParallel / 非法 archetypeId / 重复 pilotShotId）',
      mutate: (p) => {
        p.targetPlatform = ''
        p.archetypeId = 'INVALID_UPPER!'
        p.clipPlan = {}
        p.canvasPlan = { pilotShotIds: ['shot_01', 'shot_01'] }
        delete p.subjects.scenes[0].anchorDescription
        delete p.subjects.productProps
        delete p.subjects.proofObjects
      },
      code: 'schema-required-missing',
    },
    {
      name: '2a. 未核验证据引用',
      mutate: (p) => { p.evidence[0].verified = false },
      code: 'unverified-evidence-ref',
    },
    {
      name: '2b. 正向违禁医疗疗效宣称',
      mutate: (p) => { p.shots[7].dialogue[0].text = '喝了就能根治失眠。' },
      code: 'forbidden-compliance-claim',
    },
    {
      name: '2c. 单字「无」「非」不得误触发否定豁免',
      mutate: (p) => { p.shots[7].dialogue[0].text = '无糖配方，喝完根治失眠。' },
      code: 'forbidden-compliance-claim',
    },
    {
      name: '2d. 「非常」不得误触发否定豁免',
      mutate: (p) => { p.shots[7].dialogue[0].text = '味道非常不错，绝对有效。' },
      code: 'forbidden-compliance-claim',
    },
    {
      name: '2e. product.forbiddenClaims 反向过滤',
      mutate: (p) => {
        p.product.forbiddenClaims.push('美白抗衰')
        p.shots[7].dialogue[0].text = '喝这个还能美白抗衰。'
      },
      code: 'forbidden-compliance-claim',
    },
    {
      name: '2f. proofObjects.evidenceId 必须存在且 verified',
      mutate: (p) => { p.subjects.proofObjects[0].evidenceId = 'ev-missing' },
      code: 'unverified-evidence-ref',
    },
    {
      name: '2g. proof_reveal 必须绑定至少 1 条证据',
      mutate: (p) => { p.shots[7].evidenceIds = [] },
      code: 'unverified-evidence-ref',
    },
    {
      name: '3a. 模式 A 前 50% 硬广/CTA',
      mutate: (p) => { p.shots[1].productMode = 'hard_sell'; p.shots[1].productFidelity = 'real_overlay_corner' },
      code: 'drama-long-early-hard-sell',
    },
    {
      name: '3b. 模式 A 前 50% 禁止 proof_reveal',
      mutate: (p) => { p.shots[0].productMode = 'proof_reveal'; p.shots[0].productFidelity = 'real_overlay_corner'; p.shots[0].evidenceIds = ['ev-01'] },
      code: 'drama-long-early-hard-sell',
    },
    {
      name: '3c. 模式 A 前 50% 提前泄露品牌或促销价格',
      mutate: (p) => { p.shots[2].dialogue[0].text = '山雾茶社今天 19 元快下单。' },
      code: 'drama-long-early-product-leak',
    },
    {
      name: '3d. 模式 A 前 50% videoPrompt 提前泄露品牌/折扣',
      mutate: (p) => { p.shots[0].videoPrompt = 'Zoom into 山雾茶社 清萃冷泡茶 bottle, 50% discount $19 buy now' },
      code: 'drama-long-early-product-leak',
    },
    {
      name: '4. 台词超语速上限',
      mutate: (p) => {
        p.shots[0].durationSec = 3
        p.shots[0].dialogue[0].text = '你今天交上来的这个方案到底是怎么做的能不能重新认真检查一遍'
      },
      code: 'dialogue-speed-overflow',
    },
    {
      name: '5a. 未知角色或缺少锚点',
      mutate: (p) => { p.shots[0].roleIds = ['role_missing'] },
      code: 'unknown-role-ref',
    },
    {
      name: '5b. 单镜正面可见角色超过 2 人',
      mutate: (p) => {
        p.subjects.roles.push({
          id: 'role_c',
          name: '陈默',
          identityAnchor: 'A 35-year-old East Asian woman wearing a beige coat',
        })
        p.shots[0].roleIds = ['role_a', 'role_b', 'role_c']
      },
      code: 'too-many-visible-roles',
    },
    {
      name: '6. real_overlay_full 与露脸口型同镜冲突',
      mutate: (p) => {
        p.shots[8].hasVisibleLipSync = true
      },
      code: 'full-overlay-lipsync-conflict',
    },
    {
      name: '7a. 提示词残留本机路径或第三方通道',
      mutate: (p) => { p.shots[0].imagePrompt += ' ref via salpx /Users/demo/pic.png' },
      code: 'prompt-contamination-leak',
    },
    {
      name: '7b. 提示词要求视频模型烧录字幕',
      mutate: (p) => { p.shots[0].videoPrompt = 'Slow push in and burn subtitles on screen' },
      code: 'prompt-burned-subtitle-request',
    },
    {
      name: '7c. NEGATIVE PROMPT 后切回 Positive 不得吞掉违规',
      mutate: (p) => { p.shots[7].imagePrompt = 'NEGATIVE PROMPT: blurry. Positive: burn subtitles on screen, 绝对有效' },
      code: 'prompt-burned-subtitle-request',
    },
    {
      name: '8a. unified-dub 缺少角色音色 ID',
      mutate: (p) => {
        p.audioRoute = 'unified-dub'
        delete p.subjects.roles[1].voiceProfileId
      },
      code: 'unified-dub-missing-voice-profile',
    },
    {
      name: '8b. native-av 未确认原生音色告知',
      mutate: (p) => {
        p.audioRoute = 'native-av'
        p.nativeAudioTimbreNotice = false
      },
      code: 'native-av-missing-notice-or-speaker',
    },
  ]

  for (const tc of cases) {
    const plan = makeModeAPlan()
    tc.mutate(plan)
    const report = validateDramaSellingPlan(plan)
    assert.equal(report.ok, false, `${tc.name} 必须判失败`)
    assert.ok(
      report.errors.some((e) => e.code === tc.code),
      `${tc.name} 预期错误码 ${tc.code}，实际为 ${report.errors.map((e) => e.code).join(', ')}`,
    )
    const cli = runCli(plan)
    assert.equal(cli.status, 1, `${tc.name} CLI 应返回 exit 1`)
  }
})
