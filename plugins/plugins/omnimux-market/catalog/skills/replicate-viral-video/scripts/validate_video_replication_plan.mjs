#!/usr/bin/env node
/**
 * validate_video_replication_plan.mjs
 *
 * Pre-generation zero-dependency validator for replicate-viral-video plans.
 * Enforces shot timing monotonicity, duration parity against the reference,
 * placeholder cleanliness, B-roll anti-lip-flap rules, forbidden claim isolation,
 * subject-swap physical action adaptation, redrawn/overlay-free reference hygiene,
 * motion-drive/still-motion routing, multi-shot generation unit packing guards,
 * model-dialect prompt linting, and keyframe QA checkpoint coverage.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const VALID_REF_KINDS = new Set(['inspiration', 'local-video', 'url'])
const VALID_RATIOS = new Set(['9:16', '16:9', '1:1', '4:5'])
const VALID_ROUTES = new Set(['talking-head', 'b-roll', 'motion-drive', 'still-motion', 'motion-code', 'product-real'])
const VALID_PRODUCTION_CLASSES = new Set([
  'live-action',
  'ai-video',
  'avatar',
  'cg-3d',
  'anim-2d',
  'stop-motion',
  'film-footage',
  'code-render',
  'screen-capture',
  'still-motion',
  'static-hold',
])
const VALID_UNIT_STRATEGIES = new Set(['remix', 'edit', 'keyframes', 'frames', 'text', 'motion-drive'])
const AI_GENERATION_ROUTES = new Set(['talking-head', 'b-roll', 'motion-drive'])
const PROMPT_OPTIONAL_ROUTES = new Set(['product-real', 'still-motion'])
const REAL_MATERIAL_CLASSES = new Set(['screen-capture', 'film-footage'])

const UNRESOLVED_PLACEHOLDER_RE = /\{\{[^{}]+\}\}/
const PERSON_MENTION_RE = /\b(?:person|model|creator|host|woman|man|girl|boy|hand|actor|presenter)\b|人物|模特|主播|女生|男生|出镜/i
const NO_TALKING_GUARD_RE = /(?:\b(?:no\s+(?:talking|speaking|speech|lip|mouth)|silent|mouth\s+closed|without\s+speaking)\b|禁止张嘴|不张嘴|无口播|闭口|静音)/i
const NEGATION_RE = /(?:\b(?:no|not|never|avoid|forbid|forbidden|without|zero|do\s+not|don['’]t)\b|禁止|严禁|不得|不要|不出现|不含|切勿)/i

const IMAGE_TAG_RES = [
  /@图片(\d+)/g,
  /@Image(\d+)/g,
  /@Element(\d+)/g,
  /@Subject(\d+)/g,
  /(?<![@<])图片(\d+)/g,
  /(?<![@<])图(\d+)/g,
  /\b[Ii]mage\s+(\d+)\b/g,
]
const ZERO_BASED_IMAGE_TAG_RE = /<IMAGE_(\d+)>/g
const VIDEO_TAG_RES = [
  /@视频(\d+)/g,
  /@Video(\d+)/g,
  /(?<![@<])视频(\d+)/g,
  /\b[Vv]ideo\s+(\d+)\b/g,
]
const SHOT_NUM_RES = [
  /\[Shot\s+(\d+)\]/g,
  /镜头\s*(\d+)/g,
  /第\s*(\d+)\s*个镜头/g,
  /\bShot\s+(\d+)\b/g,
]
const SEEDANCE_EDIT_TRIGGER_RE = /编辑视频|增加|加上|删除|去掉|修改|替换|改成|换成|延长|延续|续写/
const SEEDANCE20_SECONDS_RE = /镜头\s*\d+\s*[（(]\s*\d|从\s*\d+(?:\.\d+)?\s*秒起/
const KLING_BUZZWORD_RE = /\b(?:premium look|masterpiece|8k|best quality|cinematic masterpiece)\b/i
const CJK_RE = /[\u3400-\u9fff]/g

function isRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0
}

function escapeRegExp(v) {
  return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function makeProblem(code, at, message, fix) {
  return { code, at, message, fix }
}

function checkForbiddenClaims(text, forbiddenClaims, at, errors) {
  if (!text || forbiddenClaims.length === 0) return
  const clauses = text.split(/[.\n;。；!！?？]+/)
  for (const claim of forbiddenClaims) {
    const re = new RegExp(escapeRegExp(claim), 'i')
    for (const clause of clauses) {
      if (re.test(clause) && !NEGATION_RE.test(clause)) {
        errors.push(makeProblem('forbidden-claim-leak', at, `forbidden claim "${claim}" leaked in non-negative clause`, `Remove "${claim}" or restrict it to an explicit prohibition clause.`))
        break
      }
    }
  }
}

function countCjk(text) {
  return (text.match(CJK_RE) || []).length
}

function maxCapturedIndex(text, regexes) {
  let maxIdx = 0
  for (const base of regexes) {
    const re = new RegExp(base.source, base.flags)
    for (const match of text.matchAll(re)) {
      const idx = Number.parseInt(match[1], 10)
      if (Number.isFinite(idx) && idx > maxIdx) maxIdx = idx
    }
  }
  return maxIdx
}

/**
 * Lint a generation prompt against reference slot bounds, multi-shot count parity,
 * and target model dialect conventions.
 * @param {string} text
 * @param {{ model?: string; strategy?: string; refImageCount?: number; refVideoCount?: number; expectedShotCount?: number; at?: string }} [options]
 * @returns {{ errors: Array<{ code: string; at: string; message: string; fix: string }>; warnings: Array<{ code: string; at: string; message: string; fix: string }> }}
 */
export function lintPromptForModel(text, options = {}) {
  const errors = []
  const warnings = []
  const body = typeof text === 'string' ? text : ''
  const at = nonEmptyString(options.at) ? options.at : 'prompt'
  if (!body.trim()) return { errors, warnings }

  const model = typeof options.model === 'string' ? options.model.trim().toLowerCase() : ''
  const strategy = typeof options.strategy === 'string' ? options.strategy.trim().toLowerCase() : ''
  const refImageCount = Number.isInteger(options.refImageCount) && options.refImageCount >= 0
    ? options.refImageCount
    : undefined
  const refVideoCount = Number.isInteger(options.refVideoCount) && options.refVideoCount >= 0
    ? options.refVideoCount
    : undefined
  const expectedShotCount = Number.isInteger(options.expectedShotCount) && options.expectedShotCount >= 1
    ? options.expectedShotCount
    : undefined

  // Reference image tag bounds
  if (refImageCount !== undefined) {
    let maxImg = maxCapturedIndex(body, IMAGE_TAG_RES)
    const zeroRe = new RegExp(ZERO_BASED_IMAGE_TAG_RE.source, ZERO_BASED_IMAGE_TAG_RE.flags)
    for (const match of body.matchAll(zeroRe)) {
      const idx = Number.parseInt(match[1], 10) + 1
      if (Number.isFinite(idx) && idx > maxImg) maxImg = idx
    }
    if (maxImg > refImageCount) {
      errors.push(makeProblem(
        'prompt-ref-index-out-of-bounds',
        at,
        `prompt references image #${maxImg}, but only ${refImageCount} reference image(s) are declared`,
        'Renumber image references to match the uploaded reference slots or attach the missing image.',
      ))
    }
  }

  // Reference video tag bounds
  if (refVideoCount !== undefined) {
    const maxVid = maxCapturedIndex(body, VIDEO_TAG_RES)
    if (maxVid > refVideoCount) {
      errors.push(makeProblem(
        'prompt-ref-index-out-of-bounds',
        at,
        `prompt references video #${maxVid}, but only ${refVideoCount} reference video(s) are declared`,
        'Renumber video references to match the uploaded video slots or attach the missing reference video.',
      ))
    }
  }

  // Multi-shot count parity
  if (expectedShotCount !== undefined && expectedShotCount > 1) {
    const maxShotNum = maxCapturedIndex(body, SHOT_NUM_RES)
    if (maxShotNum > 0 && maxShotNum !== expectedShotCount) {
      errors.push(makeProblem(
        'prompt-shot-count-mismatch',
        at,
        `prompt numbers up to shot ${maxShotNum}, but generation unit contains ${expectedShotCount} shot(s)`,
        `Align shot numbering in the prompt to cover exactly ${expectedShotCount} shots.`,
      ))
    }
  }

  const cjkLen = countCjk(body)

  // Seedance 2.5 dialect checks
  if (/^seedance[-_]?2\.5/i.test(model)) {
    if (cjkLen > 500) {
      warnings.push(makeProblem(
        'prompt-model-length-exceeded',
        at,
        `prompt has ${cjkLen} CJK characters, exceeding Seedance 2.5 guidance of 500 characters`,
        'Trim redundant appearance descriptions (keep them in the reference frame) to stay within 500 CJK characters.',
      ))
    }
    const usesRefs = (refImageCount ?? 0) > 0 || (refVideoCount ?? 0) > 0 || strategy === 'remix' || strategy === 'keyframes'
    if (usesRefs && strategy !== 'edit') {
      const hit = body.match(SEEDANCE_EDIT_TRIGGER_RE)
      if (hit) {
        warnings.push(makeProblem(
          'prompt-seedance-edit-trigger-word',
          at,
          `Seedance 2.5 reference prompt contains edit/extend trigger word "${hit[0]}"`,
          'Rephrase positively describing the target scene directly, or set strategy to "edit" if editing the source video.',
        ))
      }
    }
  }

  // Seedance 2.0 dialect checks
  if (/^seedance[-_]?2\.0/i.test(model)) {
    if (cjkLen > 500) {
      warnings.push(makeProblem(
        'prompt-model-length-exceeded',
        at,
        `prompt has ${cjkLen} CJK characters, exceeding Seedance 2.0 guidance of 500 characters`,
        'Shorten the prompt to focus on actions, camera behavior, and transitions within 500 CJK characters.',
      ))
    }
    const secHit = body.match(SEEDANCE20_SECONDS_RE)
    if (secHit) {
      errors.push(makeProblem(
        'prompt-seedance20-forbid-seconds',
        at,
        `Seedance 2.0 prompt specifies per-shot seconds ("${secHit[0]}"), which is unstable on this model`,
        'Use sequential shot markers (e.g., 镜头1 / 镜头2) without hard per-shot second timestamps.',
      ))
    }
  }

  // Kling dialect checks
  if (/^kling/i.test(model)) {
    const buzzHit = body.match(KLING_BUZZWORD_RE)
    if (buzzHit) {
      warnings.push(makeProblem(
        'prompt-abstract-quality-buzzword',
        at,
        `Kling prompt contains abstract quality buzzword "${buzzHit[0]}"`,
        'Replace abstract quality adjectives with concrete lighting direction, texture, lens behavior, and physical motion.',
      ))
    }
  }

  // Veo / Runway English body preference (exempt quoted dialogue)
  if (/^(?:veo|runway)/i.test(model)) {
    const stripped = body.replace(/<d>[\s\S]*?<\/d>|"[^"]*"|“[^”]*”|「[^」]*」/g, '')
    const strippedCjk = countCjk(stripped)
    const strippedLen = stripped.replace(/\s+/g, '').length
    if (strippedCjk >= 6 && strippedLen > 0 && strippedCjk / strippedLen > 0.15) {
      warnings.push(makeProblem(
        'prompt-model-prefers-english',
        at,
        `model "${options.model}" performs better with English visual prompts (quoted dialogue may remain in source language)`,
        'Translate visual, camera, and action descriptions to concise English while keeping spoken dialogue in quotes.',
      ))
    }
  }

  return { errors, warnings }
}

/**
 * Validate a parsed video replication plan object.
 * @param {unknown} plan
 * @returns {{ ok: boolean; errors: Array<{ code: string; at: string; message: string; fix: string }>; warnings: Array<{ code: string; at: string; message: string; fix: string }> }}
 */
export function validateVideoReplicationPlan(plan) {
  const errors = []
  const warnings = []

  if (!isRecord(plan)) {
    return {
      ok: false,
      errors: [makeProblem('invalid-root', '(root)', 'plan must be a JSON object', 'Provide a JSON object matching schemas/video-replication-plan.schema.json.')],
      warnings,
    }
  }

  if (plan.schemaVersion !== 1) {
    errors.push(makeProblem('invalid-schema-version', 'schemaVersion', `schemaVersion must be 1, got ${JSON.stringify(plan.schemaVersion)}`, 'Set "schemaVersion": 1.'))
  }

  const targetModel = nonEmptyString(plan.targetModel) ? plan.targetModel.trim() : ''

  // Source validation
  const src = plan.source
  let refDuration = null
  if (!isRecord(src)) {
    errors.push(makeProblem('missing-source', 'source', 'source metadata is required', 'Add "source": { "referenceKind": "local-video", "durationSec": 15, "aspectRatio": "9:16" }.'))
  } else {
    if (!VALID_REF_KINDS.has(src.referenceKind)) {
      errors.push(makeProblem('invalid-reference-kind', 'source.referenceKind', `invalid referenceKind ${JSON.stringify(src.referenceKind)}`, 'Use one of: inspiration, local-video, url.'))
    }
    if (typeof src.durationSec !== 'number' || !Number.isFinite(src.durationSec) || src.durationSec <= 0) {
      errors.push(makeProblem('invalid-duration', 'source.durationSec', 'source.durationSec must be a positive number', 'Measure exact reference seconds via video_process(media_metadata).'))
    } else {
      refDuration = src.durationSec
    }
    if (!VALID_RATIOS.has(src.aspectRatio)) {
      errors.push(makeProblem('invalid-aspect-ratio', 'source.aspectRatio', `unsupported aspectRatio ${JSON.stringify(src.aspectRatio)}`, 'Use one of: 9:16, 16:9, 1:1, 4:5.'))
    }
  }

  // Target product validation
  const prod = plan.targetProduct
  const forbiddenClaims = []
  if (!isRecord(prod)) {
    errors.push(makeProblem('missing-target-product', 'targetProduct', 'targetProduct object is required', 'Add "targetProduct" grounded from products_get or confirmed user facts.'))
  } else {
    if (!nonEmptyString(prod.name)) {
      errors.push(makeProblem('missing-product-name', 'targetProduct.name', 'targetProduct.name must be non-empty', 'Set targetProduct.name to the verified product name.'))
    }
    if (!Array.isArray(prod.confirmedFacts)) {
      errors.push(makeProblem('missing-confirmed-facts', 'targetProduct.confirmedFacts', 'targetProduct.confirmedFacts must be an array', 'Provide an array of verified facts (may be empty if user supplied none yet).'))
    }
    if (!Array.isArray(prod.forbiddenClaims)) {
      errors.push(makeProblem('missing-forbidden-claims', 'targetProduct.forbiddenClaims', 'targetProduct.forbiddenClaims must be an array', 'Provide forbiddenClaims array listing source brand or unverified claim terms to isolate.'))
    } else {
      for (const term of prod.forbiddenClaims) {
        if (nonEmptyString(term)) forbiddenClaims.push(term.trim())
      }
    }
  }

  // Swaps validation
  let hasSwaps = false
  if (plan.swaps !== undefined) {
    if (!Array.isArray(plan.swaps)) {
      errors.push(makeProblem('invalid-swaps', 'swaps', 'swaps must be an array', 'Provide an array of { from, to, image? } entries.'))
    } else {
      hasSwaps = plan.swaps.length > 0
      for (let i = 0; i < plan.swaps.length; i += 1) {
        const sw = plan.swaps[i]
        const at = `swaps[${i}]`
        if (!isRecord(sw) || !nonEmptyString(sw.from) || !nonEmptyString(sw.to)) {
          errors.push(makeProblem('invalid-swap', at, 'each swap entry requires non-empty "from" and "to" strings', 'Set both "from" (source subject) and "to" (target subject).'))
          continue
        }
        if (UNRESOLVED_PLACEHOLDER_RE.test(sw.to)) {
          errors.push(makeProblem('unresolved-placeholder', `${at}.to`, 'swap target contains unresolved {{...}} placeholder', 'Replace all {{...}} placeholders with concrete subject descriptions.'))
        }
        checkForbiddenClaims(sw.to, forbiddenClaims, `${at}.to`, errors)
      }
    }
  }

  // Shots validation
  const shots = plan.shots
  let totalEndSec = 0
  const shotById = new Map()
  const shotOrder = new Map()
  const hasGenerationUnits = Array.isArray(plan.generationUnits) && plan.generationUnits.length > 0
  if (!Array.isArray(shots) || shots.length === 0) {
    errors.push(makeProblem('missing-shots', 'shots', 'shots must be a non-empty array', 'Add at least one shot entry with id, startSec, endSec, route, and prompt.'))
  } else {
    const seenIds = new Set()
    let prevEnd = 0
    for (let i = 0; i < shots.length; i += 1) {
      const s = shots[i]
      const at = `shots[${i}]`
      if (!isRecord(s)) {
        errors.push(makeProblem('invalid-shot', at, 'shot entry must be an object', 'Replace with a valid shot object.'))
        continue
      }
      if (!nonEmptyString(s.id)) {
        errors.push(makeProblem('missing-shot-id', `${at}.id`, 'shot id must be non-empty', 'Set a unique id such as "shot-01".'))
      } else if (seenIds.has(s.id)) {
        errors.push(makeProblem('duplicate-shot-id', `${at}.id`, `duplicate shot id "${s.id}"`, 'Give every shot a unique id.'))
      } else {
        seenIds.add(s.id)
        shotById.set(s.id, s)
        shotOrder.set(s.id, i)
      }

      const startValid = typeof s.startSec === 'number' && Number.isFinite(s.startSec) && s.startSec >= 0
      const endValid = typeof s.endSec === 'number' && Number.isFinite(s.endSec) && s.endSec > 0
      if (!startValid || !endValid || s.endSec <= s.startSec) {
        errors.push(makeProblem('invalid-shot-timing', at, 'startSec >= 0 and endSec > startSec are required', 'Use measured timestamps with endSec > startSec.'))
      } else {
        if (s.startSec < prevEnd - 1e-6) {
          errors.push(makeProblem('overlapping-shot-timing', `${at}.startSec`, `shot starts at ${s.startSec}s before previous shot ended at ${prevEnd}s`, 'Keep shot timestamps monotonic and non-overlapping.'))
        }
        prevEnd = s.endSec
        totalEndSec = Math.max(totalEndSec, s.endSec)
      }

      if (!VALID_ROUTES.has(s.route)) {
        errors.push(makeProblem('invalid-shot-route', `${at}.route`, `invalid route ${JSON.stringify(s.route)}`, 'Use one of: talking-head, b-roll, motion-drive, still-motion, motion-code, product-real.'))
      }

      if (s.productionClass !== undefined && !VALID_PRODUCTION_CLASSES.has(s.productionClass)) {
        errors.push(makeProblem('invalid-production-class', `${at}.productionClass`, `invalid productionClass ${JSON.stringify(s.productionClass)}`, `Use one of: ${[...VALID_PRODUCTION_CLASSES].join(', ')}.`))
      }

      const promptText = typeof s.prompt === 'string' ? s.prompt : ''
      const speechText = typeof s.speechText === 'string' ? s.speechText : ''
      if (!PROMPT_OPTIONAL_ROUTES.has(s.route) && !nonEmptyString(promptText)) {
        errors.push(makeProblem('missing-shot-prompt', `${at}.prompt`, `${s.route || 'generated'} shot requires a non-empty prompt`, 'Write the generation or scene prompt for this shot.'))
      }

      if (UNRESOLVED_PLACEHOLDER_RE.test(promptText) || UNRESOLVED_PLACEHOLDER_RE.test(speechText)) {
        errors.push(makeProblem('unresolved-placeholder', at, 'shot contains unresolved {{...}} template placeholder', 'Replace all {{...}} placeholders with concrete target copy or visual direction.'))
      }

      if (s.route === 'b-roll') {
        if (nonEmptyString(speechText)) {
          errors.push(makeProblem('broll-speech-conflict', `${at}.speechText`, 'b-roll shots must not carry on-camera speechText', 'Move dialogue to a talking-head shot or use global narration track instead of shot speechText.'))
        }
        if (PERSON_MENTION_RE.test(promptText) && s.forbidMouthMovement !== true && !NO_TALKING_GUARD_RE.test(promptText)) {
          errors.push(makeProblem('broll-missing-no-talk-guard', `${at}.prompt`, 'b-roll prompt depicting a person must explicitly forbid mouth movement/speaking', 'Set forbidMouthMovement: true and state no talking/mouth closed in prompt.'))
        }
      }

      if (s.route === 'talking-head' && !nonEmptyString(speechText)) {
        errors.push(makeProblem('talking-head-missing-speech', `${at}.speechText`, 'talking-head shot requires non-empty speechText for word-level alignment', 'Populate speechText with the exact spoken lines for this segment.'))
      }

      if (s.route === 'motion-drive') {
        const hasDriverRef = Array.isArray(s.references) && s.references.some(nonEmptyString)
        if (!hasDriverRef && s.usesDepthDrive !== true) {
          errors.push(makeProblem('motion-drive-missing-driver', at, 'motion-drive shot requires a clean reference clip in references or usesDepthDrive: true', 'Attach an overlay-free driver video reference or generate a depth map via video_depth and set usesDepthDrive: true.'))
        }
      }

      if (REAL_MATERIAL_CLASSES.has(s.productionClass) && AI_GENERATION_ROUTES.has(s.route)) {
        warnings.push(makeProblem(
          'real-material-routed-to-ai',
          `${at}.route`,
          `shot marked as ${s.productionClass} is routed to AI generation (${s.route})`,
          'Use product-real (user recording/authorized footage) or motion-code (rebuilt UI) instead of generating real pixels with video models.',
        ))
      }

      if ((s.usesSourceReference === true || s.route === 'motion-drive') && s.sourceFrameClean === false) {
        errors.push(makeProblem(
          'unclean-reference-overlay',
          `${at}.sourceFrameClean`,
          'source reference frame or driver clip still contains burnt-in overlays/subtitles',
          'Erase burnt-in subtitles, stickers, and watermarks before feeding the frame or clip to a generation model, then set sourceFrameClean: true.',
        ))
      }

      if (hasSwaps && s.usesSourceReference === true && AI_GENERATION_ROUTES.has(s.route) && !nonEmptyString(s.redrawnFirstFrame) && s.usesDepthDrive !== true) {
        errors.push(makeProblem(
          'stale-unredrawn-source-frame',
          `${at}.redrawnFirstFrame`,
          'swaps are declared, but shot feeds a raw source frame without redrawnFirstFrame',
          'Redraw the first frame with the swapped subject via omnimux_image_submit and record redrawnFirstFrame (or use video_depth with usesDepthDrive: true for motion-drive).',
        ))
      }

      checkForbiddenClaims(promptText, forbiddenClaims, `${at}.prompt`, errors)
      checkForbiddenClaims(speechText, forbiddenClaims, `${at}.speechText`, errors)

      if (targetModel && !hasGenerationUnits && nonEmptyString(promptText)) {
        const lintRes = lintPromptForModel(promptText, {
          model: targetModel,
          strategy: s.route === 'motion-drive' ? 'motion-drive' : undefined,
          refImageCount: Array.isArray(s.references) ? s.references.length : undefined,
          expectedShotCount: 1,
          at: `${at}.prompt`,
        })
        errors.push(...lintRes.errors)
        warnings.push(...lintRes.warnings)
      }
    }
  }

  const ceiling = totalEndSec > 0 ? totalEndSec : (refDuration ?? Infinity)

  // Adapt validation (required whenever swaps are non-empty)
  const adaptEntries = []
  if (hasSwaps && !Array.isArray(plan.adapt)) {
    errors.push(makeProblem(
      'missing-swap-adapt-check',
      'adapt',
      'swaps are present without an explicit adapt action-physics review array',
      'Audit every action touching a swapped subject and record rewrites in "adapt", or set "adapt": [] if all source actions still hold physically.',
    ))
  } else if (plan.adapt !== undefined && !Array.isArray(plan.adapt)) {
    errors.push(makeProblem('invalid-adapt', 'adapt', 'adapt must be an array', 'Provide an array of { atSec?, sourceAction?, reason?, adaptedAction } entries.'))
  } else if (Array.isArray(plan.adapt)) {
    for (let i = 0; i < plan.adapt.length; i += 1) {
      const entry = plan.adapt[i]
      const at = `adapt[${i}]`
      if (!isRecord(entry) || !nonEmptyString(entry.adaptedAction)) {
        errors.push(makeProblem('invalid-adapt-entry', at, 'each adapt entry requires a non-empty adaptedAction string', 'Specify how the action is rewritten for the swapped subject.'))
        continue
      }
      if (UNRESOLVED_PLACEHOLDER_RE.test(entry.adaptedAction)) {
        errors.push(makeProblem('unresolved-placeholder', `${at}.adaptedAction`, 'adaptedAction contains unresolved {{...}} placeholder', 'Replace placeholders with concrete physical action descriptions.'))
      }
      checkForbiddenClaims(entry.adaptedAction, forbiddenClaims, `${at}.adaptedAction`, errors)
      if (entry.atSec !== undefined) {
        if (typeof entry.atSec !== 'number' || !Number.isFinite(entry.atSec) || entry.atSec < 0 || entry.atSec > ceiling + 1e-6) {
          errors.push(makeProblem('adapt-time-out-of-range', `${at}.atSec`, `adapt atSec ${JSON.stringify(entry.atSec)} must be within [0, ${ceiling}]`, 'Use a timestamp inside the planned video duration.'))
        }
      }
      adaptEntries.push(entry)
    }
  }

  // Generation units validation
  if (plan.generationUnits !== undefined) {
    if (!Array.isArray(plan.generationUnits)) {
      errors.push(makeProblem('invalid-generation-units', 'generationUnits', 'generationUnits must be an array', 'Provide an array of generation unit definitions matching schemas/video-replication-plan.schema.json.'))
    } else {
      const seenUnitIds = new Set()
      const assignedShots = new Map()
      const unitSpans = []

      for (let i = 0; i < plan.generationUnits.length; i += 1) {
        const u = plan.generationUnits[i]
        const at = `generationUnits[${i}]`
        if (!isRecord(u)) {
          errors.push(makeProblem('invalid-generation-unit', at, 'generationUnit entry must be an object', 'Replace with a valid generationUnit object.'))
          continue
        }
        if (!nonEmptyString(u.id)) {
          errors.push(makeProblem('missing-unit-id', `${at}.id`, 'generation unit id must be non-empty', 'Set a unique id such as "G1".'))
        } else if (seenUnitIds.has(u.id)) {
          errors.push(makeProblem('duplicate-unit-id', `${at}.id`, `duplicate generation unit id "${u.id}"`, 'Give every generation unit a unique id.'))
        } else {
          seenUnitIds.add(u.id)
        }
        if (!VALID_UNIT_STRATEGIES.has(u.strategy)) {
          errors.push(makeProblem('invalid-unit-strategy', `${at}.strategy`, `invalid strategy ${JSON.stringify(u.strategy)}`, `Use one of: ${[...VALID_UNIT_STRATEGIES].join(', ')}.`))
        }
        const unitPrompt = typeof u.prompt === 'string' ? u.prompt : ''
        if (!nonEmptyString(unitPrompt)) {
          errors.push(makeProblem('missing-unit-prompt', `${at}.prompt`, 'generation unit requires a non-empty prompt', 'Write the consolidated generation prompt for this unit.'))
        } else {
          if (UNRESOLVED_PLACEHOLDER_RE.test(unitPrompt)) {
            errors.push(makeProblem('unresolved-placeholder', `${at}.prompt`, 'generation unit prompt contains unresolved {{...}} placeholder', 'Replace all {{...}} placeholders with concrete directions.'))
          }
          checkForbiddenClaims(unitPrompt, forbiddenClaims, `${at}.prompt`, errors)
        }

        const memberShots = []
        if (!Array.isArray(u.shotIds) || u.shotIds.length === 0) {
          errors.push(makeProblem('missing-unit-shots', `${at}.shotIds`, 'generation unit requires a non-empty shotIds array', 'List the shot IDs generated by this unit.'))
        } else {
          let prevOrder = -1
          let orderBroken = false
          for (const sid of u.shotIds) {
            if (!nonEmptyString(sid) || !shotById.has(sid)) {
              errors.push(makeProblem('unknown-unit-shot', `${at}.shotIds`, `unit references unknown shotId ${JSON.stringify(sid)}`, 'Use only valid IDs declared in top-level shots[].'))
              continue
            }
            if (assignedShots.has(sid)) {
              errors.push(makeProblem('duplicate-shot-in-units', `${at}.shotIds`, `shot "${sid}" is already assigned to unit "${assignedShots.get(sid)}"`, 'Assign each shot to at most one generation unit.'))
            } else {
              assignedShots.set(sid, nonEmptyString(u.id) ? u.id : at)
            }
            const curOrder = shotOrder.get(sid)
            if (curOrder !== undefined) {
              if (curOrder <= prevOrder && !orderBroken) {
                errors.push(makeProblem('unordered-unit-shots', `${at}.shotIds`, 'shotIds within a generation unit must follow strictly increasing timeline order', 'Sort shotIds to match their chronological order in shots[].'))
                orderBroken = true
              }
              prevOrder = curOrder
            }
            memberShots.push(shotById.get(sid))
          }
        }

        let unitDur = 0
        let unitStart = Infinity
        let unitEnd = 0
        for (const ms of memberShots) {
          if (typeof ms.startSec === 'number' && typeof ms.endSec === 'number' && ms.endSec > ms.startSec) {
            unitDur += ms.endSec - ms.startSec
            unitStart = Math.min(unitStart, ms.startSec)
            unitEnd = Math.max(unitEnd, ms.endSec)
          }
        }
        if (Number.isFinite(unitStart) && unitEnd > unitStart) {
          unitSpans.push({ start: unitStart, end: unitEnd })
        }

        if (typeof u.maxRefImages === 'number' && typeof u.refImageCount === 'number' && u.refImageCount > u.maxRefImages) {
          errors.push(makeProblem(
            'unit-ref-images-exceeded',
            `${at}.refImageCount`,
            `unit declares ${u.refImageCount} reference images, exceeding maxRefImages ${u.maxRefImages}`,
            'Reduce attached images or split the unit into smaller generation calls based on omnimux_models_list.',
          ))
        }
        if (typeof u.maxRefVideoSec === 'number' && unitDur > u.maxRefVideoSec + 1e-6 && ['remix', 'edit', 'motion-drive'].includes(u.strategy)) {
          errors.push(makeProblem(
            'unit-ref-video-duration-exceeded',
            `${at}.maxRefVideoSec`,
            `unit duration ${unitDur.toFixed(2)}s exceeds maxRefVideoSec ${u.maxRefVideoSec}s`,
            'Split the unit into shorter segments or trim reference clips before calling video_multi_ref.',
          ))
        }
        const hardcutCap = typeof u.maxHardcutSec === 'number' && u.maxHardcutSec > 0 ? u.maxHardcutSec : 10
        if (Array.isArray(u.shotIds) && u.shotIds.length > 1 && ['remix', 'keyframes', 'text'].includes(u.strategy) && unitDur > hardcutCap + 1e-6) {
          warnings.push(makeProblem(
            'unit-hardcut-duration-exceeded',
            at,
            `multi-shot unit spans ${unitDur.toFixed(2)}s across ${u.shotIds.length} shots, exceeding hardcut guideline ${hardcutCap}s`,
            'Split consecutive multi-shot hard cuts around 8 to 10 seconds to reduce drift and extra glitches.',
          ))
        }
        if (Array.isArray(u.shotIds) && u.shotIds.length === 1 && unitDur > 0 && unitDur < 1.5) {
          warnings.push(makeProblem(
            'short-unit-unstable',
            at,
            `single-shot unit duration is ${unitDur.toFixed(2)}s (<1.5s), which can be unstable`,
            'Merge with an adjacent shot in the same scene, or generate at the model minimum duration and natural-trim in Clip.',
          ))
        }
        if (hasSwaps && ['frames', 'keyframes'].includes(u.strategy) && u.redrawnFramesReady === false) {
          errors.push(makeProblem(
            'stale-unredrawn-source-frame',
            `${at}.redrawnFramesReady`,
            'unit uses source frames with active swaps before redrawn frames are ready',
            'Redraw the swapped subject into every reference frame before generating and set redrawnFramesReady: true.',
          ))
        }
        if (['remix', 'edit', 'motion-drive'].includes(u.strategy) && u.sourceClipClean === false) {
          errors.push(makeProblem(
            'unclean-reference-overlay',
            `${at}.sourceClipClean`,
            'unit feeds a source reference clip with burnt-in overlays/subtitles',
            'Remove burnt-in subtitles, stickers, and watermarks from the driver clip before generation and set sourceClipClean: true.',
          ))
        }

        // Discontinuous montage guard: disjoint one-off characters packed into unpinned multi-ref pool
        if (u.strategy === 'keyframes' && memberShots.length >= 3) {
          const charSets = memberShots.map((ms) => new Set(Array.isArray(ms.characterIds) ? ms.characterIds.filter(nonEmptyString) : []))
          const populatedCount = charSets.filter((set) => set.size > 0).length
          if (populatedCount >= 3) {
            const charFreq = new Map()
            for (const set of charSets) {
              for (const cid of set) charFreq.set(cid, (charFreq.get(cid) ?? 0) + 1)
            }
            const hasRecurring = [...charFreq.values()].some((count) => count >= 2)
            if (!hasRecurring) {
              let pairCount = 0
              let disjointCount = 0
              let sceneJumpCount = 0
              let scenePairCount = 0
              for (let k = 1; k < memberShots.length; k += 1) {
                const prevSet = charSets[k - 1]
                const curSet = charSets[k]
                if (prevSet.size > 0 && curSet.size > 0) {
                  pairCount += 1
                  let shared = false
                  for (const cid of curSet) {
                    if (prevSet.has(cid)) { shared = true; break }
                  }
                  if (!shared) disjointCount += 1
                }
                if (nonEmptyString(memberShots[k - 1].sceneId) && nonEmptyString(memberShots[k].sceneId)) {
                  scenePairCount += 1
                  if (memberShots[k - 1].sceneId !== memberShots[k].sceneId) sceneJumpCount += 1
                }
              }
              const highDisjoint = pairCount >= 2 && disjointCount >= 0.75 * pairCount
              const allDisjointOrSceneJumps = disjointCount === pairCount || (scenePairCount > 0 && sceneJumpCount >= 0.5 * scenePairCount)
              if (highDisjoint && allDisjointOrSceneJumps) {
                warnings.push(makeProblem(
                  'discontinuous-montage-pool-risk',
                  at,
                  'keyframes unit packs 3+ disjoint one-off character shots into an unpinned reference pool',
                  'Switch to per-shot "frames" locking or "edit" strategy to prevent cross-shot identity bleed.',
                ))
              }
            }
          }
        }

        if (nonEmptyString(unitPrompt)) {
          const lintRes = lintPromptForModel(unitPrompt, {
            model: nonEmptyString(u.model) ? u.model : targetModel,
            strategy: u.strategy,
            refImageCount: Number.isInteger(u.refImageCount) ? u.refImageCount : undefined,
            refVideoCount: Number.isInteger(u.refVideoCount) ? u.refVideoCount : undefined,
            expectedShotCount: Array.isArray(u.shotIds) ? u.shotIds.length : undefined,
            at: `${at}.prompt`,
          })
          errors.push(...lintRes.errors)
          warnings.push(...lintRes.warnings)
        }
      }

      if (unitSpans.length > 0) {
        for (let j = 0; j < adaptEntries.length; j += 1) {
          const atSec = adaptEntries[j].atSec
          if (typeof atSec === 'number' && Number.isFinite(atSec)) {
            const matched = unitSpans.some((span) => atSec >= span.start - 1e-3 && atSec <= span.end + 1e-6)
            if (!matched) {
              warnings.push(makeProblem(
                'adapt-time-unmapped',
                `adapt[${j}].atSec`,
                `adapt timestamp ${atSec}s does not fall within any generationUnit span`,
                'Verify the adapt timestamp matches a shot covered by generationUnits, or carry the rewrite into the corresponding shot prompt.',
              ))
            }
          }
        }
      }
    }
  }

  // Duration parity check unless overridden
  if (refDuration !== null && totalEndSec > 0) {
    const ratio = totalEndSec / refDuration
    if ((ratio > 1.15 || ratio < 0.85) && src?.lengthOverrideConfirmed !== true) {
      errors.push(makeProblem(
        'duration-drift-exceeded',
        'shots',
        `total planned duration (${totalEndSec.toFixed(2)}s) drifts >15% from reference (${refDuration.toFixed(2)}s)`,
        'Align shot durations within +-15% of reference, or set source.lengthOverrideConfirmed: true after user approval.',
      ))
    }
  }

  // QA checkpoints validation
  const cps = plan.qaCheckpointsSec
  if (!Array.isArray(cps) || cps.length < 3) {
    errors.push(makeProblem('insufficient-qa-checkpoints', 'qaCheckpointsSec', 'at least 3 qaCheckpointsSec timestamps are required for dual-frame comparison', 'Provide 3–6 checkpoint seconds covering hook, mid-body, and CTA.'))
  } else {
    for (let i = 0; i < cps.length; i += 1) {
      const t = cps[i]
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > ceiling + 1e-6) {
        errors.push(makeProblem('invalid-qa-checkpoint', `qaCheckpointsSec[${i}]`, `checkpoint ${JSON.stringify(t)} must be within [0, ${ceiling}]`, 'Set checkpoint seconds inside the planned video duration.'))
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}

function parseCliArgs(argv) {
  let planPath = ''
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--plan' && argv[i + 1]) {
      planPath = argv[++i]
    } else if (argv[i].startsWith('--plan=')) {
      planPath = argv[i].slice('--plan='.length)
    }
  }
  return { planPath }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { planPath } = parseCliArgs(process.argv.slice(2))
  if (!planPath) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('missing-arg', '--plan', '--plan <path> is required', 'Pass --plan <work_dir>/video-replication-plan.json.')], warnings: [] }))
    process.exit(1)
  }
  try {
    const parsed = JSON.parse(readFileSync(resolve(process.cwd(), planPath), 'utf8'))
    const result = validateVideoReplicationPlan(parsed)
    console.log(JSON.stringify(result, null, 2))
    process.exit(result.ok ? 0 : 1)
  } catch (err) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('unreadable-plan', planPath, err instanceof Error ? err.message : String(err), 'Verify the plan file exists and is valid JSON.')], warnings: [] }))
    process.exit(1)
  }
}
