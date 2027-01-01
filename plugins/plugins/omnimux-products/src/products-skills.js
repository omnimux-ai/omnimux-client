import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../lib/host-kit.js'

export const PRODUCTS_BRAND_STRATEGY_SKILL = 'products-brand-strategy'
export const PRODUCTS_DIGITAL_BASICS_SKILL = 'products-digital-basics'
export const PRODUCTS_PHYSICAL_IMPORT_SKILL = 'products-physical-import'
export const PRODUCTS_TOPICS_SKILL = 'products-topics'
export const PRODUCTS_SKILL_PROVIDER_NAME = 'omnimux-products'
export const PRODUCTS_SKILL_RANK = BUNDLED_SKILL_RANK

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

const BUNDLED_SKILL_NAMES = Object.freeze([
  PRODUCTS_BRAND_STRATEGY_SKILL,
  PRODUCTS_DIGITAL_BASICS_SKILL,
  PRODUCTS_PHYSICAL_IMPORT_SKILL,
  PRODUCTS_TOPICS_SKILL,
])

/**
 * Load bundled product analysis skills from `skills/<name>/SKILL.md`.
 */
export function loadBundledProductsSkills() {
  return loadBundledSkills({ skillsRoot, names: BUNDLED_SKILL_NAMES })
}

/**
 * Register bundled product analysis skills into DSH native `ctx.skills` so both
 * Hub `headlessSkill` and foreground Agent chat share the exact same source of truth.
 *
 * @param {any} ctx
 */
export function registerProductsSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PRODUCTS_SKILL_PROVIDER_NAME,
    rank: PRODUCTS_SKILL_RANK,
    skills: loadBundledProductsSkills(),
  })
}
