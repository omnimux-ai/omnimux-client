import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../lib/host-kit.js'

export const CLIP_CRAFT_SKILL = 'clip-craft'
export const CLIP_RECREATE_SKILL = 'clip-recreate'
export const CLIP_MOTION_CODE_SKILL = 'clip-motion-code'
export { BUNDLED_SKILL_RANK }
export const PROVIDER_NAME = 'omnimux-clip'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

const BUNDLED_SKILL_NAMES = [CLIP_CRAFT_SKILL, CLIP_RECREATE_SKILL, CLIP_MOTION_CODE_SKILL]

/**
 * Load bundled clip skills from `skills/<name>/SKILL.md`.
 * @param {string} [rootDir]
 */
export function loadBundledClipSkills(rootDir = skillsRoot) {
  return loadBundledSkills({ skillsRoot: rootDir, names: BUNDLED_SKILL_NAMES })
}

/**
 * Register bundled clip skills into DSH native `ctx.skills` so both
 * `dsh-desktop-next` and `dsh-plugin-desktop` discover them identically
 * without pre-copying files into `$DSH_HOME/skills/`.
 *
 * @param {any} ctx
 */
export function registerClipSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledClipSkills(),
  })
}
