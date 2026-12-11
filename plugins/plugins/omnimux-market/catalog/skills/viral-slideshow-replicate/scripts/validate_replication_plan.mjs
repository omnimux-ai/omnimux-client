#!/usr/bin/env node
/**
 * validate_replication_plan.mjs
 *
 * Pre-generation deterministic validator for viral-slideshow-replicate plans.
 * Enforces template & schema completeness, per-page product exposure policy
 * parity, Hub SubmitGuard-compatible reference image bindings, zero
 * hidden-page product/packaging/@图片1 leakage, cross-niche source conflict-term
 * isolation (including hashtags), post-negative section scanning, anti-ad
 * negative guards, placeholder cleanliness, and zero middle-dot separators.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const VALID_MODES = new Set(['ai', 'smart'])
const VALID_PLATFORMS = new Set(['tiktok', 'xiaohongshu', 'instagram', 'other'])
const VALID_POLICIES = new Set(['first_last', 'all', 'none', 'custom'])
const VALID_RATIOS = new Set(['3:4', '9:16', '1:1', '4:5', '16:9'])
const VALID_ROLES = new Set(['hook', 'pain_point', 'solution', 'proof', 'cta', 'transition', 'summary'])
const VALID_SLOTS = new Set(['reference_image', 'reference_images'])

const NEGATIVE_HEADER_RE = /(?:^|\r?\n)\s*(?:NEGATIVE\s+PROMPT\s*\/\s*DO\s+NOT\s+GENERATE|NEGATIVE\s+PROMPT|DO\s+NOT\s+GENERATE)\s*:/i
const SECTION_HEADING_RE = /\r?\n\s*(?:\r?\n\s*)?[A-Z][A-Z0-9 _/-]{2,}\s*:/g
const EXPLICIT_PROHIBITION_SENTENCE_RE = /^(?:do\s+not|don['’]t|never|avoid|forbid(?:den)?|render\s+zero|this\s+page\s+must\s+(?:contain\s+zero|not)|must\s+not|should\s+not|no\s+visible|zero\s+visible|no\s+product|禁止|严禁|不得|不要|不出现|切勿|严禁正面出现)\b/i
const CLAUSE_NEGATION_RE = /(?:\b(?:no|not|without|zero|never|avoid|forbid|forbidden|ban|exclude|do\s+not|don['’]t|must\s+not)\b|禁止|严禁|不得|不要|不出现|不含|不包含|切勿|不可|不能|无需|无任何)/i
const ANTI_AD_TERM_RE = /\b(?:advertisement|clean\s+ad|polished\s+ad|brochure|stock\s+photo|infographic|studio\s+product|ad\s+layout)\b|广告|海报|宣传册|棚拍/i
const UNRESOLVED_PLACEHOLDER_RE = /\{\{[^{}]+\}\}/

const PACKAGING_TERMS = [
  'pack shot',
  'packshot',
  'product pouch',
  'supplement pouch',
  'supplement bottle',
  'product bottle',
  'product box',
  'product jar',
  'product label',
  'brand logo',
  'package logo',
  'product packaging',
  'product hero shot',
  'ecommerce product photo',
  'pill bottle',
  'supplement container',
  'branded pouch',
  'branded bottle',
  'branded package',
  'stand-up pouch',
  '商品包装',
  '产品包装',
  '品牌logo',
  '产品主图',
  '电商白底图',
]

const GENERIC_PACKAGING_MODIFIERS = new Set([
  'matte', 'glossy', 'clear', 'black', 'white', 'small', 'large', 'mini', 'new',
  'soft', 'hard', 'dark', 'light', 'clean', 'pure', 'with', 'and', 'the', 'for', 'of', 'in',
])

const UNAMBIGUOUS_CONTAINER_WORDS = new Set([
  'pouch', 'sachet', 'canister', 'vial', 'ampoule', 'pillbox', 'blister',
  '铝箔袋', '条包', '药瓶', '滴管瓶', '保健品瓶', '营养罐',
])

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isPureNonAscii(term) {
  return /[^\x00-\x7F]/.test(term) && !/[a-zA-Z0-9]/.test(term)
}

function buildTermRegExp(term) {
  const cleaned = term.trim()
  const escaped = escapeRegExp(cleaned)
  if (!escaped) return null
  if (isPureNonAscii(cleaned)) {
    return new RegExp(escaped, 'gi')
  }
  const leftBoundary = /^[a-zA-Z0-9_]/.test(cleaned) ? '\\b' : ''
  const rightBoundary = /[a-zA-Z0-9_]$/.test(cleaned) ? '\\b' : ''
  return new RegExp(`${leftBoundary}${escaped}${rightBoundary}`, 'gi')
}

function expandPackagingTerms(packagingType) {
  const out = new Set(PACKAGING_TERMS)
  const raw = String(packagingType ?? '').trim()
  if (!raw) return [...out]
  out.add(raw)

  const words = raw.split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    const headNoun = words[words.length - 1]
    // Adjacent bigrams (e.g. "stand-up pouch", "matte stand-up")
    for (let i = 0; i < words.length - 1; i++) {
      out.add(`${words[i]} ${words[i + 1]}`)
    }
    // Head-noun pairings with every earlier token (e.g. "matte pouch")
    for (let i = 0; i < words.length - 1; i++) {
      out.add(`${words[i]} ${headNoun}`)
    }
  }
  for (const w of words) {
    const norm = w.toLowerCase()
    if (!GENERIC_PACKAGING_MODIFIERS.has(norm) && UNAMBIGUOUS_CONTAINER_WORDS.has(norm)) {
      out.add(w)
    }
  }
  return [...out]
}

/**
 * Split prompt into:
 * - negativeSection: ONLY the body immediately following `NEGATIVE PROMPT / DO NOT GENERATE:`
 *   until the next uppercase section header (e.g. `QUALITY BAR:`) or EOF.
 * - positiveText: everything BEFORE `NEGATIVE PROMPT` PLUS any sections AFTER
 *   the negative block (such as `QUALITY BAR:`) so leaks appended after the
 *   negative block cannot hide in an uninspected tail.
 */
function splitPromptSections(prompt) {
  const text = String(prompt ?? '')
  const headerMatch = NEGATIVE_HEADER_RE.exec(text)
  if (!headerMatch) {
    return {
      hasNegativeSection: false,
      positiveText: text,
      negativeSection: '',
    }
  }
  const negStart = headerMatch.index + headerMatch[0].length
  const rest = text.slice(negStart)

  SECTION_HEADING_RE.lastIndex = 0
  let tailStartInRest = -1
  let m
  while ((m = SECTION_HEADING_RE.exec(rest)) !== null) {
    // Only break out on an uppercase heading (not e.g. `Note:` or URLs)
    const headingCandidate = m[0].trim()
    if (!/^NEGATIVE\s+PROMPT\b|^DO\s+NOT\s+GENERATE\b/i.test(headingCandidate)) {
      tailStartInRest = m.index
      break
    }
  }

  const negativeSection = tailStartInRest === -1 ? rest : rest.slice(0, tailStartInRest)
  const afterNegative = tailStartInRest === -1 ? '' : rest.slice(tailStartInRest)
  const positiveText = [text.slice(0, headerMatch.index), afterNegative].filter(Boolean).join('\n')

  return {
    hasNegativeSection: true,
    positiveText,
    negativeSection,
  }
}

function isAcceptableSingleCharPropContext(cleaned, sentence, matchIndex) {
  const lower = cleaned.toLowerCase()
  if (lower === 'bottle') {
    const prefix = sentence.slice(Math.max(0, matchIndex - 16), matchIndex).toLowerCase()
    if (/\b(?:water|thermos|baby|reusable|sports)\s+$/.test(prefix)) return true
  }
  if (cleaned === 'jar') {
    const prefix = sentence.slice(Math.max(0, matchIndex - 16), matchIndex).toLowerCase()
    if (/\b(?:jam|mason|honey|cookie|pickle)\s+$/.test(prefix)) return true
  }
  if (cleaned === '瓶' && matchIndex > 0 && /[水茶奶]/.test(sentence[matchIndex - 1])) return true
  if (cleaned === '盒' && matchIndex > 0 && /[饭餐纸]/.test(sentence[matchIndex - 1])) return true
  return false
}

function isMinTermLengthSatisfied(cleaned) {
  if (!cleaned) return false
  if (/\p{Script=Han}/u.test(cleaned)) return cleaned.length >= 1
  return cleaned.length >= 2
}

/**
 * Strict positive term search with NO negation exemptions.
 * Used for public-facing copy (`inImageCopy`, `title`, `caption`, `hashtags`).
 */
function findDirectMatch(text, terms) {
  const src = String(text ?? '')
  for (const term of terms) {
    const cleaned = String(term ?? '').trim()
    if (!isMinTermLengthSatisfied(cleaned)) continue
    const re = buildTermRegExp(cleaned)
    if (!re) continue
    const m = re.exec(src)
    if (m && !isAcceptableSingleCharPropContext(cleaned, src, m.index)) {
      return { term: cleaned, hit: m[0] }
    }
  }
  return null
}

/**
 * Positive term search inside `imagePrompt` text outside `NEGATIVE PROMPT:`.
 * Ignores explicit prompt-instruction prohibition clauses (`Do not draw ...`,
 * `Render zero ...`) and tight clause-local negations (`zero ...` within the
 * same comma/semicolon clause), using full English + CJK sentence/clause delimiters.
 */
function findPromptPositiveMatch(text, term) {
  const cleaned = String(term ?? '').trim()
  if (!isMinTermLengthSatisfied(cleaned)) return null
  const re = buildTermRegExp(cleaned)
  if (!re) return null

  const clauses = String(text ?? '').split(/[\r\n.!?。！？;；]+/)
  for (const rawClause of clauses) {
    const clause = rawClause.trim()
    if (!clause) continue
    if (EXPLICIT_PROHIBITION_SENTENCE_RE.test(clause)) continue

    re.lastIndex = 0
    let m
    while ((m = re.exec(clause)) !== null) {
      if (isAcceptableSingleCharPropContext(cleaned, clause, m.index)) continue
      const lookbehind = clause.slice(Math.max(0, m.index - 48), m.index)
      const tailSubClause = lookbehind.split(/[,:，：]/).pop() ?? ''
      if (CLAUSE_NEGATION_RE.test(tailSubClause)) continue
      return m[0]
    }
  }
  return null
}

function findFirstPromptPositiveMatch(text, terms) {
  for (const term of terms) {
    const hit = findPromptPositiveMatch(text, term)
    if (hit) return { term: String(term).trim(), hit }
  }
  return null
}

/**
 * Check hashtags (and `#tag` tokens embedded in captions/titles) without `\b`
 * boundary blindness so `#pcoswarrior` catches `"PCOS"`.
 */
function findHashtagConflictMatch(text, conflictTerms) {
  const tags = String(text ?? '').match(/#[\p{L}\p{N}_-]+/gu) || []
  for (const tag of tags) {
    const normalizedTag = tag.slice(1).toLowerCase()
    for (const term of conflictTerms) {
      const cleaned = String(term ?? '').trim()
      if (!isMinTermLengthSatisfied(cleaned)) continue
      const compactTerm = cleaned.toLowerCase().replace(/\s+/g, '')
      if (compactTerm && normalizedTag.includes(compactTerm)) {
        return { term: cleaned, hit: tag }
      }
    }
  }
  return null
}

function expectedAllowProduct(policy, pageCount, pageIndex, customAllowedPages) {
  if (policy === 'all') return true
  if (policy === 'none') return false
  if (policy === 'first_last') return pageIndex === 1 || pageIndex === pageCount
  if (policy === 'custom') {
    return Array.isArray(customAllowedPages) && customAllowedPages.includes(pageIndex)
  }
  return false
}

function pushError(errors, code, path, message) {
  errors.push({ code, path, message })
}

function checkPlaceholders(errors, value, path) {
  if (typeof value !== 'string') return
  const m = UNRESOLVED_PLACEHOLDER_RE.exec(value)
  if (m) {
    pushError(errors, 'unresolved-placeholder', path, `Unresolved template placeholder: ${m[0]}`)
  }
}

function checkMiddleDot(errors, value, path) {
  if (typeof value !== 'string') return
  if (value.includes('·')) {
    pushError(errors, 'middle-dot-forbidden', path, 'Forbidden middle dot character in copy')
  }
}

function isValidReferenceItem(ref) {
  if (!isRecord(ref)) return false
  if (ref.type !== 'image') return false
  if (ref.role !== 'reference') return false
  if (!nonEmptyString(ref.pathOrUrl)) return false
  if (ref.targetSlot !== undefined && !VALID_SLOTS.has(ref.targetSlot)) return false
  return true
}

/**
 * Validate a parsed replication plan object.
 * @param {unknown} plan
 * @returns {{ ok: boolean, errors: Array<{ code: string, path: string, message: string }>, stats: { templatePages: number, variantCount: number, totalVariantPages: number } }}
 */
export function validateReplicationPlan(plan) {
  const errors = []
  const stats = {
    templatePages: 0,
    variantCount: 0,
    totalVariantPages: 0,
  }

  if (!isRecord(plan)) {
    pushError(errors, 'template-incomplete', '$', 'Plan must be a JSON object')
    return { ok: false, errors, stats }
  }

  if (!nonEmptyString(plan.project)) {
    pushError(errors, 'template-incomplete', '$.project', 'Missing required project name')
  }
  if (!VALID_MODES.has(plan.imageSourceMode)) {
    pushError(errors, 'template-incomplete', '$.imageSourceMode', 'imageSourceMode must be "ai" or "smart"')
  }
  if (!VALID_PLATFORMS.has(plan.targetPlatform)) {
    pushError(errors, 'template-incomplete', '$.targetPlatform', 'targetPlatform must be tiktok, xiaohongshu, instagram, or other')
  }
  if (!nonEmptyString(plan.sourcePageTextLanguage)) {
    pushError(errors, 'template-incomplete', '$.sourcePageTextLanguage', 'Missing sourcePageTextLanguage')
  }
  if (!Array.isArray(plan.sourceConflictTerms)) {
    pushError(errors, 'template-incomplete', '$.sourceConflictTerms', 'sourceConflictTerms must be an array')
  }

  const product = isRecord(plan.product) ? plan.product : null
  let policyValidForCustom = true
  const template = isRecord(plan.template) ? plan.template : null
  const declaredPageCount = template && Number.isInteger(template.pageCount) && template.pageCount >= 1
    ? template.pageCount
    : null

  if (!product) {
    pushError(errors, 'template-incomplete', '$.product', 'Missing product configuration')
  } else {
    if (typeof product.id !== 'string') {
      pushError(errors, 'template-incomplete', '$.product.id', 'product.id must be a string')
    }
    if (!nonEmptyString(product.name)) {
      pushError(errors, 'template-incomplete', '$.product.name', 'Missing product.name')
    }
    if (!Array.isArray(product.sellingPoints)) {
      pushError(errors, 'template-incomplete', '$.product.sellingPoints', 'product.sellingPoints must be an array')
    } else {
      product.sellingPoints.forEach((pt, idx) => {
        if (!nonEmptyString(pt)) {
          pushError(errors, 'template-incomplete', `$.product.sellingPoints[${idx}]`, 'sellingPoints items must be non-empty strings')
        }
      })
      if (product.exposurePolicy !== 'none' && product.sellingPoints.length === 0) {
        pushError(errors, 'template-incomplete', '$.product.sellingPoints', 'sellingPoints must not be empty when product can be shown')
      }
    }
    if (!VALID_POLICIES.has(product.exposurePolicy)) {
      pushError(errors, 'template-incomplete', '$.product.exposurePolicy', 'Invalid product.exposurePolicy')
      policyValidForCustom = false
    } else if (product.exposurePolicy === 'custom') {
      if (!Array.isArray(product.customAllowedPages) || product.customAllowedPages.length === 0) {
        pushError(errors, 'template-incomplete', '$.product.customAllowedPages', 'custom exposurePolicy requires non-empty customAllowedPages')
        policyValidForCustom = false
      } else {
        for (let i = 0; i < product.customAllowedPages.length; i++) {
          const pg = product.customAllowedPages[i]
          if (!Number.isInteger(pg) || pg < 1 || (declaredPageCount !== null && pg > declaredPageCount)) {
            pushError(
              errors,
              'product-policy-mismatch',
              `$.product.customAllowedPages[${i}]`,
              `customAllowedPages entry ${JSON.stringify(pg)} must be an integer within 1..${declaredPageCount ?? 'pageCount'}`,
            )
            policyValidForCustom = false
          }
        }
      }
    }
  }

  let templateValid = Boolean(template)
  if (!template) {
    pushError(errors, 'template-incomplete', '$.template', 'Missing template specification')
  } else {
    if (!VALID_RATIOS.has(template.aspectRatio)) {
      pushError(errors, 'template-incomplete', '$.template.aspectRatio', 'Invalid or missing template.aspectRatio')
    }
    if (!Number.isInteger(template.pageCount) || template.pageCount < 1) {
      pushError(errors, 'template-incomplete', '$.template.pageCount', 'template.pageCount must be an integer >= 1')
      templateValid = false
    }
    if (!Array.isArray(template.pages) || template.pages.length === 0) {
      pushError(errors, 'template-incomplete', '$.template.pages', 'template.pages must be a non-empty array')
      templateValid = false
    } else {
      stats.templatePages = template.pages.length
      if (Number.isInteger(template.pageCount) && template.pages.length !== template.pageCount) {
        pushError(
          errors,
          'template-incomplete',
          '$.template.pages',
          `template.pages length (${template.pages.length}) does not match pageCount (${template.pageCount})`,
        )
        templateValid = false
      }
      template.pages.forEach((tp, idx) => {
        const tpPath = `$.template.pages[${idx}]`
        if (!isRecord(tp)) {
          pushError(errors, 'template-incomplete', tpPath, 'Template page entry must be an object')
          templateValid = false
          return
        }
        if (tp.pageIndex !== idx + 1) {
          pushError(errors, 'template-incomplete', `${tpPath}.pageIndex`, `Expected sequential pageIndex ${idx + 1}, got ${tp.pageIndex}`)
        }
        if (!VALID_ROLES.has(tp.role)) {
          pushError(errors, 'template-incomplete', `${tpPath}.role`, `Invalid role: ${String(tp.role)}`)
        }
        if (!nonEmptyString(tp.visualSkeleton)) {
          pushError(errors, 'template-incomplete', `${tpPath}.visualSkeleton`, 'Missing visualSkeleton')
        }
        if (!nonEmptyString(tp.inImageTextSkeleton)) {
          pushError(errors, 'template-incomplete', `${tpPath}.inImageTextSkeleton`, 'Missing inImageTextSkeleton')
        }
        if (!Array.isArray(tp.dynamicSlots)) {
          pushError(errors, 'template-incomplete', `${tpPath}.dynamicSlots`, 'dynamicSlots must be an array')
        }
        if (typeof tp.allowProduct !== 'boolean') {
          pushError(errors, 'template-incomplete', `${tpPath}.allowProduct`, 'allowProduct must be boolean')
        } else if (product && policyValidForCustom && VALID_POLICIES.has(product.exposurePolicy) && Number.isInteger(template.pageCount)) {
          const expected = expectedAllowProduct(product.exposurePolicy, template.pageCount, idx + 1, product.customAllowedPages)
          if (tp.allowProduct !== expected) {
            pushError(
              errors,
              'product-policy-mismatch',
              `${tpPath}.allowProduct`,
              `Template page ${idx + 1} allowProduct=${tp.allowProduct} contradicts policy ${product.exposurePolicy} (expected ${expected})`,
            )
          }
        }
      })
    }
  }

  if (!Array.isArray(plan.variants) || plan.variants.length === 0) {
    pushError(errors, 'template-incomplete', '$.variants', 'variants must be a non-empty array')
    return { ok: errors.length === 0, errors, stats }
  }

  stats.variantCount = plan.variants.length

  const sourceConflictTerms = Array.isArray(plan.sourceConflictTerms)
    ? plan.sourceConflictTerms.filter(nonEmptyString)
    : []

  const productIdentityTerms = []
  if (product) {
    if (nonEmptyString(product.name)) productIdentityTerms.push(product.name.trim())
    if (nonEmptyString(product.brand) && isMinTermLengthSatisfied(product.brand.trim())) {
      productIdentityTerms.push(product.brand.trim())
    }
    if (Array.isArray(product.productConflictTerms)) {
      for (const term of product.productConflictTerms) {
        if (nonEmptyString(term)) productIdentityTerms.push(term.trim())
      }
    }
  }

  const packagingTerms = expandPackagingTerms(product?.packagingType)
  const pageCount = templateValid ? template.pageCount : 0

  plan.variants.forEach((variant, vIdx) => {
    const vPath = `$.variants[${vIdx}]`
    if (!isRecord(variant)) {
      pushError(errors, 'template-incomplete', vPath, 'Variant entry must be an object')
      return
    }
    if (!Number.isInteger(variant.variantIndex) || variant.variantIndex < 1) {
      pushError(errors, 'template-incomplete', `${vPath}.variantIndex`, 'variantIndex must be an integer >= 1')
    }

    checkPlaceholders(errors, variant.title, `${vPath}.title`)
    checkPlaceholders(errors, variant.caption, `${vPath}.caption`)
    checkMiddleDot(errors, variant.title, `${vPath}.title`)
    checkMiddleDot(errors, variant.caption, `${vPath}.caption`)

    if (Array.isArray(variant.hashtags)) {
      variant.hashtags.forEach((tag, tIdx) => {
        checkPlaceholders(errors, tag, `${vPath}.hashtags[${tIdx}]`)
        if (sourceConflictTerms.length > 0 && typeof tag === 'string') {
          const directHit = findDirectMatch(tag, sourceConflictTerms)
          const tagHit = directHit || findHashtagConflictMatch(tag, sourceConflictTerms)
          if (tagHit) {
            pushError(
              errors,
              'source-topic-conflict-leak',
              `${vPath}.hashtags[${tIdx}]`,
              `Source conflict term "${tagHit.term}" leaked in hashtag: ${tag}`,
            )
          }
        }
      })
    }

    if (sourceConflictTerms.length > 0) {
      for (const field of ['title', 'caption']) {
        if (typeof variant[field] === 'string') {
          const hit = findDirectMatch(variant[field], sourceConflictTerms) || findHashtagConflictMatch(variant[field], sourceConflictTerms)
          if (hit) {
            pushError(
              errors,
              'source-topic-conflict-leak',
              `${vPath}.${field}`,
              `Source conflict term "${hit.term}" leaked in variant.${field}`,
            )
          }
        }
      }
    }

    if (!Array.isArray(variant.pages) || variant.pages.length === 0) {
      pushError(errors, 'template-incomplete', `${vPath}.pages`, 'Variant pages must be a non-empty array')
      return
    }

    stats.totalVariantPages += variant.pages.length

    if (pageCount > 0 && variant.pages.length !== pageCount) {
      pushError(
        errors,
        'template-incomplete',
        `${vPath}.pages`,
        `Variant pages length (${variant.pages.length}) does not match template.pageCount (${pageCount})`,
      )
    }

    variant.pages.forEach((page, pIdx) => {
      const pPath = `${vPath}.pages[${pIdx}]`
      if (!isRecord(page)) {
        pushError(errors, 'template-incomplete', pPath, 'Variant page must be an object')
        return
      }

      const expectedIndex = pIdx + 1
      if (page.pageIndex !== expectedIndex) {
        pushError(errors, 'template-incomplete', `${pPath}.pageIndex`, `Expected sequential pageIndex ${expectedIndex}, got ${page.pageIndex}`)
      }
      if (typeof page.allowProduct !== 'boolean') {
        pushError(errors, 'template-incomplete', `${pPath}.allowProduct`, 'allowProduct must be boolean')
      }
      if (!isRecord(page.inImageCopy)) {
        pushError(errors, 'template-incomplete', `${pPath}.inImageCopy`, 'inImageCopy must be an object')
      }
      if (!nonEmptyString(page.imagePrompt)) {
        pushError(errors, 'template-incomplete', `${pPath}.imagePrompt`, 'imagePrompt must be a non-empty string')
      }
      if (!Array.isArray(page.references)) {
        pushError(errors, 'template-incomplete', `${pPath}.references`, 'references must be an array')
      } else {
        page.references.forEach((ref, rIdx) => {
          if (!isValidReferenceItem(ref)) {
            pushError(
              errors,
              'template-incomplete',
              `${pPath}.references[${rIdx}]`,
              'Reference item must have type="image", role="reference", non-empty pathOrUrl, and optional targetSlot in ["reference_image","reference_images"]',
            )
          }
        })
      }
      if (!nonEmptyString(page.dest)) {
        pushError(errors, 'missing-copy', `${pPath}.dest`, 'Output destination dest must not be empty')
      } else {
        checkPlaceholders(errors, page.dest, `${pPath}.dest`)
      }

      if (typeof page.allowProduct === 'boolean' && product && policyValidForCustom && VALID_POLICIES.has(product.exposurePolicy) && pageCount > 0) {
        const expected = expectedAllowProduct(product.exposurePolicy, pageCount, expectedIndex, product.customAllowedPages)
        if (page.allowProduct !== expected) {
          pushError(
            errors,
            'product-policy-mismatch',
            `${pPath}.allowProduct`,
            `Page ${expectedIndex} allowProduct=${page.allowProduct} contradicts policy ${product.exposurePolicy} (expected ${expected})`,
          )
        }
      }

      const headline = isRecord(page.inImageCopy) && typeof page.inImageCopy.headline === 'string' ? page.inImageCopy.headline : ''
      const body = isRecord(page.inImageCopy) && typeof page.inImageCopy.body === 'string' ? page.inImageCopy.body : ''

      if (isRecord(page.inImageCopy) && !headline.trim() && !body.trim()) {
        pushError(errors, 'missing-copy', `${pPath}.inImageCopy`, 'Both inImageCopy.headline and inImageCopy.body are empty')
      }

      checkPlaceholders(errors, headline, `${pPath}.inImageCopy.headline`)
      checkPlaceholders(errors, body, `${pPath}.inImageCopy.body`)
      checkMiddleDot(errors, headline, `${pPath}.inImageCopy.headline`)
      checkMiddleDot(errors, body, `${pPath}.inImageCopy.body`)

      const promptStr = typeof page.imagePrompt === 'string' ? page.imagePrompt : ''
      checkPlaceholders(errors, promptStr, `${pPath}.imagePrompt`)

      const { hasNegativeSection, positiveText, negativeSection } = splitPromptSections(promptStr)

      if (nonEmptyString(promptStr) && (!hasNegativeSection || !ANTI_AD_TERM_RE.test(negativeSection))) {
        pushError(
          errors,
          'missing-anti-ad-negative',
          `${pPath}.imagePrompt`,
          'imagePrompt must contain a NEGATIVE PROMPT / DO NOT GENERATE section with explicit anti-ad terms',
        )
      }

      if (sourceConflictTerms.length > 0) {
        for (const [copyVal, subPath] of [
          [headline, `${pPath}.inImageCopy.headline`],
          [body, `${pPath}.inImageCopy.body`],
        ]) {
          const hit = findDirectMatch(copyVal, sourceConflictTerms) || findHashtagConflictMatch(copyVal, sourceConflictTerms)
          if (hit) {
            pushError(
              errors,
              'source-topic-conflict-leak',
              subPath,
              `Source conflict term "${hit.term}" leaked in overlay copy`,
            )
          }
        }
        const promptConflictHit = findFirstPromptPositiveMatch(positiveText, sourceConflictTerms)
        if (promptConflictHit) {
          pushError(
            errors,
            'source-topic-conflict-leak',
            `${pPath}.imagePrompt`,
            `Source conflict term "${promptConflictHit.term}" leaked in positive prompt`,
          )
        }
      }

      const hasValidRef =
        Array.isArray(page.references) &&
        page.references.some(isValidReferenceItem)

      if (page.allowProduct === true) {
        if (!hasValidRef) {
          pushError(
            errors,
            'allowed-page-missing-reference',
            `${pPath}.references`,
            `Page ${expectedIndex} allows product exposure but has no valid reference image binding`,
          )
        }
        if (nonEmptyString(promptStr) && !findPromptPositiveMatch(positiveText, '@图片1')) {
          pushError(
            errors,
            'allowed-page-missing-reference',
            `${pPath}.imagePrompt`,
            `Page ${expectedIndex} allows product exposure so positive imagePrompt must reference @图片1`,
          )
        }
      } else if (page.allowProduct === false) {
        if (Array.isArray(page.references) && page.references.length > 0) {
          pushError(
            errors,
            'hidden-page-reference-forbidden',
            `${pPath}.references`,
            `Page ${expectedIndex} hides the product so references must be empty`,
          )
        }
        for (const [copyVal, subPath] of [
          [headline, `${pPath}.inImageCopy.headline`],
          [body, `${pPath}.inImageCopy.body`],
        ]) {
          if (copyVal.includes('@图片1')) {
            pushError(
              errors,
              'hidden-page-reference-forbidden',
              subPath,
              `Page ${expectedIndex} hides the product so @图片1 is forbidden in overlay copy`,
            )
          }
        }
        if (findPromptPositiveMatch(positiveText, '@图片1')) {
          pushError(
            errors,
            'hidden-page-reference-forbidden',
            `${pPath}.imagePrompt`,
            `Page ${expectedIndex} hides the product so @图片1 reference alias is forbidden in positive prompt`,
          )
        }

        if (productIdentityTerms.length > 0) {
          for (const [copyVal, subPath] of [
            [headline, `${pPath}.inImageCopy.headline`],
            [body, `${pPath}.inImageCopy.body`],
          ]) {
            const hit = findDirectMatch(copyVal, productIdentityTerms)
            if (hit) {
              pushError(
                errors,
                'hidden-page-product-leak',
                subPath,
                `Hidden-product page ${expectedIndex} mentions product identifier "${hit.term}" in overlay copy`,
              )
            }
          }
          const promptProdHit = findFirstPromptPositiveMatch(positiveText, productIdentityTerms)
          if (promptProdHit) {
            pushError(
              errors,
              'hidden-page-product-leak',
              `${pPath}.imagePrompt`,
              `Hidden-product page ${expectedIndex} positively mentions product identifier "${promptProdHit.term}"`,
            )
          }
        }

        for (const [copyVal, subPath] of [
          [headline, `${pPath}.inImageCopy.headline`],
          [body, `${pPath}.inImageCopy.body`],
        ]) {
          const hit = findDirectMatch(copyVal, packagingTerms)
          if (hit) {
            pushError(
              errors,
              'hidden-page-packaging-leak',
              subPath,
              `Hidden-product page ${expectedIndex} mentions packaging term "${hit.term}" in overlay copy`,
            )
          }
        }
        const pkgHit = findFirstPromptPositiveMatch(positiveText, packagingTerms)
        if (pkgHit) {
          pushError(
            errors,
            'hidden-page-packaging-leak',
            `${pPath}.imagePrompt`,
            `Hidden-product page ${expectedIndex} positively describes packaging/product shot term "${pkgHit.term}"`,
          )
        }
      }
    })
  })

  return {
    ok: errors.length === 0,
    errors,
    stats,
  }
}

function parseCliArgs(argv) {
  let planPath = null
  let jsonOutput = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') {
      jsonOutput = true
    } else if (arg === '--plan') {
      planPath = argv[i + 1] ?? null
      i += 1
    } else if (arg.startsWith('--plan=')) {
      planPath = arg.slice('--plan='.length)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!nonEmptyString(planPath)) {
    throw new Error('Usage: node validate_replication_plan.mjs --plan <plan.json> [--json]')
  }
  return { planPath, jsonOutput }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  let opts
  try {
    opts = parseCliArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`[validate_replication_plan] ${err.message}`)
    process.exit(2)
  }

  let parsed
  try {
    const raw = readFileSync(resolve(opts.planPath), 'utf8')
    parsed = JSON.parse(raw)
  } catch (err) {
    console.error(`[validate_replication_plan] Failed to read or parse JSON: ${err.message}`)
    process.exit(2)
  }

  const result = validateReplicationPlan(parsed)
  if (opts.jsonOutput) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(
      `PASS: templatePages=${result.stats.templatePages}, variants=${result.stats.variantCount}, totalVariantPages=${result.stats.totalVariantPages}`,
    )
  } else {
    console.error(`FAIL: ${result.errors.length} violation(s) detected:`)
    for (const err of result.errors) {
      console.error(`- [${err.code}] ${err.path}: ${err.message}`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}
