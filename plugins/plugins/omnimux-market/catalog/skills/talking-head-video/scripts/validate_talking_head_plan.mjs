#!/usr/bin/env node
/**
 * Zero-dependency pre-flight validator for `talking-head-video` plans.
 * Enforces 10 deterministic production gates before paid AI generation or
 * batch headless code-motion rendering.
 *
 * Usage:
 *   node validate_talking_head_plan.mjs --plan <path/to/plan.json> [--json]
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const VALID_SCENARIOS = new Set([
  'tech-explainer',
  'product-tutorial',
  'creator-vlog',
  'hybrid-creative',
])
const VALID_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1', '4:5'])
const VALID_VISUAL_CLASSES = new Set([
  'talking-head',
  'real-footage',
  'ai-broll',
  'code-motion',
  'hybrid-code-ai',
])
const VALID_MOTION_FPS = new Set([24, 25, 30, 60])
const VALID_STYLE_ARCHETYPES = new Set([
  'hand-drawn-canvas',
  'swiss-data-grid',
  'isometric-architecture',
  'ui-walkthrough-1to1',
  'kinetic-typography',
  'light-3d-stage',
])

const MOTION_MIN_DURATION_SEC = 0.5
const MOTION_MAX_DURATION_SEC = 15
const MOTION_MAX_FRAMES = 600
const MAX_HYBRID_ASSETS = 8

const SILENT_GUARD_RE = /(?<!\bnon[- ])(?<!\bnot\s)\b(?:no\s+(?:talking|speaking|speech|lip|mouth)|silent|mouth\s+closed|without\s+speaking)\b|(?<!不要)(?<!不是)(?<!不)(?<!非)(?:禁止张嘴|不张嘴|闭口|无口播|静音)/i
const VENDOR_OR_PATH_LEAK_RE = /(?:Seedance|HappyWan|Kling|\bVeo\b|\bSora\b|Remotion|LibTV|即梦|剪映|WorkBuddy|Opus\s*5|GPT-6|\/Users\/|~\/\.claude|~\/\.codex|C:\\Users\\)/i

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function collectStrings(value, path = '$', out = []) {
  if (typeof value === 'string') {
    out.push({ path, text: value })
    return out
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectStrings(item, `${path}[${idx}]`, out))
    return out
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      collectStrings(child, `${path}.${key}`, out)
    }
  }
  return out
}

/**
 * Validate a talking-head video production plan across all 10 deterministic gates.
 * @param {unknown} plan
 * @returns {{ ok: boolean; errors: Array<{ code: string; path: string; message: string }>; summary: { beatCount: number; motionBeatCount: number; aiBrollBeatCount: number; hybridBeatCount: number } }}
 */
export function validateTalkingHeadPlan(plan) {
  /** @type {Array<{ code: string; path: string; message: string }>} */
  const errors = []
  const push = (code, path, message) => {
    errors.push({ code, path, message })
  }

  // Gate 1: INVALID_SCHEMA
  if (!isPlainObject(plan)) {
    push('INVALID_SCHEMA', '$', 'Plan must be a JSON object.')
    return {
      ok: false,
      errors,
      summary: { beatCount: 0, motionBeatCount: 0, aiBrollBeatCount: 0, hybridBeatCount: 0 },
    }
  }
  if (plan.schemaVersion !== '1.0') {
    push('INVALID_SCHEMA', '$.schemaVersion', 'schemaVersion must be "1.0".')
  }
  if (!isNonEmptyString(plan.title)) {
    push('INVALID_SCHEMA', '$.title', 'title must be a non-empty string.')
  }
  if (!VALID_SCENARIOS.has(plan.scenario)) {
    push('INVALID_SCHEMA', '$.scenario', `scenario must be one of: ${[...VALID_SCENARIOS].join(', ')}.`)
  }
  if (!VALID_ASPECT_RATIOS.has(plan.aspectRatio)) {
    push('INVALID_SCHEMA', '$.aspectRatio', `aspectRatio must be one of: ${[...VALID_ASPECT_RATIOS].join(', ')}.`)
  }
  if (!isNonEmptyString(plan.language)) {
    push('INVALID_SCHEMA', '$.language', 'language must be a non-empty string.')
  }
  if (!isPlainObject(plan.footageHandling)) {
    push('INVALID_SCHEMA', '$.footageHandling', 'footageHandling must be an object.')
  }
  if (!Array.isArray(plan.beats) || plan.beats.length === 0) {
    push('INVALID_SCHEMA', '$.beats', 'beats must be a non-empty array.')
  } else if (plan.beats.length > 80) {
    push('INVALID_SCHEMA', '$.beats', `beats may contain at most 80 items (received ${plan.beats.length}).`)
  }

  const beats = Array.isArray(plan.beats) ? plan.beats : []
  const seenBeatIds = new Set()
  let motionBeatCount = 0
  let aiBrollBeatCount = 0
  let hybridBeatCount = 0

  beats.forEach((beat, idx) => {
    const bp = `$.beats[${idx}]`
    if (!isPlainObject(beat)) {
      push('INVALID_SCHEMA', bp, 'Each beat must be an object.')
      return
    }
    if (!isNonEmptyString(beat.id)) {
      push('INVALID_SCHEMA', `${bp}.id`, 'beat.id must be a non-empty string.')
    } else if (seenBeatIds.has(beat.id.trim())) {
      push('INVALID_SCHEMA', `${bp}.id`, `Duplicate beat.id "${beat.id}".`)
    } else {
      seenBeatIds.add(beat.id.trim())
    }
    if (!VALID_VISUAL_CLASSES.has(beat.visualClass)) {
      push('INVALID_SCHEMA', `${bp}.visualClass`, `visualClass must be one of: ${[...VALID_VISUAL_CLASSES].join(', ')}.`)
    }
    if (typeof beat.durationSec !== 'number' || !Number.isFinite(beat.durationSec) || beat.durationSec <= 0) {
      push('INVALID_SCHEMA', `${bp}.durationSec`, 'durationSec must be a positive finite number.')
    }
    if (!isNonEmptyString(beat.scriptLine)) {
      push('INVALID_SCHEMA', `${bp}.scriptLine`, 'scriptLine must be a non-empty string.')
    }
    if (typeof beat.claimsRealProductEvidence !== 'boolean') {
      push('INVALID_SCHEMA', `${bp}.claimsRealProductEvidence`, 'claimsRealProductEvidence must be a boolean.')
    }
    if (typeof beat.requiresExactTextOrUi !== 'boolean') {
      push('INVALID_SCHEMA', `${bp}.requiresExactTextOrUi`, 'requiresExactTextOrUi must be a boolean.')
    }

    const vc = beat.visualClass
    const ms = isPlainObject(beat.motionSpec) ? beat.motionSpec : null

    // Gate 2: REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL
    if (beat.claimsRealProductEvidence === true) {
      const allowedRealFootage = vc === 'real-footage'
      const validRefs = Boolean(ms)
        && Array.isArray(ms.referenceAssets)
        && ms.referenceAssets.length >= 1
        && ms.referenceAssets.every(isNonEmptyString)
      const allowedVerifiedUi = vc === 'code-motion'
        && Boolean(ms)
        && ms.uiReconstruction === true
        && ms.verifiedAgainstRealUi === true
        && validRefs
      if (vc === 'ai-broll' || (!allowedRealFootage && !allowedVerifiedUi)) {
        push(
          'REAL_EVIDENCE_MUST_NOT_USE_AI_BROLL',
          `${bp}.visualClass`,
          'Beats claiming real product evidence must use real-footage or screenshot-verified code-motion UI reconstruction, never ai-broll.',
        )
      }
    }

    // Gate 3: EXACT_UI_OR_DATA_MUST_NOT_USE_AI_BROLL
    if (beat.requiresExactTextOrUi === true && (vc === 'ai-broll' || vc === 'talking-head')) {
      push(
        'EXACT_UI_OR_DATA_MUST_NOT_USE_AI_BROLL',
        `${bp}.visualClass`,
        'Beats requiring exact text, metrics, or UI layout must route to code-motion, hybrid-code-ai, or real-footage, never ai-broll or talking-head.',
      )
    }

    // Gate 4: MOTION_SEGMENT_BUDGET_EXCEEDED
    if (vc === 'code-motion' || vc === 'hybrid-code-ai') {
      motionBeatCount += 1
      if (!ms) {
        push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec`, 'code-motion and hybrid-code-ai beats require motionSpec.')
      } else {
        const dur = beat.durationSec
        if (typeof dur !== 'number' || !Number.isFinite(dur) || dur < MOTION_MIN_DURATION_SEC || dur > MOTION_MAX_DURATION_SEC) {
          push(
            'MOTION_SEGMENT_BUDGET_EXCEEDED',
            `${bp}.durationSec`,
            `Code-motion segment duration must be between ${MOTION_MIN_DURATION_SEC}s and ${MOTION_MAX_DURATION_SEC}s (received ${String(dur)}s).`,
          )
        }
        if (!VALID_MOTION_FPS.has(ms.fps)) {
          push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.fps`, 'motionSpec.fps must be one of 24, 25, 30, 60.')
        } else if (typeof dur === 'number' && Number.isFinite(dur) && Math.ceil(dur * ms.fps) > MOTION_MAX_FRAMES) {
          push(
            'MOTION_SEGMENT_BUDGET_EXCEEDED',
            `${bp}.motionSpec.fps`,
            `Segment exceeds ${MOTION_MAX_FRAMES} frame budget (${Math.ceil(dur * ms.fps)} frames). Split into shorter beats.`,
          )
        }
        if (!VALID_STYLE_ARCHETYPES.has(ms.styleArchetype)) {
          push(
            'MOTION_SEGMENT_BUDGET_EXCEEDED',
            `${bp}.motionSpec.styleArchetype`,
            `styleArchetype must be one of: ${[...VALID_STYLE_ARCHETYPES].join(', ')}.`,
          )
        }
        if (!Array.isArray(ms.paramsKeys) || ms.paramsKeys.length === 0) {
          push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.paramsKeys`, 'motionSpec.paramsKeys must list at least one externalized parameter key.')
        } else if (!ms.paramsKeys.every(isNonEmptyString)) {
          push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.paramsKeys`, 'motionSpec.paramsKeys entries must all be non-empty strings.')
        } else if (ms.paramsKeys.length > 32) {
          push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.paramsKeys`, 'motionSpec.paramsKeys may contain at most 32 entries.')
        } else if (new Set(ms.paramsKeys.map((k) => k.trim())).size !== ms.paramsKeys.length) {
          push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.paramsKeys`, 'motionSpec.paramsKeys must contain unique entries.')
        }
        if (ms.referenceAssets !== undefined) {
          if (!Array.isArray(ms.referenceAssets)) {
            push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.referenceAssets`, 'motionSpec.referenceAssets must be an array.')
          } else if (!ms.referenceAssets.every(isNonEmptyString)) {
            push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.referenceAssets`, 'motionSpec.referenceAssets entries must all be non-empty strings.')
          } else if (ms.referenceAssets.length > MAX_HYBRID_ASSETS) {
            push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.referenceAssets`, `motionSpec.referenceAssets may contain at most ${MAX_HYBRID_ASSETS} entries.`)
          } else if (new Set(ms.referenceAssets.map((k) => k.trim())).size !== ms.referenceAssets.length) {
            push('MOTION_SEGMENT_BUDGET_EXCEEDED', `${bp}.motionSpec.referenceAssets`, 'motionSpec.referenceAssets must contain unique entries.')
          }
        }
        if (ms.uiReconstruction === true) {
          const validRefCount = Array.isArray(ms.referenceAssets) && ms.referenceAssets.length >= 1 && ms.referenceAssets.every(isNonEmptyString)
          if (!validRefCount || ms.verifiedAgainstRealUi !== true) {
            push(
              'MOTION_SEGMENT_BUDGET_EXCEEDED',
              `${bp}.motionSpec`,
              'UI reconstruction beats require at least 1 valid referenceAssets entry and verifiedAgainstRealUi=true.',
            )
          }
        }

        // Gate 7a: ANTI_SLOP_OR_VENDOR_LEAK (anti-slop checks)
        const antiSlop = isPlainObject(ms.antiSlopChecks) ? ms.antiSlopChecks : null
        const requiredChecks = [
          'noPptBulletWall',
          'safeMarginAtLeast8Pct',
          'continuousTransitionPlanned',
          'noRawUnframedScreenshot',
        ]
        if (!antiSlop || requiredChecks.some((key) => antiSlop[key] !== true)) {
          push(
            'ANTI_SLOP_OR_VENDOR_LEAK',
            `${bp}.motionSpec.antiSlopChecks`,
            `All antiSlopChecks must be true (${requiredChecks.join(', ')}).`,
          )
        }
      }
    }

    // Gate 5: HYBRID_SPLIT_INCOMPLETE
    if (vc === 'hybrid-code-ai') {
      hybridBeatCount += 1
      const hs = isPlainObject(beat.hybridSplit) ? beat.hybridSplit : null
      if (
        !hs
        || !isNonEmptyString(hs.aiAssetScope)
        || !isNonEmptyString(hs.codeControlScope)
        || !Number.isInteger(hs.mountedAssetsCount)
        || hs.mountedAssetsCount < 1
        || hs.mountedAssetsCount > MAX_HYBRID_ASSETS
      ) {
        push(
          'HYBRID_SPLIT_INCOMPLETE',
          `${bp}.hybridSplit`,
          `hybrid-code-ai beats require non-empty aiAssetScope, codeControlScope, and mountedAssetsCount between 1 and ${MAX_HYBRID_ASSETS}.`,
        )
      }
    }

    // Gate 6: AI_BROLL_MISSING_SILENT_GUARD
    if (vc === 'ai-broll') {
      aiBrollBeatCount += 1
      if (beat.underVoiceover !== false) {
        const promptText = isNonEmptyString(beat.aiBrollPrompt) ? beat.aiBrollPrompt : ''
        if (!SILENT_GUARD_RE.test(promptText)) {
          push(
            'AI_BROLL_MISSING_SILENT_GUARD',
            `${bp}.aiBrollPrompt`,
            'ai-broll beats under voiceover must include an explicit silent/no-talking guard (e.g. "no talking, mouth closed" or "禁止张嘴/无口播").',
          )
        }
      }
    }
  })

  // Gate 7b: ANTI_SLOP_OR_VENDOR_LEAK (hardcoded closed vendor model/tool names or host paths)
  for (const item of collectStrings(plan)) {
    const match = item.text.match(VENDOR_OR_PATH_LEAK_RE)
    if (match) {
      push(
        'ANTI_SLOP_OR_VENDOR_LEAK',
        item.path,
        `Forbidden hardcoded vendor/model name or host path detected: "${match[0]}". Query live catalog via omnimux_models_list instead.`,
      )
    }
  }

  // Gate 8: ROUGH_CUT_OR_PAUSE_POLICY_INVALID
  const rc = isPlainObject(plan.roughCutPlan) ? plan.roughCutPlan : null
  if (!rc) {
    push('ROUGH_CUT_OR_PAUSE_POLICY_INVALID', '$.roughCutPlan', 'roughCutPlan is required.')
  } else {
    if (typeof rc.lockAudioRhythmFirst !== 'boolean') {
      push('INVALID_SCHEMA', '$.roughCutPlan.lockAudioRhythmFirst', 'lockAudioRhythmFirst must be a boolean.')
    }
    if (typeof rc.preserveEmotionalPauses !== 'boolean') {
      push('INVALID_SCHEMA', '$.roughCutPlan.preserveEmotionalPauses', 'preserveEmotionalPauses must be a boolean.')
    }
    const lockedByAudio = rc.lockAudioRhythmFirst === true
    const lockedByReverse = rc.reverseEditing === true
      && typeof rc.lockedVoiceoverDurationSec === 'number'
      && Number.isFinite(rc.lockedVoiceoverDurationSec)
      && rc.lockedVoiceoverDurationSec > 0
    if (!lockedByAudio && !lockedByReverse) {
      push(
        'ROUGH_CUT_OR_PAUSE_POLICY_INVALID',
        '$.roughCutPlan',
        'Either lockAudioRhythmFirst must be true, or reverseEditing=true must include lockedVoiceoverDurationSec > 0.',
      )
    }
    if (rc.preserveEmotionalPauses === true) {
      if (typeof rc.keepPauseSec !== 'number' || !Number.isFinite(rc.keepPauseSec) || rc.keepPauseSec < 0.08 || rc.keepPauseSec > 1.0) {
        push(
          'ROUGH_CUT_OR_PAUSE_POLICY_INVALID',
          '$.roughCutPlan.keepPauseSec',
          'When preserveEmotionalPauses is true, keepPauseSec must be between 0.08 and 1.0 seconds.',
        )
      }
    }
  }

  // Gate 9: REVIEW_WORKBENCH_OR_RETRY_CAP_INVALID
  const rp = isPlainObject(plan.reviewPlan) ? plan.reviewPlan : null
  if (
    !rp
    || rp.useTimelineMarkers !== true
    || !Number.isInteger(rp.snapshotCheckpointsCount)
    || rp.snapshotCheckpointsCount < 3
    || rp.snapshotCheckpointsCount > 20
    || !Number.isInteger(rp.maxRevisionRounds)
    || rp.maxRevisionRounds < 1
    || rp.maxRevisionRounds > 2
  ) {
    push(
      'REVIEW_WORKBENCH_OR_RETRY_CAP_INVALID',
      '$.reviewPlan',
      'reviewPlan must set useTimelineMarkers=true, snapshotCheckpointsCount between 3 and 20, and maxRevisionRounds between 1 and 2.',
    )
  }

  // Gate 10: BGM_OR_EXPORT_GATE_INVALID
  const bgm = isPlainObject(plan.bgmPlan) ? plan.bgmPlan : null
  if (!bgm || typeof bgm.enabled !== 'boolean') {
    push('BGM_OR_EXPORT_GATE_INVALID', '$.bgmPlan', 'bgmPlan with boolean enabled is required.')
  } else if (bgm.enabled === true) {
    const cuesValid = Array.isArray(bgm.emotionalArcCues)
      && bgm.emotionalArcCues.length > 0
      && bgm.emotionalArcCues.length <= 20
      && bgm.emotionalArcCues.every(isNonEmptyString)
    if (
      bgm.instrumental !== true
      || bgm.duckingEnabled !== true
      || bgm.humanSelectionRequired !== true
      || !cuesValid
    ) {
      push(
        'BGM_OR_EXPORT_GATE_INVALID',
        '$.bgmPlan',
        'Enabled bgmPlan requires instrumental=true, duckingEnabled=true, humanSelectionRequired=true, and 1-20 non-empty string emotionalArcCues[].',
      )
    }
  }

  const ep = isPlainObject(plan.exportPlan) ? plan.exportPlan : null
  if (
    !ep
    || ep.requireUserConfirm !== true
    || ep.diagnosticsZeroErrorRequired !== true
    || typeof ep.loudnessTargetLufs !== 'number'
    || !Number.isFinite(ep.loudnessTargetLufs)
    || ep.loudnessTargetLufs < -20
    || ep.loudnessTargetLufs > -10
    || (ep.truePeakLimitDbtp !== undefined
      && (typeof ep.truePeakLimitDbtp !== 'number'
        || !Number.isFinite(ep.truePeakLimitDbtp)
        || ep.truePeakLimitDbtp < -6
        || ep.truePeakLimitDbtp > 0))
  ) {
    push(
      'BGM_OR_EXPORT_GATE_INVALID',
      '$.exportPlan',
      'exportPlan requires requireUserConfirm=true, diagnosticsZeroErrorRequired=true, loudnessTargetLufs between -20 and -10, and optional truePeakLimitDbtp between -6 and 0.',
    )
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      beatCount: beats.length,
      motionBeatCount,
      aiBrollBeatCount,
      hybridBeatCount,
    },
  }
}

function parseCliArgs(argv) {
  let planPath = ''
  let asJson = argv.includes('--json')
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      asJson = true
    } else if (arg === '--plan') {
      if (!argv[i + 1]) throw new Error('Option --plan requires a file path.')
      planPath = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--plan=')) {
      planPath = arg.slice('--plan='.length)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!planPath) {
    throw new Error('Usage: node validate_talking_head_plan.mjs --plan <file.json> [--json]')
  }
  return { planPath: resolve(planPath), asJson }
}

function main() {
  const argv = process.argv.slice(2)
  let options
  try {
    options = parseCliArgs(argv)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, errors: [{ code: 'INVALID_SCHEMA', path: '$', message: msg }] }))
    } else {
      console.error(msg)
    }
    process.exit(1)
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(options.planPath, 'utf8'))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (options.asJson) {
      console.log(JSON.stringify({ ok: false, errors: [{ code: 'INVALID_SCHEMA', path: '$', message: `Failed to parse plan JSON: ${msg}` }] }))
    } else {
      console.error(`[INVALID_SCHEMA] Failed to parse plan JSON: ${msg}`)
    }
    process.exit(1)
  }
  const result = validateTalkingHeadPlan(parsed)
  if (options.asJson) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(`OK: ${result.summary.beatCount} beats (${result.summary.motionBeatCount} code-motion, ${result.summary.aiBrollBeatCount} ai-broll, ${result.summary.hybridBeatCount} hybrid) passed all 10 gates.`)
  } else {
    for (const err of result.errors) {
      console.error(`[${err.code}] ${err.path}: ${err.message}`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
}
