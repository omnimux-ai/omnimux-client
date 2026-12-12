import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../lib/host-kit.js'

export const INSPIRATION_DECONSTRUCT_SKILL = 'inspiration-deconstruct'
export const INSPIRATION_TRANSLATE_SKILL = 'inspiration-translate'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

const BUNDLED_SKILL_NAMES = [
  INSPIRATION_DECONSTRUCT_SKILL,
  INSPIRATION_TRANSLATE_SKILL,
]

const PROVIDER_NAME = 'omnimux-inspiration'

/**
 * Load bundled inspiration skills from `skills/<name>/SKILL.md`.
 */
export function loadBundledInspirationSkills() {
  return loadBundledSkills({ skillsRoot, names: BUNDLED_SKILL_NAMES })
}

/**
 * Register bundled inspiration skills into DSH native `ctx.skills` so both
 * Hub `headlessSkill` and foreground Agent chat share the exact same source of truth.
 *
 * @param {any} ctx
 */
export function registerInspirationSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledInspirationSkills(),
  })
}
