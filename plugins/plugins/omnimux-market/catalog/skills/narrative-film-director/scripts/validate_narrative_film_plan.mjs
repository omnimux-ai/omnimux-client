#!/usr/bin/env node
/**
 * Zero-dependency deterministic pre-generation validator for narrative-film-director plans.
 *
 * Enforces 10 defect gates aligned with schemas/narrative-film-plan.schema.json:
 * 1. Schema completeness, unknown-key rejection, finite numbers, enums, unique IDs, and placeholders.
 * 2. Script spine, fulcrum references, 5-element scene breakdown, and non-documentary emotion range.
 * 3. Director vision conflict pairs, hollow buzzword-only look descriptions, and look lock fields.
 * 4. Paired asset registry, immutable state versioning (baseAssetId + distinct stateTag), and refs.
 * 5. Cross-shot blocking baseline for multi-character shots, visible cast caps, and 3D directorStage fallback.
 * 6. Concrete actingBeat/emotionBeat (reject bare adjectives), shot variety, and combatContract.
 * 7. Form & medium guards (observational documentary pacing/moves/atmosphere; hybrid-2d-3d separation & light formula).
 * 8. Audio route contract (native-av notice/speaker, unified-dub voiceProfileId, silent lip-sync ban) and speech rate.
 * 9. Prompt hygiene & safety (burned subtitles, paths, external vendors, hardcoded models, minor ages).
 * 10. Canvas dry-run/pilot gate and Clip dramatic pause preservation / QA / confirmed dual-version export guards.
 *
 * Usage:
 *   node scripts/validate_narrative_film_plan.mjs --plan <path/to/narrative-film-plan.json> [--json]
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const VALID_FORMS = new Set([
  'narrative-short',
  'series-episode',
  'animation-hybrid',
  'documentary-observational',
])
const VALID_MEDIA = new Set(['live-action', 'stylized-3d', '2d-animation', 'hybrid-2d-3d'])
const VALID_ASPECT_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])
const VALID_LANGUAGES = new Set(['zh', 'en'])
const VALID_AUDIO_ROUTES = new Set(['native-av', 'unified-dub', 'silent-score-foley'])
const VALID_ACTS = new Set(['setup', 'escalation', 'fulcrum', 'climax', 'resolution', 'observation'])
const VALID_SHOT_SIZES = new Set([
  'extreme_wide',
  'wide',
  'full',
  'medium',
  'close_up',
  'extreme_close_up',
])
const VALID_CAMERA_ANGLES = new Set([
  'eye_level',
  'low_angle',
  'high_angle',
  'over_shoulder',
  'dutch',
  'top_down',
  'pov',
])
const VALID_CAMERA_MOVES = new Set([
  'static',
  'push_in',
  'pull_out',
  'pan_left',
  'pan_right',
  'tilt_up',
  'tilt_down',
  'orbit_left',
  'orbit_right',
  'handheld',
])
const VALID_EXPORT_VERSIONS = new Set(['subtitled-master', 'clean-mix'])

const VALID_DIRECTOR_PRESETS = new Set([
  'kubrick-geometry',
  'fincher-clinical',
  'spielberg-reaction',
  'hitchcock-suspense',
  'nolan-crosscut',
  'wong-kar-wai-drift',
  'scorsese-momentum',
  'kurosawa-epic',
  'villeneuve-monolith',
  'zhang-yimou-color',
  'hou-hsiao-hsien-static',
  'park-chan-wook-formal',
])

/** Symmetric conflict table aligned with references/06-director-presets-and-lighting-index.md. */
const DIRECTOR_CONFLICTS = new Map([
  ['kubrick-geometry', new Set(['fincher-clinical'])],
  ['fincher-clinical', new Set(['kubrick-geometry'])],
  ['spielberg-reaction', new Set(['nolan-crosscut', 'park-chan-wook-formal'])],
  ['nolan-crosscut', new Set(['spielberg-reaction'])],
  ['hitchcock-suspense', new Set(['scorsese-momentum'])],
  ['wong-kar-wai-drift', new Set(['scorsese-momentum'])],
  ['scorsese-momentum', new Set(['hitchcock-suspense', 'wong-kar-wai-drift', 'hou-hsiao-hsien-static', 'villeneuve-monolith'])],
  ['kurosawa-epic', new Set(['hou-hsiao-hsien-static'])],
  ['villeneuve-monolith', new Set(['scorsese-momentum'])],
  ['zhang-yimou-color', new Set(['hou-hsiao-hsien-static'])],
  ['hou-hsiao-hsien-static', new Set(['scorsese-momentum', 'kurosawa-epic', 'zhang-yimou-color'])],
  ['park-chan-wook-formal', new Set(['spielberg-reaction'])],
])

const ZH_MAX_CHARS_PER_SEC = 4.5
const EN_MAX_WORDS_PER_SEC = 3.0
const MAX_VISIBLE_CAST = 3
const MAX_CLOSEUP_CAST = 2

const PLACEHOLDER_RE = /\{\{[^}]+\}\}|\b(?:TODO|TBD|FIXME|XXX)\b/i
const HOLLOW_BUZZWORDS_RE = /(?:电影感|高级感|氛围感|大师级|大片感|史诗感|绝美|震撼|炸裂|cinematic|masterpiece|epic|stunning|gorgeous|ultra\s*detailed|8k|photorealistic)/gi
const MEASURABLE_LOOK_RE = /(?:\d+\s*[:：]\s*\d+|\d+\s*(?:mm|°|度|K|k|档|秒|fps)|广角|长焦|中焦|标准|深焦|浅景深|光比|侧光|逆光|顶光|窗光|低饱和|高反差|低调|漫射|冷青|琥珀|暖金|灰蓝|颗粒|wide|telephoto|shallow|deep\s+focus|low[\s-]?key|high[\s-]?contrast|backlight|side[\s-]?light|grain|desaturated|ratio|warm|cool|shadow)/i

const BARE_EMOTION_SET = new Set([
  '伤心', '难过', '悲伤', '愤怒', '生气', '开心', '高兴', '快乐', '害怕', '恐惧',
  '紧张', '焦虑', '绝望', '失望', '激动', '惊讶', '平静', '冷漠', '尴尬', '感动',
  'sad', 'angry', 'happy', 'scared', 'afraid', 'fearful', 'nervous', 'anxious',
  'shocked', 'surprised', 'calm', 'cold', 'upset', 'depressed', 'excited', 'emotional',
])

const NEGATIVE_PROMPT_CLAUSE_RE = /(?:^|[\r\n.;；。]|\s)(?:NEGATIVE\s+PROMPT|DO\s+NOT\s+GENERATE)\s*[:：]/i
const POSITIVE_RESUME_RE = /(?:[\r\n.;；。,，])\s*(?:POSITIVE(?:\s+PROMPT)?|正向(?:提示词)?|正片)\s*[:：]/i
const NEGATIVE_CLAUSE_END_RE = /(?:[\r\n.。!！；;])/

const BURNED_SUBTITLE_ZH_RE = /(?:生成字幕|添加字幕|烧录字幕|画面上显示字幕|底部字幕条|内嵌字幕|加上字幕)/i
const BURNED_SUBTITLE_EN_RE = /\b(?:burn(?:ed)?\s+subtitles?|render\s+subtitles?|add\s+captions?|with\s+subtitles?\s+on\s+screen|hardcoded?\s+subtitles?|caption\s+bar)\b/i

const PATH_LEAK_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|~\/\.claude|~\/\.codex|~\/\.gemini)/i
const EXTERNAL_VENDOR_RE = /\b(?:OmniAiLab|omniailabx|omniailab\.cn|WorkBuddy|kling-generation-runtime|salpx|agnes-(?:image|video))\b/i
const HARDCODED_MODEL_RE = /\b(?:Seedance\s*\d+(?:\.\d+)?|Kling\s*(?:O\d+|v?\d+(?:\.\d+)?)|MiniMax\s*H\d+|Nano\s*Banana(?:\s*Pro)?|Seedream\s*\d+(?:\.\d+)?|Wan\s*\d+(?:\.\d+)?|Vidu\s*Q?\d*|image2\.5|Veo\s*\d+(?:\.\d+)?|Sora\s*\d*)\b/i
const MINOR_AGE_ZH_RE = /(?<!\d)(?:[0-9]{1,3}|(?:[一二三四五六七八九十两][一二三四五六七八九十几两]{0,3}))\s*岁/g
const MINOR_AGE_EN_RE = /\b(?:[1-9]|1[0-7])\s*(?:-\s*|\s+)years?[\s-]?old\b|\b(?:aged?\s*(?:[1-9]|1[0-7]))\b/gi
const ZH_DIGIT_MAP = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'title',
  'form',
  'medium',
  'aspectRatio',
  'language',
  'audioRoute',
  'nativeAudioTimbreNotice',
  'scriptAnalysis',
  'lookBible',
  'assets',
  'blockingBaselines',
  'directorStage',
  'shots',
  'canvasPlan',
  'clipPlan',
])
const SCRIPT_KEYS = new Set(['spine', 'fulcrumSceneId', 'fulcrumShotId', 'weakestLinkNote', 'scenes'])
const SCENE_KEYS = new Set(['id', 'title', 'locationId', 'goal', 'obstacle', 'tactic', 'reversal', 'valueShift', 'emotionLevel'])
const LOOK_KEYS = new Set([
  'styleLockPrefix',
  'colorConstitution',
  'cameraBaseline',
  'lightingBaseline',
  'soundBible',
  'lightingFormula',
  'styleSeparationRule',
  'directorVision',
])
const VISION_KEYS = new Set(['primaryPreset', 'borrowedDimensions', 'frozenRules', 'forbiddenList'])
const BORROW_KEYS = new Set(['preset', 'dimension'])
const ASSETS_KEYS = new Set(['characters', 'locations', 'props'])
const CHAR_KEYS = new Set(['id', 'baseAssetId', 'stateTag', 'name', 'identityAnchor', 'actingProfile', 'voiceProfileId', 'assetId'])
const LOC_KEYS = new Set(['id', 'baseAssetId', 'stateTag', 'name', 'anchorDescription', 'lightingState', 'assetId'])
const PROP_KEYS = new Set(['id', 'baseAssetId', 'stateTag', 'name', 'appearanceLock', 'scaleRatioNote', 'assetId'])
const BLOCKING_KEYS = new Set(['sceneId', 'axisLine', 'cameraSide', 'placements'])
const PLACEMENT_KEYS = new Set(['characterId', 'position', 'facing', 'lockedByDefault'])
const STAGE_KEYS = new Set(['enabled', 'sceneIds', 'fallbackStrategy'])
const SHOT_KEYS = new Set([
  'id',
  'sceneId',
  'act',
  'durationSec',
  'shotSize',
  'cameraAngle',
  'cameraMove',
  'narrativeBeat',
  'characterIds',
  'locationId',
  'propIds',
  'speakerId',
  'dialogue',
  'hasVisibleLipSync',
  'actingBeat',
  'emotionBeat',
  'blockingNote',
  'isCombat',
  'combatContract',
  'atmosphereCue',
  'keyframePrompt',
  'videoPrompt',
])
const CANVAS_KEYS = new Set(['workspaceName', 'dryRunRequired', 'maxParallel', 'pilotShotIds'])
const CLIP_KEYS = new Set([
  'preserveDramaPauses',
  'requireDiagnosticsZeroError',
  'requireSnapshotReview',
  'requireSpeechVerification',
  'exportConfirmRequired',
  'exportVersions',
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function addIssue(issues, code, path, message, fix) {
  issues.push({ code, path, message, fix })
}

function checkAllowedKeys(issues, obj, allowed, path) {
  if (!isPlainObject(obj)) return
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      addIssue(issues, 'unknown-key', `${path}.${key}`, `未知字段 "${key}"`, `删除未在 schema 中定义的字段 "${key}"`)
    }
  }
}

function scanPlaceholders(issues, value, path) {
  if (typeof value === 'string') {
    if (PLACEHOLDER_RE.test(value)) {
      addIssue(issues, 'unresolved-placeholder', path, `存在未替换占位符: ${value.slice(0, 80)}`, '替换为真实确定的内容后再通过预检')
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => scanPlaceholders(issues, item, `${path}[${idx}]`))
    return
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      scanPlaceholders(issues, v, path ? `${path}.${k}` : k)
    }
  }
}

/**
 * Strip only each single NEGATIVE PROMPT clause (terminated by sentence punctuation or newline,
 * or explicitly resumed by POSITIVE:) so trailing positive content is never silently skipped.
 */
export function extractPositivePromptText(rawText) {
  if (typeof rawText !== 'string' || !rawText) return ''
  let text = rawText
  let output = ''
  while (text.length > 0) {
    const negMatch = NEGATIVE_PROMPT_CLAUSE_RE.exec(text)
    if (!negMatch) {
      output += text
      break
    }
    output += text.slice(0, negMatch.index)
    const afterNeg = text.slice(negMatch.index + negMatch[0].length)
    const resumeMatch = POSITIVE_RESUME_RE.exec(afterNeg)
    const endMatch = NEGATIVE_CLAUSE_END_RE.exec(afterNeg)
    if (resumeMatch && (!endMatch || resumeMatch.index <= endMatch.index)) {
      text = afterNeg.slice(resumeMatch.index + resumeMatch[0].length)
    } else if (endMatch) {
      text = afterNeg.slice(endMatch.index + endMatch[0].length)
    } else {
      break
    }
  }
  return output
}

function isBareEmotion(text) {
  if (!nonEmptyString(text)) return true
  const cleaned = text.trim().toLowerCase().replace(/[。！!.,，；;：:\s]/g, '')
  return BARE_EMOTION_SET.has(cleaned)
}

function countZhChars(text) {
  const cjk = text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)
  const digits = text.match(/[0-9]+/g) || []
  const latinWords = text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []
  return (cjk ? cjk.length : 0) + digits.reduce((sum, d) => sum + d.length, 0) + latinWords.length
}

function countEnWords(text) {
  const matches = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)
  return matches ? matches.length : 0
}

function parseZhAgeToken(token) {
  if (/^\d+$/.test(token)) return Number(token)
  if (token === '十几') return 14
  if (/^十[一二三四五六七八九两]{2}$/.test(token)) return 10 + ZH_DIGIT_MAP[token[1]]
  if (/^[一二三四五六七八九两]几$/.test(token)) return 10
  if (/^[一二三四五六七八九两]{2}$/.test(token)) return ZH_DIGIT_MAP[token[0]]
  if (token === '十') return 10
  if (/^十[一二三四五六七八九]$/.test(token)) return 10 + ZH_DIGIT_MAP[token[1]]
  if (/^[一二三四五六七八九]十$/.test(token)) return ZH_DIGIT_MAP[token[0]] * 10
  if (/^[一二三四五六七八九]十[一二三四五六七八九]$/.test(token)) {
    return ZH_DIGIT_MAP[token[0]] * 10 + ZH_DIGIT_MAP[token[2]]
  }
  if (token.length === 1 && Object.hasOwn(ZH_DIGIT_MAP, token)) return ZH_DIGIT_MAP[token]
  return null
}

function isMinorAgeMentioned(positiveText) {
  const zhMatches = positiveText.match(MINOR_AGE_ZH_RE) || []
  for (const hit of zhMatches) {
    const token = hit.replace(/\s*岁$/, '')
    const age = parseZhAgeToken(token)
    if (age !== null && age >= 0 && age < 18) return hit
  }
  const enMatch = positiveText.match(MINOR_AGE_EN_RE)
  return enMatch ? enMatch[0] : null
}

function checkLookMeasurable(issues, text, path) {
  if (!nonEmptyString(text)) return
  const stripped = text.replace(HOLLOW_BUZZWORDS_RE, '').replace(/[，。、；：,\s.!?/（）()]/g, '')
  if (stripped.length < 4 || !MEASURABLE_LOOK_RE.test(text)) {
    addIssue(
      issues,
      'hollow-look-description',
      path,
      '视觉基准缺少可执行的光学、光比、色温或构图参数，仅含空洞形容词',
      '补充可观察参数（例如 4:1 低调光比、47° 标准焦段、冷青暗部或自然窗光）',
    )
  }
}

/**
 * Validate a parsed narrative-film-plan object across all 10 deterministic gates.
 * @param {unknown} plan
 * @returns {{ ok: boolean; errors: Array<{ code: string; path: string; message: string; fix: string }>; summary: Record<string, number | string> }}
 */
export function validateNarrativeFilmPlan(plan) {
  /** @type {Array<{ code: string; path: string; message: string; fix: string }>} */
  const issues = []

  if (!isPlainObject(plan)) {
    addIssue(issues, 'schema-invalid', '$', '计划根节点必须是 JSON 对象', '提供符合 narrative-film-plan.schema.json 的对象')
    return { ok: false, errors: issues, summary: { errorCount: issues.length } }
  }

  // Gate 1: Schema completeness, unknown keys, enums, placeholders
  checkAllowedKeys(issues, plan, TOP_LEVEL_KEYS, '$')
  if (plan.schemaVersion !== '1.0') {
    addIssue(issues, 'schema-version', '$.schemaVersion', 'schemaVersion 必须为 "1.0"', '设置 "schemaVersion": "1.0"')
  }
  if (!nonEmptyString(plan.title)) addIssue(issues, 'missing-field', '$.title', '缺少 title', '填写片名')
  if (!VALID_FORMS.has(plan.form)) addIssue(issues, 'invalid-enum', '$.form', `不支持的 form: ${String(plan.form)}`, '改为 narrative-short / series-episode / animation-hybrid / documentary-observational')
  if (!VALID_MEDIA.has(plan.medium)) addIssue(issues, 'invalid-enum', '$.medium', `不支持的 medium: ${String(plan.medium)}`, '改为 live-action / stylized-3d / 2d-animation / hybrid-2d-3d')
  if (!VALID_ASPECT_RATIOS.has(plan.aspectRatio)) addIssue(issues, 'invalid-enum', '$.aspectRatio', `不支持的 aspectRatio: ${String(plan.aspectRatio)}`, '改为 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16')
  if (!VALID_LANGUAGES.has(plan.language)) addIssue(issues, 'invalid-enum', '$.language', `不支持的 language: ${String(plan.language)}`, '改为 zh 或 en')
  if (!VALID_AUDIO_ROUTES.has(plan.audioRoute)) addIssue(issues, 'invalid-enum', '$.audioRoute', `不支持的 audioRoute: ${String(plan.audioRoute)}`, '改为 native-av / unified-dub / silent-score-foley')
  if (typeof plan.nativeAudioTimbreNotice !== 'boolean') {
    addIssue(issues, 'missing-field', '$.nativeAudioTimbreNotice', 'nativeAudioTimbreNotice 必须是布尔值', '明确设置 true 或 false')
  }
  scanPlaceholders(issues, plan, '$')

  // Gate 4 prerequisite: Asset registry & immutable state versioning
  const charMap = new Map()
  const locMap = new Map()
  const propMap = new Map()
  const stateBuckets = new Map()

  const registerAssets = (list, map, allowedKeys, pathPrefix, anchorCheck) => {
    if (!Array.isArray(list)) {
      addIssue(issues, 'missing-field', pathPrefix, `${pathPrefix} 必须是数组`, `提供 ${pathPrefix} 数组`)
      return
    }
    list.forEach((item, idx) => {
      const p = `${pathPrefix}[${idx}]`
      if (!isPlainObject(item)) {
        addIssue(issues, 'schema-invalid', p, '资产项必须是对象', '按 schema 补齐对象字段')
        return
      }
      checkAllowedKeys(issues, item, allowedKeys, p)
      if (!nonEmptyString(item.id)) {
        addIssue(issues, 'missing-field', `${p}.id`, '资产缺少 id', '填写唯一资产 id')
      } else {
        const normalizedId = item.id.trim()
        if (map.has(normalizedId)) {
          addIssue(issues, 'duplicate-id', `${p}.id`, `重复资产 id: ${normalizedId}`, '为新状态或新资产分配独立 id')
        } else {
          map.set(normalizedId, item)
        }
      }
      if (!nonEmptyString(item.name)) addIssue(issues, 'missing-field', `${p}.name`, '资产缺少 name', '填写资产名称')
      anchorCheck(item, p)
      if (nonEmptyString(item.baseAssetId)) {
        const normalizedBase = item.baseAssetId.trim()
        const key = `${pathPrefix}:${normalizedBase}`
        const seen = stateBuckets.get(key) || []
        if (!nonEmptyString(item.stateTag)) {
          addIssue(issues, 'asset-state-missing-tag', `${p}.stateTag`, `共享 baseAssetId "${normalizedBase}" 的状态资产缺少 stateTag`, '补充唯一 stateTag（如 rain-soaked、night-outage）')
        } else {
          const normalizedTag = item.stateTag.trim().toLowerCase()
          if (seen.includes(normalizedTag)) {
            addIssue(issues, 'asset-state-collision', `${p}.stateTag`, `baseAssetId "${normalizedBase}" 下存在重复 stateTag "${normalizedTag}"`, '每个新状态必须新建独立 id 与唯一 stateTag，禁止覆写')
          } else {
            seen.push(normalizedTag)
          }
        }
        stateBuckets.set(key, seen)
      }
    })
  }

  if (!isPlainObject(plan.assets)) {
    addIssue(issues, 'missing-field', '$.assets', '缺少 assets 对象', '提供 characters / locations / props')
  } else {
    checkAllowedKeys(issues, plan.assets, ASSETS_KEYS, '$.assets')
    registerAssets(plan.assets.characters, charMap, CHAR_KEYS, '$.assets.characters', (item, p) => {
      if (!nonEmptyString(item.identityAnchor)) addIssue(issues, 'missing-field', `${p}.identityAnchor`, '角色缺少 identityAnchor', '补充固定外貌与服装锚点')
      if (!nonEmptyString(item.actingProfile)) addIssue(issues, 'missing-field', `${p}.actingProfile`, '角色缺少 actingProfile', '补充可观察的身体习惯与行为档案')
    })
    registerAssets(plan.assets.locations, locMap, LOC_KEYS, '$.assets.locations', (item, p) => {
      if (!nonEmptyString(item.anchorDescription)) addIssue(issues, 'missing-field', `${p}.anchorDescription`, '场景缺少 anchorDescription', '补充四分之三视角空景锚点')
      if (!nonEmptyString(item.lightingState)) addIssue(issues, 'missing-field', `${p}.lightingState`, '场景缺少 lightingState', '标明本场景资产的光线状态')
    })
    if (Array.isArray(plan.assets.locations) && plan.assets.locations.length === 0) {
      addIssue(issues, 'missing-field', '$.assets.locations', '至少需要 1 个场景资产', '先登记场景空景底图资产')
    }
    registerAssets(plan.assets.props, propMap, PROP_KEYS, '$.assets.props', (item, p) => {
      if (!nonEmptyString(item.appearanceLock)) addIssue(issues, 'missing-field', `${p}.appearanceLock`, '道具缺少 appearanceLock', '补充道具外观与材质锁')
      if (!nonEmptyString(item.scaleRatioNote)) addIssue(issues, 'missing-field', `${p}.scaleRatioNote`, '道具缺少 scaleRatioNote', '用相对手掌或桌面比例锁定尺寸')
    })
  }

  // Gate 2: Script spine, fulcrum, 5-element scenes, emotion range
  const sceneMap = new Map()
  if (!isPlainObject(plan.scriptAnalysis)) {
    addIssue(issues, 'missing-field', '$.scriptAnalysis', '缺少 scriptAnalysis', '补充全片主干、支点与场次五要素')
  } else {
    checkAllowedKeys(issues, plan.scriptAnalysis, SCRIPT_KEYS, '$.scriptAnalysis')
    if (!nonEmptyString(plan.scriptAnalysis.spine) || plan.scriptAnalysis.spine.trim().length < 4) {
      addIssue(issues, 'missing-spine', '$.scriptAnalysis.spine', '缺少有效全片主干 spine', '用一句话写清全片主角完成的核心动作')
    }
    if (!Array.isArray(plan.scriptAnalysis.scenes) || plan.scriptAnalysis.scenes.length === 0) {
      addIssue(issues, 'missing-field', '$.scriptAnalysis.scenes', 'scenes 至少包含 1 个场次', '填写至少 1 场五要素诊断')
    } else {
      const emotionLevels = []
      plan.scriptAnalysis.scenes.forEach((scene, idx) => {
        const p = `$.scriptAnalysis.scenes[${idx}]`
        if (!isPlainObject(scene)) {
          addIssue(issues, 'schema-invalid', p, '场次项必须是对象', '按 schema 补齐场次字段')
          return
        }
        checkAllowedKeys(issues, scene, SCENE_KEYS, p)
        if (!nonEmptyString(scene.id)) {
          addIssue(issues, 'missing-field', `${p}.id`, '场次缺少 id', '填写唯一场次 id')
        } else if (sceneMap.has(scene.id)) {
          addIssue(issues, 'duplicate-id', `${p}.id`, `重复场次 id: ${scene.id}`, '保证每场 id 唯一')
        } else {
          sceneMap.set(scene.id, scene)
        }
        for (const f of ['title', 'goal', 'obstacle', 'tactic', 'reversal', 'valueShift']) {
          if (!nonEmptyString(scene[f])) {
            addIssue(issues, 'missing-scene-element', `${p}.${f}`, `场次缺少五要素/标题字段 "${f}"`, `补全场次 "${f}"`)
          }
        }
        if (!nonEmptyString(scene.locationId) || !locMap.has(scene.locationId)) {
          addIssue(issues, 'unregistered-asset-ref', `${p}.locationId`, `场次引用了未登记的场景 "${String(scene.locationId)}"`, '在 assets.locations 中登记该场景 id')
        }
        if (!isFiniteNumber(scene.emotionLevel) || scene.emotionLevel < 0 || scene.emotionLevel > 10) {
          addIssue(issues, 'invalid-emotion-level', `${p}.emotionLevel`, 'emotionLevel 必须是 0 至 10 的有限数值', '填 0..10 数值')
        } else {
          emotionLevels.push(scene.emotionLevel)
        }
      })
      if (plan.form !== 'documentary-observational' && emotionLevels.length > 0) {
        const range = Math.max(...emotionLevels) - Math.min(...emotionLevels)
        if (range < 2) {
          addIssue(issues, 'flat-emotion-curve', '$.scriptAnalysis.scenes', `非纪录片情绪极差仅 ${range}（需 >= 2）`, '拉开铺垫与高潮支点场次的情绪强度梯度')
        }
      }
    }
    if (!nonEmptyString(plan.scriptAnalysis.fulcrumSceneId) || !sceneMap.has(plan.scriptAnalysis.fulcrumSceneId)) {
      addIssue(issues, 'invalid-fulcrum-ref', '$.scriptAnalysis.fulcrumSceneId', 'fulcrumSceneId 未指向已登记场次', '指向全片不可逆转折所在场次 id')
    }
  }

  // Gate 3: Look bible, hollow buzzword guard, director counter-example conflict pairs
  if (!isPlainObject(plan.lookBible)) {
    addIssue(issues, 'missing-field', '$.lookBible', '缺少 lookBible', '补齐风格锁定前缀、颜色宪法、机位/布光/声音基准')
  } else {
    checkAllowedKeys(issues, plan.lookBible, LOOK_KEYS, '$.lookBible')
    const minLookLengths = {
      styleLockPrefix: 8,
      colorConstitution: 8,
      cameraBaseline: 6,
      lightingBaseline: 6,
      soundBible: 6,
    }
    for (const [f, minLen] of Object.entries(minLookLengths)) {
      if (!nonEmptyString(plan.lookBible[f])) {
        addIssue(issues, 'missing-field', `$.lookBible.${f}`, `缺少 lookBible.${f}`, `填写完整的 ${f}`)
      } else if (plan.lookBible[f].trim().length < minLen) {
        addIssue(issues, 'look-field-too-short', `$.lookBible.${f}`, `lookBible.${f} 长度不足 ${minLen} 字符`, `补充可执行的 ${f} 细节`)
      }
    }
    checkLookMeasurable(issues, plan.lookBible.styleLockPrefix, '$.lookBible.styleLockPrefix')
    checkLookMeasurable(issues, plan.lookBible.cameraBaseline, '$.lookBible.cameraBaseline')
    checkLookMeasurable(issues, plan.lookBible.lightingBaseline, '$.lookBible.lightingBaseline')

    if (plan.medium === 'hybrid-2d-3d') {
      if (!nonEmptyString(plan.lookBible.lightingFormula)) {
        addIssue(issues, 'hybrid-missing-lighting-formula', '$.lookBible.lightingFormula', 'hybrid-2d-3d 必须指定全片单一光线措辞 lightingFormula', '用一句固定光线方向、色温与阴影长度描述统一混合层')
      }
      if (!nonEmptyString(plan.lookBible.styleSeparationRule)) {
        addIssue(issues, 'hybrid-missing-style-separation', '$.lookBible.styleSeparationRule', 'hybrid-2d-3d 必须指定质感分权规则 styleSeparationRule', '写明立体运动主体与手绘环境背景的分权边界')
      }
    }

    if (plan.lookBible.directorVision !== undefined) {
      const dv = plan.lookBible.directorVision
      if (!isPlainObject(dv)) {
        addIssue(issues, 'schema-invalid', '$.lookBible.directorVision', 'directorVision 必须是对象', '按 schema 补齐')
      } else {
        checkAllowedKeys(issues, dv, VISION_KEYS, '$.lookBible.directorVision')
        if (!VALID_DIRECTOR_PRESETS.has(dv.primaryPreset)) {
          addIssue(issues, 'invalid-enum', '$.lookBible.directorVision.primaryPreset', `未知导演原型: ${String(dv.primaryPreset)}`, '从 references/06-director-presets-and-lighting-index.md 选择有效 ID')
        }
        if (!Array.isArray(dv.frozenRules) || dv.frozenRules.length === 0) {
          addIssue(issues, 'missing-field', '$.lookBible.directorVision.frozenRules', 'frozenRules 至少需要 1 条', '写明全片冻结规则')
        }
        if (!Array.isArray(dv.forbiddenList) || dv.forbiddenList.length === 0) {
          addIssue(issues, 'missing-field', '$.lookBible.directorVision.forbiddenList', 'forbiddenList 至少需要 1 条', '写明禁用项')
        }
        if (dv.borrowedDimensions !== undefined) {
          if (!Array.isArray(dv.borrowedDimensions) || dv.borrowedDimensions.length > 2) {
            addIssue(issues, 'director-borrow-limit', '$.lookBible.directorVision.borrowedDimensions', 'borrowedDimensions 最多允许 2 项', '精简到 1 至 2 个借用维度')
          } else {
            const conflicts = DIRECTOR_CONFLICTS.get(dv.primaryPreset) || new Set()
            dv.borrowedDimensions.forEach((b, idx) => {
              const bp = `$.lookBible.directorVision.borrowedDimensions[${idx}]`
              if (!isPlainObject(b)) {
                addIssue(issues, 'schema-invalid', bp, '借用维度项必须是对象', '提供 preset 与 dimension')
                return
              }
              checkAllowedKeys(issues, b, BORROW_KEYS, bp)
              if (!VALID_DIRECTOR_PRESETS.has(b.preset)) {
                addIssue(issues, 'invalid-enum', `${bp}.preset`, `未知导演原型: ${String(b.preset)}`, '选用速查表中有效 ID')
              }
              if (!nonEmptyString(b.dimension)) {
                addIssue(issues, 'missing-field', `${bp}.dimension`, '缺少借用维度说明', '说明具体借用的单一维度')
              }
              if (b.preset === dv.primaryPreset) {
                addIssue(
                  issues,
                  'director-duplicate-preset',
                  `${bp}.preset`,
                  `借用导演 "${b.preset}" 不得与主导演重复`,
                  '移除与 primaryPreset 相同的借用项',
                )
              }
              if (conflicts.has(b.preset)) {
                addIssue(
                  issues,
                  'director-preset-conflict',
                  `${bp}.preset`,
                  `主导演 "${dv.primaryPreset}" 与借用导演 "${b.preset}" 互为反例机制冲突`,
                  '移除冲突借用，仅保留机制兼容的维度',
                )
              }
            })
          }
        }
      }
    }
  }

  // Gate 5 prerequisite: blocking baselines & directorStage
  const blockingByScene = new Map()
  if (!Array.isArray(plan.blockingBaselines)) {
    addIssue(issues, 'missing-field', '$.blockingBaselines', 'blockingBaselines 必须是数组', '提供站位基线数组（无多人镜时可为空数组）')
  } else {
    plan.blockingBaselines.forEach((bl, idx) => {
      const p = `$.blockingBaselines[${idx}]`
      if (!isPlainObject(bl)) {
        addIssue(issues, 'schema-invalid', p, '站位基线必须是对象', '按 schema 补齐')
        return
      }
      checkAllowedKeys(issues, bl, BLOCKING_KEYS, p)
      if (!nonEmptyString(bl.sceneId) || !sceneMap.has(bl.sceneId)) {
        addIssue(issues, 'invalid-scene-ref', `${p}.sceneId`, `站位基线引用了未知场次 "${String(bl.sceneId)}"`, '引用 scriptAnalysis.scenes 中的有效 id')
      } else if (blockingByScene.has(bl.sceneId)) {
        addIssue(issues, 'duplicate-id', `${p}.sceneId`, `场次 "${bl.sceneId}" 重复定义了站位基线`, '每场仅保留一份站位基线')
      } else {
        blockingByScene.set(bl.sceneId, bl)
      }
      if (!nonEmptyString(bl.axisLine)) addIssue(issues, 'missing-field', `${p}.axisLine`, '缺少 180° 轴线说明 axisLine', '写明关系线两端地标')
      if (!nonEmptyString(bl.cameraSide)) addIssue(issues, 'missing-field', `${p}.cameraSide`, '缺少机位所在侧 cameraSide', '锁定主摄影机站侧')
      if (!Array.isArray(bl.placements) || bl.placements.length === 0) {
        addIssue(issues, 'missing-field', `${p}.placements`, 'placements 至少包含 1 个角色站位', '列出该场在场角色坐标与朝向')
      } else {
        bl.placements.forEach((pl, pIdx) => {
          const pp = `${p}.placements[${pIdx}]`
          if (!isPlainObject(pl)) return
          checkAllowedKeys(issues, pl, PLACEMENT_KEYS, pp)
          if (!nonEmptyString(pl.characterId) || !charMap.has(pl.characterId)) {
            addIssue(issues, 'unregistered-asset-ref', `${pp}.characterId`, `站位引用了未登记角色 "${String(pl.characterId)}"`, '先在 assets.characters 中登记')
          }
          if (!nonEmptyString(pl.position)) addIssue(issues, 'missing-field', `${pp}.position`, '缺少 position', '写明相对画框/地标位置')
          if (!nonEmptyString(pl.facing)) addIssue(issues, 'missing-field', `${pp}.facing`, '缺少 facing', '写明身体与视线朝向')
          if (typeof pl.lockedByDefault !== 'boolean') addIssue(issues, 'missing-field', `${pp}.lockedByDefault`, 'lockedByDefault 必须是布尔值', '默认设为 true')
        })
      }
    })
  }

  if (!isPlainObject(plan.directorStage)) {
    addIssue(issues, 'missing-field', '$.directorStage', '缺少 directorStage', '提供 enabled / sceneIds / fallbackStrategy')
  } else {
    checkAllowedKeys(issues, plan.directorStage, STAGE_KEYS, '$.directorStage')
    if (typeof plan.directorStage.enabled !== 'boolean') {
      addIssue(issues, 'missing-field', '$.directorStage.enabled', 'enabled 必须是布尔值', '设置 true 或 false')
    }
    if (!nonEmptyString(plan.directorStage.fallbackStrategy)) {
      addIssue(issues, 'director-stage-missing-fallback', '$.directorStage.fallbackStrategy', '缺少 3D 导演台桥接不可用时的 fallbackStrategy', '说明退回结构化站位表与静态构图参考锚点的策略')
    }
    if (!Array.isArray(plan.directorStage.sceneIds)) {
      addIssue(issues, 'missing-field', '$.directorStage.sceneIds', 'sceneIds 必须是数组', '提供字符串数组')
    } else if (plan.directorStage.enabled) {
      if (plan.directorStage.sceneIds.length === 0) {
        addIssue(issues, 'director-stage-missing-scenes', '$.directorStage.sceneIds', '启用 directorStage 时必须指定至少一个场次 id', '填入需要 3D 建模的场次 id')
      }
      plan.directorStage.sceneIds.forEach((sid, idx) => {
        if (!sceneMap.has(sid)) {
          addIssue(issues, 'invalid-scene-ref', `$.directorStage.sceneIds[${idx}]`, `directorStage 引用了未知场次 "${String(sid)}"`, '改为有效的场次 id')
        }
      })
    }
  }

  // Gates 5, 6, 7, 8, 9 across shots
  const shotMap = new Map()
  const speakingCharIds = new Set()
  const sceneShotSequences = new Map()

  if (!Array.isArray(plan.shots) || plan.shots.length === 0) {
    addIssue(issues, 'missing-field', '$.shots', 'shots 至少需要 1 个镜头', '补齐分镜列表')
  } else {
    plan.shots.forEach((shot, idx) => {
      const p = `$.shots[${idx}]`
      if (!isPlainObject(shot)) {
        addIssue(issues, 'schema-invalid', p, '镜头项必须是对象', '按 schema 补齐')
        return
      }
      checkAllowedKeys(issues, shot, SHOT_KEYS, p)
      if (!nonEmptyString(shot.id)) {
        addIssue(issues, 'missing-field', `${p}.id`, '镜头缺少 id', '填写唯一镜号 id')
      } else if (shotMap.has(shot.id)) {
        addIssue(issues, 'duplicate-id', `${p}.id`, `重复镜号 id: ${shot.id}`, '保证每镜 id 唯一')
      } else {
        shotMap.set(shot.id, shot)
      }
      if (!nonEmptyString(shot.sceneId) || !sceneMap.has(shot.sceneId)) {
        addIssue(issues, 'invalid-scene-ref', `${p}.sceneId`, `镜头引用了未知场次 "${String(shot.sceneId)}"`, '引用有效场次 id')
      } else {
        const list = sceneShotSequences.get(shot.sceneId) || []
        list.push({ idx, shot })
        sceneShotSequences.set(shot.sceneId, list)
      }
      if (!VALID_ACTS.has(shot.act)) addIssue(issues, 'invalid-enum', `${p}.act`, `未知 act: ${String(shot.act)}`, '改为 setup/escalation/fulcrum/climax/resolution/observation')
      if (!isFiniteNumber(shot.durationSec) || shot.durationSec <= 0 || shot.durationSec > 30) {
        addIssue(issues, 'invalid-duration', `${p}.durationSec`, 'durationSec 必须位于 (0, 30] 区间', '填合法秒数')
      }
      if (!VALID_SHOT_SIZES.has(shot.shotSize)) addIssue(issues, 'invalid-enum', `${p}.shotSize`, `未知 shotSize: ${String(shot.shotSize)}`, '选用合法景别')
      if (!VALID_CAMERA_ANGLES.has(shot.cameraAngle)) addIssue(issues, 'invalid-enum', `${p}.cameraAngle`, `未知 cameraAngle: ${String(shot.cameraAngle)}`, '选用合法机位角度')
      if (!VALID_CAMERA_MOVES.has(shot.cameraMove)) addIssue(issues, 'invalid-enum', `${p}.cameraMove`, `未知 cameraMove: ${String(shot.cameraMove)}`, '选用合法运镜')
      if (!nonEmptyString(shot.narrativeBeat)) addIssue(issues, 'missing-field', `${p}.narrativeBeat`, '缺少 narrativeBeat', '标明本镜承担的具体叙述拍')
      if (!nonEmptyString(shot.locationId) || !locMap.has(shot.locationId)) {
        addIssue(issues, 'unregistered-asset-ref', `${p}.locationId`, `镜头引用了未登记场景 "${String(shot.locationId)}"`, '先在 assets.locations 登记')
      }
      if (typeof shot.hasVisibleLipSync !== 'boolean') {
        addIssue(issues, 'missing-field', `${p}.hasVisibleLipSync`, 'hasVisibleLipSync 必须是布尔值', '明确设置 true 或 false')
      }

      const charIds = Array.isArray(shot.characterIds) ? shot.characterIds : []
      if (!Array.isArray(shot.characterIds)) {
        addIssue(issues, 'missing-field', `${p}.characterIds`, 'characterIds 必须是数组', '无人物时传 []')
      } else {
        const seenChars = new Set()
        for (const cid of charIds) {
          if (seenChars.has(cid)) {
            addIssue(issues, 'duplicate-character-ref', `${p}.characterIds`, `镜头重复引用角色 "${String(cid)}"`, '每个镜头 characterIds 内同一角色 id 仅列一次')
          }
          seenChars.add(cid)
          if (!charMap.has(cid)) {
            addIssue(issues, 'unregistered-asset-ref', `${p}.characterIds`, `镜头引用了未登记角色 "${String(cid)}"`, '先在 assets.characters 登记')
          }
        }
        // Cast caps & blocking baseline enforcement
        if (charIds.length > MAX_VISIBLE_CAST) {
          addIssue(issues, 'too-many-characters', `${p}.characterIds`, `单镜出镜角色数 ${charIds.length} 超过上限 ${MAX_VISIBLE_CAST}`, '将群戏拆分为正反打或远近层次镜头')
        }
        if ((shot.shotSize === 'close_up' || shot.shotSize === 'extreme_close_up') && charIds.length > MAX_CLOSEUP_CAST) {
          addIssue(issues, 'closeup-cast-overflow', `${p}.characterIds`, `近景/特写单镜角色数 ${charIds.length} 超过上限 ${MAX_CLOSEUP_CAST}`, '改为单人特写或双人反打')
        }
        if (seenChars.size >= 2 && sceneMap.has(shot.sceneId)) {
          const baseline = blockingByScene.get(shot.sceneId)
          if (!baseline) {
            addIssue(issues, 'missing-blocking-baseline', `${p}.sceneId`, `多人镜 (${shot.id}) 所属场次 "${shot.sceneId}" 缺少站位基线`, '在 blockingBaselines 中为该场次建立轴线与角色站位')
          } else {
            const placed = new Set((baseline.placements || []).map((x) => x.characterId))
            for (const cid of charIds) {
              if (!placed.has(cid)) {
                addIssue(issues, 'blocking-missing-character', `${p}.characterIds`, `角色 "${cid}" 未出现在场次 "${shot.sceneId}" 的站位基线中`, '补充该角色的初始位置与朝向')
              }
            }
          }
        }
        // Acting & emotion pre-compilation
        if (charIds.length > 0) {
          if (isBareEmotion(shot.actingBeat)) {
            addIssue(issues, 'bare-acting-beat', `${p}.actingBeat`, '有角色出镜时 actingBeat 不可为空或仅填裸情绪词', '改为可拍的具体目标、身体任务、眼神落点或倾听反应')
          }
          if (isBareEmotion(shot.emotionBeat)) {
            addIssue(issues, 'bare-emotion-beat', `${p}.emotionBeat`, '有角色出镜时 emotionBeat 不可为空或仅填裸情绪词', '改为含触发、认知延迟与余韵的情绪命题')
          }
        }
      }

      if (shot.propIds !== undefined) {
        if (!Array.isArray(shot.propIds)) {
          addIssue(issues, 'schema-invalid', `${p}.propIds`, 'propIds 必须是数组', '改为道具 id 数组')
        } else {
          for (const pid of shot.propIds) {
            if (!propMap.has(pid)) {
              addIssue(issues, 'unregistered-asset-ref', `${p}.propIds`, `镜头引用了未登记道具 "${String(pid)}"`, '先在 assets.props 登记')
            }
          }
        }
      }

      if (shot.isCombat === true && !nonEmptyString(shot.combatContract)) {
        addIssue(issues, 'missing-combat-contract', `${p}.combatContract`, '打斗/追逐镜 (isCombat: true) 必须填写 combatContract', '写明攻防成对节拍链、三空间锚点与轴线保护')
      }

      // Form-specific documentary rules
      if (plan.form === 'documentary-observational') {
        if (isFiniteNumber(shot.durationSec) && (shot.durationSec < 5 || shot.durationSec > 15)) {
          addIssue(issues, 'documentary-duration-out-of-range', `${p}.durationSec`, `观察式纪录片单镜时长 ${shot.durationSec}s 超出 [5, 15]s 范围`, '调整为 6 至 12 秒克制长镜')
        }
        if (shot.cameraMove === 'orbit_left' || shot.cameraMove === 'orbit_right') {
          addIssue(issues, 'documentary-forbidden-move', `${p}.cameraMove`, `观察式纪录片禁止炫技环绕运镜 "${shot.cameraMove}"`, '改为 static / handheld / push_in 等克制运镜')
        }
        if (!nonEmptyString(shot.atmosphereCue)) {
          addIssue(issues, 'documentary-missing-atmosphere', `${p}.atmosphereCue`, '观察式纪录片每镜必须填写 atmosphereCue（空气感线索）', '指定尘埃、水汽、热浪、轻雾或潮湿反光之一')
        }
      }

      // Audio route & speech rate
      const hasDialogue = nonEmptyString(shot.dialogue)
      if (nonEmptyString(shot.speakerId)) {
        if (!charMap.has(shot.speakerId)) {
          addIssue(issues, 'unregistered-asset-ref', `${p}.speakerId`, `speakerId 引用了未登记角色 "${shot.speakerId}"`, '先在 assets.characters 登记')
        } else {
          speakingCharIds.add(shot.speakerId)
        }
      }
      if (plan.audioRoute === 'silent-score-foley' && shot.hasVisibleLipSync === true) {
        addIssue(issues, 'silent-route-lip-sync', `${p}.hasVisibleLipSync`, 'silent-score-foley 路线禁止露脸对口型镜头', '改为无口型镜头或切换 audioRoute')
      }
      if (hasDialogue) {
        if (plan.audioRoute === 'native-av' && !nonEmptyString(shot.speakerId)) {
          addIssue(issues, 'native-av-missing-speaker', `${p}.speakerId`, 'native-av 路线下有台词镜头必须指定 speakerId', '绑定说话角色 id')
        }
        if (plan.audioRoute === 'unified-dub' && !nonEmptyString(shot.speakerId)) {
          addIssue(issues, 'unified-dub-missing-speaker', `${p}.speakerId`, 'unified-dub 路线下有台词镜头必须指定 speakerId', '绑定说话角色 id')
        }
        if (isFiniteNumber(shot.durationSec) && shot.durationSec > 0) {
          if (plan.language === 'zh') {
            const count = countZhChars(shot.dialogue)
            const maxAllowed = shot.durationSec * ZH_MAX_CHARS_PER_SEC
            if (count > maxAllowed) {
              addIssue(issues, 'dialogue-too-fast', `${p}.dialogue`, `中文台词 ${count} 字超过 ${shot.durationSec}s 上限 (${maxAllowed.toFixed(1)} 字)`, '精简台词或拆分拉长镜长')
            }
          } else if (plan.language === 'en') {
            const count = countEnWords(shot.dialogue)
            const maxAllowed = shot.durationSec * EN_MAX_WORDS_PER_SEC
            if (count > maxAllowed) {
              addIssue(issues, 'dialogue-too-fast', `${p}.dialogue`, `英文台词 ${count} 词超过 ${shot.durationSec}s 上限 (${maxAllowed.toFixed(1)} 词)`, '精简台词或拆分拉长镜长')
            }
          }
        }
      }

      // Prompt hygiene & safety (Gate 9)
      for (const promptField of ['keyframePrompt', 'videoPrompt']) {
        const raw = shot[promptField]
        const pp = `${p}.${promptField}`
        if (!nonEmptyString(raw)) {
          addIssue(issues, 'missing-field', pp, `缺少 ${promptField}`, `填写完整的 ${promptField}`)
          continue
        }
        const positive = extractPositivePromptText(raw)
        if (BURNED_SUBTITLE_ZH_RE.test(positive) || BURNED_SUBTITLE_EN_RE.test(positive)) {
          addIssue(issues, 'burned-subtitle-request', pp, '提示词正向内容请求烧录字幕或底部字幕条', '删去字幕渲染请求，字幕统一在 Clip 中装配')
        }
        if (PATH_LEAK_RE.test(raw)) {
          addIssue(issues, 'local-path-leak', pp, '提示词包含本机绝对路径或私有配置目录', '移除本地路径，仅引用资产 id 或工作流连线')
        }
        if (EXTERNAL_VENDOR_RE.test(raw)) {
          addIssue(issues, 'external-vendor-leak', pp, '提示词包含外部平台或第三方工具残词', '移除第三方平台标识，保持 OmniMux 原生表述')
        }
        if (HARDCODED_MODEL_RE.test(raw)) {
          addIssue(issues, 'hardcoded-model-id', pp, '提示词硬编码了具体模型名', '移除模型名，改由实时目录与画布节点参数决定')
        }
        const minorAge = isMinorAgeMentioned(positive)
        if (minorAge) {
          addIssue(issues, 'explicit-minor-age', pp, `正向提示词包含未成年具体岁数表述 "${minorAge}"`, '改为角色关系、服饰与体型描述')
        }
      }
    })

    // Shot variety: reject 3 consecutive shots in same scene with identical shotSize + cameraAngle
    for (const [sid, seq] of sceneShotSequences.entries()) {
      for (let i = 2; i < seq.length; i += 1) {
        const a = seq[i - 2].shot
        const b = seq[i - 1].shot
        const c = seq[i].shot
        if (
          a.shotSize === b.shotSize &&
          b.shotSize === c.shotSize &&
          a.cameraAngle === b.cameraAngle &&
          b.cameraAngle === c.cameraAngle
        ) {
          addIssue(
            issues,
            'repetitive-shot-framing',
            `$.shots[${seq[i].idx}]`,
            `场次 "${sid}" 连续 3 镜 (${a.id}, ${b.id}, ${c.id}) 重复同一景别与机位 (${c.shotSize}/${c.cameraAngle})`,
            '切换景别或机位角度以维持视觉推进',
          )
        }
      }
    }
  }

  // Gate 2 fulcrum shot ref check
  if (isPlainObject(plan.scriptAnalysis)) {
    if (!nonEmptyString(plan.scriptAnalysis.fulcrumShotId) || !shotMap.has(plan.scriptAnalysis.fulcrumShotId)) {
      addIssue(issues, 'invalid-fulcrum-ref', '$.scriptAnalysis.fulcrumShotId', 'fulcrumShotId 未指向有效镜号', '指向全片不可逆转折镜号 id')
    }
  }

  // Gate 8 route-level checks
  if (plan.audioRoute === 'native-av' && plan.nativeAudioTimbreNotice !== true) {
    addIssue(issues, 'native-av-notice-required', '$.nativeAudioTimbreNotice', 'native-av 路线必须设 nativeAudioTimbreNotice: true', '向用户告知多镜原生音轨音色可能波动并设 true')
  }
  if (plan.audioRoute === 'unified-dub') {
    for (const cid of speakingCharIds) {
      const role = charMap.get(cid)
      if (!role || !nonEmptyString(role.voiceProfileId)) {
        addIssue(issues, 'unified-dub-missing-voice', `$.assets.characters[${cid}]`, `unified-dub 路线下发声角色 "${cid}" 缺少 voiceProfileId`, '先查 omnimux_audio_voices 并为角色固定 voiceProfileId')
      }
    }
  }

  // Gate 10: Canvas pilot & Clip QA/export guards
  if (!isPlainObject(plan.canvasPlan)) {
    addIssue(issues, 'missing-field', '$.canvasPlan', '缺少 canvasPlan', '补充画布报价与试生配置')
  } else {
    checkAllowedKeys(issues, plan.canvasPlan, CANVAS_KEYS, '$.canvasPlan')
    if (plan.canvasPlan.dryRunRequired !== true) {
      addIssue(issues, 'canvas-dry-run-disabled', '$.canvasPlan.dryRunRequired', 'canvasPlan.dryRunRequired 必须为 true', '生片前必先执行 dry_run 报价确认')
    }
    if (!Number.isInteger(plan.canvasPlan.maxParallel) || plan.canvasPlan.maxParallel < 1 || plan.canvasPlan.maxParallel > 16) {
      addIssue(issues, 'invalid-max-parallel', '$.canvasPlan.maxParallel', 'maxParallel 必须是 1 至 16 的整数', '推荐设为 4')
    }
    if (!Array.isArray(plan.canvasPlan.pilotShotIds) || plan.canvasPlan.pilotShotIds.length === 0 || plan.canvasPlan.pilotShotIds.length > 3) {
      addIssue(issues, 'invalid-pilot-shots', '$.canvasPlan.pilotShotIds', 'pilotShotIds 须为 1 至 3 个代表镜 id', '填入开场定调、核心表演与全片支点镜 id')
    } else {
      const expectedPilot = Math.min(3, shotMap.size)
      if (shotMap.size >= 3 && plan.canvasPlan.pilotShotIds.length !== expectedPilot) {
        addIssue(issues, 'invalid-pilot-shots', '$.canvasPlan.pilotShotIds', `镜头总数 >= 3 时需选定 3 个试生镜（当前 ${plan.canvasPlan.pilotShotIds.length}）`, '选定开场、表演与支点 3 个代表镜试生')
      }
      const seenPilot = new Set()
      plan.canvasPlan.pilotShotIds.forEach((pid, idx) => {
        if (!shotMap.has(pid)) {
          addIssue(issues, 'invalid-pilot-shots', `$.canvasPlan.pilotShotIds[${idx}]`, `试生镜 id "${String(pid)}" 不存在`, '引用 shots 中的有效镜号')
        } else if (seenPilot.has(pid)) {
          addIssue(issues, 'invalid-pilot-shots', `$.canvasPlan.pilotShotIds[${idx}]`, `试生镜 id "${String(pid)}" 重复`, '保证试生镜互不重复')
        }
        seenPilot.add(pid)
      })
      const fulcrumShotId = isPlainObject(plan.scriptAnalysis) ? plan.scriptAnalysis.fulcrumShotId : ''
      if (shotMap.size >= 3 && nonEmptyString(fulcrumShotId) && shotMap.has(fulcrumShotId) && !seenPilot.has(fulcrumShotId)) {
        addIssue(issues, 'pilot-missing-fulcrum', '$.canvasPlan.pilotShotIds', `试生镜列表必须包含全片支点镜 "${fulcrumShotId}"`, '将 fulcrumShotId 纳入 pilotShotIds')
      }
    }
  }

  if (!isPlainObject(plan.clipPlan)) {
    addIssue(issues, 'missing-field', '$.clipPlan', '缺少 clipPlan', '补充剪辑质检与双版本导出守卫配置')
  } else {
    checkAllowedKeys(issues, plan.clipPlan, CLIP_KEYS, '$.clipPlan')
    if (plan.clipPlan.preserveDramaPauses !== true) {
      addIssue(issues, 'drama-pause-guard-disabled', '$.clipPlan.preserveDramaPauses', '剧情影视剪辑必须设置 preserveDramaPauses: true', '禁止盲目静音裁切破坏表演停顿')
    }
    if (plan.clipPlan.requireDiagnosticsZeroError !== true) {
      addIssue(issues, 'clip-diagnostics-guard-disabled', '$.clipPlan.requireDiagnosticsZeroError', 'requireDiagnosticsZeroError 必须为 true', '交付前必过 clip_diagnostics 零 error 体检')
    }
    if (plan.clipPlan.requireSnapshotReview !== true) {
      addIssue(issues, 'clip-snapshot-guard-disabled', '$.clipPlan.requireSnapshotReview', 'requireSnapshotReview 必须为 true', '交付前必抽关键帧目视核验')
    }
    if (typeof plan.clipPlan.requireSpeechVerification !== 'boolean') {
      addIssue(issues, 'missing-field', '$.clipPlan.requireSpeechVerification', 'requireSpeechVerification 必须是布尔值', '有对白成片设为 true')
    }
    if (plan.clipPlan.exportConfirmRequired !== true) {
      addIssue(issues, 'export-confirm-guard-disabled', '$.clipPlan.exportConfirmRequired', 'exportConfirmRequired 必须为 true', '导出成片前必须经用户明确确认')
    }
    if (!Array.isArray(plan.clipPlan.exportVersions)) {
      addIssue(issues, 'invalid-export-versions', '$.clipPlan.exportVersions', 'exportVersions 必须是数组', '提供 ["subtitled-master", "clean-mix"]')
    } else {
      const versionSet = new Set()
      for (const v of plan.clipPlan.exportVersions) {
        if (!VALID_EXPORT_VERSIONS.has(v)) {
          addIssue(issues, 'invalid-export-versions', '$.clipPlan.exportVersions', `不支持的导出版本 "${String(v)}"`, '仅允许 subtitled-master / clean-mix')
        } else if (versionSet.has(v)) {
          addIssue(issues, 'invalid-export-versions', '$.clipPlan.exportVersions', `导出版本 "${String(v)}" 重复`, '移除重复项，仅保留 subtitled-master 与 clean-mix 各一项')
        }
        versionSet.add(v)
      }
      if (!versionSet.has('subtitled-master') || !versionSet.has('clean-mix')) {
        addIssue(issues, 'invalid-export-versions', '$.clipPlan.exportVersions', '必须同时声明 subtitled-master 与 clean-mix 双版本导出', '同时包含带字幕成片版与无字幕净声版')
      }
    }
  }

  return {
    ok: issues.length === 0,
    errors: issues,
    summary: {
      form: typeof plan.form === 'string' ? plan.form : '',
      medium: typeof plan.medium === 'string' ? plan.medium : '',
      sceneCount: sceneMap.size,
      shotCount: shotMap.size,
      characterCount: charMap.size,
      locationCount: locMap.size,
      errorCount: issues.length,
    },
  }
}

function parseCliArgs(argv) {
  let planPath = ''
  let asJson = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      asJson = true
    } else if (arg === '--plan') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('--plan 缺少文件路径参数')
      planPath = next
      i += 1
    } else {
      throw new Error(`未知参数: ${arg}`)
    }
  }
  if (!planPath) throw new Error('用法: node validate_narrative_film_plan.mjs --plan <file.json> [--json]')
  return { planPath, asJson }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const { planPath, asJson } = parseCliArgs(process.argv.slice(2))
    const raw = readFileSync(resolve(planPath), 'utf8')
    const parsed = JSON.parse(raw)
    const result = validateNarrativeFilmPlan(parsed)
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else if (result.ok) {
      process.stdout.write(`PASS narrative-film-plan (${result.summary.sceneCount} scenes, ${result.summary.shotCount} shots)\n`)
    } else {
      for (const err of result.errors) {
        process.stderr.write(`[${err.code}] ${err.path}: ${err.message} -> ${err.fix}\n`)
      }
      process.stderr.write(`FAIL (${result.errors.length} errors)\n`)
    }
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[cli-error] ${msg}\n`)
    process.exitCode = 1
  }
}
