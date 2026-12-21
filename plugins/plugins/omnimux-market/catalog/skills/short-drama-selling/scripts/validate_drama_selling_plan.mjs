#!/usr/bin/env node
/**
 * Zero-dependency deterministic pre-generation validator for short-drama-selling plans.
 *
 * Enforces 8 defect gates before creating paid canvas generation runs:
 * 1. Schema completeness, mode/route enums, and unresolved placeholders.
 * 2. Evidence grounding and forbidden compliance claims (with negation-context exemption).
 * 3. Mode A (drama-long) delayed product reveal and no early hard sell/price/promo leak.
 * 4. Dialogue speed vs shot duration (zh <= 4.5 chars/sec, en <= 3.0 words/sec).
 * 5. Role registration, identityAnchor presence, and <= 2 visible roles per shot.
 * 6. Product fidelity strategy, reference images, and full-overlay vs lip-sync conflict guard.
 * 7. Prompt contamination (paths/vendor leftovers/source IDs) and burned-subtitle requests.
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

const ZH_MAX_CHARS_PER_SEC = 4.5
const EN_MAX_WORDS_PER_SEC = 3.0
const MAX_VISIBLE_ROLES_PER_SHOT = 2

const PLACEHOLDER_RE = /\{\{[^}]+\}\}|\b(?:TODO|TBD|FIXME|XXX)\b/i

const COMPLIANCE_FORBIDDEN_ZH_RE = /(?:根治|治愈|药到病除|包治百病|稳赚不赔|绝对有效|零风险|百分百有效|100%\s*有效|秒变|立竿见影|医院级疗效)/g
const COMPLIANCE_FORBIDDEN_EN_RE = /\b(?:cure[sd]?|miracle\s+cure|guaranteed\s+results?|risk-free|100%\s+effective|overnight\s+fix|clinically\s+guaranteed)\b/gi

const MINOR_ADULT_SALES_RE = /(?:重生复仇|宫斗|权谋|稳赚|马上抢购|赶紧下单|点击小黄车|限时秒杀|buy\s+now|limited\s+time\s+deal|click\s+the\s+cart)/i

const NEGATION_LEAD_RE = /(?:禁止|不得|严禁|切勿|避免|不要|不写|不包含|不含|无|非|do\s+not|don't|never|avoid|without|no\s+)/i
const NEGATIVE_PROMPT_SPLIT_RE = /\b(?:NEGATIVE\s+PROMPT|DO\s+NOT\s+GENERATE)\s*:/i

const EARLY_PROMO_ZH_RE = /(?:下单|抢购|秒杀|立减|到手价|领券|点击左下角|点击小黄车|link\s*in\s*bio|买一送一|限时优惠|优惠价|\d+\s*(?:元|块|折))/i
const EARLY_PROMO_EN_RE = /\b(?:buy\s+now|order\s+now|limited\s+offer|discount|promo\s+code|checkout|flash\s+sale|click\s+the\s+link|link\s+in\s+bio)\b|\$\s*\d+/i

const PROMPT_CONTAMINATION_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|~\/\.claude|~\/\.codex|WorkBuddy|\bsalpx\b|\bagnes-(?:image|video)\b|\bsource_id\b|\bsourceId\b)/i
const BURNED_SUBTITLE_ZH_RE = /(?:生成字幕|添加字幕|烧录字幕|画面上显示字幕|加上价格贴纸|底部字幕条|显示中文说明字)/i
const BURNED_SUBTITLE_EN_RE = /\b(?:burn(?:ed)?\s+subtitles?|render\s+subtitles?|add\s+captions?|with\s+subtitles?\s+on\s+screen|show\s+price\s+sticker|on-screen\s+promo\s+text)\b/i

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function addIssue(list, code, path, message, fix) {
  list.push({ code, path, message, fix })
}

function stripNegativePromptClause(text) {
  if (typeof text !== 'string') return ''
  const parts = text.split(NEGATIVE_PROMPT_SPLIT_RE)
  return parts[0] ?? ''
}

function hasComplianceViolation(rawText) {
  const positive = stripNegativePromptClause(rawText)
  if (!positive.trim()) return null

  for (const regex of [COMPLIANCE_FORBIDDEN_ZH_RE, COMPLIANCE_FORBIDDEN_EN_RE]) {
    regex.lastIndex = 0
    for (const match of positive.matchAll(regex)) {
      const idx = match.index ?? 0
      const lead = positive.slice(Math.max(0, idx - 16), idx)
      if (NEGATION_LEAD_RE.test(lead)) continue
      return match[0]
    }
  }
  return null
}

function hasPositiveMatch(rawText, regex) {
  const positive = stripNegativePromptClause(rawText)
  if (!positive.trim()) return null
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  const scanner = new RegExp(regex.source, flags)
  for (const match of positive.matchAll(scanner)) {
    const idx = match.index ?? 0
    const lead = positive.slice(Math.max(0, idx - 16), idx)
    if (NEGATION_LEAD_RE.test(lead)) continue
    return match[0]
  }
  return null
}

function countSpokenUnits(text, language) {
  const cleaned = String(text ?? '')
    .replace(/[\s，。！？；：、“”‘’（）()【】\[\]{}<>—…,.!?;:"'`~@#$%^&*+=|\\/\-_]/g, '')
  if (language === 'en') {
    const words = String(text ?? '').trim().split(/\s+/).filter(Boolean)
    return words.length
  }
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

  // 1. Schema completeness & enums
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
  if (!VALID_AUDIO_ROUTES.has(plan.audioRoute)) {
    addIssue(errors, 'invalid-audio-route', 'audioRoute', `Unsupported audioRoute "${plan.audioRoute}".`, 'Use "native-av", "unified-dub", or "voiceover-broll".')
  }
  if (!nonEmptyString(plan.archetypeId)) {
    addIssue(errors, 'schema-required-missing', 'archetypeId', 'archetypeId must be a non-empty string.', 'Select an archetypeId from references/02-archetypes-and-pacing.md.')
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
  if (productRefs.length === 0) {
    addIssue(errors, 'missing-product-reference-image', 'product.referenceImages', 'product.referenceImages must contain at least one grounded image.', 'Attach a real product image path or asset reference from products_read_media.')
  }

  // 2. Evidence registry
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
    evidenceById.set(ev.id, ev)
    const claimHit = hasComplianceViolation(ev.claim)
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
    const spHit = hasComplianceViolation(sp?.text)
    if (spHit) {
      addIssue(errors, 'forbidden-compliance-claim', `${path}.text`, `Selling point contains forbidden promise "${spHit}".`, 'Remove medical/absolute claims and ground in verifiable specs.')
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

  // Subjects registry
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
    if (!nonEmptyString(role.identityAnchor) || role.identityAnchor.trim().length < 8) {
      addIssue(errors, 'missing-identity-anchor', `${path}.identityAnchor`, `Role "${role.id}" lacks a concrete identityAnchor.`, 'Add a stable English appearance anchor reused verbatim across shots.')
    }
    rolesById.set(role.id, role)
    roleByName.set(role.name, role)
  })

  if (scenes.length === 0) {
    addIssue(errors, 'schema-required-missing', 'subjects.scenes', 'At least one scene anchor is required.', 'Define at least one scene anchor in subjects.scenes[].')
  }
  scenes.forEach((scene, i) => {
    if (scene && nonEmptyString(scene.id)) sceneIds.add(scene.id)
    else addIssue(errors, 'schema-required-missing', `subjects.scenes[${i}]`, 'Scene requires non-empty id.', 'Provide scene id and anchorDescription.')
  })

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
  const extraPriceTerms = Array.isArray(product.priceCueTerms) ? product.priceCueTerms.filter(nonEmptyString) : []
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

    if (!VALID_PRODUCT_MODES.has(shot.productMode)) {
      addIssue(errors, 'schema-required-missing', `${path}.productMode`, `Invalid productMode "${shot.productMode}".`, 'Use none, prop_ambient, proof_reveal, hard_sell, or cta.')
    }
    if (!VALID_FIDELITY_MODES.has(shot.productFidelity)) {
      addIssue(errors, 'schema-required-missing', `${path}.productFidelity`, `Invalid productFidelity "${shot.productFidelity}".`, 'Use none, real_overlay_corner, real_overlay_full, real_footage, or i2v_anchored.')
    }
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
    if (nonEmptyString(shot.sceneId) && !sceneIds.has(shot.sceneId)) {
      addIssue(errors, 'schema-required-missing', `${path}.sceneId`, `Shot "${shot.shotId}" references unknown sceneId "${shot.sceneId}".`, 'Register this scene in subjects.scenes[].')
    }

    // 2. Evidence refs on shot
    const shotEvIds = Array.isArray(shot.evidenceIds) ? shot.evidenceIds : []
    for (const evId of shotEvIds) {
      const ev = evidenceById.get(evId)
      if (!ev || ev.verified !== true) {
        addIssue(errors, 'unverified-evidence-ref', `${path}.evidenceIds`, `Shot "${shot.shotId}" references missing or unverified evidenceId "${evId}".`, 'Point to a verified entry in evidence[].')
      }
    }

    // 3. Mode A first-half delayed-reveal gate
    const dialogueList = Array.isArray(shot.dialogue) ? shot.dialogue : []
    const combinedDialogue = dialogueList.map((d) => String(d?.text ?? '')).join(' ')
    const positiveImagePrompt = stripNegativePromptClause(shot.imagePrompt)
    const positiveVideoPrompt = stripNegativePromptClause(shot.videoPrompt)

    if (plan.mode === 'drama-long' && i < firstHalfLimit) {
      if (shot.productMode === 'hard_sell' || shot.productMode === 'cta') {
        addIssue(
          errors,
          'drama-long-early-hard-sell',
          `${path}.productMode`,
          `Mode A (drama-long) forbids "${shot.productMode}" in the first 50% of shots (shot index ${i + 1}/${shots.length}).`,
          'Keep early shots story-only ("none" or silent "prop_ambient") and delay product reveal to the second half.',
        )
      }
      const earlyHit =
        hasPositiveMatch(combinedDialogue, EARLY_PROMO_ZH_RE) ||
        hasPositiveMatch(combinedDialogue, EARLY_PROMO_EN_RE) ||
        extraPriceTerms.find((term) => combinedDialogue.includes(term) || positiveImagePrompt.includes(term) || positiveVideoPrompt.includes(term))
      if (earlyHit) {
        addIssue(
          errors,
          'drama-long-early-product-leak',
          path,
          `Mode A (drama-long) early shot "${shot.shotId}" leaks promo/price cue "${earlyHit}".`,
          'Remove pricing, promo, and CTA cues from the first 50% of shots.',
        )
      }
      const brandLeak =
        (brandToken && (combinedDialogue.includes(brandToken) || hasPositiveMatch(positiveImagePrompt, new RegExp(brandToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')))) ||
        (productNameToken && combinedDialogue.includes(productNameToken))
      if (brandLeak) {
        addIssue(
          errors,
          'drama-long-early-product-leak',
          path,
          `Mode A (drama-long) early shot "${shot.shotId}" names the brand or product before the midpoint.`,
          'Delay explicit brand/product naming until the bridge/proof act.',
        )
      }
    }

    // 4. Dialogue speed & 8. audio route per-line check & compliance
    let spokenUnitsTotal = 0
    dialogueList.forEach((line, dIdx) => {
      const dPath = `${path}.dialogue[${dIdx}]`
      if (!line || !nonEmptyString(line.text)) {
        addIssue(errors, 'schema-required-missing', dPath, 'Dialogue entry requires non-empty text.', 'Remove empty lines or fill text.')
        return
      }
      spokenUnitsTotal += countSpokenUnits(line.text, plan.language)

      const lineViolation = hasComplianceViolation(line.text)
      if (lineViolation) {
        addIssue(errors, 'forbidden-compliance-claim', `${dPath}.text`, `Dialogue contains forbidden claim "${lineViolation}".`, 'Rewrite with neutral, verifiable phrasing.')
      }

      if (hasMinorRole && MINOR_ADULT_SALES_RE.test(line.text)) {
        addIssue(errors, 'forbidden-compliance-claim', `${dPath}.text`, 'Minor-role shot contains adult decision or direct sales persuasion copy.', 'Move sales/decision framing onto an adult character.')
      }

      if (plan.audioRoute === 'native-av' && !nonEmptyString(line.speaker)) {
        addIssue(errors, 'native-av-missing-notice-or-speaker', `${dPath}.speaker`, 'audioRoute "native-av" requires an explicit speaker on every dialogue line.', 'Assign speaker matching a role name or "narrator".')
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
      const subHit = hasPositiveMatch(text, BURNED_SUBTITLE_ZH_RE) || hasPositiveMatch(text, BURNED_SUBTITLE_EN_RE)
      if (subHit) {
        addIssue(
          errors,
          'prompt-burned-subtitle-request',
          pPath,
          `${fieldName} asks the model to burn subtitles/promo text into frames ("${subHit}").`,
          'Keep generated frames text-free and render captions in omnimux-clip.',
        )
      }
      const pViolation = hasComplianceViolation(text)
      if (pViolation) {
        addIssue(
          errors,
          'forbidden-compliance-claim',
          pPath,
          `${fieldName} contains forbidden compliance claim "${pViolation}".`,
          'Remove prohibited claims from prompts.',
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

  // Canvas plan check
  const canvasPlan = plan.canvasPlan && typeof plan.canvasPlan === 'object' ? plan.canvasPlan : {}
  const pilotIds = Array.isArray(canvasPlan.pilotShotIds) ? canvasPlan.pilotShotIds : []
  if (pilotIds.length === 0 || pilotIds.length > 3) {
    addIssue(errors, 'schema-required-missing', 'canvasPlan.pilotShotIds', 'canvasPlan.pilotShotIds must specify 1 to 3 shots for pilot generation.', 'Pick Hook, Reversal, and Product Reveal shotIds.')
  } else {
    for (const pid of pilotIds) {
      if (!shotIds.has(pid)) {
        addIssue(errors, 'schema-required-missing', 'canvasPlan.pilotShotIds', `pilotShotId "${pid}" does not match any shot.`, 'Use valid shotIds from shots[].')
      }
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
