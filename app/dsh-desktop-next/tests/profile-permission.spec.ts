import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  migrateLegacyPermissionPatch,
  migrateLegacyPermissionSettingsYaml,
} from '../src/profile-permission.ts'
import { NextProfiles } from '../src/profiles.ts'

const roots: string[] = []
function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'next-permission-migration-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('profile-permission migration helpers', () => {
  it('rewrites legacy danger-full-access defaultPreset while keeping presets and comments', () => {
    const input = [
      '# Keep this comment',
      '- id: permission',
      "  name: '@deepseek-ai/dsh-permission-presets'",
      '  config:',
      '    defaultPreset: danger-full-access',
      '    presets:',
      '      workspace-write:',
      '        sandbox: workspace-write',
      '        approval: ask',
      '- id: locale',
      '  config:',
      '    preference: zh',
      '',
    ].join('\n')

    const output = migrateLegacyPermissionPatch(input)
    expect(output).toBeDefined()
    expect(output).toContain('# Keep this comment')
    expect(output).toContain('defaultPreset: workspace-write')
    expect(output).not.toContain('defaultPreset: danger-full-access')
    expect(output).toContain('sandbox: workspace-write')
    expect(output).toContain('preference: zh')
  })

  it('skips workspace-write, read-only, insert rows, absent rows, and custom preset tables missing workspace-write', () => {
    const workspaceWrite = `- id: permission\n  config:\n    defaultPreset: workspace-write\n`
    const readOnly = `- id: permission\n  config:\n    defaultPreset: read-only\n`
    const insertRow = `- insert:\n    - id: permission\n      config:\n        defaultPreset: danger-full-access\n`
    const unrelated = `- id: locale\n  config:\n    preference: zh\n`
    const customWithoutWorkspaceWrite = [
      '- id: permission',
      '  config:',
      '    defaultPreset: danger-full-access',
      '    presets:',
      '      custom-safe:',
      '        sandbox: read-only',
      '        approval: ask',
      '',
    ].join('\n')

    expect(migrateLegacyPermissionPatch(workspaceWrite)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(readOnly)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(insertRow)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(unrelated)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(customWithoutWorkspaceWrite)).toBeUndefined()
    expect(migrateLegacyPermissionPatch('')).toBeUndefined()
    expect(migrateLegacyPermissionPatch('# comment only\n')).toBeUndefined()
  })

  it('skips rewriting when a later permission row overrides presets without workspace-write or sets workspace-write to null', () => {
    const multiRowOverride = [
      '- id: permission',
      '  config:',
      '    defaultPreset: danger-full-access',
      '- id: permission',
      '  config:',
      '    presets:',
      '      custom-only:',
      '        sandbox: read-only',
      '        approval: ask',
      '',
    ].join('\n')
    const nullWorkspaceWrite = [
      '- id: permission',
      '  config:',
      '    defaultPreset: danger-full-access',
      '    presets:',
      '      workspace-write: null',
      '',
    ].join('\n')
    const wholesaleReplace = [
      '- id: permission',
      '  config:',
      '    defaultPreset: danger-full-access',
      '    presets:',
      '      workspace-write:',
      '        sandbox: workspace-write',
      '        approval: ask',
      '- id: permission',
      '  config:',
      '    presets:',
      '      custom-only:',
      '        sandbox: read-only',
      '        approval: ask',
      '',
    ].join('\n')

    expect(migrateLegacyPermissionPatch(multiRowOverride)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(nullWorkspaceWrite)).toBeUndefined()
    expect(migrateLegacyPermissionPatch(wholesaleReplace)).toBeUndefined()
    expect(migrateLegacyPermissionSettingsYaml([
      'permission:',
      '  defaultPreset: danger-full-access',
      '  presets:',
      '    custom-only:',
      '      sandbox: read-only',
      '',
    ].join('\n'))).toBeUndefined()
  })

  it('rewrites legacy settings.yaml permission.defaultPreset and ignores other values', () => {
    const legacy = 'locale:\n  preference: zh\npermission:\n  defaultPreset: danger-full-access\n'
    const migrated = migrateLegacyPermissionSettingsYaml(legacy)
    expect(migrated).toBeDefined()
    expect(migrated).toContain('defaultPreset: workspace-write')
    expect(migrated).toContain('preference: zh')

    expect(migrateLegacyPermissionSettingsYaml('permission:\n  defaultPreset: workspace-write\n')).toBeUndefined()
    expect(migrateLegacyPermissionSettingsYaml('permission:\n  defaultPreset: read-only\n')).toBeUndefined()
    expect(migrateLegacyPermissionSettingsYaml('locale:\n  preference: zh\n')).toBeUndefined()
  })
})

describe('NextProfiles one-time legacy permission default migration', () => {
  it('stamps desktopNextPermissionDefault on fresh profiles without creating patch files', () => {
    const home = tempHome()
    const profiles = new NextProfiles(home)
    const dir = profiles.create('desktop')
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dsh: { desktopNextPermissionDefault?: number }
    }
    expect(manifest.dsh.desktopNextPermissionDefault).toBe(1)
    const patchContent = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patchContent).not.toContain('defaultPreset')
    expect(existsSync(join(home, 'recovery'))).toBe(false)
  })

  it('migrates legacy profile danger-full-access once with backup and does not overwrite later user edits', () => {
    const home = tempHome()
    const dir = join(home, 'profiles', 'omnimux')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-omnimux',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'omnimux'],
        },
      },
    }, null, 2))
    const patchPath = join(dir, 'cordis.patch.yml')
    writeFileSync(patchPath, '- id: permission\n  config:\n    defaultPreset: danger-full-access\n')

    const profiles = new NextProfiles(home)
    profiles.ensure('omnimux')

    expect(readFileSync(patchPath, 'utf8')).toContain('defaultPreset: workspace-write')
    const recoveryDir = join(home, 'recovery')
    expect(existsSync(recoveryDir)).toBe(true)
    const snapshots = readdirSync(recoveryDir).map(entry =>
      JSON.parse(readFileSync(join(recoveryDir, entry, 'snapshot.json'), 'utf8')) as { reason: string; profile: string },
    )
    expect(snapshots.some(s => s.profile === 'omnimux' && s.reason === 'before-permission-default-migration')).toBe(true)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dsh: { desktopNextPermissionDefault?: number }
    }
    expect(manifest.dsh.desktopNextPermissionDefault).toBe(1)

    // User later explicitly opts back into danger-full-access: next ensure() must preserve it.
    writeFileSync(patchPath, '- id: permission\n  config:\n    defaultPreset: danger-full-access\n')
    profiles.ensure('omnimux')
    expect(readFileSync(patchPath, 'utf8')).toContain('defaultPreset: danger-full-access')
  })

  it('migrates home/cordis.patch.yml and home/settings.yaml once with home backup and preserves later edits across profiles', () => {
    const home = tempHome()
    const profiles = new NextProfiles(home)
    const dir = join(home, 'profiles', 'omnimux')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-omnimux',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
        },
      },
    }, null, 2))
    const otherDir = join(home, 'profiles', 'other')
    mkdirSync(otherDir, { recursive: true })
    writeFileSync(join(otherDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-other',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
        },
      },
    }, null, 2))
    const homePatchPath = join(home, 'cordis.patch.yml')
    const settingsPath = join(home, 'settings.yaml')
    const originalPatch = '- id: permission\n  config:\n    defaultPreset: danger-full-access\n'
    const originalSettings = 'permission:\n  defaultPreset: danger-full-access\n'
    writeFileSync(homePatchPath, originalPatch)
    writeFileSync(settingsPath, originalSettings)

    profiles.ensure('omnimux')
    expect(readFileSync(homePatchPath, 'utf8')).toContain('defaultPreset: workspace-write')
    expect(readFileSync(settingsPath, 'utf8')).toContain('defaultPreset: workspace-write')

    // Verify home-level backup preserves pre-migration contents.
    const recoveryDir = join(home, 'recovery')
    expect(existsSync(recoveryDir)).toBe(true)
    const homeBackupName = readdirSync(recoveryDir).find(entry => entry.startsWith('home-'))
    expect(homeBackupName).toBeDefined()
    const homeBackupDir = join(recoveryDir, homeBackupName!)
    expect(readFileSync(join(homeBackupDir, 'cordis.patch.yml'), 'utf8')).toBe(originalPatch)
    expect(readFileSync(join(homeBackupDir, 'settings.yaml'), 'utf8')).toBe(originalSettings)
    const homeSnapshot = JSON.parse(readFileSync(join(homeBackupDir, 'snapshot.json'), 'utf8')) as {
      scope: string
      reason: string
    }
    expect(homeSnapshot.scope).toBe('home')
    expect(homeSnapshot.reason).toBe('before-permission-default-migration')

    // User later explicitly opts back into danger-full-access at home scope:
    // creating a new profile or ensuring another unmigrated profile must preserve it.
    writeFileSync(homePatchPath, originalPatch)
    writeFileSync(settingsPath, originalSettings)
    profiles.create('work')
    profiles.ensure('other')
    expect(readFileSync(homePatchPath, 'utf8')).toBe(originalPatch)
    expect(readFileSync(settingsPath, 'utf8')).toBe(originalSettings)

    // Malformed YAML case
    const badHome = tempHome()
    const badDir = join(badHome, 'profiles', 'omnimux')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(join(badDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-omnimux',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
        },
      },
    }, null, 2))
    writeFileSync(join(badDir, 'cordis.patch.yml'), '- id: [unclosed\n')
    const badProfiles = new NextProfiles(badHome)
    expect(() => badProfiles.ensure('omnimux')).not.toThrow()
    const badManifest = JSON.parse(readFileSync(join(badDir, 'package.json'), 'utf8')) as {
      dsh: { desktopNextPermissionDefault?: number }
    }
    expect(badManifest.dsh.desktopNextPermissionDefault).toBeUndefined()
  })

  it('migrates settings.yaml larger than 1 MiB (up to 4 MiB) and skips empty comment-only cordis.patch.yml', () => {
    const home = tempHome()
    const dir = join(home, 'profiles', 'omnimux')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-omnimux',
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
        },
      },
    }, null, 2))
    writeFileSync(join(dir, 'cordis.patch.yml'), '# empty profile patch\n')
    const settingsPath = join(home, 'settings.yaml')
    const pad = `# ${'x'.repeat(1024)}\n`.repeat(1200)
    writeFileSync(settingsPath, `${pad}permission:\n  defaultPreset: danger-full-access\n`)
    new NextProfiles(home).ensure('omnimux')
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dsh: { desktopNextPermissionDefault?: number }
    }
    expect(manifest.dsh.desktopNextPermissionDefault).toBe(1)
    expect(readFileSync(settingsPath, 'utf8')).toContain('defaultPreset: workspace-write')
  })
})
