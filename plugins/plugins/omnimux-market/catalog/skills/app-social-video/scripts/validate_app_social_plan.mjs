#!/usr/bin/env node
/**
 * Zero-dependency deterministic pre-generation validator for app-social-video plans.
 *
 * Exports `validateAppSocialPlan(plan)` and supports CLI invocation:
 *   node validate_app_social_plan.mjs --plan <path> [--json]
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODES = new Set(['social-video', 'evergreen-paid', 'launch-carousel'])
const PRODUCTION_TIERS = new Set(['faceless', 'light-pov', 'talking'])
const CHANNELS = new Set([
  'tiktok-organic',
  'reels-organic',
  'shorts-organic',
  'douyin-organic',
  'matrix-test',
  'meta-paid',
  'tiktok-spark',
  'creator-seed',
  'tiktok-photo',
  'xiaohongshu',
  'instagram-carousel',
])
const LANGUAGES = new Set(['zh', 'en', 'es', 'pt-br', 'ja', 'ko'])
const ASPECT_RATIOS = new Set(['9:16', '4:5', '3:4', '1:1'])
const MONETIZATION_MODELS = new Set([
  'free',
  'freemium',
  'trial-subscription',
  'hard-paywall',
  'one-time-paid',
])
const BENCHMARK_PLATFORMS = new Set([
  'tiktok',
  'instagram',
  'youtube',
  'x',
  'meta',
  'douyin',
  'xiaohongshu',
  'inspiration',
])
const UI_FIDELITIES = new Set([
  'none',
  'real-screen-recording',
  'real-screenshot-overlay',
  'motion-code-ui',
  'ai-generated-ui',
])
const ALLOWED_REAL_UI_FIDELITIES = new Set([
  'real-screen-recording',
  'real-screenshot-overlay',
  'motion-code-ui',
])

const MIDDLE_DOT = '\u00b7'
const PLACEHOLDER_RE = /\{\{[^}]+\}\}|<待填>|<\s*TODO\s*>|\b(?:TODO|TBD)\b|Lorem ipsum/i
const NEGATIVE_SECTION_HEADER_RE = /(?:^|[.\n;!?]\s*)(?:negative(?:\s+prompt)?|do\s+not\s+(?:generate|include|render)|avoid)\s*:/i
const POSITIVE_SECTION_HEADER_RE = /(?:^|[.\n;!?]\s*)(?:positive(?:\s+prompt)?|prompt|scene|subject|camera|action)\s*:/i

// Multi-character negation guards only (never single-char "无"/"非" which false-match "无糖" / "非常").
const ZH_NEGATION_RE = /(?:并非|不是|不算|不能写|禁止写|不得写|不要写|不要说|没写|没有声称|未声称|不提供|绝非|不含)/
const EN_NEGATION_RE = /\b(?:not|never|no\s+longer|don't|do\s+not|cannot|won't|isn't|aren't|without\s+claiming)\b/i

const FREE_PROMISE_ZH_RE = /(?:完全免费|永久免费|全部免费|免费使用|免费版就能用全|零费用|0\s*元|白嫖|不要钱|免费)/
const FREE_PROMISE_EN_RE = /\b(?:100%\s*free|completely\s+free|totally\s+free|forever\s+free|free\s+forever|free\s+to\s+use|zero\s+cost|no\s+cost|free\s+app)\b/i

const BROCHURE_HOOK_RE = /(?:tired\s+of\b[\s\S]{0,60}\bmeet\b|^\s*introducing\b|^\s*meet\s+[A-Z]|大家好[，,\s]*今天(?:给|来)?(?:大家)?推荐|一款改变生活的|重新定义你的|一站式智能助手)/i
const EARLY_CTA_RE = /(?:立即下载|马上下单|点击主页链接|去商店搜|download\s+now|link\s+in\s+bio|get\s+it\s+on\s+the\s+app\s+store|tap\s+to\s+download)/i
const BURNED_SUBTITLE_RE = /\b(?:burn(?:ed)?\s+subtitles?|hardsub|render\s+subtitles?|add\s+on-?screen\s+captions?|generate\s+readable\s+ui\s+text|render\s+text\s+on\s+screen)\b/i
const NO_TALK_GUARD_RE = /\b(?:no\s+talking|no\s+speech|mouth\s+closed|silent|not\s+speaking|no\s+lip\s+movement|no\s+voiceover|no\s+narration)\b|不张嘴|闭嘴|无口播|禁止说话/i

const COMPLIANCE_PATTERNS = [
  { label: 'medical-or-absolute-zh', re: /(?:根治|治愈|药效|稳赚|零风险|包过|100%\s*有效|绝对有效|立竿见影|保证提分)/ },
  { label: 'medical-or-absolute-en', re: /\b(?:miracle\s+cure|guaranteed\s+results?|risk-?free|100%\s+effective|cures?\s+\w+)\b/i },
  { label: 'fake-urgency-zh', re: /(?:最后\s*\d+\s*(?:分钟|小时|名额)|仅剩最后\s*\d+|马上恢复原价|倒计时结束)/ },
  { label: 'fake-urgency-en', re: /\b(?:only\s+\d+\s+spots?\s+left|offer\s+expires\s+in\s+\d+\s*(?:min|minutes?|hrs?|hours?)|last\s+chance\s+today)\b/i },
]

const SOCIAL_PROOF_NUMBER_RE = /(?:\b[45](?:\.\d)?\s*(?:★|stars?|星评分|分好评)\b|app\s*store\s*#\s*1|\b\d+(?:\.\d+)?\s*(?:万|亿|k|m|million)\s*(?:\+|\s)*(?:用户|下载|好评|users?|downloads?)|#\s*1\s+(?:app|in\s+the\s+app\s+store))/i

const CONTAMINATION_PATTERNS = [
  /\/Users\//,
  /[A-Za-z]:\\Users\\/,
  /~\/\.claude\b/i,
  /~\/\.codex\b/i,
  /\bstringers\.io\b/i,
  /\bSTRINGERS_API_KEY\b/,
  /\bWorkBuddy\b/i,
  /\bhypit\b/i,
  /\bsalpx\b/i,
  /\bagnes-video\b/i,
]

const MODE_CORE_DEMO_BOUNDS = {
  'social-video': { minSec: 3, maxSec: 25 },
  'evergreen-paid': { minSec: 3, maxSec: 35 },
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function pushError(errors, code, path, message) {
  errors.push({ code, path, message })
}

/**
 * Strip explicit negative prompt segments while keeping any subsequent positive segment intact.
 * Prevents "NEGATIVE PROMPT: x. Positive: forbidden y" from hiding violations.
 */
function stripNegativePromptSegments(text) {
  if (!isNonEmptyString(text)) return ''
  let out = ''
  let cursor = 0
  let inNegative = false
  while (cursor < text.length) {
    const rest = text.slice(cursor)
    if (!inNegative) {
      const negMatch = NEGATIVE_SECTION_HEADER_RE.exec(rest)
      if (!negMatch) {
        out += rest
        break
      }
      out += rest.slice(0, negMatch.index)
      cursor += negMatch.index + negMatch[0].length
      inNegative = true
    } else {
      const posMatch = POSITIVE_SECTION_HEADER_RE.exec(rest)
      if (!posMatch) {
        break
      }
      cursor += posMatch.index + posMatch[0].length
      inNegative = false
    }
  }
  return out
}

function isNegatedMatch(text, matchIndex) {
  const prefix = text.slice(Math.max(0, matchIndex - 14), matchIndex)
  return ZH_NEGATION_RE.test(prefix) || EN_NEGATION_RE.test(prefix)
}

function hasUnnegatedMatch(text, re) {
  if (!isNonEmptyString(text)) return false
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`
  const globalRe = new RegExp(re.source, flags)
  let m
  while ((m = globalRe.exec(text)) !== null) {
    if (!isNegatedMatch(text, m.index)) return true
    if (m[0].length === 0) globalRe.lastIndex += 1
  }
  return false
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function countCjkChars(text) {
  const matches = String(text || '').match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)
  return matches ? matches.length : 0
}

function countLatinWords(text) {
  const stripped = String(text || '').replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
  const matches = stripped.match(/[A-Za-z0-9]+(?:'[A-Za-z]+)?/g)
  return matches ? matches.length : 0
}

function checkSpeechRate(errors, text, durationSec, language, path) {
  if (!isNonEmptyString(text) || !(typeof durationSec === 'number' && durationSec > 0)) return
  if (language === 'zh' || language === 'ja' || language === 'ko') {
    const cjkCount = countCjkChars(text)
    const latinWords = countLatinWords(text)
    const equivUnits = cjkCount + latinWords * 1.5
    const rate = equivUnits / durationSec
    if (rate > 5.0) {
      pushError(
        errors,
        'dialogue-speed-overflow',
        path,
        `Speech rate ${rate.toFixed(2)} units/s exceeds 5.0 units/s budget for ${durationSec}s shot`,
      )
    }
    return
  }
  const words = countLatinWords(text)
  const rate = words / durationSec
  if (rate > 3.2) {
    pushError(
      errors,
      'dialogue-speed-overflow',
      path,
      `Speech rate ${rate.toFixed(2)} words/s exceeds 3.2 words/s budget for ${durationSec}s shot`,
    )
  }
}

function checkComplianceAndForbidden(errors, text, path, options) {
  if (!isNonEmptyString(text)) return
  const { forbiddenClaims, verifiedIds, itemEvidenceIds, isPromptField } = options
  const scannable = isPromptField ? stripNegativePromptSegments(text) : text

  for (const rule of COMPLIANCE_PATTERNS) {
    if (hasUnnegatedMatch(scannable, rule.re)) {
      pushError(errors, 'forbidden-compliance-claim', path, `Matched restricted claim pattern (${rule.label})`)
    }
  }

  for (const term of forbiddenClaims) {
    if (!isNonEmptyString(term)) continue
    const termRe = new RegExp(escapeRegExp(term.trim()), 'i')
    if (hasUnnegatedMatch(scannable, termRe)) {
      pushError(errors, 'forbidden-compliance-claim', path, `Contains app.forbiddenClaims term "${term.trim()}"`)
    }
  }

  if (SOCIAL_PROOF_NUMBER_RE.test(scannable)) {
    const hasVerifiedEvidence = itemEvidenceIds.some((id) => verifiedIds.has(id))
    if (!hasVerifiedEvidence) {
      pushError(
        errors,
        'unverified-evidence-ref',
        path,
        'Rating, ranking, or user-count proof claim requires at least one verified evidenceId',
      )
    }
  }
}

function checkEvidenceIds(errors, itemEvidenceIds, evidenceMap, path) {
  if (!Array.isArray(itemEvidenceIds)) return
  for (const id of itemEvidenceIds) {
    const ev = evidenceMap.get(id)
    if (!ev || ev.verified !== true) {
      pushError(
        errors,
        'unverified-evidence-ref',
        path,
        `Evidence reference "${id}" is missing or not marked verified: true`,
      )
    }
  }
}

function checkPaywallAlignment(errors, text, monetizationModel, path) {
  if (!isNonEmptyString(text)) return
  if (monetizationModel === 'hard-paywall' || monetizationModel === 'one-time-paid') {
    if (hasUnnegatedMatch(text, FREE_PROMISE_ZH_RE) || hasUnnegatedMatch(text, FREE_PROMISE_EN_RE)) {
      pushError(
        errors,
        'paywall-promise-mismatch',
        path,
        `Misleading "free" promise conflicts with monetizationModel "${monetizationModel}"`,
      )
    }
  }
}

function walkStrings(value, path, visitor) {
  if (typeof value === 'string') {
    visitor(value, path)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => walkStrings(item, `${path}[${idx}]`, visitor))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      walkStrings(val, path ? `${path}.${key}` : key, visitor)
    }
  }
}

/**
 * Validate an app-social-video plan deterministically.
 * @param {unknown} plan
 * @returns {{ ok: boolean; errors: Array<{ code: string; path: string; message: string }>; summary: Record<string, unknown> }}
 */
export function validateAppSocialPlan(plan) {
  const errors = []
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    pushError(errors, 'schema-required-missing', '$', 'Plan must be a JSON object')
    return { ok: false, errors, summary: {} }
  }

  // 1. Required top-level schema checks
  if (plan.schemaVersion !== '1.0') {
    pushError(errors, 'schema-invalid-value', 'schemaVersion', 'schemaVersion must be "1.0"')
  }
  if (!MODES.has(plan.mode)) {
    pushError(errors, 'schema-invalid-value', 'mode', `mode must be one of ${[...MODES].join(', ')}`)
  }
  if (!PRODUCTION_TIERS.has(plan.productionTier)) {
    pushError(errors, 'schema-invalid-value', 'productionTier', `productionTier must be one of ${[...PRODUCTION_TIERS].join(', ')}`)
  }
  if (!CHANNELS.has(plan.distributionChannel)) {
    pushError(errors, 'schema-invalid-value', 'distributionChannel', 'Invalid distributionChannel')
  }
  if (!LANGUAGES.has(plan.language)) {
    pushError(errors, 'schema-invalid-value', 'language', 'Invalid language')
  }
  if (!ASPECT_RATIOS.has(plan.aspectRatio)) {
    pushError(errors, 'schema-invalid-value', 'aspectRatio', 'Invalid aspectRatio')
  }
  if (!isNonEmptyString(plan.visualPayoff2s) || plan.visualPayoff2s.trim().length < 8) {
    pushError(errors, 'schema-required-missing', 'visualPayoff2s', 'visualPayoff2s must describe a concrete >= 8 char visual payoff')
  }

  const app = plan.app
  if (!app || typeof app !== 'object' || Array.isArray(app)) {
    pushError(errors, 'schema-required-missing', 'app', 'app object is required')
  } else {
    for (const key of ['name', 'brand', 'category']) {
      if (!isNonEmptyString(app[key])) {
        pushError(errors, 'schema-required-missing', `app.${key}`, `app.${key} is required`)
      }
    }
    if (!MONETIZATION_MODELS.has(app.monetizationModel)) {
      pushError(errors, 'schema-invalid-value', 'app.monetizationModel', 'Invalid app.monetizationModel')
    }
    if (!Array.isArray(app.realUiAssets) || app.realUiAssets.length === 0 || app.realUiAssets.some((a) => !isNonEmptyString(a))) {
      pushError(errors, 'schema-required-missing', 'app.realUiAssets', 'app.realUiAssets must contain at least 1 real asset path or ID')
    }
  }

  if (!plan.canvasPlan || typeof plan.canvasPlan !== 'object' || Array.isArray(plan.canvasPlan)) {
    pushError(errors, 'schema-required-missing', 'canvasPlan', 'canvasPlan is required')
  } else {
    if (!isNonEmptyString(plan.canvasPlan.workspaceTitle)) {
      pushError(errors, 'schema-required-missing', 'canvasPlan.workspaceTitle', 'canvasPlan.workspaceTitle is required')
    }
    if (!Number.isInteger(plan.canvasPlan.maxParallel) || plan.canvasPlan.maxParallel < 1 || plan.canvasPlan.maxParallel > 16) {
      pushError(errors, 'schema-invalid-value', 'canvasPlan.maxParallel', 'canvasPlan.maxParallel must be an integer in 1..16')
    }
  }

  if (!plan.clipPlan || typeof plan.clipPlan !== 'object' || Array.isArray(plan.clipPlan)) {
    pushError(errors, 'schema-required-missing', 'clipPlan', 'clipPlan is required')
  } else {
    if (typeof plan.clipPlan.useMotionCodeUi !== 'boolean') {
      pushError(errors, 'schema-required-missing', 'clipPlan.useMotionCodeUi', 'clipPlan.useMotionCodeUi must be a boolean')
    }
    if (typeof plan.clipPlan.exportConfirmed !== 'boolean') {
      pushError(errors, 'schema-required-missing', 'clipPlan.exportConfirmed', 'clipPlan.exportConfirmed must be a boolean')
    }
    if (typeof plan.clipPlan.loudnessTargetLufs !== 'number' || plan.clipPlan.loudnessTargetLufs < -24 || plan.clipPlan.loudnessTargetLufs > -8) {
      pushError(errors, 'schema-invalid-value', 'clipPlan.loudnessTargetLufs', 'clipPlan.loudnessTargetLufs must be in -24..-8')
    }
  }

  // 2. Global placeholder, contamination, and middle-dot scan
  walkStrings(plan, '', (str, path) => {
    if (PLACEHOLDER_RE.test(str)) {
      pushError(errors, 'unresolved-placeholder', path, `Unresolved placeholder detected in ${path}`)
    }
    for (const pat of CONTAMINATION_PATTERNS) {
      if (pat.test(str)) {
        pushError(errors, 'prompt-contamination-leak', path, `Disallowed local path or external reference in ${path}`)
        break
      }
    }
    if (str.includes(MIDDLE_DOT)) {
      pushError(errors, 'prompt-contamination-leak', path, `Middle-dot separator is forbidden in ${path}`)
    }
  })

  // 3. Benchmarks & boost-trap audit
  const benchmarks = Array.isArray(plan.benchmarks) ? plan.benchmarks : []
  const exemption = typeof plan.benchmarkExemptionReason === 'string' ? plan.benchmarkExemptionReason.replace(/\s+/g, '') : ''
  if (benchmarks.length < 2 && exemption.length < 12) {
    pushError(
      errors,
      'insufficient-benchmarks',
      'benchmarks',
      'Provide at least 2 real benchmarks or a benchmarkExemptionReason (>= 12 non-whitespace chars)',
    )
  }
  benchmarks.forEach((b, idx) => {
    const bp = `benchmarks[${idx}]`
    if (!b || typeof b !== 'object') {
      pushError(errors, 'schema-invalid-value', bp, 'Benchmark entry must be an object')
      return
    }
    if (!isNonEmptyString(b.id) || !isNonEmptyString(b.sourceUrl) || !isNonEmptyString(b.borrowedCraft)) {
      pushError(errors, 'schema-required-missing', bp, 'Benchmark requires id, sourceUrl, and borrowedCraft')
    }
    if (!BENCHMARK_PLATFORMS.has(b.platform)) {
      pushError(errors, 'schema-invalid-value', `${bp}.platform`, 'Invalid benchmark platform')
    }
    const lowLikeRate = typeof b.likeRatePct === 'number' && b.likeRatePct < 0.5
    if ((b.boostSuspected === true || lowLikeRate) && !isNonEmptyString(b.trapWarning)) {
      pushError(
        errors,
        'boost-trap-unacknowledged',
        `${bp}.trapWarning`,
        'Suspected paid-boost or <0.5% like-rate benchmark requires an explicit trapWarning',
      )
    }
  })

  // Build evidence & forbidden claim context
  const evidenceList = Array.isArray(plan.evidence) ? plan.evidence : []
  const evidenceMap = new Map()
  const verifiedIds = new Set()
  evidenceList.forEach((ev, idx) => {
    const ep = `evidence[${idx}]`
    if (!ev || typeof ev !== 'object' || !isNonEmptyString(ev.id) || !isNonEmptyString(ev.claim) || !isNonEmptyString(ev.source) || typeof ev.verified !== 'boolean') {
      pushError(errors, 'schema-required-missing', ep, 'Evidence entry requires id, claim, source, and boolean verified')
      return
    }
    evidenceMap.set(ev.id, ev)
    if (ev.verified === true) verifiedIds.add(ev.id)
  })
  const forbiddenClaims = Array.isArray(app?.forbiddenClaims) ? app.forbiddenClaims : []
  const monetizationModel = app?.monetizationModel
  const appTerms = [app?.name, app?.brand].filter(isNonEmptyString).map((t) => t.trim())

  // 4. Mode-specific checks
  let totalCoreDurationSec = 0
  if (plan.mode === 'social-video' || plan.mode === 'evergreen-paid') {
    const hooks = Array.isArray(plan.hooks) ? plan.hooks : []
    const demoShots = Array.isArray(plan.coreDemoShots) ? plan.coreDemoShots : []

    if (hooks.length < 3 || hooks.length > 5) {
      pushError(errors, 'modular-hook-demo-contract', 'hooks', 'Video modes require 3 to 5 swappable 0-3s hooks')
    }
    const hookIds = new Set()
    const hookKeys = new Set()
    hooks.forEach((hook, idx) => {
      const hp = `hooks[${idx}]`
      if (!hook || typeof hook !== 'object') {
        pushError(errors, 'schema-invalid-value', hp, 'Hook must be an object')
        return
      }
      if (!isNonEmptyString(hook.id) || !isNonEmptyString(hook.angle) || !isNonEmptyString(hook.visualHook)) {
        pushError(errors, 'schema-required-missing', hp, 'Hook requires id, angle, and visualHook')
      } else {
        if (hookIds.has(hook.id)) {
          pushError(errors, 'modular-hook-demo-contract', `${hp}.id`, `Duplicate hook id "${hook.id}"`)
        }
        hookIds.add(hook.id)
        const key = `${hook.angle.trim().toLowerCase()}|${(hook.speechText || hook.overlayText || '').trim().toLowerCase()}`
        if (hookKeys.has(key)) {
          pushError(errors, 'modular-hook-demo-contract', hp, `Hook "${hook.id}" duplicates another hook angle and copy`)
        }
        hookKeys.add(key)
      }
      if (typeof hook.durationSec !== 'number' || hook.durationSec < 1.5 || hook.durationSec > 3.5) {
        pushError(errors, 'modular-hook-demo-contract', `${hp}.durationSec`, 'Hook durationSec must be between 1.5 and 3.5 seconds')
      }
      if (!UI_FIDELITIES.has(hook.uiFidelity)) {
        pushError(errors, 'schema-invalid-value', `${hp}.uiFidelity`, 'Invalid hook uiFidelity')
      }
      if (hook.showsDenseAppUi === true && hook.uiFidelity === 'ai-generated-ui') {
        pushError(errors, 'ai-hallucinated-ui-forbidden', `${hp}.uiFidelity`, 'Dense App UI hooks must not use ai-generated-ui')
      }
      if (isNonEmptyString(hook.videoPrompt)) {
        if (BURNED_SUBTITLE_RE.test(stripNegativePromptSegments(hook.videoPrompt))) {
          pushError(errors, 'broll-or-subtitle-guard', `${hp}.videoPrompt`, 'Video prompt must not ask the model to burn subtitles or UI text')
        }
        if (hook.hasVisibleLipSync !== true && hook.forbidMouthMovement !== true && !NO_TALK_GUARD_RE.test(hook.videoPrompt)) {
          pushError(errors, 'broll-or-subtitle-guard', `${hp}.videoPrompt`, 'Silent hook videoPrompt must include a no-talking / mouth-closed guard or forbidMouthMovement: true')
        }
      }
      const evIds = Array.isArray(hook.evidenceIds) ? hook.evidenceIds : []
      checkEvidenceIds(errors, evIds, evidenceMap, `${hp}.evidenceIds`)
      for (const field of ['visualHook', 'overlayText', 'speechText', 'videoPrompt']) {
        const val = hook[field]
        if (!isNonEmptyString(val)) continue
        if (field !== 'videoPrompt' && BROCHURE_HOOK_RE.test(val)) {
          pushError(errors, 'generic-brochure-hook', `${hp}.${field}`, 'Generic brochure-style hook is disallowed; open with payoff or friction')
        }
        checkPaywallAlignment(errors, val, monetizationModel, `${hp}.${field}`)
        checkComplianceAndForbidden(errors, val, `${hp}.${field}`, {
          forbiddenClaims,
          verifiedIds,
          itemEvidenceIds: evIds,
          isPromptField: field === 'videoPrompt',
        })
      }
      checkSpeechRate(errors, hook.speechText, hook.durationSec, plan.language, `${hp}.speechText`)
    })

    if (demoShots.length === 0) {
      pushError(errors, 'modular-hook-demo-contract', 'coreDemoShots', 'Video modes require at least 1 shared core demo shot')
    }
    let hasRealUiDemoShot = false
    const shotIds = new Set()
    demoShots.forEach((shot, idx) => {
      const sp = `coreDemoShots[${idx}]`
      if (!shot || typeof shot !== 'object') {
        pushError(errors, 'schema-invalid-value', sp, 'Core demo shot must be an object')
        return
      }
      if (!isNonEmptyString(shot.shotId) || !isNonEmptyString(shot.action)) {
        pushError(errors, 'schema-required-missing', sp, 'Core demo shot requires shotId and action')
      } else if (shotIds.has(shot.shotId)) {
        pushError(errors, 'modular-hook-demo-contract', `${sp}.shotId`, `Duplicate shotId "${shot.shotId}"`)
      } else {
        shotIds.add(shot.shotId)
      }
      if (typeof shot.durationSec !== 'number' || shot.durationSec <= 0) {
        pushError(errors, 'schema-invalid-value', `${sp}.durationSec`, 'durationSec must be > 0')
      } else {
        totalCoreDurationSec += shot.durationSec
      }
      if (!UI_FIDELITIES.has(shot.uiFidelity)) {
        pushError(errors, 'schema-invalid-value', `${sp}.uiFidelity`, 'Invalid uiFidelity')
      }
      if (shot.showsDenseAppUi === true && shot.uiFidelity === 'ai-generated-ui') {
        pushError(errors, 'ai-hallucinated-ui-forbidden', `${sp}.uiFidelity`, 'Dense App UI shots must not use ai-generated-ui')
      }
      if (shot.showsDenseAppUi === true && ALLOWED_REAL_UI_FIDELITIES.has(shot.uiFidelity)) {
        hasRealUiDemoShot = true
      }
      if (isNonEmptyString(shot.videoPrompt)) {
        if (BURNED_SUBTITLE_RE.test(stripNegativePromptSegments(shot.videoPrompt))) {
          pushError(errors, 'broll-or-subtitle-guard', `${sp}.videoPrompt`, 'Video prompt must not ask the model to burn subtitles or UI text')
        }
        const isSilentShot = shot.hasVisibleLipSync !== true && (plan.productionTier !== 'talking' || shot.hasVisibleLipSync === false)
        if (isSilentShot && shot.forbidMouthMovement !== true && !NO_TALK_GUARD_RE.test(shot.videoPrompt)) {
          pushError(errors, 'broll-or-subtitle-guard', `${sp}.videoPrompt`, 'Silent B-roll videoPrompt must include a no-talking / mouth-closed guard or forbidMouthMovement: true')
        }
      }
      const evIds = Array.isArray(shot.evidenceIds) ? shot.evidenceIds : []
      checkEvidenceIds(errors, evIds, evidenceMap, `${sp}.evidenceIds`)
      for (const field of ['action', 'overlayText', 'speechText', 'videoPrompt']) {
        const val = shot[field]
        if (!isNonEmptyString(val)) continue
        checkPaywallAlignment(errors, val, monetizationModel, `${sp}.${field}`)
        checkComplianceAndForbidden(errors, val, `${sp}.${field}`, {
          forbiddenClaims,
          verifiedIds,
          itemEvidenceIds: evIds,
          isPromptField: field === 'videoPrompt',
        })
      }
      checkSpeechRate(errors, shot.speechText, shot.durationSec, plan.language, `${sp}.speechText`)
    })

    if (demoShots.length > 0 && !hasRealUiDemoShot) {
      pushError(errors, 'modular-hook-demo-contract', 'coreDemoShots', 'Core demo must include at least 1 real App UI shot (real-screen-recording, real-screenshot-overlay, or motion-code-ui)')
    }
    const bounds = MODE_CORE_DEMO_BOUNDS[plan.mode]
    if (bounds && (totalCoreDurationSec < bounds.minSec || totalCoreDurationSec > bounds.maxSec)) {
      pushError(
        errors,
        'modular-hook-demo-contract',
        'coreDemoShots',
        `Total coreDemoShots duration ${totalCoreDurationSec.toFixed(1)}s is outside ${bounds.minSec}-${bounds.maxSec}s for mode "${plan.mode}"`,
      )
    }
    if (typeof plan.visualPayoffAtSec !== 'number' || plan.visualPayoffAtSec < 0 || plan.visualPayoffAtSec > 3.0) {
      pushError(
        errors,
        'modular-hook-demo-contract',
        'visualPayoffAtSec',
        'visualPayoffAtSec must be a number in 0..3.0 seconds',
      )
    }
    if (isNonEmptyString(plan.closingCta)) {
      checkPaywallAlignment(errors, plan.closingCta, monetizationModel, 'closingCta')
      checkComplianceAndForbidden(errors, plan.closingCta, 'closingCta', {
        forbiddenClaims,
        verifiedIds,
        itemEvidenceIds: [],
        isPromptField: false,
      })
    }
  } else if (plan.mode === 'launch-carousel') {
    const carousel = plan.carousel
    if (!carousel || typeof carousel !== 'object' || Array.isArray(carousel)) {
      pushError(errors, 'carousel-delayed-entry-contract', 'carousel', 'carousel object is required for launch-carousel mode')
    } else {
      const slides = Array.isArray(carousel.slides) ? carousel.slides : []
      if (slides.length < 5 || slides.length > 8) {
        pushError(errors, 'carousel-delayed-entry-contract', 'carousel.slides', 'launch-carousel requires 5 to 8 slides')
      }
      if (!isNonEmptyString(carousel.saveOrShareTrigger)) {
        pushError(errors, 'carousel-delayed-entry-contract', 'carousel.saveOrShareTrigger', 'saveOrShareTrigger is required for launch-carousel')
      }
      const earlyReason = typeof carousel.allowEarlyEntryReason === 'string' ? carousel.allowEarlyEntryReason.trim() : ''
      if (
        !Number.isInteger(carousel.appFirstEntrySlide) ||
        carousel.appFirstEntrySlide < 1 ||
        carousel.appFirstEntrySlide > slides.length
      ) {
        pushError(errors, 'carousel-delayed-entry-contract', 'carousel.appFirstEntrySlide', 'appFirstEntrySlide must reference a valid slide index')
      } else if ((carousel.appFirstEntrySlide < 3 || carousel.appFirstEntrySlide > 5) && !earlyReason) {
        pushError(
          errors,
          'carousel-delayed-entry-contract',
          'carousel.appFirstEntrySlide',
          'appFirstEntrySlide should be between slides 3 and 5 unless allowEarlyEntryReason is provided',
        )
      }

      slides.forEach((slide, idx) => {
        const sp = `carousel.slides[${idx}]`
        if (!slide || typeof slide !== 'object') {
          pushError(errors, 'schema-invalid-value', sp, 'Slide must be an object')
          return
        }
        if (slide.slideNumber !== idx + 1) {
          pushError(errors, 'carousel-delayed-entry-contract', `${sp}.slideNumber`, `Expected contiguous slideNumber ${idx + 1}`)
        }
        if (!isNonEmptyString(slide.role) || !isNonEmptyString(slide.headline)) {
          pushError(errors, 'schema-required-missing', sp, 'Slide requires role and headline')
        }
        if (!UI_FIDELITIES.has(slide.uiFidelity)) {
          pushError(errors, 'schema-invalid-value', `${sp}.uiFidelity`, 'Invalid slide uiFidelity')
        }
        if (slide.showsDenseAppUi === true && slide.uiFidelity === 'ai-generated-ui') {
          pushError(errors, 'ai-hallucinated-ui-forbidden', `${sp}.uiFidelity`, 'Dense App UI slides must not use ai-generated-ui')
        }

        const copyJoined = [slide.headline, slide.body].filter(isNonEmptyString).join(' ')
        if (idx === 0 && !earlyReason) {
          if (slide.showsApp === true) {
            pushError(errors, 'carousel-delayed-entry-contract', `${sp}.showsApp`, 'Slide 1 must not reveal the App directly unless allowEarlyEntryReason is set')
          }
          if (EARLY_CTA_RE.test(copyJoined)) {
            pushError(errors, 'carousel-delayed-entry-contract', sp, 'Slide 1 must not contain download or store CTA')
          }
          for (const term of appTerms) {
            const termRe = new RegExp(escapeRegExp(term), 'i')
            if (termRe.test(copyJoined)) {
              pushError(errors, 'carousel-delayed-entry-contract', sp, `Slide 1 leaks App name/brand "${term}" before delayed entry`)
            }
          }
          if (BROCHURE_HOOK_RE.test(copyJoined)) {
            pushError(errors, 'generic-brochure-hook', `${sp}.headline`, 'Slide 1 cover hook must not use generic brochure phrasing')
          }
        }

        const evIds = Array.isArray(slide.evidenceIds) ? slide.evidenceIds : []
        checkEvidenceIds(errors, evIds, evidenceMap, `${sp}.evidenceIds`)
        for (const field of ['headline', 'body', 'imagePrompt']) {
          const val = slide[field]
          if (!isNonEmptyString(val)) continue
          checkPaywallAlignment(errors, val, monetizationModel, `${sp}.${field}`)
          checkComplianceAndForbidden(errors, val, `${sp}.${field}`, {
            forbiddenClaims,
            verifiedIds,
            itemEvidenceIds: evIds,
            isPromptField: field === 'imagePrompt',
          })
        }
      })
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      mode: plan.mode,
      productionTier: plan.productionTier,
      benchmarkCount: benchmarks.length,
      hookCount: Array.isArray(plan.hooks) ? plan.hooks.length : 0,
      coreDemoDurationSec: Number(totalCoreDurationSec.toFixed(2)),
      slideCount: Array.isArray(plan.carousel?.slides) ? plan.carousel.slides.length : 0,
    },
  }
}

function parseCliArgs(argv) {
  let planPath = ''
  let json = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') json = true
    else if (arg === '--plan') {
      planPath = argv[i + 1] || ''
      i += 1
    } else if (arg.startsWith('--plan=')) {
      planPath = arg.slice('--plan='.length)
    }
  }
  return { planPath, json }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { planPath, json } = parseCliArgs(process.argv.slice(2))
  if (!planPath) {
    console.error('Usage: node validate_app_social_plan.mjs --plan <path> [--json]')
    process.exit(1)
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(resolve(planPath), 'utf8'))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (json) console.log(JSON.stringify({ ok: false, errors: [{ code: 'schema-invalid-value', path: '$', message: msg }] }))
    else console.error(`Failed to read plan JSON: ${msg}`)
    process.exit(1)
  }
  const result = validateAppSocialPlan(parsed)
  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(`PASS (${result.summary.mode}, benchmarks=${result.summary.benchmarkCount}, hooks=${result.summary.hookCount}, coreDemoSec=${result.summary.coreDemoDurationSec}, slides=${result.summary.slideCount})`)
  } else {
    console.error(`FAIL (${result.errors.length} error(s)):`)
    for (const err of result.errors) {
      console.error(`  - [${err.code}] ${err.path}: ${err.message}`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}
