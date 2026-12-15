#!/usr/bin/env node
/**
 * validate_carousel_replication.mjs
 *
 * Pre-generation zero-dependency validator for replicate-carousel plans.
 * Aligns with templates/page-plan.json and templates/reference-manifest.json:
 * checks page continuity, guards against missing reference pages disguised
 * as strict replication, enforces product fidelity & prohibited additions,
 * checks placeholder cleanliness, and blocks source brand/model term leaks.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const UNRESOLVED_PLACEHOLDER_RE = /\{\{[^{}]+\}\}/
const NEGATION_RE = /(?:\b(?:no|not|never|avoid|forbid|forbidden|without|do\s+not|don['’]t)\b|禁止|严禁|不得|不要|不出现|切勿|避免)/i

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

/**
 * Validate a carousel replication page-plan and optional reference-manifest.
 * @param {unknown} plan
 * @param {unknown} [refManifest]
 */
export function validateCarouselReplication(plan, refManifest = null) {
  const errors = []
  const warnings = []

  if (!isRecord(plan)) {
    return {
      ok: false,
      errors: [makeProblem('invalid-root', '(root)', 'page-plan must be a JSON object', 'Provide a JSON object matching templates/page-plan.json.')],
      warnings,
    }
  }

  const product = plan.product
  if (!isRecord(product) || !nonEmptyString(product.name)) {
    errors.push(makeProblem('missing-product-name', 'product.name', 'product.name must be non-empty', 'Set product.name to the verified target product.'))
  }

  const missingRefPages = new Set()
  const availableRefPages = new Set()
  if (isRecord(refManifest)) {
    if (Array.isArray(refManifest.missing_pages)) {
      for (const m of refManifest.missing_pages) {
        if (Number.isInteger(m)) missingRefPages.add(m)
        else if (isRecord(m) && Number.isInteger(m.page_number)) missingRefPages.add(m.page_number)
      }
    }
    if (Array.isArray(refManifest.pages)) {
      for (const rp of refManifest.pages) {
        if (!isRecord(rp) || !Number.isInteger(rp.page_number)) continue
        if (rp.download_status === 'success' || rp.view_status === 'reviewed') availableRefPages.add(rp.page_number)
      }
    }
  }

  const sourceBrandTerms = Array.isArray(plan.source_brand_terms)
    ? plan.source_brand_terms.filter(nonEmptyString).map((t) => t.trim())
    : []

  const pages = plan.pages
  if (!Array.isArray(pages) || pages.length === 0) {
    errors.push(makeProblem('missing-pages', 'pages', 'pages must be a non-empty array', 'Add at least one page entry matching templates/page-plan.json.'))
    return { ok: false, errors, warnings }
  }

  const seenNumbers = new Set()
  const generationEnabled = plan.generation_enabled === true

  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i]
    const at = `pages[${i}]`
    if (!isRecord(p)) {
      errors.push(makeProblem('invalid-page', at, 'page entry must be an object', 'Replace with a valid page object.'))
      continue
    }

    const num = p.page_number
    if (!Number.isInteger(num) || num < 1) {
      errors.push(makeProblem('invalid-page-number', `${at}.page_number`, 'page_number must be an integer >= 1', 'Number pages sequentially starting from 1.'))
    } else if (seenNumbers.has(num)) {
      errors.push(makeProblem('duplicate-page-number', `${at}.page_number`, `duplicate page_number ${num}`, 'Assign unique sequential page numbers.'))
    } else {
      seenNumbers.add(num)
      if (num !== i + 1) {
        errors.push(makeProblem('non-contiguous-page-number', `${at}.page_number`, `expected page_number ${i + 1} at index ${i}, got ${num}`, 'Keep pages ordered 1..N without gaps.'))
      }
    }

    if (!nonEmptyString(p.image_type) || !nonEmptyString(p.sales_role)) {
      errors.push(makeProblem('missing-page-roles', at, 'both image_type and sales_role are required', 'Populate image_type and sales_role per templates/page-plan.json.'))
    }

    const isExtension = p.is_extension === true
    const refPage = p.reference_page
    if (!isExtension) {
      if (!Number.isInteger(refPage) || refPage < 1) {
        errors.push(makeProblem('missing-reference-page', `${at}.reference_page`, 'non-extension replicated page must bind an integer reference_page >= 1', 'Set reference_page or mark is_extension: true after user approval.'))
      } else if (missingRefPages.has(refPage)) {
        errors.push(makeProblem('missing-reference-disguised-as-replication', `${at}.reference_page`, `reference_page ${refPage} is listed as missing in reference-manifest`, 'Do not claim strict replication for missing pages; obtain reference or mark is_extension: true with user consent.'))
      } else if (availableRefPages.size > 0 && !availableRefPages.has(refPage)) {
        errors.push(makeProblem('unverified-reference-page', `${at}.reference_page`, `reference_page ${refPage} is not downloaded/reviewed in reference-manifest`, 'Inspect reference page first or set is_extension: true.'))
      }
    }

    if (!Array.isArray(p.fidelity_requirements) || p.fidelity_requirements.length === 0) {
      errors.push(makeProblem('missing-fidelity-requirements', `${at}.fidelity_requirements`, 'fidelity_requirements must list at least one item', 'Add product color/shape/logo fidelity rules.'))
    }

    if (!Array.isArray(p.prohibited_additions) || p.prohibited_additions.length === 0) {
      errors.push(makeProblem('missing-prohibited-additions', `${at}.prohibited_additions`, 'prohibited_additions must list at least one item', 'Explicitly list forbidden original brand/model/unseen additions.'))
    }

    if (generationEnabled && !nonEmptyString(p.prompt)) {
      errors.push(makeProblem('missing-generation-prompt', `${at}.prompt`, 'prompt is required when generation_enabled is true', 'Write the generation prompt following references/templates-and-packaging.md.'))
    }

    const textsToScan = [
      ['prompt', typeof p.prompt === 'string' ? p.prompt : ''],
      ['action', typeof p.action === 'string' ? p.action : ''],
      ['on_image_text.headline', isRecord(p.on_image_text) && typeof p.on_image_text.headline === 'string' ? p.on_image_text.headline : ''],
      ['on_image_text.subheadline', isRecord(p.on_image_text) && typeof p.on_image_text.subheadline === 'string' ? p.on_image_text.subheadline : ''],
    ]

    for (const [field, text] of textsToScan) {
      if (!text) continue
      if (UNRESOLVED_PLACEHOLDER_RE.test(text)) {
        errors.push(makeProblem('unresolved-placeholder', `${at}.${field}`, `${field} contains unresolved {{...}} placeholder`, 'Replace placeholder with real target product content.'))
      }
      for (const brand of sourceBrandTerms) {
        const re = new RegExp(escapeRegExp(brand), 'i')
        for (const clause of text.split(/[.\n;。；!！?？]+/)) {
          if (re.test(clause) && !NEGATION_RE.test(clause)) {
            errors.push(makeProblem('source-brand-leak', `${at}.${field}`, `source brand term "${brand}" leaked into target ${field}`, `Remove "${brand}" or restrict it to an explicit prohibition clause.`))
            break
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}

function parseCliArgs(argv) {
  let planPath = ''
  let refPath = ''
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--plan' && argv[i + 1]) planPath = argv[++i]
    else if (argv[i].startsWith('--plan=')) planPath = argv[i].slice('--plan='.length)
    else if (argv[i] === '--reference-manifest' && argv[i + 1]) refPath = argv[++i]
    else if (argv[i].startsWith('--reference-manifest=')) refPath = argv[i].slice('--reference-manifest='.length)
  }
  return { planPath, refPath }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { planPath, refPath } = parseCliArgs(process.argv.slice(2))
  if (!planPath) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('missing-arg', '--plan', '--plan <path> is required', 'Pass --plan <work_dir>/page-plan.json.')], warnings: [] }))
    process.exit(1)
  }
  try {
    const parsedPlan = JSON.parse(readFileSync(resolve(process.cwd(), planPath), 'utf8'))
    const parsedRef = refPath ? JSON.parse(readFileSync(resolve(process.cwd(), refPath), 'utf8')) : null
    const result = validateCarouselReplication(parsedPlan, parsedRef)
    console.log(JSON.stringify(result, null, 2))
    process.exit(result.ok ? 0 : 1)
  } catch (err) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('unreadable-plan', planPath, err instanceof Error ? err.message : String(err), 'Verify the plan/reference-manifest files exist and contain valid JSON.')], warnings: [] }))
    process.exit(1)
  }
}
