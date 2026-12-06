import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildWindowsSmokeInstaller,
  readPackagedSmokeSource,
  recordWindowsSourcePrecheck,
  verifyWindowsBuildReceipt,
} from '../../e2e/support/packaged-windows-build-receipt.ts'

const roots: string[] = []

function fixture({ precheck = true } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'windows-smoke-receipt-'))
  roots.push(repoRoot)
  const desktopRoot = join(repoRoot, 'app', 'dsh-desktop-next')
  const verifierRoot = join(repoRoot, 'app', 'scripts')
  const inputPath = join(desktopRoot, 'input.ts')
  const marketDir = join(repoRoot, 'plugins', 'plugins', 'omnimux-market', 'lib')
  const marketOutputPath = join(marketDir, 'index.js')
  const omnimuxDir = join(repoRoot, 'plugins', 'plugins', 'omnimux', 'lib')
  const omnimuxFilenames = ['generation-core.js', 'mediabunny-LICENSE.txt', 'video-inspect.js']
  const omnimuxOutputPaths = omnimuxFilenames.map(file => join(omnimuxDir, file))
  const omnimuxSibling = join(omnimuxDir, 'unrecognized-sibling.js')
  const precheckPath = join(repoRoot, 'precheck.json')
  const receiptPath = join(repoRoot, 'receipt.json')
  const run = { id: '1234', attempt: '1' }
  const dist = join(desktopRoot, 'dist')
  const installer = join(dist, 'OmniMux-2.1.0-x64-Setup.exe')
  mkdirSync(desktopRoot, { recursive: true })
  mkdirSync(verifierRoot, { recursive: true })
  mkdirSync(marketDir, { recursive: true })
  mkdirSync(omnimuxDir, { recursive: true })
  copyFileSync(
    fileURLToPath(new URL('../../../scripts/verify-desktop-acceptance.mjs', import.meta.url)),
    join(verifierRoot, 'verify-desktop-acceptance.mjs'),
  )
  writeFileSync(join(repoRoot, '.gitignore'), 'dist/\n')
  writeFileSync(join(desktopRoot, 'package.json'), '{ "version": "2.1.0" }')
  writeFileSync(inputPath, 'export const edition = 1\n')
  writeFileSync(marketOutputPath, 'export const market = 1\n')
  for (const path of [...omnimuxOutputPaths, omnimuxSibling]) writeFileSync(path, 'fixture bytes\n')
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
  const options = {
    repoRoot, desktopRoot, precheckPath, receiptPath, installer, inputPath, marketOutputPath, omnimuxOutputPaths,
    omnimuxFilenames, omnimuxSibling, git, expectedCommit, build, installBytes, run,
  }
  if (precheck) recordWindowsSourcePrecheck(options)
  return options
}

function fixtureWithSubmodule() {
  const options = fixture({ precheck: false })
  const upstream = mkdtempSync(join(tmpdir(), 'windows-smoke-submodule-'))
  roots.push(upstream)
  options.git('-C', upstream, 'init', '--quiet')
  writeFileSync(join(upstream, 'source.ts'), 'export const revision = 1\n')
  options.git('-C', upstream, 'add', 'source.ts')
  options.git('-C', upstream, 'commit', '--quiet', '-m', 'Submodule source')
  const path = 'app/harness-fixture'
  options.git('-c', 'protocol.file.allow=always', 'submodule', 'add', upstream, path)
  options.git('commit', '--quiet', '-m', 'Pin submodule source')
  const withSubmodule = { ...options, expectedCommit: options.git('rev-parse', 'HEAD'), checkout: join(options.repoRoot, path) }
  recordWindowsSourcePrecheck(withSubmodule)
  return withSubmodule
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Windows packaged smoke build receipt', () => {
  it('binds a successful fresh build to its source and installer bytes', async () => {
    const options = fixture()
    const source = readPackagedSmokeSource(options.repoRoot, options.desktopRoot, { requireClean: true })
    await buildWindowsSmokeInstaller(options)

    const identity = await verifyWindowsBuildReceipt(options.receiptPath, options.installer, options)
    const { artifactSha256, generatedPlugins } = identity
    expect(artifactSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(generatedPlugins).toEqual({ fileCount: 4, sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) })
    expect(JSON.parse(readFileSync(options.receiptPath, 'utf8'))).toEqual({
      schemaVersion: 3,
      precheck: { schemaVersion: 1, run: options.run, source },
      generatedPlugins,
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

    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
      .rejects.toThrow('does not match the prechecked run and source checkout')
  })

  it('rejects a same-length replacement of the recorded installer', async () => {
    const options = fixture()
    await buildWindowsSmokeInstaller(options)
    writeFileSync(options.installer, Buffer.alloc(options.installBytes.length, 1))
    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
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

  it('rejects a dirty Market output at precheck even though preparation may later generate it', () => {
    const options = fixture({ precheck: false })
    writeFileSync(options.marketOutputPath, 'export const market = 2\n')

    expect(() => recordWindowsSourcePrecheck(options)).toThrow(/omnimux-market\/lib\/index\.js/u)
    expect(existsSync(options.precheckPath)).toBe(false)
  })

  it('binds prepared Market output and reports whether the generated diff survives ignoring end-of-line CR', async () => {
    const options = fixture()
    options.git('config', 'core.autocrlf', 'false')
    writeFileSync(options.marketOutputPath, 'export const market = 1\r\n')
    const log = vi.fn()
    await buildWindowsSmokeInstaller({ ...options, log })

    expect(log).toHaveBeenCalledWith(expect.stringContaining('1\t1\tplugins/plugins/omnimux-market/lib/index.js'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ignoring end-of-line CR:\n(empty)'))
    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
      .resolves.toMatchObject({ generatedPlugins: { fileCount: 4, sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) } })
  })

  it('rejects prepared Market edits once staged', async () => {
    const options = fixture()
    writeFileSync(options.marketOutputPath, 'export const market = 2\n')
    options.git('add', options.marketOutputPath)

    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow(/omnimux-market\/lib\/index\.js/u)
    expect(options.build).not.toHaveBeenCalled()
  })

  it('rejects a source precheck from another Actions run attempt', async () => {
    const options = fixture()
    await expect(buildWindowsSmokeInstaller({ ...options, run: { ...options.run, attempt: '2' } }))
      .rejects.toThrow('requires a clean-source precheck for this run and commit')
    expect(options.build).not.toHaveBeenCalled()
  })

  it('withholds the receipt if the prepared Market bytes change during dist:win', async () => {
    const options = fixture()
    writeFileSync(options.marketOutputPath, 'export const market = 2\n')
    await expect(buildWindowsSmokeInstaller({
      ...options,
      build() {
        options.build()
        writeFileSync(options.marketOutputPath, 'export const market = 3\n')
      },
    })).rejects.toThrow('Generated plugin output changed during Windows packaging')
    expect(existsSync(options.receiptPath)).toBe(false)
  })

  it('rejects prepared Market bytes changed after the installer was built', async () => {
    const options = fixture()
    writeFileSync(options.marketOutputPath, 'export const market = 2\n')
    await buildWindowsSmokeInstaller(options)
    writeFileSync(options.marketOutputPath, 'export const market = 3\n')

    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
      .rejects.toThrow('Generated plugin SHA-256 differs from the Windows build receipt')
  })

  it('allows and fingerprints the three specific generated OmniMux files', async () => {
    const options = fixture()
    for (const path of options.omnimuxOutputPaths) writeFileSync(path, 'prepared Windows bytes\n')
    const log = vi.fn()
    await buildWindowsSmokeInstaller({ ...options, log })

    for (const path of options.omnimuxFilenames) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`plugins/plugins/omnimux/lib/${path}`))
    }
    await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
      .resolves.toMatchObject({ generatedPlugins: { fileCount: 4, sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) } })
    for (const path of options.omnimuxOutputPaths) {
      writeFileSync(path, 'replacement Windows bytes\n')
      await expect(verifyWindowsBuildReceipt(options.receiptPath, options.installer, options))
        .rejects.toThrow('Generated plugin SHA-256 differs from the Windows build receipt')
      writeFileSync(path, 'prepared Windows bytes\n')
    }
  })

  it('rejects a tracked sibling not emitted by the allowed OmniMux build paths', async () => {
    const options = fixture()
    writeFileSync(options.omnimuxSibling, 'unexpected modification\n')

    await expect(buildWindowsSmokeInstaller(options)).rejects.toThrow(/omnimux\/lib\/unrecognized-sibling\.js/u)
    expect(options.build).not.toHaveBeenCalled()
  })
})
