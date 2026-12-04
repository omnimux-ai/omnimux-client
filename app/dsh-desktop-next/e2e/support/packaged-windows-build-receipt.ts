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

type WindowsSmokeRun = { id: string; attempt: string }
type Checkout = { repoRoot: string; desktopRoot: string }
export type GeneratedPlugins = { fileCount: number; sha256: string }

interface WindowsSourcePrecheck {
  schemaVersion: 1
  run: WindowsSmokeRun
  source: PackagedSmokeSource
}

interface WindowsBuildReceipt {
  schemaVersion: 3
  precheck: WindowsSourcePrecheck
  generatedPlugins: GeneratedPlugins
  artifact: { fileName: string; sha256: string }
}

const usage = 'Usage: packaged-windows-build-receipt.ts --expected-commit <SHA> --precheck <JSON> [--receipt <JSON>]'
const sha256Pattern = /^[a-f0-9]{64}$/u
const diagnosticLimit = 12
const marketOutput = 'plugins/plugins/omnimux-market/lib/'
// Other platform-generated files emitted by OmniMux build-client and build-media-inspect.
const omnimuxOutputs = [
  'plugins/plugins/omnimux/lib/generation-core.js',
  'plugins/plugins/omnimux/lib/mediabunny-LICENSE.txt',
  'plugins/plugins/omnimux/lib/video-inspect.js',
]
const generatedPluginPathspecs = [marketOutput, ...omnimuxOutputs]

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: repoRoot, encoding: 'utf8' })
}

function trackedStatus(repoRoot: string): string[] {
  // Git's --untracked-files=no does not exclude untracked files inside a submodule.
  return git(repoRoot, [
    'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=untracked',
  ]).split('\0').filter(Boolean)
}

function safeRelativePath(path: string): boolean {
  return path.split('/').every(segment => /^[a-z0-9_.+() -]+$/iu.test(segment) && segment !== '.' && segment !== '..')
}

function collectTrackedChanges(repoRoot: string, status: string[], changes: string[], prefix = ''): void {
  for (const entry of status) {
    if (changes.length >= diagnosticLimit) return
    const path = entry.slice(3)
    if (!safeRelativePath(path)) {
      changes.push('<path omitted>')
      continue
    }
    changes.push(`${entry.slice(0, 2)} ${prefix}${path}`)
    const checkout = resolve(repoRoot, path)
    if (lstatSync(checkout, { throwIfNoEntry: false })?.isDirectory()
      && existsSync(resolve(checkout, '.git'))
      && git(repoRoot, ['ls-files', '--stage', '--', path]).startsWith('160000 ')) {
      collectTrackedChanges(checkout, trackedStatus(checkout), changes, `${prefix}${path}/`)
    }
  }
}

function isGeneratedPluginPath(path: string): boolean {
  return safeRelativePath(path) && (path.startsWith(marketOutput) || omnimuxOutputs.includes(path))
}

function acceptsGeneratedPluginChange(entry: string): boolean {
  const path = entry.slice(3)
  return entry.startsWith(' M ') && isGeneratedPluginPath(path)
}

function assertTrackedSource(repoRoot: string, { allowGeneratedPlugins = false } = {}): string[] {
  const status = trackedStatus(repoRoot)
  const rejected = allowGeneratedPlugins ? status.filter(entry => !acceptsGeneratedPluginChange(entry)) : status
  if (rejected.length > 0) {
    const changes: string[] = []
    collectTrackedChanges(repoRoot, rejected, changes)
    throw new Error(`Windows packaged smoke requires clean tracked source and submodules:\n${changes.join('\n')}`)
  }
  return status
}

/** Capture the same committed input fingerprint used by desktop acceptance. */
export function readPackagedSmokeSource(
  repoRoot: string,
  desktopRoot: string,
  { requireClean = false }: { requireClean?: boolean } = {},
): PackagedSmokeSource {
  const commit = git(repoRoot, ['rev-parse', '--verify', 'HEAD']).trim()
  if (requireClean) assertTrackedSource(repoRoot)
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

export function currentWindowsSmokeRun(): WindowsSmokeRun {
  const id = process.env.GITHUB_RUN_ID ?? ''
  const attempt = process.env.GITHUB_RUN_ATTEMPT ?? ''
  if (!/^[1-9]\d*$/u.test(id) || !/^[1-9]\d*$/u.test(attempt)) {
    throw new Error('Windows packaged smoke requires a GitHub Actions run and attempt')
  }
  return { id, attempt }
}

function matchesPrecheck(
  precheck: Partial<WindowsSourcePrecheck> | null | undefined,
  run: WindowsSmokeRun,
  source: PackagedSmokeSource,
): precheck is WindowsSourcePrecheck {
  return precheck?.schemaVersion === 1 && precheck.run?.id === run.id
    && precheck.run.attempt === run.attempt && sameSource(precheck.source, source)
}

/** Record a clean checkout before dependency preparation generates the tracked plugin outputs. */
export function recordWindowsSourcePrecheck(options: Checkout & {
  run: WindowsSmokeRun
  expectedCommit: string
  precheckPath: string
}): void {
  const { repoRoot, desktopRoot, run, expectedCommit, precheckPath } = options
  const source = readPackagedSmokeSource(repoRoot, desktopRoot, { requireClean: true })
  if (source.commit !== expectedCommit) throw new Error('Before Windows dependency preparation, the checkout must match the requested commit')
  const precheck: WindowsSourcePrecheck = { schemaVersion: 1, run, source }
  writeFileSync(precheckPath, `${JSON.stringify(precheck, null, 2)}\n`, { flag: 'wx' })
}

async function fingerprintGeneratedPlugins(repoRoot: string): Promise<GeneratedPlugins> {
  const root = realpathSync(repoRoot)
  const files = git(root, ['ls-files', '-z', '--', ...generatedPluginPathspecs]).split('\0').filter(Boolean).sort()
  if (!files.some(file => file.startsWith(marketOutput)) || !omnimuxOutputs.every(file => files.includes(file))) {
    throw new Error('Expected tracked plugin build outputs')
  }
  const hash = createHash('sha256')
  for (const file of files) {
    const path = resolve(root, file)
    if (!isGeneratedPluginPath(file) || realpathSync(path) !== path || !lstatSync(path).isFile()) {
      throw new Error('Expected regular tracked plugin build outputs in the checkout')
    }
    hash.update(JSON.stringify([file, await hashPackagedArtifact(path)])).update('\n')
  }
  return { fileCount: files.length, sha256: hash.digest('hex') }
}

function sameGeneratedPlugins(actual: Partial<GeneratedPlugins> | undefined, expected: GeneratedPlugins): boolean {
  return actual?.fileCount === expected.fileCount && actual.sha256 === expected.sha256
}

function generatedPluginNumstat(repoRoot: string, ignoreCarriageReturn: boolean): string[] {
  const numstat = git(repoRoot, [
    'diff', '--numstat', '-z', '--no-ext-diff', '--no-renames',
    ...(ignoreCarriageReturn ? ['--ignore-cr-at-eol'] : []), '--', ...generatedPluginPathspecs,
  ])
  return numstat.split('\0').filter(Boolean).flatMap(row => {
    const [added, removed, path] = row.split('\t')
    if (path && isGeneratedPluginPath(path)
      && /^(?:\d+|-)$/u.test(added ?? '') && /^(?:\d+|-)$/u.test(removed ?? '')) {
      return [`${added}\t${removed}\t${path}`]
    }
    return []
  })
}

/** Record the installer produced by one build using the prechecked commit and prepared plugin bytes. */
export async function buildWindowsSmokeInstaller(options: Checkout & {
  run: WindowsSmokeRun
  expectedCommit: string
  precheckPath: string
  receiptPath: string
  build(): void
  log?: (line: string) => void
}): Promise<void> {
  const { repoRoot, desktopRoot, run, expectedCommit, precheckPath, receiptPath, build, log } = options
  const changed = assertTrackedSource(repoRoot, { allowGeneratedPlugins: true })
  const source = readPackagedSmokeSource(repoRoot, desktopRoot)
  if (source.commit !== expectedCommit) throw new Error('Before building Windows, the checkout must match the requested commit')
  const precheck = JSON.parse(readFileSync(precheckPath, 'utf8')) as Partial<WindowsSourcePrecheck> | null
  if (!matchesPrecheck(precheck, run, source)) {
    throw new Error('Windows installer build requires a clean-source precheck for this run and commit')
  }
  const dist = resolve(desktopRoot, 'dist')
  if (lstatSync(dist, { throwIfNoEntry: false }) || lstatSync(receiptPath, { throwIfNoEntry: false })) {
    throw new Error('Windows packaged smoke requires an unused output directory and receipt path')
  }
  if (changed.length > 0 && log) {
    log(`Generated plugin Git numstat (added, removed, path):\n${generatedPluginNumstat(repoRoot, false).join('\n')}`)
    log(`Generated plugin Git numstat ignoring end-of-line CR:\n${generatedPluginNumstat(repoRoot, true).join('\n') || '(empty)'}`)
  }
  const generatedPlugins = await fingerprintGeneratedPlugins(repoRoot)
  build()
  assertTrackedSource(repoRoot, { allowGeneratedPlugins: true })
  if (!sameSource(readPackagedSmokeSource(repoRoot, desktopRoot), source)) {
    throw new Error('Windows package source changed during the build')
  }
  if (!sameGeneratedPlugins(await fingerprintGeneratedPlugins(repoRoot), generatedPlugins)) {
    throw new Error('Generated plugin output changed during Windows packaging')
  }
  const fileName = expectedInstallerName(source.version)
  const installer = resolve(dist, fileName)
  assertInstallerFile(installer)
  const receipt: WindowsBuildReceipt = {
    schemaVersion: 3, precheck, generatedPlugins, artifact: { fileName, sha256: await hashPackagedArtifact(installer) },
  }
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' })
}

/** Check the recorded build identity and hash the exact installer before running NSIS. */
export async function verifyWindowsBuildReceipt(
  path: string,
  installer: string,
  { repoRoot, desktopRoot, run }: Checkout & { run: WindowsSmokeRun },
): Promise<PackagedSmokeSource & { artifactSha256: string; generatedPlugins: GeneratedPlugins }> {
  assertTrackedSource(repoRoot, { allowGeneratedPlugins: true })
  const source = readPackagedSmokeSource(repoRoot, desktopRoot)
  const receipt = JSON.parse(readFileSync(path, 'utf8')) as Partial<WindowsBuildReceipt> | null
  if (receipt?.schemaVersion !== 3 || !matchesPrecheck(receipt.precheck, run, source)) {
    throw new Error('Windows installer build receipt does not match the prechecked run and source checkout')
  }
  const generatedPlugins = await fingerprintGeneratedPlugins(repoRoot)
  if (!sameGeneratedPlugins(receipt.generatedPlugins, generatedPlugins)) {
    throw new Error('Generated plugin SHA-256 differs from the Windows build receipt')
  }
  const fileName = expectedInstallerName(source.version)
  if (receipt.artifact?.fileName !== fileName || basename(installer) !== fileName || !sha256Pattern.test(receipt.artifact.sha256)) {
    throw new Error('Windows installer build receipt does not name the expected artifact')
  }
  assertInstallerFile(installer)
  const hash = await hashPackagedArtifact(installer)
  if (hash !== receipt.artifact.sha256) throw new Error('Windows installer SHA-256 differs from its build receipt')
  return { ...source, artifactSha256: hash, generatedPlugins }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    'expected-commit': { type: 'string' },
    precheck: { type: 'string' },
    receipt: { type: 'string' },
  } })
  if (!values['expected-commit'] || !values.precheck) throw new Error(usage)
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows smoke builds require a native x64 Windows runner')
  const desktopRoot = resolve(import.meta.dirname, '../..')
  const repoRoot = resolve(desktopRoot, '../..')
  const precheck = {
    repoRoot, desktopRoot, run: currentWindowsSmokeRun(),
    expectedCommit: values['expected-commit'], precheckPath: resolve(values.precheck),
  }
  if (!values.receipt) {
    recordWindowsSourcePrecheck(precheck)
    return
  }
  await buildWindowsSmokeInstaller({
    ...precheck, receiptPath: resolve(values.receipt), log: console.log,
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
