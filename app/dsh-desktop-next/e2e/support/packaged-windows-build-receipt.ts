import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export interface PackagedSmokeSource {
  commit: string
  inputsSha256: string
  version: string
}

interface WindowsBuildReceipt {
  schemaVersion: 1
  source: PackagedSmokeSource
  artifact: { fileName: string; sha256: string }
}

const usage = 'Usage: packaged-windows-build-receipt.ts --expected-commit <SHA> --receipt <JSON>'
const sha256Pattern = /^[a-f0-9]{64}$/u
const diagnosticLimit = 12

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: repoRoot, encoding: 'utf8' })
}

function collectTrackedChanges(repoRoot: string, changes: string[], prefix = ''): void {
  // Git's --untracked-files=no does not exclude untracked files inside a submodule.
  const status = git(repoRoot, [
    'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=untracked',
  ])
  for (const entry of status.split('\0').filter(Boolean)) {
    if (changes.length >= diagnosticLimit) return
    const path = entry.slice(3)
    const safePath = path.split('/').every(segment => /^[a-z0-9_.+() -]+$/iu.test(segment) && segment !== '.' && segment !== '..')
    if (!safePath) {
      changes.push('<path omitted>')
      continue
    }
    changes.push(`${entry.slice(0, 2)} ${prefix}${path}`)
    const checkout = resolve(repoRoot, path)
    if (lstatSync(checkout, { throwIfNoEntry: false })?.isDirectory()
      && existsSync(resolve(checkout, '.git'))
      && git(repoRoot, ['ls-files', '--stage', '--', path]).startsWith('160000 ')) {
      collectTrackedChanges(checkout, changes, `${prefix}${path}/`)
    }
  }
}

/** Capture the same committed input fingerprint used by desktop acceptance. */
export function readPackagedSmokeSource(
  repoRoot: string,
  desktopRoot: string,
  { requireClean = false }: { requireClean?: boolean } = {},
): PackagedSmokeSource {
  const commit = git(repoRoot, ['rev-parse', '--verify', 'HEAD']).trim()
  if (requireClean) {
    const changes: string[] = []
    collectTrackedChanges(repoRoot, changes)
    if (changes.length > 0) {
      throw new Error(`Windows packaged smoke requires clean tracked source and submodules:\n${changes.join('\n')}`)
    }
  }
  const { version } = JSON.parse(readFileSync(resolve(desktopRoot, 'package.json'), 'utf8')) as { version: string }
  const verifier = realpathSync(resolve(repoRoot, 'app/scripts/verify-desktop-acceptance.mjs'))
  const inputs = JSON.parse(execFileSync(process.execPath, [verifier, '--print-inputs', commit], {
    cwd: repoRoot,
    encoding: 'utf8',
  })) as { commit: string; inputsSha256: string }
  if (inputs.commit !== commit || !sha256Pattern.test(inputs.inputsSha256)) {
    throw new Error('Packaging input fingerprint does not match the source checkout')
  }
  return { commit, inputsSha256: inputs.inputsSha256, version }
}

export async function hashPackagedArtifact(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function sameSource(actual: Partial<PackagedSmokeSource> | undefined, expected: PackagedSmokeSource): boolean {
  return actual?.commit === expected.commit && actual.inputsSha256 === expected.inputsSha256 && actual.version === expected.version
}

function expectedInstallerName(version: string): string {
  const name = `OmniMux-${version}-x64-Setup.exe`
  if (basename(name) !== name || !/^[a-z0-9.+-]+$/iu.test(name)) throw new Error('Invalid Windows installer name')
  return name
}

function assertInstallerFile(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size === 0) throw new Error('Expected a fresh, nonempty Windows installer file')
}

/** Record the installer produced by a single successful build on unchanged, clean tracked inputs. */
export async function buildWindowsSmokeInstaller(options: {
  repoRoot: string
  desktopRoot: string
  expectedCommit: string
  receiptPath: string
  build(): void
}): Promise<void> {
  const { repoRoot, desktopRoot, expectedCommit, receiptPath, build } = options
  const source = readPackagedSmokeSource(repoRoot, desktopRoot, { requireClean: true })
  if (source.commit !== expectedCommit) throw new Error('Before building Windows, the checkout must match the requested commit')
  const dist = resolve(desktopRoot, 'dist')
  if (lstatSync(dist, { throwIfNoEntry: false }) || lstatSync(receiptPath, { throwIfNoEntry: false })) {
    throw new Error('Windows packaged smoke requires an unused output directory and receipt path')
  }
  build()
  if (!sameSource(readPackagedSmokeSource(repoRoot, desktopRoot, { requireClean: true }), source)) {
    throw new Error('Windows package source changed during the build')
  }
  const fileName = expectedInstallerName(source.version)
  const installer = resolve(dist, fileName)
  assertInstallerFile(installer)
  const receipt: WindowsBuildReceipt = {
    schemaVersion: 1, source, artifact: { fileName, sha256: await hashPackagedArtifact(installer) },
  }
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' })
}

/** Check the recorded build identity and hash the exact installer before running NSIS. */
export async function verifyWindowsBuildReceipt(
  path: string,
  installer: string,
  source: PackagedSmokeSource,
): Promise<string> {
  const receipt = JSON.parse(readFileSync(path, 'utf8')) as Partial<WindowsBuildReceipt> | null
  if (receipt?.schemaVersion !== 1 || !sameSource(receipt.source, source)) {
    throw new Error('Windows installer build receipt does not match the clean source checkout')
  }
  const fileName = expectedInstallerName(source.version)
  if (receipt.artifact?.fileName !== fileName || basename(installer) !== fileName || !sha256Pattern.test(receipt.artifact.sha256)) {
    throw new Error('Windows installer build receipt does not name the expected artifact')
  }
  assertInstallerFile(installer)
  const hash = await hashPackagedArtifact(installer)
  if (hash !== receipt.artifact.sha256) throw new Error('Windows installer SHA-256 differs from its build receipt')
  return hash
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    'expected-commit': { type: 'string' },
    receipt: { type: 'string' },
  } })
  if (!values['expected-commit'] || !values.receipt) throw new Error(usage)
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows smoke builds require a native x64 Windows runner')
  const desktopRoot = resolve(import.meta.dirname, '../..')
  const repoRoot = resolve(desktopRoot, '../..')
  await buildWindowsSmokeInstaller({
    repoRoot, desktopRoot, expectedCommit: values['expected-commit'], receiptPath: resolve(values.receipt),
    build() {
      execFileSync(process.env.ComSpec ?? 'cmd.exe', [
        '/d', '/s', '/c', 'corepack yarn workspace dsh-desktop-next dist:win',
      ], {
        cwd: resolve(repoRoot, 'app'),
        env: { ...process.env, DSH_WINDOWS_REUSE_UNPACKED: '0' },
        stdio: 'inherit',
      })
    },
  })
}

const invokedPath = process.argv[1]
if (invokedPath && existsSync(invokedPath) && realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))) {
  try { await main() } catch (error) {
    console.error(error instanceof Error ? error.message : 'Windows smoke installer build failed')
    process.exitCode = 1
  }
}
