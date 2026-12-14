/** Direct unit tests for preset package-ownership helpers. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listPackageNames,
  OWNED_PACKAGES_FILENAME,
  readOwnedPackages,
} from '../src/preset-profile.ts'
import { removeTemporaryDirectory } from './support/temporary-directory.ts'

describe('preset-profile package ownership helpers', () => {
  const directories: string[] = []

  function createWorkspace(): string {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-preset-owned-'))
    directories.push(dir)
    return dir
  }

  afterEach(async () => {
    while (directories.length > 0) {
      const dir = directories.pop()
      if (dir) await removeTemporaryDirectory(dir)
    }
  })

  it('reads owned-packages.json directly when present instead of scanning pluginsDir', () => {
    const presetDir = createWorkspace()
    const pluginsDir = join(presetDir, 'plugins')
    mkdirSync(join(pluginsDir, 'ignored-plugin'), { recursive: true })
    writeFileSync(join(pluginsDir, 'ignored-plugin', 'package.json'), '{"name":"ignored-plugin"}\n')
    writeFileSync(
      join(presetDir, OWNED_PACKAGES_FILENAME),
      JSON.stringify(['omnimux', '@scope/bundle']),
    )

    expect(readOwnedPackages(presetDir)).toEqual(['omnimux', '@scope/bundle'])
  })

  it('rejects malformed or non-array owned-packages.json manifests', () => {
    const presetDir = createWorkspace()

    writeFileSync(join(presetDir, OWNED_PACKAGES_FILENAME), JSON.stringify({ packages: ['omnimux'] }))
    expect(() => readOwnedPackages(presetDir)).toThrow(OWNED_PACKAGES_FILENAME)

    writeFileSync(join(presetDir, OWNED_PACKAGES_FILENAME), JSON.stringify(['omnimux', '']))
    expect(() => readOwnedPackages(presetDir)).toThrow(OWNED_PACKAGES_FILENAME)

    writeFileSync(join(presetDir, OWNED_PACKAGES_FILENAME), JSON.stringify([42]))
    expect(() => readOwnedPackages(presetDir)).toThrow(OWNED_PACKAGES_FILENAME)

    writeFileSync(join(presetDir, OWNED_PACKAGES_FILENAME), '{not-json')
    expect(() => readOwnedPackages(presetDir)).toThrow()
  })

  it('falls back to scanning default or custom pluginsDir when manifest is absent', () => {
    const presetDir = createWorkspace()
    const customPlugins = join(presetDir, 'custom-plugins')
    mkdirSync(join(customPlugins, 'alpha'), { recursive: true })
    writeFileSync(join(customPlugins, 'alpha', 'package.json'), '{"name":"alpha"}\n')
    mkdirSync(join(presetDir, 'plugins', 'default-pkg'), { recursive: true })
    writeFileSync(join(presetDir, 'plugins', 'default-pkg', 'package.json'), '{"name":"default-pkg"}\n')

    expect(readOwnedPackages(presetDir)).toEqual(['default-pkg'])
    expect(readOwnedPackages(presetDir, customPlugins)).toEqual(['alpha'])
  })

  it('lists unscoped and scoped packages while skipping internal or non-package entries', () => {
    const root = createWorkspace()
    expect(listPackageNames(join(root, 'missing'))).toEqual([])

    mkdirSync(join(root, '.bin'), { recursive: true })
    writeFileSync(join(root, '.bin', 'package.json'), '{"name":".bin"}\n')
    mkdirSync(join(root, '.pnpm'), { recursive: true })
    writeFileSync(join(root, '.pnpm', 'package.json'), '{"name":".pnpm"}\n')
    mkdirSync(join(root, 'empty-dir'), { recursive: true })
    writeFileSync(join(root, 'stray-file.txt'), 'not a directory\n')

    mkdirSync(join(root, 'omnimux'), { recursive: true })
    writeFileSync(join(root, 'omnimux', 'package.json'), '{"name":"omnimux"}\n')

    mkdirSync(join(root, '@org', 'valid-pkg'), { recursive: true })
    writeFileSync(join(root, '@org', 'valid-pkg', 'package.json'), '{"name":"@org/valid-pkg"}\n')
    mkdirSync(join(root, '@org', 'missing-manifest'), { recursive: true })
    writeFileSync(join(root, '@org', 'not-a-dir'), 'file\n')

    expect(listPackageNames(root).sort()).toEqual(['@org/valid-pkg', 'omnimux'])
  })
})
