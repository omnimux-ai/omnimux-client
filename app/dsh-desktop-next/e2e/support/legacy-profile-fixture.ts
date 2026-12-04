import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LEGACY_OMNIMUX_PROFILE, WEB_BUNDLES } from '../../src/profiles.ts'

export const RETIRED_LEGACY_BUNDLE = 'omnimux-publish'
export const LEGACY_PROFILE_LOCALE = 'zh'
const LOCALE_PATCH = `- id: locale\n  config:\n    preference: ${LEGACY_PROFILE_LOCALE}\n`

export function seedLegacyOmnimuxProfile(desktopNextHome: string) {
  const selectionPath = join(desktopNextHome, 'desktop-next.json')
  if (existsSync(selectionPath)) throw new Error('Legacy profile fixture requires a home without a Next selection')

  const profileDir = join(desktopNextHome, 'profiles', LEGACY_OMNIMUX_PROFILE)
  mkdirSync(dirname(profileDir), { recursive: true })
  mkdirSync(profileDir)

  const manifestPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  // Use the legacy shell's profile shape with one retired managed snapshot and
  // today's full bundle selection. An out-of-order product bundle exercises reordering.
  writeFileSync(manifestPath, JSON.stringify({
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies: { [RETIRED_LEGACY_BUNDLE]: `file:.materialize-snapshots/plugins/${RETIRED_LEGACY_BUNDLE}` },
    dsh: {
      profile: {
        bundles: ['omnimux', ...WEB_BUNDLES.filter(bundle => bundle !== 'omnimux'), RETIRED_LEGACY_BUNDLE],
      },
    },
  }, null, 2) + '\n')
  writeFileSync(patchPath, LOCALE_PATCH)
  return { manifestPath, patchPath, selectionPath }
}
