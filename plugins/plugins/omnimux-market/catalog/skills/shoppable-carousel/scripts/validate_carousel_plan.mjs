#!/usr/bin/env node
/**
 * validate_carousel_plan.mjs
 *
 * Pre-generation zero-dependency validator for shoppable-carousel plans.
 * Checks alignment with schemas/carousel-plan.json, contiguous page numbers,
 * separation of image_type vs sales_role, placeholder cleanliness, and
 * high-risk exaggerated marketing claims outside explicit negation clauses.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const UNRESOLVED_PLACEHOLDER_RE = /\{\{[^{}]+\}\}/
const BANNED_CLAIM_RE = /(?:100%\s*有效|100%\s*effective|最强|第一|No\.?\s*1|永久有效|立刻见效|instant\s+cure|用户都在买|doctor\s+recommended)/i
const NEGATION_RE = /(?:\b(?:no|not|never|avoid|forbid|forbidden|without|do\s+not|don['’]t)\b|禁止|严禁|不得|不要|不出现|切勿|避免)/i

function isRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0
}

function makeProblem(code, at, message, fix) {
  return { code, at, message, fix }
}

/**
 * Validate a parsed carousel-plan object.
 * @param {unknown} plan
 */
export function validateCarouselPlan(plan) {
  const errors = []
  const warnings = []

  if (!isRecord(plan)) {
    return {
      ok: false,
      errors: [makeProblem('invalid-root', '(root)', 'plan must be a JSON object', 'Provide a JSON object matching schemas/carousel-plan.json.')],
      warnings,
    }
  }

  for (const field of ['product_type', 'selected_playbook', 'reason', 'target_market', 'language']) {
    if (!nonEmptyString(plan[field])) {
      errors.push(makeProblem(`missing-${field}`, field, `${field} must be a non-empty string`, `Populate ${field} before generating images.`))
    } else if (UNRESOLVED_PLACEHOLDER_RE.test(plan[field])) {
      errors.push(makeProblem('unresolved-placeholder', field, `${field} contains unresolved {{...}} placeholder`, 'Replace all template placeholders with concrete values.'))
    }
  }

  const pages = plan.pages
  if (!Array.isArray(pages) || pages.length === 0) {
    errors.push(makeProblem('missing-pages', 'pages', 'pages must be a non-empty array', 'Add at least one planned page matching schemas/carousel-plan.json.'))
    return { ok: false, errors, warnings }
  }

  const seenNumbers = new Set()
  const generationEnabled = plan.generation_enabled === true

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]
    const at = `pages[${i}]`
    if (!isRecord(page)) {
      errors.push(makeProblem('invalid-page', at, 'page entry must be an object', 'Replace with a valid page object.'))
      continue
    }

    const num = page.page_number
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

    for (const reqField of ['image_type', 'sales_role', 'shot', 'subject_action', 'scene', 'layout']) {
      if (!nonEmptyString(page[reqField])) {
        errors.push(makeProblem(`missing-${reqField}`, `${at}.${reqField}`, `${reqField} is required`, `Fill ${reqField} for page ${num ?? i + 1}.`))
      }
    }

    if (nonEmptyString(page.image_type) && nonEmptyString(page.sales_role) && page.image_type.trim().toLowerCase() === page.sales_role.trim().toLowerCase()) {
      errors.push(makeProblem('conflated-image-type-sales-role', at, 'image_type and sales_role must describe different dimensions (visual form vs sales function)', 'Separate visual shot type (image_type) from conversion job (sales_role).'))
    }

    if (!Array.isArray(page.fidelity_requirements) || page.fidelity_requirements.length === 0) {
      errors.push(makeProblem('missing-fidelity-requirements', `${at}.fidelity_requirements`, 'at least one product fidelity requirement is required', 'List concrete color/shape/label fidelity rules from observed product photos.'))
    }

    if (!Array.isArray(page.negative_requirements) || page.negative_requirements.length === 0) {
      errors.push(makeProblem('missing-negative-requirements', `${at}.negative_requirements`, 'at least one negative requirement is required', 'Explicitly list unseen accessories/claims that must not appear.'))
    }

    if (generationEnabled && !nonEmptyString(page.prompt)) {
      errors.push(makeProblem('missing-generation-prompt', `${at}.prompt`, 'prompt is required when generation_enabled is true', 'Build the complete 11-part prompt per references/prompt-and-qa.md.'))
    }

    for (const textField of ['copy', 'prompt', 'subject_action', 'scene', 'layout']) {
      const val = typeof page[textField] === 'string' ? page[textField] : ''
      if (!val) continue
      if (UNRESOLVED_PLACEHOLDER_RE.test(val)) {
        errors.push(makeProblem('unresolved-placeholder', `${at}.${textField}`, `${textField} contains unresolved {{...}} placeholder`, 'Replace placeholder with real copy or visual direction.'))
      }
      if (textField === 'copy' || textField === 'prompt') {
        for (const clause of val.split(/[.\n;。；!！?？]+/)) {
          if (BANNED_CLAIM_RE.test(clause) && !NEGATION_RE.test(clause)) {
            errors.push(makeProblem('risky-marketing-claim', `${at}.${textField}`, `unverified/exaggerated marketing claim detected: "${clause.trim().slice(0, 60)}"`, 'Replace risky claims using the compliant table in references/planning-and-copy.md.'))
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
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--plan' && argv[i + 1]) planPath = argv[++i]
    else if (argv[i].startsWith('--plan=')) planPath = argv[i].slice('--plan='.length)
  }
  return { planPath }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { planPath } = parseCliArgs(process.argv.slice(2))
  if (!planPath) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('missing-arg', '--plan', '--plan <path> is required', 'Pass --plan <work_dir>/carousel-plan.json.')], warnings: [] }))
    process.exit(1)
  }
  try {
    const parsed = JSON.parse(readFileSync(resolve(process.cwd(), planPath), 'utf8'))
    const result = validateCarouselPlan(parsed)
    console.log(JSON.stringify(result, null, 2))
    process.exit(result.ok ? 0 : 1)
  } catch (err) {
    console.error(JSON.stringify({ ok: false, errors: [makeProblem('unreadable-plan', planPath, err instanceof Error ? err.message : String(err), 'Verify the plan file exists and is valid JSON.')], warnings: [] }))
    process.exit(1)
  }
}
