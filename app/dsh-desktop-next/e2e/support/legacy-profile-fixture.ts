import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const RETIRED_LEGACY_BUNDLE = 'omnimux-publish'
export const RETIRED_LEGACY_BUNDLES = ['dsh-better-sidebar', 'omnimux-accounts', RETIRED_LEGACY_BUNDLE] as const
export const LEGACY_PROFILE_LOCALE = 'zh'
export const LEGACY_MANAGED_HUB_SPEC = 'file:.materialize-snapshots/plugins/omnimux'

// The production preset's selected bundles before #468 retired the legacy shell.
// See app/dsh-plugin-desktop/preset/skeleton/package.json at 1c7cc00e.
const LEGACY_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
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
  'omnimux',
  'omnimux-assets',
  'omnimux-workflow',
  'omnimux-analytics',
] as const

export function seedLegacyOmnimuxProfile(
  desktopNextHome: string,
  locale: 'en' | 'zh' = LEGACY_PROFILE_LOCALE,
  { managedHub = false } = {},
) {
  const selectionPath = join(desktopNextHome, 'desktop-next.json')
  if (existsSync(selectionPath)) throw new Error('Legacy profile fixture requires a home without a Next selection')

  const profileDir = join(desktopNextHome, 'profiles', 'omnimux')
  mkdirSync(dirname(profileDir), { recursive: true })
  mkdirSync(profileDir)

  const manifestPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const dependencies = Object.fromEntries(RETIRED_LEGACY_BUNDLES.map(bundle => [bundle, `file:.materialize-snapshots/plugins/${bundle}`]))
  if (managedHub) {
    dependencies.omnimux = LEGACY_MANAGED_HUB_SPEC
    const hub = join(profileDir, LEGACY_MANAGED_HUB_SPEC.slice('file:'.length))
    mkdirSync(hub, { recursive: true })
    writeFileSync(join(hub, 'package.json'), JSON.stringify({
      name: 'omnimux', version: '0.1.8', type: 'module', main: './index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    writeFileSync(join(hub, 'cordis.patch.yml'), '- insert:\n    - id: omnimux\n      name: omnimux\n')
    // An old Profile-local Hub has its own entrypoint. Fail loudly if the
    // archived installation selects it instead of the production Hub.
    writeFileSync(join(hub, 'index.js'), 'throw new Error("selected the stale managed fixture Hub")\n')
    mkdirSync(join(profileDir, 'node_modules'))
    symlinkSync(hub, join(profileDir, 'node_modules', 'omnimux'), 'junction')
  }
  writeFileSync(manifestPath, JSON.stringify({
    name: 'dsh-profile-omnimux',
    private: true,
    dependencies,
    dsh: {
      profile: {
        bundles: LEGACY_BUNDLES,
      },
    },
  }, null, 2) + '\n')
  writeFileSync(patchPath, `- id: locale\n  config:\n    preference: ${locale}\n`)
  return { manifestPath, patchPath, selectionPath }
}

/** A paused RC.5 reminder whose destination was stored as the workspace's directory. */
export function seedLegacyWorkspaceSchedule(desktopNextHome: string) {
  const workspaceId = '00000000-0000-4000-8000-000000000042'
  const workspaceTitle = 'Legacy Project'
  const scheduleId = 'legacy-project-reminder'
  const scheduleTitle = 'Legacy Project Reminder'
  const workspaceDir = join(desktopNextHome, 'legacy-project')
  const storageDir = join(desktopNextHome, 'storages')
  mkdirSync(workspaceDir)
  mkdirSync(storageDir)
  const projectDirectory = realpathSync(workspaceDir)
  const createdAt = '2026-01-01T00:00:00.000Z'
  const workspacePath = join(storageDir, 'workspace.json')
  const schedulePath = join(storageDir, 'schedule.json')
  writeFileSync(workspacePath, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: workspaceId, workspaceIds: [workspaceId] },
    tables: { workspaces: {
      [workspaceId]: { path: projectDirectory, title: workspaceTitle, sessionIds: [], createdAt, updatedAt: createdAt },
    } },
  }))
  writeFileSync(schedulePath, JSON.stringify({
    unit: { name: 'schedule', version: 2 },
    global: null,
    tables: { tasks: {
      [scheduleId]: {
        record: {
          id: scheduleId, kind: 'rrule', title: scheduleTitle, prompt: 'Review the project.',
          rrule: 'DTSTART:20990101T090000Z\nRRULE:FREQ=DAILY', scheduledAt: '2099-01-01T09:00:00.000Z',
        },
        target: { kind: 'new', create: { cwd: projectDirectory } },
        status: 'paused',
        createdAt,
      },
    } },
  }))
  return { projectDirectory, workspaceId, workspaceTitle, workspacePath, scheduleId, scheduleTitle, schedulePath }
}
