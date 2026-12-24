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
const VALID_OVERLAY_KINDS = new Set(['subtitle', 'huazi', 'title', 'sticker', 'badge'])
const VALID_REVIEW_DECISIONS = new Set(['confirm', 'override', 'unconfirmed'])
const VALID_TRANSITIONS = new Set([
  'start',
  'cut',
  'hard-cut',
  'jump',
  'fade',
  'dissolve',
  'wipe',
  'zoom',
  'flash',
  'black-flash',
  'white-flash',
  'blur',
  'slide',
  'match-cut',
  'shake',
  'spin',
  'whip',
  'glitch',
])
const VALID_EASINGS = new Set(['linear', 'ease-in', 'ease-out', 'ease-in-out'])
const AI_GENERATION_ROUTES = new Set(['talking-head', 'b-roll', 'motion-drive'])
const PROMPT_OPTIONAL_ROUTES = new Set(['product-real', 'still-motion'])
const REAL_MATERIAL_CLASSES = new Set(['screen-capture', 'film-footage'])

const UNRESOLVED_PLACEHOLDER_RE = /\{\{[^{}]+\}\}/
const PERSON_MENTION_RE = /\b(?:person|model|creator|host|woman|man|girl|boy|hand|actor|presenter)\b|人物|模特|主播|女生|男生|出镜/i
const NO_TALKING_GUARD_RE = /(?:\b(?:no\s+(?:talking|speaking|speech|lip|mouth)|silent|mouth\s+closed|without\s+speaking)\b|禁止张嘴|不张嘴|无口播|闭口|静音)/i
const NEGATION_RE = /(?:\b(?:no|not|never|avoid|forbid|forbidden|without|zero|do\s+not|don['’]t)\b|禁止|严禁|不得|不要|不出现|不含|切勿)/i

// 1-based explicit image reference tags (avoid matching compounds like 截图3/构图2/地图3 or specs like "image 16:9", "image 1080p60", "image 4K60", "image 2,000px").
const IMAGE_TAG_RES = [
  /@图片(\d+)(?!\d)/g,
  /@image\s*(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b|fps\b|hz\b|bit\b|mb\b|gb\b))/gi,
  /@element\s*(\d+)\b/gi,
  /@subject\s*(\d+)\b/gi,
  /(?<![@<\p{Script=Han}])图片\s*(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b)|\.\d)/gu,
  /参考图片\s*(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b)|\.\d)/gu,
  /(?<![@<\p{Script=Han}a-zA-Z0-9])图(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b)|\.\d)/gu,
  /参考图(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b)|\.\d)/gu,
  /\bimage\s+(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|x\d|px\b|p\d*\b|[kK]\d*\b|fps\b|hz\b|bit\b|mb\b|gb\b))/gi,
]
const ZERO_BASED_IMAGE_TAG_RE = /<image_(\d+)>/gi
// 1-based explicit video reference tags (avoid matching resolutions/rates like 视频1080p / 视频4K / video 1080p60 / video 2x / video 16:9).
const VIDEO_TAG_RES = [
  /@视频(\d+)(?!\d)/g,
  /@video\s*(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|p\d*\b|[kK]\d*\b|fps\b|x\d|hz\b|bit\b|mb\b|gb\b))/gi,
  /(?<![@<\p{Script=Han}])视频(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|p\d*\b|[kK]\d*\b|fps\b|x\d))/gu,
  /参考视频\s*(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|p\d*\b|[kK]\d*\b|fps\b|x\d))/gu,
  /\bvideo\s+(\d+)(?![\d,]|x\b|\s*(?:[:：]\s*\d|p\d*\b|[kK]\d*\b|fps\b|x\d|hz\b|bit\b|mb\b|gb\b))/gi,
]
const SHOT_NUM_RES = [
  /\[shot\s+(\d+)\]/gi,
  /镜头\s*(\d+)/g,
  /第\s*(\d+)\s*个镜头/g,
  /\bshot\s+(\d+)\b/gi,
]
const SEEDANCE_25_RE = /^seedance[-_]?2[._-]5(?:\b|[-_])/i
const SEEDANCE_20_RE = /^seedance[-_]?2[._-]0(?:\b|[-_])/i
const SEEDANCE_EDIT_TRIGGER_RE = /编辑视频|增加|加上|删除|去掉|修改|替换|改成|换成|延长|延续|续写/
const SEEDANCE20_SECONDS_RE = /镜头\s*\d+\s*[（(]\s*\d|从\s*\d+(?:\.\d+)?\s*秒起/
const KLING_BUZZWORD_RE = /\b(?:premium look|masterpiece|8k|best quality|cinematic masterpiece)\b/i
const KLING_ASSET_ROLES_RE = /(?:\[\s*asset\s+roles\s*\]|参考图分工|素材职责|角色映射|\basset\s+roles\s*:)/i
const MINIMAX_HAILUO_RE = /^(?:minimax|hailuo)/i
const SORA_RE = /^sora/i
const VIDU_PIXVERSE_WAN_RE = /^(?:vidu|pixverse|wan)/i
const CJK_RE = /[\u3400-\u9fff]/g

function isRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0
}

function isNonNegInt(v) {
  return Number.isInteger(v) && v >= 0
}

function isPosFinite(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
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

/**
 * Strip matched `<d>...</d>` spans linearly (avoids quadratic backtracking on unmatched `<d>` tags)
 * plus quoted dialogue spans so English-body model checks keep quoted dialogue intact.
 */
function stripQuotedDialogue(text) {
  let out = ''
  let pos = 0
  while (pos < text.length) {
    const open = text.indexOf('<d>', pos)
    if (open === -1) {
      out += text.slice(pos)
      break
    }
    const close = text.indexOf('</d>', open + 3)
    if (close === -1) {
      out += text.slice(pos)
      break
    }
    out += text.slice(pos, open)
    pos = close + 4
  }
  return out.replace(/"[^"]*"|“[^”]*”|「[^」]*」/g, '')
}

function collectCapturedIndices(text, regexes) {
  const indices = []
  for (const base of regexes) {
    const re = new RegExp(base.source, base.flags)
    for (const match of text.matchAll(re)) {
      const idx = Number.parseInt(match[1], 10)
      if (Number.isFinite(idx)) indices.push(idx)
    }
  }
  return indices
}

function maxCapturedIndex(text, regexes) {
  const indices = collectCapturedIndices(text, regexes)
  return indices.length > 0 ? Math.max(...indices) : 0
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
  const refImageCount = isNonNegInt(options.refImageCount) ? options.refImageCount : undefined
  const refVideoCount = isNonNegInt(options.refVideoCount) ? options.refVideoCount : undefined
  const expectedShotCount = Number.isInteger(options.expectedShotCount) && options.expectedShotCount >= 1
    ? options.expectedShotCount
    : undefined

  // 1-based image reference tag bounds (flag index 0 as invalid too)
  const oneBasedImgIndices = collectCapturedIndices(body, IMAGE_TAG_RES)
  if (oneBasedImgIndices.some((idx) => idx === 0)) {
    errors.push(makeProblem(
      'prompt-ref-index-out-of-bounds',
      at,
      'prompt uses 1-based image tag index 0 (valid 1-based indices start at 1)',
      'Start 1-based image tags at 1 (only <IMAGE_0> syntax is 0-based).',
    ))
  }
  if (refImageCount !== undefined) {
    let maxImg = oneBasedImgIndices.length > 0 ? Math.max(...oneBasedImgIndices) : 0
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

  // 1-based video reference tag bounds (flag index 0 as invalid too)
  const videoIndices = collectCapturedIndices(body, VIDEO_TAG_RES)
  if (videoIndices.some((idx) => idx === 0)) {
    errors.push(makeProblem(
      'prompt-ref-index-out-of-bounds',
      at,
      'prompt uses 1-based video tag index 0 (valid indices start at 1)',
      'Start video reference indices at 1.',
    ))
  }
  if (refVideoCount !== undefined) {
    const maxVid = videoIndices.length > 0 ? Math.max(...videoIndices) : 0
    if (maxVid > refVideoCount) {
      errors.push(makeProblem(
        'prompt-ref-index-out-of-bounds',
        at,
        `prompt references video #${maxVid}, but only ${refVideoCount} reference video(s) are declared`,
        'Renumber video references to match the uploaded video slots or attach the missing reference video.',
      ))
    }
  }

  // Multi-shot count parity (also catches single-shot prompts numbering Shot 2+)
  if (expectedShotCount !== undefined) {
    const maxShotNum = maxCapturedIndex(body, SHOT_NUM_RES)
    if (expectedShotCount > 1 && maxShotNum > 0 && maxShotNum !== expectedShotCount) {
      errors.push(makeProblem(
        'prompt-shot-count-mismatch',
        at,
        `prompt numbers up to shot ${maxShotNum}, but generation unit contains ${expectedShotCount} shot(s)`,
        `Align shot numbering in the prompt to cover exactly ${expectedShotCount} shots.`,
      ))
    } else if (expectedShotCount === 1 && maxShotNum > 1) {
      errors.push(makeProblem(
        'prompt-shot-count-mismatch',
        at,
        `single-shot prompt numbers up to shot ${maxShotNum}`,
        'Remove extra shot numbering or merge the additional shots into a multi-shot generation unit.',
      ))
    }
  }

  const cjkLen = countCjk(body)

  // Seedance 2.5 dialect checks (matches both seedance-2.5 and catalog seedance-2-5*)
  if (SEEDANCE_25_RE.test(model)) {
    if (cjkLen > 500) {
      warnings.push(makeProblem(
        'prompt-model-length-exceeded',
        at,
        `prompt has ${cjkLen} CJK characters, exceeding Seedance 2.5 guidance of 500 characters`,
        'Trim redundant appearance descriptions (keep them in the reference frame) to stay within 500 CJK characters.',
      ))
    }
    const usesRefs = (refImageCount ?? 0) > 0
      || (refVideoCount ?? 0) > 0
      || strategy === 'remix'
      || strategy === 'keyframes'
      || strategy === 'frames'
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

  // Seedance 2.0 dialect checks (matches both seedance-2.0 and catalog seedance-2-0*)
  if (SEEDANCE_20_RE.test(model)) {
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
    if (refImageCount !== undefined && refImageCount >= 3 && !KLING_ASSET_ROLES_RE.test(body)) {
      warnings.push(makeProblem(
        'prompt-kling-missing-asset-roles',
        at,
        `Kling prompt attaches ${refImageCount} reference images without an [Asset Roles] mapping section`,
        'Add an [Asset Roles] section explicitly stating what each reference image controls (subject, outfit, scene, or prop).',
      ))
    }
  }

  // MiniMax / Hailuo length check
  if (MINIMAX_HAILUO_RE.test(model) && body.trim().length > 2000) {
    warnings.push(makeProblem(
      'prompt-model-length-exceeded',
      at,
      `prompt has ${body.trim().length} characters, exceeding MiniMax/Hailuo guidance of 2000 characters`,
      'Trim redundant static descriptors so camera, motion, and subject instructions stay within 2000 characters.',
    ))
  }

  // Vidu / PixVerse / Wan length and buzzword check
  if (VIDU_PIXVERSE_WAN_RE.test(model)) {
    if (body.trim().length > 1200) {
      warnings.push(makeProblem(
        'prompt-model-length-exceeded',
        at,
        `prompt has ${body.trim().length} characters, exceeding ${options.model} guidance of 1200 characters`,
        'Focus on concrete subject motion and framing within 1200 characters.',
      ))
    }
    if (/^wan/i.test(model)) {
      const buzzHit = body.match(KLING_BUZZWORD_RE)
      if (buzzHit) {
        warnings.push(makeProblem(
          'prompt-abstract-quality-buzzword',
          at,
          `Wan prompt contains abstract quality buzzword "${buzzHit[0]}"`,
          'Replace abstract quality adjectives with concrete lighting, texture, and physical camera motion.',
        ))
      }
    }
  }

  // Veo / Runway / Sora English body preference (exempt quoted dialogue)
  if (/^(?:veo|runway|sora)/i.test(model)) {
    const stripped = stripQuotedDialogue(body)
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
    if (SORA_RE.test(model)) {
      const buzzHit = body.match(KLING_BUZZWORD_RE)
      if (buzzHit) {
        warnings.push(makeProblem(
          'prompt-abstract-quality-buzzword',
          at,
          `Sora prompt contains abstract quality buzzword "${buzzHit[0]}"`,
          'Describe observable lens optics, lighting quality, and physical motion instead of abstract buzzwords.',
        ))
      }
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

  if (plan.forensicsRef !== undefined && !nonEmptyString(plan.forensicsRef)) {
    errors.push(makeProblem('invalid-forensics-ref', 'forensicsRef', 'forensicsRef must be a non-empty string when provided', 'Provide the path or ID of the video_forensics JSON output.'))
  }
  if (plan.audioPlan !== undefined) {
    if (!isRecord(plan.audioPlan)) {
      errors.push(makeProblem('invalid-audio-plan', 'audioPlan', 'audioPlan must be an object when provided', 'Provide an object with optional voiceTrack, bgmTrack, and sfxEvents.'))
    } else {
      for (const trackKey of ['voiceTrack', 'bgmTrack']) {
        if (plan.audioPlan[trackKey] !== undefined && typeof plan.audioPlan[trackKey] !== 'string') {
          errors.push(makeProblem('invalid-audio-plan', `audioPlan.${trackKey}`, `audioPlan.${trackKey} must be a string`, `Set audioPlan.${trackKey} to a string path or omit it.`))
        }
      }
      if (plan.audioPlan.sfxEvents !== undefined) {
        if (!Array.isArray(plan.audioPlan.sfxEvents)) {
          errors.push(makeProblem('invalid-audio-plan', 'audioPlan.sfxEvents', 'audioPlan.sfxEvents must be an array', 'Provide an array of { atSec, kind, note? } objects.'))
        } else {
          for (let i = 0; i < plan.audioPlan.sfxEvents.length; i += 1) {
            const ev = plan.audioPlan.sfxEvents[i]
            const evAt = `audioPlan.sfxEvents[${i}]`
            if (!isRecord(ev) || typeof ev.atSec !== 'number' || !Number.isFinite(ev.atSec) || ev.atSec < 0 || !nonEmptyString(ev.kind)) {
              errors.push(makeProblem('invalid-audio-plan', evAt, 'each sfxEvent requires finite atSec >= 0 and non-empty kind', 'Provide { "atSec": 1.2, "kind": "whoosh" }.'))
            } else if (ev.note !== undefined && typeof ev.note !== 'string') {
              errors.push(makeProblem('invalid-audio-plan', `${evAt}.note`, 'sfxEvent note must be a string', 'Set note to a string or omit it.'))
            }
          }
        }
      }
    }
  }

  // Source validation
  const src = plan.source
  let refDuration = null
  if (!isRecord(src)) {
    errors.push(makeProblem('missing-source', 'source', 'source metadata is required', 'Add "source": { "referenceKind": "local-video", "durationSec": 15, "aspectRatio": "9:16" }.'))
  } else {
    if (!VALID_REF_KINDS.has(src.referenceKind)) {
      errors.push(makeProblem('invalid-reference-kind', 'source.referenceKind', `invalid referenceKind ${JSON.stringify(src.referenceKind)}`, 'Use one of: inspiration, local-video, url.'))
    }
    if (!isPosFinite(src.durationSec)) {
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
  const validShots = []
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
        validShots.push({ shot: s, at })
      }

      const startValid = typeof s.startSec === 'number' && Number.isFinite(s.startSec) && s.startSec >= 0
      const endValid = isPosFinite(s.endSec)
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
      const isReusedShot = nonEmptyString(s.sameClipAs)
      if (!PROMPT_OPTIONAL_ROUTES.has(s.route) && !isReusedShot && !nonEmptyString(promptText)) {
        errors.push(makeProblem('missing-shot-prompt', `${at}.prompt`, `${s.route || 'generated'} shot requires a non-empty prompt`, 'Write the generation or scene prompt for this shot, or set sameClipAs to reuse an earlier clip.'))
      }

      if (s.imageReviewDecision !== undefined) {
        if (!VALID_REVIEW_DECISIONS.has(s.imageReviewDecision)) {
          errors.push(makeProblem('invalid-image-review-decision', `${at}.imageReviewDecision`, `invalid imageReviewDecision ${JSON.stringify(s.imageReviewDecision)}`, 'Use one of: confirm, override, unconfirmed.'))
        } else if (s.imageReviewDecision === 'override' && !nonEmptyString(s.imageReviewReason)) {
          errors.push(makeProblem('override-missing-reason', `${at}.imageReviewReason`, 'imageReviewDecision "override" requires a non-empty imageReviewReason', 'Document visual or forensic evidence justifying why the deterministic label was overridden.'))
        } else if (s.imageReviewDecision === 'unconfirmed' && AI_GENERATION_ROUTES.has(s.route)) {
          warnings.push(makeProblem('unconfirmed-class-on-ai-route', `${at}.route`, `shot with unconfirmed imageReviewDecision is routed to AI generation (${s.route})`, 'Confirm whether the shot is live-action, stop-motion, film-footage, or screen-capture before spending generation credits.'))
        }
      }

      if (s.transitionIn !== undefined && !VALID_TRANSITIONS.has(s.transitionIn)) {
        errors.push(makeProblem('invalid-transition-in', `${at}.transitionIn`, `invalid transitionIn ${JSON.stringify(s.transitionIn)}`, `Use one of: ${[...VALID_TRANSITIONS].join(', ')}.`))
      }

      if (s.stillMotionParams !== undefined) {
        if (!isRecord(s.stillMotionParams)) {
          errors.push(makeProblem('invalid-still-motion-params', `${at}.stillMotionParams`, 'stillMotionParams must be an object', 'Provide numeric zoomPerSecond/panX/panY and optional easing.'))
        } else {
          for (const k of ['zoomPerSecond', 'panX', 'panY']) {
            if (s.stillMotionParams[k] !== undefined && (typeof s.stillMotionParams[k] !== 'number' || !Number.isFinite(s.stillMotionParams[k]))) {
              errors.push(makeProblem('invalid-still-motion-params', `${at}.stillMotionParams.${k}`, `${k} must be a finite number`, `Set ${k} to a finite number.`))
            }
          }
          if (s.stillMotionParams.easing !== undefined && !VALID_EASINGS.has(s.stillMotionParams.easing)) {
            errors.push(makeProblem('invalid-still-motion-params', `${at}.stillMotionParams.easing`, `invalid easing ${JSON.stringify(s.stillMotionParams.easing)}`, `Use one of: ${[...VALID_EASINGS].join(', ')}.`))
          }
        }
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

      if (s.route === 'talking-head' && !isReusedShot && !nonEmptyString(speechText)) {
        errors.push(makeProblem('talking-head-missing-speech', `${at}.speechText`, 'talking-head shot requires non-empty speechText for word-level alignment', 'Populate speechText with the exact spoken lines for this segment.'))
      }

      if (s.route === 'motion-drive' && !isReusedShot) {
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

      const depthBypassAllowed = s.route === 'motion-drive' && s.usesDepthDrive === true
      if (hasSwaps && s.usesSourceReference === true && AI_GENERATION_ROUTES.has(s.route) && !nonEmptyString(s.redrawnFirstFrame) && !depthBypassAllowed) {
        errors.push(makeProblem(
          'stale-unredrawn-source-frame',
          `${at}.redrawnFirstFrame`,
          'swaps are declared, but shot feeds a raw source frame without redrawnFirstFrame',
          'Redraw the first frame with the swapped subject via omnimux_image_submit and record redrawnFirstFrame (or use video_depth with usesDepthDrive: true for motion-drive).',
        ))
      }

      if (s.overlayAnchors !== undefined) {
        if (!Array.isArray(s.overlayAnchors)) {
          errors.push(makeProblem('invalid-overlay-anchors', `${at}.overlayAnchors`, 'overlayAnchors must be an array', 'Provide an array of { kind, text, anchorLine?, persistent? } entries.'))
        } else {
          for (let k = 0; k < s.overlayAnchors.length; k += 1) {
            const ov = s.overlayAnchors[k]
            const ovAt = `${at}.overlayAnchors[${k}]`
            if (!isRecord(ov) || !VALID_OVERLAY_KINDS.has(ov.kind) || !nonEmptyString(ov.text)) {
              errors.push(makeProblem(
                'invalid-overlay-anchor',
                ovAt,
                'each overlayAnchor requires a valid kind and non-empty text',
                `Use kind in [${[...VALID_OVERLAY_KINDS].join(', ')}] and a non-empty text string.`,
              ))
              continue
            }
            if (UNRESOLVED_PLACEHOLDER_RE.test(ov.text) || (typeof ov.anchorLine === 'string' && UNRESOLVED_PLACEHOLDER_RE.test(ov.anchorLine))) {
              errors.push(makeProblem('unresolved-placeholder', ovAt, 'overlayAnchor contains unresolved {{...}} placeholder', 'Replace placeholders with concrete overlay copy or anchor line text.'))
            }
            checkForbiddenClaims(ov.text, forbiddenClaims, `${ovAt}.text`, errors)
          }
        }
      }

      checkForbiddenClaims(promptText, forbiddenClaims, `${at}.prompt`, errors)
      checkForbiddenClaims(speechText, forbiddenClaims, `${at}.speechText`, errors)
    }
  }

  // Validate sameClipAs reuse invariants after shot IDs and indices are collected
  const reusedShotIds = new Set()
  for (const { shot: s, at } of validShots) {
    if (s.sameClipAs === undefined) continue
    if (!nonEmptyString(s.sameClipAs)) {
      errors.push(makeProblem('same-clip-unknown-target', `${at}.sameClipAs`, 'sameClipAs must be a non-empty shot ID', 'Set sameClipAs to an earlier shot ID in shots[].'))
      continue
    }
    const targetId = s.sameClipAs.trim()
    reusedShotIds.add(s.id)
    if (targetId === s.id) {
      errors.push(makeProblem('same-clip-self-ref', `${at}.sameClipAs`, `shot "${s.id}" cannot reuse itself via sameClipAs`, 'Point sameClipAs to an earlier non-reused shot ID.'))
      continue
    }
    if (!shotById.has(targetId)) {
      errors.push(makeProblem('same-clip-unknown-target', `${at}.sameClipAs`, `shot "${s.id}" references unknown sameClipAs target "${targetId}"`, 'Use an existing earlier shot ID declared in shots[].'))
      continue
    }
    if (shotOrder.get(targetId) >= shotOrder.get(s.id)) {
      errors.push(makeProblem('same-clip-forward-ref', `${at}.sameClipAs`, `shot "${s.id}" must reference a strictly earlier shot than "${targetId}"`, 'Order shots chronologically and point sameClipAs to an earlier shot ID.'))
      continue
    }
    const targetShot = shotById.get(targetId)
    if (nonEmptyString(targetShot?.sameClipAs)) {
      errors.push(makeProblem('same-clip-chain', `${at}.sameClipAs`, `shot "${s.id}" chains through reused shot "${targetId}"`, 'Point sameClipAs directly to the original root shot ID.'))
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
  const assignedShots = new Map()
  if (plan.generationUnits !== undefined) {
    if (!Array.isArray(plan.generationUnits)) {
      errors.push(makeProblem('invalid-generation-units', 'generationUnits', 'generationUnits must be an array', 'Provide an array of generation unit definitions matching schemas/video-replication-plan.schema.json.'))
    } else {
      const seenUnitIds = new Set()
      const memberShotSpans = []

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

        // Validate numeric limit fields on generationUnit
        for (const intField of ['refImageCount', 'refVideoCount', 'maxRefImages']) {
          if (u[intField] !== undefined && !isNonNegInt(u[intField])) {
            errors.push(makeProblem('invalid-unit-limit', `${at}.${intField}`, `${intField} must be a non-negative integer`, `Set ${intField} to an integer >= 0.`))
          }
        }
        for (const numField of ['maxRefVideoSec', 'maxHardcutSec']) {
          if (u[numField] !== undefined && !isPosFinite(u[numField])) {
            errors.push(makeProblem('invalid-unit-limit', `${at}.${numField}`, `${numField} must be a finite positive number`, `Set ${numField} to a finite number > 0.`))
          }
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
            if (reusedShotIds.has(sid)) {
              errors.push(makeProblem('reused-shot-in-generation-unit', `${at}.shotIds`, `reused shot "${sid}" (sameClipAs) must not be scheduled in generationUnits`, 'Remove reused shots from generationUnits so they are not generated and billed twice.'))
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
        for (const ms of memberShots) {
          if (typeof ms.startSec === 'number' && typeof ms.endSec === 'number' && ms.endSec > ms.startSec) {
            unitDur += ms.endSec - ms.startSec
            memberShotSpans.push({ start: ms.startSec, end: ms.endSec })
          }
        }

        if (isNonNegInt(u.maxRefImages) && isNonNegInt(u.refImageCount) && u.refImageCount > u.maxRefImages) {
          errors.push(makeProblem(
            'unit-ref-images-exceeded',
            `${at}.refImageCount`,
            `unit declares ${u.refImageCount} reference images, exceeding maxRefImages ${u.maxRefImages}`,
            'Reduce attached images or split the unit into smaller generation calls based on omnimux_models_list.',
          ))
        }
        if (isPosFinite(u.maxRefVideoSec) && unitDur > u.maxRefVideoSec + 1e-6 && ['remix', 'edit', 'motion-drive'].includes(u.strategy)) {
          errors.push(makeProblem(
            'unit-ref-video-duration-exceeded',
            `${at}.maxRefVideoSec`,
            `unit duration ${unitDur.toFixed(2)}s exceeds maxRefVideoSec ${u.maxRefVideoSec}s`,
            'Split the unit into shorter segments or trim reference clips before calling video_multi_ref.',
          ))
        }
        const hardcutCap = isPosFinite(u.maxHardcutSec) ? u.maxHardcutSec : 10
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
          const populated = memberShots
            .map((ms) => ({
              chars: new Set(Array.isArray(ms.characterIds) ? ms.characterIds.filter(nonEmptyString) : []),
              sceneId: nonEmptyString(ms.sceneId) ? ms.sceneId : '',
            }))
            .filter((item) => item.chars.size > 0)
          if (populated.length >= 3) {
            const charFreq = new Map()
            for (const item of populated) {
              for (const cid of item.chars) charFreq.set(cid, (charFreq.get(cid) ?? 0) + 1)
            }
            const hasRecurring = [...charFreq.values()].some((count) => count >= 2)
            if (!hasRecurring) {
              let pairCount = 0
              let disjointCount = 0
              let sceneJumpCount = 0
              let scenePairCount = 0
              for (let k = 1; k < populated.length; k += 1) {
                pairCount += 1
                let shared = false
                for (const cid of populated[k].chars) {
                  if (populated[k - 1].chars.has(cid)) { shared = true; break }
                }
                if (!shared) disjointCount += 1
                if (populated[k - 1].sceneId && populated[k].sceneId) {
                  scenePairCount += 1
                  if (populated[k - 1].sceneId !== populated[k].sceneId) sceneJumpCount += 1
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
            refImageCount: isNonNegInt(u.refImageCount) ? u.refImageCount : undefined,
            refVideoCount: isNonNegInt(u.refVideoCount) ? u.refVideoCount : undefined,
            expectedShotCount: Array.isArray(u.shotIds) ? u.shotIds.length : undefined,
            at: `${at}.prompt`,
          })
          errors.push(...lintRes.errors)
          warnings.push(...lintRes.warnings)
        }
      }

      if (memberShotSpans.length > 0) {
        for (let j = 0; j < adaptEntries.length; j += 1) {
          const atSec = adaptEntries[j].atSec
          if (typeof atSec === 'number' && Number.isFinite(atSec)) {
            const matched = memberShotSpans.some((span) => atSec >= span.start - 1e-3 && atSec <= span.end + 1e-6)
            if (!matched) {
              warnings.push(makeProblem(
                'adapt-time-unmapped',
                `adapt[${j}].atSec`,
                `adapt timestamp ${atSec}s does not fall within any shot covered by generationUnits`,
                'Verify the adapt timestamp matches a shot covered by generationUnits, or carry the rewrite into the corresponding shot prompt.',
              ))
            }
          }
        }
      }
    }
  }

  // Shot-level prompt linting for any shot not covered by a generationUnit
  if (targetModel) {
    for (const { shot: s, at } of validShots) {
      if (assignedShots.has(s.id)) continue
      const promptText = typeof s.prompt === 'string' ? s.prompt : ''
      if (!nonEmptyString(promptText)) continue
      const hasRefsArray = Array.isArray(s.references)
      const isMotionDrive = s.route === 'motion-drive'
      const lintRes = lintPromptForModel(promptText, {
        model: targetModel,
        strategy: isMotionDrive ? 'motion-drive' : undefined,
        refImageCount: hasRefsArray && !isMotionDrive ? s.references.length : undefined,
        refVideoCount: hasRefsArray && isMotionDrive ? s.references.length : undefined,
        expectedShotCount: 1,
        at: `${at}.prompt`,
      })
      errors.push(...lintRes.errors)
      warnings.push(...lintRes.warnings)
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
