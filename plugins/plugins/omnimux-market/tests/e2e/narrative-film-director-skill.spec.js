/**
 * @file plugins/plugins/omnimux-market/tests/e2e/narrative-film-director-skill.spec.js
 *
 * Bidirectional contract and fault-injection test suite for the first-party
 * `narrative-film-director` built-in skill:
 * 1. Skill package structure, SKILL.md budgets, zero middle dots, references, runtime tools.
 * 2. Official catalog, featured snapshot, preset-shelf, and governance registration.
 * 3. Positive validator runs across all 4 forms + legitimate NEGATIVE PROMPT scoping.
 * 4. Fault-injection runs covering all 10 deterministic validation gates (CLI non-zero + exact code).
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CONCRETE_TOOL_REF_RE,
  NON_TOOL_IDENTIFIERS,
  collectRegisteredRuntimeTools,
} from '../../../../scripts/verify-skill-hygiene.mjs'
import { validateNarrativeFilmPlan } from '../../catalog/skills/narrative-film-director/scripts/validate_narrative_film_plan.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = resolve(here, '../..')
const pluginsRoot = resolve(marketRoot, '..')
const pluginsWorkspaceRoot = resolve(pluginsRoot, '..')
const skillDir = join(marketRoot, 'catalog/skills/narrative-film-director')
const validatorPath = join(skillDir, 'scripts/validate_narrative_film_plan.mjs')
const schemaPath = join(skillDir, 'schemas/narrative-film-plan.schema.json')
const catalogPath = join(marketRoot, 'catalog/index.json')
const featuredPath = resolve(pluginsWorkspaceRoot, 'packages/client-shared/src/skills/featured-skills.json')
const presetShelfPath = resolve(pluginsWorkspaceRoot, 'presets/omni-agent/preset-shelf.json')
const govPath = resolve(pluginsWorkspaceRoot, 'docs/contracts/cross-repo-skill-governance.json')

const STYLE_LOCK = '真人实拍质感，4:1 低调光比，模拟 35mm 细颗粒，47° 标准焦段，克制缓慢运镜。'
const COLOR_CONST = '主色为冷青灰墙面占七成，暗部偏向深铁青，唯一暖色来自桌面台灯实景光。'

function runValidatorCli(planObj) {
  const dir = mkdtempSync(join(tmpdir(), 'nfd-plan-'))
  const file = join(dir, 'plan.json')
  try {
    writeFileSync(file, JSON.stringify(planObj, null, 2), 'utf8')
    const proc = spawnSync(process.execPath, [validatorPath, '--plan', file, '--json'], {
      encoding: 'utf8',
    })
    const parsed = proc.stdout.trim() ? JSON.parse(proc.stdout) : null
    return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, result: parsed }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function makeNarrativeShortPlan() {
  return {
    schemaVersion: '1.0',
    title: '停电夜值班室',
    form: 'narrative-short',
    medium: 'live-action',
    aspectRatio: '16:9',
    language: 'zh',
    audioRoute: 'native-av',
    nativeAudioTimbreNotice: true,
    scriptAnalysis: {
      spine: '夜班维修工必须在彻底断电前确认异常敲门声来源并决定是否开门',
      fulcrumSceneId: 'sc_02',
      fulcrumShotId: 'sh_03',
      weakestLinkNote: '第一场环境交代偏长，建议开门前压缩一次对讲机确认',
      scenes: [
        {
          id: 'sc_01',
          title: '走廊巡查',
          locationId: 'loc_corridor',
          goal: '确认备用电源状态',
          obstacle: '配电箱跳闸且应急灯频闪',
          tactic: '手动合闸并用对讲机呼叫值班室',
          reversal: '对讲机传出不属于同事的呼吸声',
          valueShift: '从例行公事转为高度警觉',
          emotionLevel: 3,
        },
        {
          id: 'sc_02',
          title: '门内对峙',
          locationId: 'loc_corridor',
          goal: '隔门判断来者身份',
          obstacle: '猫眼被水汽糊住看不清脸',
          tactic: '将钥匙贴紧门板静音聆听并反问口令',
          reversal: '门外之人准确报出只有他自己知道的旧编号',
          valueShift: '从防范陌生人转为直面旧日真相',
          emotionLevel: 8,
        },
      ],
    },
    lookBible: {
      styleLockPrefix: STYLE_LOCK,
      colorConstitution: COLOR_CONST,
      cameraBaseline: '47° 标准焦段与 29° 中长焦交替，中景深保留走廊纵深，克制缓推',
      lightingBaseline: '6:1 低调实景光比，门缝冷青光作轮廓光，无额外顶灯',
      soundBible: '低频电流嗡鸣作底噪，门外口令响起前留出 1.5 秒完全静默',
      directorVision: {
        primaryPreset: 'fincher-clinical',
        borrowedDimensions: [{ preset: 'hitchcock-suspense', dimension: '信息先行与等待张力' }],
        frozenRules: ['保持冷青暗部黑位压实', '未移动角色跨镜锁定站位'],
        forbiddenList: ['禁止无动机环绕推拉', '禁止影棚柔光平打'],
      },
    },
    assets: {
      characters: [
        {
          id: 'char_zhou_base',
          baseAssetId: 'char_zhou',
          stateTag: 'dry',
          name: '周临',
          identityAnchor: 'East Asian night-shift technician, short black hair, dark navy utility jacket with worn collar',
          actingProfile: '克制寡言，遇到异常会先放轻呼吸、拇指反复按压对讲机侧键',
          voiceProfileId: 'voice_zhou_01',
        },
        {
          id: 'char_lin_base',
          name: '林雾',
          identityAnchor: 'East Asian woman in rain-dark charcoal wool coat, neat low ponytail, carrying brass key ring',
          actingProfile: '说话停顿清晰，目光始终稳稳落在对方手部动作上',
          voiceProfileId: 'voice_lin_01',
        },
      ],
      locations: [
        {
          id: 'loc_corridor',
          name: '旧楼走廊',
          anchorDescription: 'Three-quarter view of narrow concrete apartment corridor, green metal doors, flickering fluorescent box, no sky visible',
          lightingState: 'rain-night-lowkey',
        },
      ],
      props: [
        {
          id: 'prop_key',
          name: '铜钥匙串',
          appearanceLock: 'Tarnished brass key ring with three flat keys and a worn numbered tag',
          scaleRatioNote: '约半个手掌长度，轻握在掌心时钥匙尖露出一截',
        },
      ],
    },
    blockingBaselines: [
      {
        sceneId: 'sc_02',
        axisLine: '走廊门框到值班桌形成东西轴线，周临居左、林雾居右',
        cameraSide: '南侧墙边平视机位，全程不越过门桌中轴',
        placements: [
          { characterId: 'char_zhou_base', position: '画框左三分之一贴门框站立', facing: '面向画框右侧门缝', lockedByDefault: true },
          { characterId: 'char_lin_base', position: '画框右三分之一门外台阶处', facing: '面向画框左侧周临', lockedByDefault: true },
        ],
      },
    ],
    directorStage: {
      enabled: true,
      sceneIds: ['sc_02'],
      fallbackStrategy: '当导演台浏览器桥接不可用时，退回 blockingBaselines 文本站位与静态构图参考图',
    },
    shots: [
      {
        id: 'sh_01',
        sceneId: 'sc_01',
        act: 'setup',
        durationSec: 5,
        shotSize: 'wide',
        cameraAngle: 'eye_level',
        cameraMove: 'static',
        narrativeBeat: '建立雨夜停电走廊的冷峻空间与电源故障',
        characterIds: ['char_zhou_base'],
        locationId: 'loc_corridor',
        propIds: ['prop_key'],
        hasVisibleLipSync: false,
        actingBeat: '周临停在配电箱前，指腹轻按开关并侧耳听楼道深处的回声',
        emotionBeat: '从疲惫例行检查在电流断声瞬间转为收紧警惕，停留半拍不动',
        keyframePrompt: `${STYLE_LOCK} 周临站在画框左三分之一配电箱前，门缝透冷青光，钥匙约半个手掌长挂在腰侧。`,
        videoPrompt: `${STYLE_LOCK} 固定机位，周临轻拨开关后肩线微僵，参考图里的顶部白灯此刻已关闭，仅留走廊尽头微弱冷光。`,
      },
      {
        id: 'sh_02',
        sceneId: 'sc_02',
        act: 'escalation',
        durationSec: 4,
        shotSize: 'medium',
        cameraAngle: 'over_shoulder',
        cameraMove: 'push_in',
        narrativeBeat: '隔着半开的门缝试探身份',
        characterIds: ['char_zhou_base', 'char_lin_base'],
        locationId: 'loc_corridor',
        speakerId: 'char_zhou_base',
        dialogue: '这么晚，你找哪一户？',
        hasVisibleLipSync: true,
        actingBeat: '周临单手抵住门边缝隙，视线死死锁定对方攥着钥匙的右手',
        emotionBeat: '强装镇定发问，句尾气声略压低，林雾保持安静倾听不抢戏',
        blockingNote: '严格继承 sc_02 站位基线，周临左林雾右',
        keyframePrompt: `${STYLE_LOCK} 过肩中景，周临居画框左侧背影微偏，林雾居画框右侧门外安静注视。`,
        videoPrompt: `${STYLE_LOCK} 极慢推进，周临低声开口提问，林雾目光平静停在周临手腕，门缝仅开一掌宽。`,
      },
      {
        id: 'sh_03',
        sceneId: 'sc_02',
        act: 'fulcrum',
        durationSec: 4,
        shotSize: 'close_up',
        cameraAngle: 'eye_level',
        cameraMove: 'static',
        narrativeBeat: '对方报出旧编号造成认知反转',
        characterIds: ['char_lin_base'],
        locationId: 'loc_corridor',
        speakerId: 'char_lin_base',
        dialogue: '三零二，旧钥匙还在你兜里。',
        hasVisibleLipSync: true,
        actingBeat: '林雾抬起右手轻轻晃一下铜钥匙串，眼神平稳不眨眼直视画框左侧',
        emotionBeat: '平静语调里藏着久别追责，话音落后留出一拍凝视余韵',
        keyframePrompt: `${STYLE_LOCK} 林雾正面偏侧近景，画面内仅一只右手握着约半个手掌长的铜钥匙串，冷青侧光勾出轮廓。`,
        videoPrompt: `${STYLE_LOCK} 固定机位，林雾轻声说完台词后嘴角保持克制，手中钥匙串轻晃一下停止。NEGATIVE PROMPT: no subtitles, no watermark.`,
      },
    ],
    canvasPlan: {
      workspaceName: '停电夜值班室制片',
      dryRunRequired: true,
      maxParallel: 4,
      pilotShotIds: ['sh_01', 'sh_02', 'sh_03'],
    },
    clipPlan: {
      preserveDramaPauses: true,
      requireDiagnosticsZeroError: true,
      requireSnapshotReview: true,
      requireSpeechVerification: true,
      exportConfirmRequired: true,
      exportVersions: ['subtitled-master', 'clean-mix'],
    },
  }
}

test('skill package structure, budget, prose hygiene, and runtime tool references', () => {
  const skillMdPath = join(skillDir, 'SKILL.md')
  const metaPath = join(skillDir, 'meta.yaml')
  assert.ok(existsSync(skillMdPath), 'SKILL.md must exist')
  assert.ok(existsSync(metaPath), 'meta.yaml must exist')
  assert.ok(existsSync(schemaPath), 'schema JSON must exist')
  assert.ok(existsSync(validatorPath), 'validator mjs must exist')

  const skillMd = readFileSync(skillMdPath, 'utf8')
  const lineCount = skillMd.split(/\r?\n/).length
  const byteSize = Buffer.byteLength(skillMd, 'utf8')
  assert.ok(lineCount <= 140, `SKILL.md lines ${lineCount} must be <= 140`)
  assert.ok(byteSize <= 11_000, `SKILL.md bytes ${byteSize} must be <= 11000`)
  assert.ok(!skillMd.includes('\u00b7'), 'SKILL.md must not contain middle dot')

  const meta = readFileSync(metaPath, 'utf8')
  assert.match(meta, /^origin:\s*first-party$/m)
  assert.match(meta, /^license:\s*MIT$/m)
  assert.match(meta, /^owner:\s*omnimux-market$/m)
  assert.ok(!meta.includes('\u00b7'), 'meta.yaml must not contain middle dot')

  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'))
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.equal(schema.additionalProperties, false)

  const registeredTools = collectRegisteredRuntimeTools(pluginsRoot)
  const expectedRefs = [
    'references/01-intake-and-script-engine.md',
    'references/02-director-vision-and-look-bible.md',
    'references/03-assets-blocking-and-canvas-dag.md',
    'references/04-acting-emotion-and-prompt-craft.md',
    'references/05-clip-assembly-sound-and-delivery.md',
    'references/06-director-presets-and-lighting-index.md',
  ]
  for (const rel of expectedRefs) {
    assert.ok(existsSync(join(skillDir, rel)), `missing ${rel}`)
  }

  for (const rel of ['SKILL.md', ...expectedRefs]) {
    const content = readFileSync(join(skillDir, rel), 'utf8')
    assert.ok(!/\b(?:OmniAiLab|omniailabx|WorkBuddy|kling-generation-runtime)\b/i.test(content), `${rel} leaks external vendor name`)
    assert.ok(!content.includes('/Users/'), `${rel} leaks local path`)
    for (const match of content.matchAll(CONCRETE_TOOL_REF_RE)) {
      const toolName = match[1]
      if (NON_TOOL_IDENTIFIERS.has(toolName)) continue
      assert.ok(registeredTools.has(toolName), `${rel} references unknown runtime tool "${toolName}"`)
    }
  }
})

test('catalog, featured snapshot, preset shelf, and governance registration stay aligned', () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const item = catalog.items.find((x) => x.id === 'sk-omx-narrative-film-director')
  assert.ok(item, 'catalog entry missing')
  assert.equal(item.skill, 'narrative-film-director')
  assert.equal(item.scenario, 'scene-video')
  assert.equal(item.recommended, true)
  assert.equal(item.origin, 'first-party')
  assert.equal(item.license, 'MIT')
  assert.equal(item.owner, 'omnimux-market')
  assert.ok(!item.summaryZh.includes('\u00b7'))

  const featured = JSON.parse(readFileSync(featuredPath, 'utf8'))
  assert.ok(featured.skills.some((x) => x.id === 'sk-omx-narrative-film-director'))

  const shelf = JSON.parse(readFileSync(presetShelfPath, 'utf8'))
  const presetEntry = shelf.entries.find((x) => x.slug === 'narrative-film-director')
  assert.ok(presetEntry, 'preset-shelf entry missing')
  assert.equal(presetEntry.category, '创作视频')

  const gov = JSON.parse(readFileSync(govPath, 'utf8'))
  const govEntry = gov.skills.find((x) => x.slug === 'narrative-film-director')
  assert.ok(govEntry, 'governance entry missing')
  assert.equal(govEntry.quadrant, 'desktop-only')
  assert.equal(govEntry.ssotRepo, 'omnimux-client')
})

test('positive plans pass across all 4 narrative forms and legitimate NEGATIVE PROMPT scoping', () => {
  // 1. narrative-short (with native-av, 3D directorStage, multi-char blocking, negative prompt)
  const shortRes = runValidatorCli(makeNarrativeShortPlan())
  assert.equal(shortRes.status, 0, shortRes.stderr)
  assert.equal(shortRes.result.ok, true)

  // 2. series-episode (with unified-dub and immutable multi-state assets)
  const epPlan = makeNarrativeShortPlan()
  epPlan.form = 'series-episode'
  epPlan.audioRoute = 'unified-dub'
  epPlan.nativeAudioTimbreNotice = false
  epPlan.assets.characters.push({
    id: 'char_zhou_soaked',
    baseAssetId: 'char_zhou',
    stateTag: 'rain-soaked',
    name: '周临（淋湿态）',
    identityAnchor: 'East Asian night-shift technician, damp dark navy utility jacket clinging to shoulders',
    actingProfile: '呼吸微促，抬手擦拭额前水滴后快速复位',
    voiceProfileId: 'voice_zhou_01',
  })
  epPlan.shots[2].characterIds = ['char_zhou_soaked']
  epPlan.shots[2].speakerId = 'char_zhou_soaked'
  const epRes = runValidatorCli(epPlan)
  assert.equal(epRes.status, 0, epRes.stderr)
  assert.equal(epRes.result.ok, true)

  // 3. animation-hybrid (hybrid-2d-3d, lightingFormula, styleSeparationRule, combatContract)
  const animPlan = makeNarrativeShortPlan()
  animPlan.form = 'animation-hybrid'
  animPlan.medium = 'hybrid-2d-3d'
  animPlan.lookBible.lightingFormula = '低角度暖金侧逆光穿透薄尘，地面拉出偏冷蓝灰长投影，全片逐镜复用'
  animPlan.lookBible.styleSeparationRule = '角色与武器走干净立体光影材质，水彩厚笔触仅保留在静态背景与环境层'
  animPlan.shots[2].isCombat = true
  animPlan.shots[2].combatContract = '林雾短促格挡来袭长棍，借反冲滑步半米至石柱后，扬起尘土，收势保持呼吸起伏'
  const animRes = runValidatorCli(animPlan)
  assert.equal(animRes.status, 0, animRes.stderr)
  assert.equal(animRes.result.ok, true)

  // 4. documentary-observational (silent-score-foley, 6-12s shots, atmosphereCue, flat emotion allowed)
  const docPlan = makeNarrativeShortPlan()
  docPlan.form = 'documentary-observational'
  docPlan.audioRoute = 'silent-score-foley'
  docPlan.nativeAudioTimbreNotice = false
  docPlan.scriptAnalysis.scenes[0].emotionLevel = 3
  docPlan.scriptAnalysis.scenes[1].emotionLevel = 3
  for (const sh of docPlan.shots) {
    sh.durationSec = 8
    sh.hasVisibleLipSync = false
    sh.dialogue = ''
    delete sh.speakerId
    sh.atmosphereCue = '潮湿空气里浮动着厨房白雾与门外雨气'
  }
  const docRes = runValidatorCli(docPlan)
  assert.equal(docRes.status, 0, docRes.stderr)
  assert.equal(docRes.result.ok, true)

  // 5. NEGATIVE PROMPT (halfwidth/fullwidth colon, inline) and adult ages must NOT trigger false positives
  const negPlan = makeNarrativeShortPlan()
  negPlan.shots[0].videoPrompt = `${STYLE_LOCK} 固定机位，108岁老人与二十岁男孩在门口驻足。NEGATIVE PROMPT: no subtitles, no burned captions, no 12 year old child.`
  assert.equal(validateNarrativeFilmPlan(negPlan).ok, true)
  const fullWidthNegPlan = makeNarrativeShortPlan()
  fullWidthNegPlan.shots[0].videoPrompt = `${STYLE_LOCK} 固定机位；NEGATIVE PROMPT：no 10 year old boy`
  assert.equal(validateNarrativeFilmPlan(fullWidthNegPlan).ok, true)
})

test('fault injection catches all 10 deterministic validation gates', () => {
  const expectCode = (mutator, code) => {
    const plan = makeNarrativeShortPlan()
    mutator(plan)
    const run = runValidatorCli(plan)
    assert.notEqual(run.status, 0, `expected failure for ${code}`)
    assert.ok(
      run.result.errors.some((e) => e.code === code),
      `expected error code "${code}", got: ${JSON.stringify(run.result.errors.map((e) => e.code))}`,
    )
  }

  // Gate 1: unknown key & placeholder
  expectCode((p) => { p.extraField = true }, 'unknown-key')
  expectCode((p) => { p.title = '待定 {{TITLE}}' }, 'unresolved-placeholder')

  // Gate 2: missing spine, invalid fulcrum, flat emotion curve
  expectCode((p) => { p.scriptAnalysis.spine = '' }, 'missing-spine')
  expectCode((p) => { p.scriptAnalysis.fulcrumShotId = 'sh_missing' }, 'invalid-fulcrum-ref')
  expectCode((p) => {
    p.scriptAnalysis.scenes[0].emotionLevel = 5
    p.scriptAnalysis.scenes[1].emotionLevel = 5
  }, 'flat-emotion-curve')

  // Gate 3: counter-example director conflict & hollow buzzwords
  expectCode((p) => {
    p.lookBible.directorVision.primaryPreset = 'kubrick-geometry'
    p.lookBible.directorVision.borrowedDimensions = [{ preset: 'fincher-clinical', dimension: '构图' }]
  }, 'director-preset-conflict')
  expectCode((p) => {
    p.lookBible.styleLockPrefix = '电影感高级感氛围感绝美震撼'
  }, 'hollow-look-description')

  // Gate 4: state collision & unregistered asset
  expectCode((p) => {
    p.assets.characters.push({
      id: 'char_zhou_dup',
      baseAssetId: 'char_zhou',
      stateTag: 'dry',
      name: '重复状态',
      identityAnchor: 'anchor',
      actingProfile: 'profile',
    })
  }, 'asset-state-collision')
  expectCode((p) => {
    p.assets.characters.push({
      id: 'char_zhou_dup',
      baseAssetId: 'char_zhou',
      stateTag: ' DRY ',
      name: '重复状态（大小写与空格）',
      identityAnchor: 'anchor',
      actingProfile: 'profile',
    })
  }, 'asset-state-collision')
  expectCode((p) => {
    p.lookBible.directorVision.borrowedDimensions = [{ preset: p.lookBible.directorVision.primaryPreset, dimension: '节奏' }]
  }, 'director-duplicate-preset')
  expectCode((p) => { p.shots[0].locationId = 'loc_unknown' }, 'unregistered-asset-ref')
  expectCode((p) => { p.shots[0].characterIds = ['char_zhou_base', 'char_zhou_base'] }, 'duplicate-character-ref')

  // Gate 5: multi-char missing blocking, cast caps, directorStage missing fallback
  expectCode((p) => { p.blockingBaselines = [] }, 'missing-blocking-baseline')
  expectCode((p) => {
    p.assets.characters.push(
      { id: 'c3', name: 'C3', identityAnchor: 'a', actingProfile: 'p' },
      { id: 'c4', name: 'C4', identityAnchor: 'a', actingProfile: 'p' },
    )
    p.shots[0].characterIds = ['char_zhou_base', 'char_lin_base', 'c3', 'c4']
  }, 'too-many-characters')
  expectCode((p) => {
    p.assets.characters.push({ id: 'c3', name: 'C3', identityAnchor: 'a', actingProfile: 'p' })
    p.shots[2].characterIds = ['char_zhou_base', 'char_lin_base', 'c3']
  }, 'closeup-cast-overflow')
  expectCode((p) => { p.directorStage.fallbackStrategy = '' }, 'director-stage-missing-fallback')

  // Gate 6: bare emotion word, 3 consecutive same framing, combat missing contract
  expectCode((p) => { p.shots[0].actingBeat = '伤心' }, 'bare-acting-beat')
  expectCode((p) => { p.shots[0].emotionBeat = 'sad' }, 'bare-emotion-beat')
  expectCode((p) => {
    for (const sh of p.shots) {
      sh.sceneId = 'sc_02'
      sh.shotSize = 'medium'
      sh.cameraAngle = 'eye_level'
    }
  }, 'repetitive-shot-framing')
  expectCode((p) => { p.shots[2].isCombat = true }, 'missing-combat-contract')

  // Gate 7: documentary rules & hybrid rules
  expectCode((p) => {
    p.form = 'documentary-observational'
    p.shots[0].durationSec = 3
  }, 'documentary-duration-out-of-range')
  expectCode((p) => {
    p.form = 'documentary-observational'
    p.shots[0].durationSec = 8
    p.shots[0].cameraMove = 'orbit_left'
  }, 'documentary-forbidden-move')
  expectCode((p) => {
    p.form = 'documentary-observational'
    p.shots[0].durationSec = 8
    p.shots[0].atmosphereCue = ''
  }, 'documentary-missing-atmosphere')
  expectCode((p) => { p.medium = 'hybrid-2d-3d' }, 'hybrid-missing-lighting-formula')
  expectCode((p) => {
    p.medium = 'hybrid-2d-3d'
    p.lookBible.lightingFormula = '统一暖金侧逆光'
  }, 'hybrid-missing-style-separation')

  // Gate 8: audio route & speech rate
  expectCode((p) => { p.nativeAudioTimbreNotice = false }, 'native-av-notice-required')
  expectCode((p) => {
    p.audioRoute = 'unified-dub'
    delete p.assets.characters[0].voiceProfileId
  }, 'unified-dub-missing-voice')
  expectCode((p) => { p.audioRoute = 'silent-score-foley' }, 'silent-route-lip-sync')
  expectCode((p) => {
    p.audioRoute = 'silent-score-foley'
    for (const sh of p.shots) {
      sh.dialogue = ''
      delete sh.speakerId
      sh.hasVisibleLipSync = false
    }
    p.shots[1].hasVisibleLipSync = true
  }, 'silent-route-lip-sync')
  expectCode((p) => {
    p.shots[1].durationSec = 2
    p.shots[1].dialogue = '今天晚上我一定要问清楚三零二房间到底发生过什么事情'
  }, 'dialogue-too-fast')
  expectCode((p) => {
    p.shots[1].durationSec = 1
    p.shots[1].dialogue = 'alpha beta gamma delta epsilon zeta eta theta'
  }, 'dialogue-too-fast')

  // Gate 9: prompt hygiene & safety
  expectCode((p) => { p.shots[0].videoPrompt = `${STYLE_LOCK} 底部烧录字幕显示台词` }, 'burned-subtitle-request')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} 参考图位于 /Users/demo/test.png` }, 'local-path-leak')
  expectCode((p) => { p.shots[0].videoPrompt = `${STYLE_LOCK} 在 OmniAiLab 画布运行` }, 'external-vendor-leak')
  expectCode((p) => { p.shots[0].videoPrompt = `${STYLE_LOCK} 使用 Seedance 2.5 生成` }, 'hardcoded-model-id')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} 一个 10 岁小男孩站在门边` }, 'explicit-minor-age')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} A 12 years old boy stands near the doorway.` }, 'explicit-minor-age')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} 十三四岁的人在雨中跑过` }, 'explicit-minor-age')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} 两三岁的小孩站在门口` }, 'explicit-minor-age')
  expectCode((p) => { p.shots[0].keyframePrompt = `${STYLE_LOCK} 一两岁幼儿被抱在怀里` }, 'explicit-minor-age')
  expectCode((p) => { p.shots[0].videoPrompt = `${STYLE_LOCK} 固定机位。NEGATIVE PROMPT: no watermark. 底部烧录字幕` }, 'burned-subtitle-request')
  expectCode((p) => { p.shots[0].videoPrompt = `${STYLE_LOCK} 固定机位, NEGATIVE PROMPT: no watermark,POSITIVE: burn subtitles on screen` }, 'burned-subtitle-request')

  // Duplicate single character ID emits duplicate-character-ref without noisy missing-blocking-baseline
  {
    const dupPlan = makeNarrativeShortPlan()
    dupPlan.shots[0].characterIds = ['char_zhou_base', 'char_zhou_base']
    const res = validateNarrativeFilmPlan(dupPlan)
    assert.equal(res.ok, false)
    assert.ok(res.errors.some((e) => e.code === 'duplicate-character-ref'), 'expected duplicate-character-ref')
    assert.equal(
      res.errors.some((e) => e.code === 'missing-blocking-baseline'),
      false,
      'duplicate single character must not trigger secondary missing-blocking-baseline',
    )
  }

  // Gate 10: canvas pilot & clip QA/export guards
  expectCode((p) => { p.canvasPlan.dryRunRequired = false }, 'canvas-dry-run-disabled')
  expectCode((p) => { p.canvasPlan.pilotShotIds = ['sh_01'] }, 'invalid-pilot-shots')
  expectCode((p) => {
    p.shots.push({
      id: 'sh_04',
      sceneId: 'sc_01',
      act: 'resolution',
      durationSec: 4,
      shotSize: 'medium',
      cameraAngle: 'high_angle',
      cameraMove: 'static',
      narrativeBeat: '余波收束',
      characterIds: ['char_zhou_base'],
      locationId: 'loc_corridor',
      hasVisibleLipSync: false,
      actingBeat: '周临放下钥匙，呼出一口长气转身走向楼梯',
      emotionBeat: '紧绷之后慢慢沉落，背影略显疲惫却不再慌张',
      keyframePrompt: `${STYLE_LOCK} 高角度中景，周临居画框中部偏右转身。`,
      videoPrompt: `${STYLE_LOCK} 固定机位，周临慢步离开走廊光区。`,
    })
    p.canvasPlan.pilotShotIds = ['sh_01', 'sh_02', 'sh_04']
  }, 'pilot-missing-fulcrum')
  expectCode((p) => { p.clipPlan.preserveDramaPauses = false }, 'drama-pause-guard-disabled')
  expectCode((p) => { p.clipPlan.exportConfirmRequired = false }, 'export-confirm-guard-disabled')
  expectCode((p) => { p.clipPlan.exportVersions = ['subtitled-master'] }, 'invalid-export-versions')
  expectCode((p) => { p.clipPlan.exportVersions = ['subtitled-master', 'clean-mix', 'clean-mix'] }, 'invalid-export-versions')
})
