import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildWindowsSmokeInstaller,
  readPackagedSmokeSource,
  verifyWindowsBuildReceipt,
} from '../../e2e/support/packaged-windows-build-receipt.ts'

const roots: string[] = []

function fixture() {
  const repoRoot = mkdtempSync(join(tmpdir(), 'windows-smoke-receipt-'))
  roots.push(repoRoot)
  const desktopRoot = join(repoRoot, 'app', 'dsh-desktop-next')
  const verifierRoot = join(repoRoot, 'app', 'scripts')
  const inputPath = join(desktopRoot, 'input.ts')
  const receiptPath = join(repoRoot, 'receipt.json')
  const dist = join(desktopRoot, 'dist')
  const installer = join(dist, 'OmniMux-2.1.0-x64-Setup.exe')
  mkdirSync(desktopRoot, { recursive: true })
  mkdirSync(verifierRoot, { recursive: true })
  copyFileSync(
    fileURLToPath(new URL('../../../scripts/verify-desktop-acceptance.mjs', import.meta.url)),
    join(verifierRoot, 'verify-desktop-acceptance.mjs'),
  )
  writeFileSync(join(repoRoot, '.gitignore'), 'dist/\n')
  writeFileSync(join(desktopRoot, 'package.json'), '{ "version": "2.1.0" }')
  writeFileSync(inputPath, 'export const edition = 1\n')
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Smoke Fixture', '-c', 'user.email=smoke@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${join(repoRoot, '.git', 'disabled-hooks')}`, ...args,
  ], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '--quiet')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Build fixture')
  const expectedCommit = git('rev-parse', 'HEAD')
  const installBytes = Buffer.from('unsigned installer payload')
  const build = vi.fn(() => {
    mkdirSync(dist)
    writeFileSync(installer, installBytes)
  })
  return { repoRoot, desktopRoot, receiptPath, installer, inputPath, git, expectedCommit, build, installBytes }
}

function fixtureWithSubmodule() {
  const options = fixture()
  const upstream = mkdtempSync(join(tmpdir(), 'windows-smoke-submodule-'))
  roots.push(upstream)
  options.git('-C', upstream, 'init', '--quiet')
  writeFileSync(join(upstream, 'source.ts'), 'export const revision = 1\n')
  options.git('-C', upstream, 'add', 'source.ts')
  options.git('-C', upstream, 'commit', '--quiet', '-m', 'Submodule source')
  const path = 'app/harness-fixture'
  options.git('-c', 'protocol.file.allow=always', 'submodule', 'add', upstream, path)
  options.git('commit', '--quiet', '-m', 'Pin submodule source')
  return { ...options, expectedCommit: options.git('rev-parse', 'HEAD'), checkout: join(options.repoRoot, path) }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Windows packaged smoke build receipt', () => {
  it('binds a successful fresh build to its source and installer bytes', async () => {
    const options = fixture()
    const source = readPackagedSmokeSource(options.repoRoot, options.desktopRoot, { requireClean: true })
    await buildWindowsSmokeInstaller(options)

    const artifactSha256 = await verifyWindowsBuildReceipt(options.receiptPath, options.installer, source)
    expect(artifactSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(JSON.parse(readFileSync(options.receiptPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      source,
      artifact: { fileName: 'OmniMux-2.1.0-x64-Setup.exe', sha256: artifactSha256 },
    })
  })

  it('rejects a receipt for the same package version built from an older commit', async () => {
    const options = fixture()
    await buildWindowsSmokeInstaller(options)
    writeFileSync(options.inputPath, 'export const edition = 2\n')
    options.git('add', 'app')
    options.git('commit', '--quiet', '-m', 'Change the packaged input')
    const source = readPackagedSmokeSource(options.repoRoot, options.desktopRoot, { requireClean: true })
    expect(source.version).toBe('2.1.0')

    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, source))
      .rejects.toThrow('does not match the clean source checkout')
  })

  it('rejects a same-length replacement of the recorded installer', async () => {
    const options = fixture()
    await buildWindowsSmokeInstaller(options)
    writeFileSync(options.installer, Buffer.alloc(options.installBytes.length, 1))
    const source = readPackagedSmokeSource(options.repoRoot, options.desktopRoot, { requireClean: true })

    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, source))
      .rejects.toThrow('SHA-256 differs from its build receipt')
  })

  it('refuses stale output before building', async () => {
    const options = fixture()
    options.build()
    options.build.mockClear()

    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow('unused output directory')
    expect(options.build).not.toHaveBeenCalled()
    expect(existsSync(options.receiptPath)).toBe(false)
  })

  it('issues a receipt only for the requested commit and clean tracked inputs', async () => {
    const options = fixture()
    await expect(buildWindowsSmokeInstaller({ ...options, expectedCommit: 'a'.repeat(40) })).rejects.toThrow('requested commit')
    writeFileSync(options.inputPath, 'export const edition = 2\n')
    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow('requires clean tracked source')
    expect(options.build).not.toHaveBeenCalled()
    expect(existsSync(options.receiptPath)).toBe(false)
  })

  it('withholds the receipt when packaging changed a tracked input', async () => {
    const options = fixture()
    await expect(buildWindowsSmokeInstaller({
      ...options,
      build() {
        options.build()
        writeFileSync(options.inputPath, 'export const edition = 2\n')
      },
    })).rejects.toThrow('requires clean tracked source')
    expect(existsSync(options.receiptPath)).toBe(false)
  })

  it('accepts a pinned submodule with untracked build output', async () => {
    const options = fixtureWithSubmodule()
    writeFileSync(join(options.checkout, 'generated.js'), 'export const buildOutput = true\n')

    await buildWindowsSmokeInstaller(options)

    expect(existsSync(options.receiptPath)).toBe(true)
  })

  it('rejects and identifies changed tracked source inside a submodule', async () => {
    const options = fixtureWithSubmodule()
    writeFileSync(join(options.checkout, 'source.ts'), 'export const revision = 2\n')

    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow(/app\/harness-fixture\/source\.ts/u)
    expect(options.build).not.toHaveBeenCalled()
  })

  it('rejects a changed submodule commit even when its checkout is clean', async () => {
    const options = fixtureWithSubmodule()
    writeFileSync(join(options.checkout, 'source.ts'), 'export const revision = 2\n')
    options.git('-C', options.checkout, 'commit', '--quiet', '-am', 'Advance the submodule without updating its pin')

    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow(/app\/harness-fixture/u)
    expect(options.build).not.toHaveBeenCalled()
  })
})
