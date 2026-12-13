import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../lib/host-kit.js'

export const TIKTOK_SELECTION_RISK_AUDIT_SKILL = 'tiktok-selection-risk-audit'
export const TIKTOK_SELECTION_VIDEO_SCRIPT_SKILL = 'tiktok-selection-video-script'
export { BUNDLED_SKILL_RANK }
export const PROVIDER_NAME = 'omnimux-tiktok-selection'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

const BUNDLED_SKILL_NAMES = [
  TIKTOK_SELECTION_RISK_AUDIT_SKILL,
  TIKTOK_SELECTION_VIDEO_SCRIPT_SKILL,
]

/**
 * Load bundled TikTok selection skills from `skills/<name>/SKILL.md`.
 * @param {string} [rootDir]
 */
export function loadBundledSelectionSkills(rootDir = skillsRoot) {
  return loadBundledSkills({ skillsRoot: rootDir, names: BUNDLED_SKILL_NAMES })
}

/**
 * Register bundled TikTok selection skills into DSH native `ctx.skills` so
 * Hub `headlessSkill` and slash commands resolve them identically on both
 * `dsh-desktop-next` and `dsh-plugin-desktop` with 0 global prompt overhead.
 *
 * @param {any} ctx
 */
export function registerSelectionSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledSelectionSkills(),
  })
}
