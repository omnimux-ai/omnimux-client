#!/usr/bin/env node
/**
 * Zero-dependency deterministic pre-generation validator for short-drama-selling plans.
 *
 * Enforces 8 defect gates aligned with schemas/drama-selling-plan.schema.json:
 * 1. Schema completeness, types, enums, patterns, unique IDs, and unresolved placeholders.
 * 2. Evidence grounding, forbidden compliance claims, and product.forbiddenClaims filtering.
 * 3. Mode A (drama-long) delayed product reveal (first 50% story-only, no proof/promo/brand leak).
 * 4. Dialogue speed vs shot duration (zh <= 4.5 chars/sec, en <= 3.0 words/sec).
 * 5. Role registration, identityAnchor presence, and <= 2 visible roles per shot.
 * 6. Product fidelity strategy, reference images, and full-overlay vs lip-sync conflict guard.
 * 7. Prompt/media contamination (paths/vendor leftovers/source IDs) and burned-subtitle requests.
 * 8. Audio route contract (unified-dub voiceProfileId / native-av notice + speaker tags).
 *
 * Usage:
 *   node scripts/validate_drama_selling_plan.mjs --plan <path/to/drama-selling-plan.json> [--json]
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const VALID_MODES = new Set(['drama-long', 'feed-short'])
const VALID_LANGUAGES = new Set(['zh', 'en'])
const VALID_ASPECT_RATIOS = new Set(['9:16', '16:9', '3:4'])
const VALID_AUDIO_ROUTES = new Set(['native-av', 'unified-dub', 'voiceover-broll'])
const VALID_ACTS = new Set(['hook', 'tension', 'reversal', 'bridge', 'proof', 'ending'])
const VALID_PRODUCT_MODES = new Set(['none', 'prop_ambient', 'proof_reveal', 'hard_sell', 'cta'])
const VALID_FIDELITY_MODES = new Set([
  'none',
  'real_overlay_corner',
  'real_overlay_full',
  'real_footage',
  'i2v_anchored',
])
const ARCHETYPE_ID_RE = /^[a-z0-9][a-z0-9-]*$/

const ZH_MAX_CHARS_PER_SEC = 4.5
const EN_MAX_WORDS_PER_SEC = 3.0
const MAX_VISIBLE_ROLES_PER_SHOT = 2

const PLACEHOLDER_RE = /\{\{[^}]+\}\}|\b(?:TODO|TBD|FIXME|XXX)\b/i

const COMPLIANCE_FORBIDDEN_ZH_RE = /(?:根治|治愈|药到病除|包治百病|稳赚不赔|绝对有效|零风险|百分百有效|100%\s*有效|秒变|立竿见影|医院级疗效)/g
const COMPLIANCE_FORBIDDEN_EN_RE = /\b(?:cure[sd]?|miracle\s+cure|guaranteed\s+results?|risk-free|100%\s+effective|overnight\s+fix|clinically\s+guaranteed)\b/gi

const MINOR_ADULT_SALES_RE = /(?:重生复仇|宫斗|权谋|稳赚|马上抢购|赶紧下单|点击小黄车|限时秒杀|buy\s+now|limited\s+time\s+deal|click\s+the\s+cart)/i

// Explicit prohibition phrases only (never bare single-char "无" or "非", which match "无糖" / "非常").
const NEGATION_LEAD_RE = /(?:禁止(?:声称|写|说|宣传|出现|生成|提及|添加)?|不得(?:声称|写|说|宣传|出现|生成|提及|添加)?|严禁(?:声称|写|说|宣传|出现|生成|提及|添加)?|没(?:有)?(?:写|说|提|宣称|声称)|切勿|避免|不要|不写|不包含|不含|do\s+not|don't|never|avoid|without|\bno\s+)$/i
const NEGATIVE_PROMPT_CLAUSE_RE = /(?:^|[\r\n.;；。])\s*(?:NEGATIVE\s+PROMPT|DO\s+NOT\s+GENERATE)\s*:/i
const POSITIVE_RESUME_RE = /(?:^|[\r\n.;；。])\s*(?:POSITIVE(?:\s+PROMPT)?|正向(?:提示词)?|正片)\s*:/i
const FORBIDDEN_CLAIM_PREFIX_RE = /^(?:禁止|不得|严禁|切勿|避免|不要|不写|do\s+not|don't|never|avoid)\s*(?:声称|宣传|宣称|承诺|提及|写|说|使用|出现|claim|mention|say|use|show)?\s*[:：]?\s*/i

const EARLY_PROMO_ZH_RE = /(?:下单|抢购|秒杀|立减|到手价|领券|点击左下角|点击小黄车|买一送一|限时优惠|优惠价|只要\s*\d+\s*(?:元|块)|仅售\s*\d+\s*(?:元|块)|\d+\s*元|\d+\s*块钱|打\s*\d+(?:\.\d+)?\s*折|\d+(?:\.\d+)?\s*折(?:优惠|促销|秒杀|立减|特惠))/i
const EARLY_PROMO_EN_RE = /\b(?:buy\s+now|order\s+now|limited\s+offer|discount|promo\s+code|checkout|flash\s+sale|click\s+the\s+link|link\s+in\s+bio)\b|\$\s*\d+/i

const PROMPT_CONTAMINATION_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|~\/\.claude|~\/\.codex|WorkBuddy|\bsalpx\b|\bagnes-(?:image|video)\b|\bsource_id\b|\bsourceId\b)/i
const BURNED_SUBTITLE_ZH_RE = /(?:生成字幕|添加字幕|烧录字幕|画面上显示字幕|加上价格贴纸|底部字幕条|显示中文说明字)/i
const BURNED_SUBTITLE_EN_RE = /\b(?:burn(?:ed)?\s+subtitles?|render\s+subtitles?|add\s+captions?|with\s+subtitles?\s+on\s+screen|show\s+price\s+sticker|on-screen\s+promo\s+text)\b/i

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function addIssue(list, code, path, message, fix) {
  list.push({ code, path, message, fix })
}

/**
 * Strip only explicit negative-prompt clause(s) from image/video prompts,
 * preserving any text that explicitly switches back to a positive section.
 * Never call this on dialogue, evidence claims, or selling points.
 */
function extractPositivePromptText(rawText) {
  if (typeof rawText !== 'string') return ''
  const match = rawText.match(NEGATIVE_PROMPT_CLAUSE_RE)
  if (!match || match.index === undefined) return rawText
  const before = rawText.slice(0, match.index)
  const after = rawText.slice(match.index + match[0].length)
  const resume = after.match(POSITIVE_RESUME_RE)
  if (resume && resume.index !== undefined) {
    return `${before}\n${after.slice(resume.index + resume[0].length)}`
  }
  return before
}

function isNegatedAt(text, index) {
  const lead = text.slice(Math.max(0, index - 16), index)
  return NEGATION_LEAD_RE.test(lead)
}

function findUnnegatedMatch(text, regex) {
  if (!text || !text.trim()) return null
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  const scanner = new RegExp(regex.source, flags)
  for (const match of text.matchAll(scanner)) {
    if (isNegatedAt(text, match.index ?? 0)) continue
    return match[0]
  }
  return null
}

function normalizeForbiddenClaimTerms(forbiddenClaims) {
  if (!Array.isArray(forbiddenClaims)) return []
  const terms = []
  for (const raw of forbiddenClaims) {
    if (!nonEmptyString(raw)) continue
    const stripped = raw.trim().replace(FORBIDDEN_CLAIM_PREFIX_RE, '').trim()
    if (stripped.length >= 2) terms.push(stripped)
  }
  return [...new Set(terms)]
}

function findComplianceViolation(text, customForbiddenTerms = []) {
  if (!text || !text.trim()) return null
  const builtinHit =
    findUnnegatedMatch(text, COMPLIANCE_FORBIDDEN_ZH_RE) ||
    findUnnegatedMatch(text, COMPLIANCE_FORBIDDEN_EN_RE)
  if (builtinHit) return builtinHit
  for (const term of customForbiddenTerms) {
    const customHit = findUnnegatedMatch(text, new RegExp(escapeRegExp(term), 'gi'))
    if (customHit) return customHit
  }
  return null
}

function countSpokenUnits(text, language) {
  if (language === 'en') {
    return String(text ?? '').trim().split(/\s+/).filter(Boolean).length
  }
  const cleaned = String(text ?? '')
    .replace(/[\s，。！？；：、“”‘’（）()【】\[\]{}<>《》「」『』—…～,.!?;:"'`~@#$%^&*+=|\\/\-_]/g, '')
  return Array.from(cleaned).length
}

function scanPlaceholders(value, path, errors) {
  if (typeof value === 'string') {
    const m = value.match(PLACEHOLDER_RE)
    if (m) {
      addIssue(
        errors,
        'unresolved-placeholder',
        path,
        `Detected unresolved placeholder "${m[0]}".`,
        'Replace placeholder text with verified grounded content before generating media.',
      )
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanPlaceholders(item, `${path}[${i}]`, errors))
    return
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      scanPlaceholders(v, `${path}.${k}`, errors)
    }
  }
}

/**
 * Validate a short-drama-selling plan object deterministically.
 * @param {Record<string, any>} plan
 * @returns {{ ok: boolean; errors: Array<{code:string;path:string;message:string;fix:string}>; warnings: Array<{code:string;path:string;message:string;fix:string}>; summary: Record<string, any> }}
 */
export function validateDramaSellingPlan(plan) {
  const errors = []
  const warnings = []

  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    addIssue(errors, 'schema-required-missing', '$', 'Plan must be a JSON object.', 'Provide a valid drama-selling-plan object.')
    return { ok: false, errors, warnings, summary: { mode: null, shotCount: 0, totalDurationSec: 0 } }
  }

  // 1. Schema completeness, types, enums, and patterns
  const requiredTop = [
    'schemaVersion',
    'mode',
    'archetypeId',
    'language',
    'aspectRatio',
    'targetPlatform',
    'audioRoute',
    'nativeAudioTimbreNotice',
    'product',
    'evidence',
    'subjects',
    'shots',
    'canvasPlan',
    'clipPlan',
  ]
  for (const field of requiredTop) {
    if (!Object.hasOwn(plan, field) || plan[field] === undefined || plan[field] === null) {
      addIssue(errors, 'schema-required-missing', field, `Missing required top-level field "${field}".`, `Add "${field}" matching schemas/drama-selling-plan.schema.json.`)
    }
  }

  if (plan.schemaVersion !== '1.0') {
    addIssue(errors, 'schema-required-missing', 'schemaVersion', 'schemaVersion must be "1.0".', 'Set schemaVersion to "1.0".')
  }
  if (!VALID_MODES.has(plan.mode)) {
    addIssue(errors, 'invalid-mode', 'mode', `Unsupported mode "${plan.mode}".`, 'Use "drama-long" (Mode A) or "feed-short" (Mode B).')
  }
  if (!VALID_LANGUAGES.has(plan.language)) {
    addIssue(errors, 'schema-required-missing', 'language', `Unsupported language "${plan.language}".`, 'Set language to "zh" or "en".')
  }
  if (!VALID_ASPECT_RATIOS.has(plan.aspectRatio)) {
    addIssue(errors, 'schema-required-missing', 'aspectRatio', `Unsupported aspectRatio "${plan.aspectRatio}".`, 'Set aspectRatio to "9:16", "16:9", or "3:4".')
  }
  if (!nonEmptyString(plan.targetPlatform)) {
    addIssue(errors, 'schema-required-missing', 'targetPlatform', 'targetPlatform must be a non-empty string.', 'Specify a target platform such as TikTok, Reels, or Shorts.')
  }
  if (!VALID_AUDIO_ROUTES.has(plan.audioRoute)) {
    addIssue(errors, 'invalid-audio-route', 'audioRoute', `Unsupported audioRoute "${plan.audioRoute}".`, 'Use "native-av", "unified-dub", or "voiceover-broll".')
  }
  if (!nonEmptyString(plan.archetypeId) || !ARCHETYPE_ID_RE.test(plan.archetypeId.trim())) {
    addIssue(errors, 'schema-required-missing', 'archetypeId', `archetypeId "${plan.archetypeId ?? ''}" must match /^[a-z0-9][a-z0-9-]*$/.`, 'Select a valid kebab-case archetypeId from references/02-archetypes-and-pacing.md.')
  }
  if (typeof plan.nativeAudioTimbreNotice !== 'boolean') {
    addIssue(errors, 'schema-required-missing', 'nativeAudioTimbreNotice', 'nativeAudioTimbreNotice must be a boolean.', 'Set true after confirming native audio timbre notice with the user, or false otherwise.')
  }

  scanPlaceholders(plan, '$', errors)

  // Product basics
  const product = plan.product && typeof plan.product === 'object' ? plan.product : {}
  const productRefs = Array.isArray(product.referenceImages) ? product.referenceImages.filter(nonEmptyString) : []
  if (!nonEmptyString(product.name) || !nonEmptyString(product.brand) || !nonEmptyString(product.category)) {
    addIssue(errors, 'schema-required-missing', 'product', 'product requires non-empty name, brand, and category.', 'Populate product metadata from products_get.')
  }
  if (!Array.isArray(product.forbiddenClaims)) {
    addIssue(errors, 'schema-required-missing', 'product.forbiddenClaims', 'product.forbiddenClaims must be an array of strings.', 'Provide forbiddenClaims[] (empty array if none).')
  }
  if (productRefs.length === 0) {
    addIssue(errors, 'missing-product-reference-image', 'product.referenceImages', 'product.referenceImages must contain at least one grounded image.', 'Attach a real product image path or asset reference from products_read_media.')
  } else {
    productRefs.forEach((ref, i) => {
      const contam = ref.match(PROMPT_CONTAMINATION_RE)
      if (contam) {
        addIssue(errors, 'prompt-contamination-leak', `product.referenceImages[${i}]`, `Reference image leaks forbidden path or vendor "${contam[0]}".`, 'Use workspace-relative paths or asset IDs instead.')
      }
    })
  }
  const customForbiddenTerms = normalizeForbiddenClaimTerms(product.forbiddenClaims)

  // 2. Evidence registry (with duplicate ID check)
  const evidenceList = Array.isArray(plan.evidence) ? plan.evidence : []
  const evidenceById = new Map()
  if (evidenceList.length === 0) {
    addIssue(errors, 'schema-required-missing', 'evidence', 'evidence must contain at least one grounded item.', 'Add verified product facts to evidence[].')
  }
  evidenceList.forEach((ev, i) => {
    const path = `evidence[${i}]`
    if (!ev || !nonEmptyString(ev.id) || !nonEmptyString(ev.claim) || !nonEmptyString(ev.source) || typeof ev.verified !== 'boolean') {
      addIssue(errors, 'schema-required-missing', path, 'Each evidence item requires id, claim, source, and boolean verified.', 'Complete all evidence entry fields.')
      return
    }
    if (evidenceById.has(ev.id)) {
      addIssue(errors, 'schema-required-missing', `${path}.id`, `Duplicate evidence id "${ev.id}".`, 'Assign unique IDs to each evidence entry.')
    } else {
      evidenceById.set(ev.id, ev)
    }
    const claimHit = findComplianceViolation(ev.claim, customForbiddenTerms)
    if (claimHit) {
      addIssue(errors, 'forbidden-compliance-claim', `${path}.claim`, `Evidence claim contains forbidden promise "${claimHit}".`, 'Rewrite as an objective, verifiable product attribute.')
    }
  })

  const sellingPoints = Array.isArray(product.sellingPoints) ? product.sellingPoints : []
  if (sellingPoints.length === 0) {
    addIssue(errors, 'schema-required-missing', 'product.sellingPoints', 'At least one grounded selling point is required.', 'Add product.sellingPoints linked to verified evidenceIds.')
  }
  sellingPoints.forEach((sp, i) => {
    const path = `product.sellingPoints[${i}]`
    if (!sp || !nonEmptyString(sp.id) || !nonEmptyString(sp.text)) {
      addIssue(errors, 'schema-required-missing', path, 'Each selling point requires non-empty id and text.', 'Complete selling point id and text.')
    } else {
      const spHit = findComplianceViolation(sp.text, customForbiddenTerms)
      if (spHit) {
        addIssue(errors, 'forbidden-compliance-claim', `${path}.text`, `Selling point contains forbidden promise "${spHit}".`, 'Remove prohibited claims and ground in verifiable specs.')
      }
    }
    const refs = Array.isArray(sp?.evidenceIds) ? sp.evidenceIds : []
    if (refs.length === 0) {
      addIssue(errors, 'unverified-evidence-ref', `${path}.evidenceIds`, 'Selling point must reference at least one evidenceId.', 'Bind evidenceIds[] to verified evidence entries.')
    }
    for (const refId of refs) {
      const ev = evidenceById.get(refId)
      if (!ev || ev.verified !== true) {
        addIssue(errors, 'unverified-evidence-ref', `${path}.evidenceIds`, `Selling point references missing or unverified evidenceId "${refId}".`, 'Verify the source evidence or remove the ungrounded claim.')
      }
    }
  })

  // Subjects registry (roles, scenes, productProps, proofObjects)
  const subjects = plan.subjects && typeof plan.subjects === 'object' ? plan.subjects : {}
  const roles = Array.isArray(subjects.roles) ? subjects.roles : []
  const scenes = Array.isArray(subjects.scenes) ? subjects.scenes : []
  const rolesById = new Map()
  const roleByName = new Map()
  const sceneIds = new Set()

  if (roles.length === 0) {
    addIssue(errors, 'schema-required-missing', 'subjects.roles', 'At least one role is required.', 'Define fictional role anchors in subjects.roles[].')
  }
  roles.forEach((role, i) => {
    const path = `subjects.roles[${i}]`
    if (!role || !nonEmptyString(role.id) || !nonEmptyString(role.name)) {
      addIssue(errors, 'schema-required-missing', path, 'Role requires non-empty id and name.', 'Provide id and name for each role.')
      return
    }
    if (rolesById.has(role.id)) {
      addIssue(errors, 'schema-required-missing', `${path}.id`, `Duplicate role id "${role.id}".`, 'Make every role id unique.')
    } else {
      rolesById.set(role.id, role)
    }
    if (!roleByName.has(role.name)) {
      roleByName.set(role.name, role)
    } else {
      warnings.push({
        code: 'duplicate-role-name',
        path: `${path}.name`,
        message: `Duplicate role name "${role.name}"; dialogue speakers should reference unique roleId.`,
        fix: 'Use distinct role names or reference role.id in dialogue[].speaker.',
      })
    }
    if (!nonEmptyString(role.identityAnchor) || role.identityAnchor.trim().length < 8) {
      addIssue(errors, 'missing-identity-anchor', `${path}.identityAnchor`, `Role "${role.id}" lacks a concrete identityAnchor (min 8 chars).`, 'Add a stable English appearance anchor reused verbatim across shots.')
    }
    if (nonEmptyString(role.referenceImage)) {
      const refContam = role.referenceImage.match(PROMPT_CONTAMINATION_RE)
      if (refContam) {
        addIssue(errors, 'prompt-contamination-leak', `${path}.referenceImage`, `Role referenceImage leaks forbidden path or vendor "${refContam[0]}".`, 'Use workspace-relative paths or asset IDs instead.')
      }
    }
  })

  if (scenes.length === 0) {
    addIssue(errors, 'schema-required-missing', 'subjects.scenes', 'At least one scene anchor is required.', 'Define at least one scene anchor in subjects.scenes[].')
  }
  scenes.forEach((scene, i) => {
    const path = `subjects.scenes[${i}]`
    if (!scene || !nonEmptyString(scene.id) || !nonEmptyString(scene.name)) {
      addIssue(errors, 'schema-required-missing', path, 'Scene requires non-empty id and name.', 'Provide scene id, name, and anchorDescription.')
      return
    }
    if (sceneIds.has(scene.id)) {
      addIssue(errors, 'schema-required-missing', `${path}.id`, `Duplicate scene id "${scene.id}".`, 'Make every scene id unique.')
    } else {
      sceneIds.add(scene.id)
    }
    if (!nonEmptyString(scene.anchorDescription) || scene.anchorDescription.trim().length < 6) {
      addIssue(errors, 'schema-required-missing', `${path}.anchorDescription`, `Scene "${scene.id}" requires anchorDescription (min 6 chars).`, 'Describe stable spatial and lighting cues.')
    }
  })

  if (!Array.isArray(subjects.productProps)) {
    addIssue(errors, 'schema-required-missing', 'subjects.productProps', 'subjects.productProps must be an array.', 'Provide productProps[] (empty array if unused).')
  } else {
    const propIds = new Set()
    subjects.productProps.forEach((prop, i) => {
      const path = `subjects.productProps[${i}]`
      if (!prop || !nonEmptyString(prop.id) || !nonEmptyString(prop.name) || !nonEmptyString(prop.appearanceLock) || prop.appearanceLock.trim().length < 4) {
        addIssue(errors, 'schema-required-missing', path, 'Each productProp requires id, name, and appearanceLock (min 4 chars).', 'Complete subjects.productProps[] entries.')
        return
      }
      if (propIds.has(prop.id)) {
        addIssue(errors, 'schema-required-missing', `${path}.id`, `Duplicate productProp id "${prop.id}".`, 'Make every productProp id unique.')
      } else {
        propIds.add(prop.id)
      }
    })
  }

  if (!Array.isArray(subjects.proofObjects)) {
    addIssue(errors, 'schema-required-missing', 'subjects.proofObjects', 'subjects.proofObjects must be an array.', 'Provide proofObjects[] (empty array if unused).')
  } else {
    const proofIds = new Set()
    subjects.proofObjects.forEach((obj, i) => {
      const path = `subjects.proofObjects[${i}]`
      if (!obj || !nonEmptyString(obj.id) || !nonEmptyString(obj.name) || !nonEmptyString(obj.evidenceId)) {
        addIssue(errors, 'schema-required-missing', path, 'Each proofObject requires id, name, and evidenceId.', 'Complete subjects.proofObjects[] entries.')
        return
      }
      if (proofIds.has(obj.id)) {
        addIssue(errors, 'schema-required-missing', `${path}.id`, `Duplicate proofObject id "${obj.id}".`, 'Make every proofObject id unique.')
      } else {
        proofIds.add(obj.id)
      }
      const ev = evidenceById.get(obj.evidenceId)
      if (!ev || ev.verified !== true) {
        addIssue(errors, 'unverified-evidence-ref', `${path}.evidenceId`, `proofObject "${obj.id}" references missing or unverified evidenceId "${obj.evidenceId}".`, 'Link to a verified entry in evidence[].')
      }
    })
  }

  // 8. Audio route top-level check
  if (plan.audioRoute === 'native-av' && plan.nativeAudioTimbreNotice !== true) {
    addIssue(
      errors,
      'native-av-missing-notice-or-speaker',
      'nativeAudioTimbreNotice',
      'audioRoute "native-av" requires nativeAudioTimbreNotice to be true.',
      'Confirm with the user that native audio may produce similar timbres across shots, then set nativeAudioTimbreNotice: true.',
    )
  }

  // Shots validation
  const shots = Array.isArray(plan.shots) ? plan.shots : []
  if (shots.length < 4) {
    addIssue(errors, 'schema-required-missing', 'shots', `At least 4 shots required, got ${shots.length}.`, 'Provide 10-14 shots for drama-long or 4-7 shots for feed-short.')
  }
  if (plan.mode === 'drama-long' && shots.length > 0 && (shots.length < 10 || shots.length > 14)) {
    warnings.push({
      code: 'mode-shot-count-advisory',
      path: 'shots',
      message: `Mode A (drama-long) recommends 10-14 shots; got ${shots.length}.`,
      fix: 'Confirm pacing works cleanly within 45-75 seconds.',
    })
  }
  if (plan.mode === 'feed-short' && shots.length > 7) {
    warnings.push({
      code: 'mode-shot-count-advisory',
      path: 'shots',
      message: `Mode B (feed-short) recommends 4-7 shots; got ${shots.length}.`,
      fix: 'Trim extra beats to keep feed-short within 15-30 seconds.',
    })
  }

  const firstHalfLimit = Math.floor(shots.length / 2)
  const brandToken = nonEmptyString(product.brand) ? product.brand.trim() : ''
  const productNameToken = nonEmptyString(product.name) ? product.name.trim() : ''
  const extraPriceTerms = Array.isArray(product.priceCueTerms) ? product.priceCueTerms.filter(nonEmptyString).map((t) => t.trim()) : []
  const shotIds = new Set()
  let hasProductReveal = false
  let totalDurationSec = 0

  shots.forEach((shot, i) => {
    const path = `shots[${i}]`
    if (!shot || typeof shot !== 'object') {
      addIssue(errors, 'schema-required-missing', path, 'Shot must be an object.', 'Populate shot fields per schema.')
      return
    }
    if (!nonEmptyString(shot.shotId)) {
      addIssue(errors, 'schema-required-missing', `${path}.shotId`, 'Missing shotId.', 'Assign unique shotId like "shot_01".')
    } else if (shotIds.has(shot.shotId)) {
      addIssue(errors, 'schema-required-missing', `${path}.shotId`, `Duplicate shotId "${shot.shotId}".`, 'Make every shotId unique.')
    } else {
      shotIds.add(shot.shotId)
    }

    if (!VALID_ACTS.has(shot.act)) {
      addIssue(errors, 'schema-required-missing', `${path}.act`, `Invalid act "${shot.act}".`, 'Use hook, tension, reversal, bridge, proof, or ending.')
    }
    const durationSec = Number(shot.durationSec)
    if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > 30) {
      addIssue(errors, 'schema-required-missing', `${path}.durationSec`, `durationSec must be between 1 and 30, got ${shot.durationSec}.`, 'Set a valid durationSec within model range.')
    } else {
      totalDurationSec += durationSec
    }
    if (typeof shot.hasVisibleLipSync !== 'boolean') {
      addIssue(errors, 'schema-required-missing', `${path}.hasVisibleLipSync`, `Shot "${shot.shotId}" requires boolean hasVisibleLipSync.`, 'Set true when the speaker face/mouth is visible, false otherwise.')
    }
    if (!Array.isArray(shot.roleIds)) {
      addIssue(errors, 'schema-required-missing', `${path}.roleIds`, `Shot "${shot.shotId}" requires roleIds array.`, 'Set roleIds[] (empty array for faceless product shots).')
    }
    if (!nonEmptyString(shot.sceneId)) {
      addIssue(errors, 'schema-required-missing', `${path}.sceneId`, `Shot "${shot.shotId}" requires sceneId.`, 'Reference a registered scene in subjects.scenes[].')
    } else if (!sceneIds.has(shot.sceneId)) {
      addIssue(errors, 'schema-required-missing', `${path}.sceneId`, `Shot "${shot.shotId}" references unknown sceneId "${shot.sceneId}".`, 'Register this scene in subjects.scenes[].')
    }
    if (!Array.isArray(shot.evidenceIds)) {
      addIssue(errors, 'schema-required-missing', `${path}.evidenceIds`, `Shot "${shot.shotId}" requires evidenceIds array.`, 'Set evidenceIds[] (empty array when shot makes no product claim).')
    }
    if (!Array.isArray(shot.dialogue)) {
      addIssue(errors, 'schema-required-missing', `${path}.dialogue`, `Shot "${shot.shotId}" requires dialogue array.`, 'Set dialogue[] (empty array for silent shots).')
    }

    if (!VALID_PRODUCT_MODES.has(shot.productMode)) {
      addIssue(errors, 'schema-required-missing', `${path}.productMode`, `Invalid productMode "${shot.productMode}".`, 'Use none, prop_ambient, proof_reveal, hard_sell, or cta.')
    }
    if (!VALID_FIDELITY_MODES.has(shot.productFidelity)) {
      addIssue(errors, 'schema-required-missing', `${path}.productFidelity`, `Invalid productFidelity "${shot.productFidelity}".`, 'Use none, real_overlay_corner, real_overlay_full, real_footage, or i2v_anchored.')
    }

    const shotEvIds = Array.isArray(shot.evidenceIds) ? shot.evidenceIds : []
    if (shot.productMode === 'proof_reveal' || shot.productMode === 'hard_sell' || shot.productMode === 'cta') {
      hasProductReveal = true
      if (shot.productFidelity === 'none') {
        addIssue(
          errors,
          'missing-product-fidelity-strategy',
          `${path}.productFidelity`,
          `Shot "${shot.shotId}" displays the product (${shot.productMode}) but productFidelity is "none".`,
          'Choose real_overlay_corner, real_overlay_full, real_footage, or i2v_anchored.',
        )
      }
      if (shot.productMode === 'proof_reveal' && shotEvIds.length === 0) {
        addIssue(
          errors,
          'unverified-evidence-ref',
          `${path}.evidenceIds`,
          `proof_reveal shot "${shot.shotId}" must cite at least one verified evidenceId.`,
          'Bind evidenceIds[] to verified evidence entries.',
        )
      }
    }

    // 6. Full-overlay vs lip-sync conflict
    if (shot.productFidelity === 'real_overlay_full' && shot.hasVisibleLipSync === true) {
      addIssue(
        errors,
        'full-overlay-lipsync-conflict',
        path,
        `Shot "${shot.shotId}" combines real_overlay_full with hasVisibleLipSync: true, which blurs and breaks lip-sync.`,
        'Switch to real_overlay_corner for talking-head shots, or convert the close-up to a faceless hands/product shot with voiceover.',
      )
    }

    // 5. Role anchor & max visible roles
    const roleIds = Array.isArray(shot.roleIds) ? shot.roleIds : []
    if (roleIds.length > MAX_VISIBLE_ROLES_PER_SHOT) {
      addIssue(
        errors,
        'too-many-visible-roles',
        `${path}.roleIds`,
        `Shot "${shot.shotId}" lists ${roleIds.length} visible roles (limit ${MAX_VISIBLE_ROLES_PER_SHOT}).`,
        'Split multi-character scenes into shot-reverse-shot pairs to prevent clone faces.',
      )
    }
    let hasMinorRole = false
    for (const rid of roleIds) {
      const role = rolesById.get(rid)
      if (!role) {
        addIssue(errors, 'unknown-role-ref', `${path}.roleIds`, `Shot "${shot.shotId}" references unknown roleId "${rid}".`, 'Register this role in subjects.roles[].')
      } else if (role.isMinor === true) {
        hasMinorRole = true
      }
    }

    // 2. Evidence refs on shot
    for (const evId of shotEvIds) {
      const ev = evidenceById.get(evId)
      if (!ev || ev.verified !== true) {
        addIssue(errors, 'unverified-evidence-ref', `${path}.evidenceIds`, `Shot "${shot.shotId}" references missing or unverified evidenceId "${evId}".`, 'Point to a verified entry in evidence[].')
      }
    }

    const dialogueList = Array.isArray(shot.dialogue) ? shot.dialogue : []
    const combinedDialogue = dialogueList.map((d) => String(d?.text ?? '')).join(' ')
    const positiveImagePrompt = extractPositivePromptText(shot.imagePrompt)
    const positiveVideoPrompt = extractPositivePromptText(shot.videoPrompt)
    const positiveSurfaceTexts = [
      ['dialogue', combinedDialogue],
      ['imagePrompt', positiveImagePrompt],
      ['videoPrompt', positiveVideoPrompt],
    ]

    // 3. Mode A first-half delayed-reveal gate
    if (plan.mode === 'drama-long' && i < firstHalfLimit) {
      if (shot.productMode === 'proof_reveal' || shot.productMode === 'hard_sell' || shot.productMode === 'cta') {
        addIssue(
          errors,
          'drama-long-early-hard-sell',
          `${path}.productMode`,
          `Mode A (drama-long) forbids "${shot.productMode}" in the first 50% of shots (shot index ${i + 1}/${shots.length}).`,
          'Keep early shots story-only ("none" or silent "prop_ambient") and delay product reveal to the second half.',
        )
      }
      for (const [surfaceName, text] of positiveSurfaceTexts) {
        if (!text) continue
        const promoHit =
          findUnnegatedMatch(text, EARLY_PROMO_ZH_RE) ||
          findUnnegatedMatch(text, EARLY_PROMO_EN_RE) ||
          extraPriceTerms.map((term) => findUnnegatedMatch(text, new RegExp(escapeRegExp(term), 'gi'))).find(Boolean)
        if (promoHit) {
          addIssue(
            errors,
            'drama-long-early-product-leak',
            `${path}.${surfaceName}`,
            `Mode A (drama-long) early shot "${shot.shotId}" leaks promo/price cue "${promoHit}" in ${surfaceName}.`,
            'Remove pricing, promo, and CTA cues from the first 50% of shots.',
          )
        }
        const brandHit =
          (brandToken ? findUnnegatedMatch(text, new RegExp(escapeRegExp(brandToken), 'gi')) : null) ||
          (productNameToken ? findUnnegatedMatch(text, new RegExp(escapeRegExp(productNameToken), 'gi')) : null)
        if (brandHit) {
          addIssue(
            errors,
            'drama-long-early-product-leak',
            `${path}.${surfaceName}`,
            `Mode A (drama-long) early shot "${shot.shotId}" names the brand or product ("${brandHit}") in ${surfaceName} before the midpoint.`,
            'Delay explicit brand/product naming until the bridge/proof act.',
          )
        }
      }
    }

    // 4. Dialogue speed & 8. audio route per-line check & compliance
    let spokenUnitsTotal = 0
    dialogueList.forEach((line, dIdx) => {
      const dPath = `${path}.dialogue[${dIdx}]`
      if (!line || !nonEmptyString(line.text) || typeof line.isVoiceover !== 'boolean') {
        addIssue(errors, 'schema-required-missing', dPath, 'Dialogue entry requires non-empty text and boolean isVoiceover.', 'Fix dialogue item fields.')
        return
      }
      spokenUnitsTotal += countSpokenUnits(line.text, plan.language)

      // Never strip negative prompt markers from dialogue
      const lineViolation = findComplianceViolation(line.text, customForbiddenTerms)
      if (lineViolation) {
        addIssue(errors, 'forbidden-compliance-claim', `${dPath}.text`, `Dialogue contains forbidden claim "${lineViolation}".`, 'Rewrite with neutral, verifiable phrasing.')
      }

      if (hasMinorRole && MINOR_ADULT_SALES_RE.test(line.text)) {
        addIssue(errors, 'forbidden-compliance-claim', `${dPath}.text`, 'Minor-role shot contains adult decision or direct sales persuasion copy.', 'Move sales/decision framing onto an adult character.')
      }

      if (plan.audioRoute === 'native-av' && !nonEmptyString(line.speaker)) {
        addIssue(errors, 'native-av-missing-notice-or-speaker', `${dPath}.speaker`, 'audioRoute "native-av" requires an explicit speaker on every dialogue line.', 'Assign speaker matching a role name or id.')
      }

      if (plan.audioRoute === 'unified-dub') {
        const speakerRole = rolesById.get(line.speaker) || roleByName.get(line.speaker)
        if (!speakerRole || !nonEmptyString(speakerRole.voiceProfileId)) {
          addIssue(
            errors,
            'unified-dub-missing-voice-profile',
            `${dPath}.speaker`,
            `audioRoute "unified-dub" requires speaker "${line.speaker || ''}" to map to a role with voiceProfileId.`,
            'Bind a voiceProfileId from omnimux_audio_voices on the speaker role in subjects.roles[].',
          )
        }
      }
    })

    if (Number.isFinite(durationSec) && durationSec > 0 && spokenUnitsTotal > 0) {
      const limit = plan.language === 'en' ? durationSec * EN_MAX_WORDS_PER_SEC : durationSec * ZH_MAX_CHARS_PER_SEC
      if (spokenUnitsTotal > limit) {
        const unitLabel = plan.language === 'en' ? 'words' : 'chars'
        const suggested = Math.ceil(spokenUnitsTotal / (plan.language === 'en' ? EN_MAX_WORDS_PER_SEC : ZH_MAX_CHARS_PER_SEC))
        addIssue(
          errors,
          'dialogue-speed-overflow',
          `${path}.dialogue`,
          `Shot "${shot.shotId}" has ${spokenUnitsTotal} ${unitLabel} in ${durationSec}s (max ${Math.floor(limit)} ${unitLabel}).`,
          `Shorten the line or extend durationSec to at least ${suggested}s.`,
        )
      }
    }

    // 7. Prompt cleanliness & burned-subtitle request
    for (const [fieldName, text] of [['imagePrompt', shot.imagePrompt], ['videoPrompt', shot.videoPrompt]]) {
      const pPath = `${path}.${fieldName}`
      if (!nonEmptyString(text)) {
        addIssue(errors, 'schema-required-missing', pPath, `Shot "${shot.shotId}" requires non-empty ${fieldName}.`, `Provide ${fieldName}.`)
        continue
      }
      const contam = text.match(PROMPT_CONTAMINATION_RE)
      if (contam) {
        addIssue(
          errors,
          'prompt-contamination-leak',
          pPath,
          `${fieldName} leaks forbidden path, vendor, or internal reference "${contam[0]}".`,
          'Remove local paths, vendor names, and internal source IDs from generation prompts.',
        )
      }
      const positiveText = extractPositivePromptText(text)
      const subHit =
        findUnnegatedMatch(positiveText, BURNED_SUBTITLE_ZH_RE) ||
        findUnnegatedMatch(positiveText, BURNED_SUBTITLE_EN_RE)
      if (subHit) {
        addIssue(
          errors,
          'prompt-burned-subtitle-request',
          pPath,
          `${fieldName} asks the model to burn subtitles/promo text into frames ("${subHit}").`,
          'Keep generated frames text-free and render captions in omnimux-clip.',
        )
      }
      const pViolation = findComplianceViolation(positiveText, customForbiddenTerms)
      if (pViolation) {
        addIssue(
          errors,
          'forbidden-compliance-claim',
          pPath,
          `${fieldName} contains forbidden compliance claim "${pViolation}".`,
          'Remove prohibited claims from prompts.',
        )
      }
      if (hasMinorRole && findUnnegatedMatch(positiveText, MINOR_ADULT_SALES_RE)) {
        addIssue(
          errors,
          'forbidden-compliance-claim',
          pPath,
          `${fieldName} on a minor-role shot contains adult/sales framing.`,
          'Keep minor-role prompts age-appropriate.',
        )
      }
    }
  })

  if (shots.length > 0 && !hasProductReveal) {
    addIssue(
      errors,
      'missing-product-reveal',
      'shots',
      'No shot uses productMode "proof_reveal", "hard_sell", or "cta".',
      'Add at least one proof_reveal shot grounding the product in the story.',
    )
  }

  // Canvas plan check (aligned with schema required fields & uniqueness)
  const canvasPlan = plan.canvasPlan && typeof plan.canvasPlan === 'object' ? plan.canvasPlan : {}
  if (!nonEmptyString(canvasPlan.workspaceTitle)) {
    addIssue(errors, 'schema-required-missing', 'canvasPlan.workspaceTitle', 'canvasPlan.workspaceTitle must be a non-empty string.', 'Provide a canvas workspace title.')
  }
  if (!Number.isInteger(canvasPlan.maxParallel) || canvasPlan.maxParallel < 1 || canvasPlan.maxParallel > 16) {
    addIssue(errors, 'schema-required-missing', 'canvasPlan.maxParallel', 'canvasPlan.maxParallel must be an integer between 1 and 16.', 'Set maxParallel (default 4).')
  }
  const pilotIds = Array.isArray(canvasPlan.pilotShotIds) ? canvasPlan.pilotShotIds : []
  if (pilotIds.length === 0 || pilotIds.length > 3) {
    addIssue(errors, 'schema-required-missing', 'canvasPlan.pilotShotIds', 'canvasPlan.pilotShotIds must specify 1 to 3 shots for pilot generation.', 'Pick Hook, Reversal, and Product Reveal shotIds.')
  } else {
    const seenPilot = new Set()
    for (const pid of pilotIds) {
      if (!shotIds.has(pid)) {
        addIssue(errors, 'schema-required-missing', 'canvasPlan.pilotShotIds', `pilotShotId "${pid}" does not match any shot.`, 'Use valid shotIds from shots[].')
      } else if (seenPilot.has(pid)) {
        addIssue(errors, 'schema-required-missing', 'canvasPlan.pilotShotIds', `Duplicate pilotShotId "${pid}".`, 'Select distinct shotIds for pilot runs.')
      }
      seenPilot.add(pid)
    }
  }

  // Clip plan check (aligned with schema required booleans)
  const clipPlan = plan.clipPlan && typeof plan.clipPlan === 'object' ? plan.clipPlan : {}
  for (const field of ['deliverSubtitled', 'deliverClean', 'preserveDramaticPauses', 'bgmEnabled']) {
    if (typeof clipPlan[field] !== 'boolean') {
      addIssue(errors, 'schema-required-missing', `clipPlan.${field}`, `clipPlan.${field} must be a boolean.`, `Set boolean clipPlan.${field}.`)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      mode: plan.mode ?? null,
      archetypeId: plan.archetypeId ?? null,
      audioRoute: plan.audioRoute ?? null,
      shotCount: shots.length,
      totalDurationSec: Number(totalDurationSec.toFixed(1)),
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  }
}

function parseCliArgs(argv) {
  let planPath = ''
  let asJson = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--plan' && argv[i + 1]) {
      planPath = argv[++i]
    } else if (argv[i] === '--json') {
      asJson = true
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      return { help: true }
    }
  }
  return { help: false, planPath, asJson }
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.help || !args.planPath) {
    console.log('Usage: node validate_drama_selling_plan.mjs --plan <path/to/drama-selling-plan.json> [--json]')
    process.exit(args.help ? 0 : 1)
  }
  const abs = resolve(args.planPath)
  let raw
  try {
    raw = JSON.parse(readFileSync(abs, 'utf8'))
  } catch (err) {
    console.error(`Failed to read/parse plan JSON: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  const report = validateDramaSellingPlan(raw)
  if (args.asJson) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`validate_drama_selling_plan: ${report.ok ? 'PASS' : 'FAIL'} (${report.summary.mode}, ${report.summary.shotCount} shots, ${report.summary.totalDurationSec}s, errors=${report.summary.errorCount}, warnings=${report.summary.warningCount})`)
    for (const e of report.errors) console.error(`  [ERROR] ${e.code} @ ${e.path}: ${e.message} -> ${e.fix}`)
    for (const w of report.warnings) console.warn(`  [WARN]  ${w.code} @ ${w.path}: ${w.message}`)
  }
  process.exit(report.ok ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
