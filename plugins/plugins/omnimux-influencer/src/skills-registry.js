import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLED_SKILL_RANK, loadBundledSkills, registerBundledSkills } from '../lib/host-kit.js'

export const INFLUENCER_SKILL_NAMES = Object.freeze([
  'influencer-motion-reverse',
  'influencer-motion-rewrite',
  'influencer-object-swap',
  'influencer-recreate-analysis',
  'influencer-recreate-image',
  'influencer-recreate-compose',
])

export { BUNDLED_SKILL_RANK }
export const PROVIDER_NAME = 'omnimux-influencer'

const here = dirname(fileURLToPath(import.meta.url))
const skillsRoot = join(here, '..', 'skills')

export function loadBundledInfluencerSkills(rootDir = skillsRoot) {
  return loadBundledSkills({ skillsRoot: rootDir, names: INFLUENCER_SKILL_NAMES })
}

export function registerInfluencerSkills(ctx) {
  registerBundledSkills(ctx, {
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledInfluencerSkills(),
    bindEffectDisposer: true,
  })
}
