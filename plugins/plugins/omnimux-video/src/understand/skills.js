import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../../lib/host-kit.js'

/**
 * Skill names are domain-prefixed on purpose: `video-analyze` and
 * `video-reverse-prompt` must stay clear of market catalog skill slugs
 * (`verify-skill-hygiene` rejects cross-plugin collisions).
 */
export const VIDEO_ANALYZE_SKILL = 'video-analyze'
export const VIDEO_REVERSE_PROMPT_SKILL = 'video-reverse-prompt'

/** Rank shared with the other bundled plugin skills (user overrides win above it). */
export { BUNDLED_SKILL_RANK }
const PROVIDER_NAME = 'omnimux-video'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', '..', 'skills')

const BUNDLED_SKILL_NAMES = [VIDEO_ANALYZE_SKILL, VIDEO_REVERSE_PROMPT_SKILL]

/**
 * Load bundled video skills from `skills/<name>/SKILL.md`.
 * The SKILL.md body is the single source of truth for both Hub `headlessSkill`
 * and foreground Agent chat; this module never duplicates prompt prose in code.
 */
export function loadBundledVideoSkills() {
  return loadBundledSkills({ skillsRoot, names: BUNDLED_SKILL_NAMES })
}

/**
 * Register bundled video skills into DSH native `ctx.skills` so Hub
 * `headlessSkill` and foreground chat share one methodology source.
 *
 * @param {any} ctx
 */
export function registerVideoSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledVideoSkills(),
  })
}
