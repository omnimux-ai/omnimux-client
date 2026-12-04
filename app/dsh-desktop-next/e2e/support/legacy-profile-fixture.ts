import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const RETIRED_LEGACY_BUNDLE = 'omnimux-publish'
export const RETIRED_LEGACY_BUNDLES = ['omnimux-accounts', RETIRED_LEGACY_BUNDLE] as const
export const LEGACY_PROFILE_LOCALE = 'zh'
const LOCALE_PATCH = `- id: locale\n  config:\n    preference: ${LEGACY_PROFILE_LOCALE}\n`

// The production preset's selected bundles before #468 retired the legacy shell.
// See app/dsh-plugin-desktop/preset/skeleton/package.json at 1c7cc00e.
const LEGACY_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  'dsh-better-sidebar',
  'omnimux',
  'omnimux-assets',
  'omnimux-workflow',
  ...RETIRED_LEGACY_BUNDLES,
  'omnimux-analytics',
]

// Expected selections after first-launch retirement, in profile order.
export const SUPPORTED_LEGACY_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  'dsh-better-sidebar',
  'omnimux',
  'omnimux-assets',
  'omnimux-workflow',
  'omnimux-analytics',
] as const

export function seedLegacyOmnimuxProfile(desktopNextHome: string) {
  const selectionPath = join(desktopNextHome, 'desktop-next.json')
  if (existsSync(selectionPath)) throw new Error('Legacy profile fixture requires a home without a Next selection')

  const profileDir = join(desktopNextHome, 'profiles', 'omnimux')
  mkdirSync(dirname(profileDir), { recursive: true })
  mkdirSync(profileDir)

  const manifestPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  // Retain the two retired packages' managed dependency declarations. The test
  // uses the application's bundled copies of supported plugins in place of old package files.
  writeFileSync(manifestPath, JSON.stringify({
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: Object.fromEntries(RETIRED_LEGACY_BUNDLES.map(bundle => [bundle, `file:.materialize-snapshots/plugins/${bundle}`])),
    dsh: {
      profile: {
        bundles: LEGACY_BUNDLES,
      },
    },
  }, null, 2) + '\n')
  writeFileSync(patchPath, LOCALE_PATCH)
  return { manifestPath, patchPath, selectionPath }
}
