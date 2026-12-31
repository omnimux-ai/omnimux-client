/**
 * Identity & bundle membership constants shared across `profiles.ts` and `recovery.ts`
 * without introducing a runtime import cycle.
 */
import { fileURLToPath } from 'node:url'
import PLUGIN_TIERS from '../../config/plugin-tiers.json' with { type: 'json' }
import { PROFILE_TEMPLATES } from './upstream-family.ts'

export const NEXT_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url))
/** Legacy OmniMux Profile name used by the previous desktop shell (`<home>/profiles/omnimux`). */
export const LEGACY_OMNIMUX_PROFILE = 'omnimux'
const TIERS = PLUGIN_TIERS as {
  tiers: { infrastructure: string[]; preview: string[]; beta: string[]; alpha: string[]; retired: string[] }
}

export const OMNIMUX_INFRASTRUCTURE_BUNDLES: readonly string[] = [
  ...TIERS.tiers.infrastructure,
]

export const OMNIMUX_PRODUCT_BUNDLES: readonly string[] = [
  ...TIERS.tiers.preview,
  ...OMNIMUX_INFRASTRUCTURE_BUNDLES,
]

/** All OmniMux product bundles physically shipped inside `app.asar` (preinstalled + opt-in beta). */
export const OMNIMUX_BUNDLED_PRODUCT_BUNDLES: readonly string[] = [
  ...OMNIMUX_PRODUCT_BUNDLES,
  ...TIERS.tiers.beta,
]

/** Plugins that must never be preinstalled: beta, local-dev alpha, and retired builds. */
export const OMNIMUX_WITHHELD_BUNDLES: readonly string[] = [
  ...TIERS.tiers.beta,
  ...TIERS.tiers.alpha,
  ...TIERS.tiers.retired,
]

/** Retired plugin package names pruned from profile manifests during retirement checks. */
export const OMNIMUX_RETIRED_BUNDLES: readonly string[] = [...TIERS.tiers.retired]

export const WEB_BUNDLES = [...new Set([...PROFILE_TEMPLATES.web!.bundles, ...OMNIMUX_PRODUCT_BUNDLES])]

export function profileName(value: unknown, locale: 'zh' | 'en' = 'zh'): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(value)
    || /^(?:node_modules|con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(value)) {
    throw new Error(locale === 'zh'
      ? 'Profile 名称需为 1–64 个英文字母、数字、下划线或连字符，需以字母或数字开头，且不能是系统保留名称。'
      : 'Profile names must use 1–64 letters, numbers, underscores, or hyphens, start with a letter or number, and avoid reserved system names.')
  }
  return value
}
