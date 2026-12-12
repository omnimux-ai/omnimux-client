import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const identityPath = resolve(appRoot, '../plugins/scripts/sidebar-support-identity.json')
const identity = JSON.parse(readFileSync(identityPath, 'utf8')) as {
  name: 'dsh-better-sidebar'
  version: string
  commit: string
  repository: string
  packageManager: string
  upstreamLockSha256: string
}
const patchPath = resolve(appRoot, 'patches', identity.name, identity.version, 'omnimux.patch')
const vendoredArchive = resolve(appRoot, 'vendor/better-sidebar', `${identity.name}-${identity.version}.tgz`)
const absoluteCssModule = /\\0dsh-css:(?:[\\/]|[A-Za-z]:)/u

export interface BuiltBetterSidebar {
  readonly tarballPath: string
  readonly packedRoot: string
}

export function buildPatchedBetterSidebar(workRoot: string): BuiltBetterSidebar {
  const sourceRoot = join(workRoot, 'source')
  const packRoot = join(workRoot, 'packed')
  mkdirSync(sourceRoot, { recursive: true })
  mkdirSync(packRoot, { recursive: true })

  run('git', ['init', '--quiet'], sourceRoot)
  run('git', ['config', 'core.autocrlf', 'false'], sourceRoot)
  run('git', ['remote', 'add', 'origin', identity.repository], sourceRoot)
  run('git', ['fetch', '--quiet', '--depth=1', 'origin', identity.commit], sourceRoot)
  run('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD'], sourceRoot)
  const actualCommit = run('git', ['rev-parse', 'HEAD'], sourceRoot).trim()
  if (actualCommit !== identity.commit) {
    throw new Error(`dsh-better-sidebar source mismatch: expected ${identity.commit}, got ${actualCommit}`)
  }
  if (sha256(join(sourceRoot, 'pnpm-lock.yaml')) !== identity.upstreamLockSha256) {
    throw new Error('dsh-better-sidebar lockfile differs from the pinned commit contract')
  }
  // The patch series may update the lockfile (a feature patch can add build
  // dependencies), so the manifest records the PINNED lock — the anchor
  // validated directly above — while `patchSha256` covers whatever the series
  // changed, lockfile included.
  const pinnedLockSha256 = identity.upstreamLockSha256
  const expectedPatchSha256 = sha256(patchPath)
  run('git', ['apply', '--check', patchPath], sourceRoot)
  run('git', ['apply', patchPath], sourceRoot)
  runCorepackPnpm(['install', '--frozen-lockfile', '--ignore-scripts'], sourceRoot)
  runCorepackPnpm(['run', 'build'], sourceRoot)
  writeBuildManifest(sourceRoot, expectedPatchSha256, pinnedLockSha256)
  runCorepackPnpm(['pack', '--config.ignore-scripts=true', '--pack-destination', '../packed'], sourceRoot)

  const tarballs = readdirSync(packRoot).filter(name => name.endsWith('.tgz'))
  if (tarballs.length !== 1) {
    throw new Error(`dsh-better-sidebar pack produced ${String(tarballs.length)} tarballs; expected exactly one`)
  }
  const tarballPath = realpathSync(join(packRoot, tarballs[0]!))
  const packedPackageRoot = unpackArchive(tarballPath, workRoot)
  verifyPackedSources(sourceRoot, packedPackageRoot)
  return { tarballPath, packedRoot: packedPackageRoot }
}

export function verifyInstalledBetterSidebar(installedRoot: string, packedRoot: string): void {
  for (const relativePath of listFiles(packedRoot)) {
    const expected = join(packedRoot, relativePath)
    const actual = join(installedRoot, relativePath)
    if (!existsSync(actual) || !readFileSync(actual).equals(readFileSync(expected))) {
      throw new Error(`staged dsh-better-sidebar differs from the packed build: ${relativePath}`)
    }
  }
  verifyBuildManifest(installedRoot)
}

function unpackArchive(tarball: string, workRoot: string): string {
  const extractedRoot = join(workRoot, 'packed-files')
  mkdirSync(extractedRoot)
  run('tar', ['-xzf', tarball, '-C', extractedRoot], workRoot)
  return join(extractedRoot, 'package')
}

function verifyPackedSources(sourceRoot: string, packedRoot: string): void {
  const packagedBuildFiles = listFiles(packedRoot)
    .filter(path => path.startsWith('src/') || path.startsWith('lib/') || path === 'omnimux-build.json')
  for (const relativePath of packagedBuildFiles) {
    const source = join(sourceRoot, relativePath)
    if (!existsSync(source) || !readFileSync(join(packedRoot, relativePath)).equals(readFileSync(source))) {
      throw new Error(`dsh-better-sidebar pack differs from the patched build: ${relativePath}`)
    }
  }
  verifyBuildManifest(packedRoot)
}

interface BuildManifest {
  readonly package: 'dsh-better-sidebar'
  readonly version: string
  readonly repository: string
  readonly commit: string
  readonly patchSha256: string
  readonly lockfileSha256: string
  readonly packageManager: string
  readonly node: string
  readonly files: Readonly<Record<string, string>>
}

function writeBuildManifest(sourceRoot: string, expectedPatchSha256: string, lockfileSha256: string): void {
  if (sha256(patchPath) !== expectedPatchSha256) {
    throw new Error('dsh-better-sidebar patch changed while the source was building')
  }
  const buildFiles = buildArtifactFiles(sourceRoot)
  const localRoots = new Set([sourceRoot, realpathSync(sourceRoot)])
  for (const path of buildFiles.filter(path => path.startsWith('lib/') && path.endsWith('.js'))) {
    const source = readFileSync(join(sourceRoot, path), 'utf8')
    for (const root of localRoots) {
      if (source.includes(root) || source.includes(root.split(sep).join('/'))) {
        throw new Error(`dsh-better-sidebar build embeds its checkout path in ${path}`)
      }
    }
  }
  const files = Object.fromEntries(buildFiles.map(path => [path, sha256(join(sourceRoot, path))]))
  const manifest: BuildManifest = {
    package: identity.name,
    version: identity.version,
    repository: identity.repository,
    commit: identity.commit,
    patchSha256: expectedPatchSha256,
    lockfileSha256,
    packageManager: identity.packageManager,
    node: process.version,
    files,
  }
  writeFileSync(join(sourceRoot, 'omnimux-build.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
}

function buildArtifactFiles(sourceRoot: string): string[] {
  const src = listFiles(join(sourceRoot, 'src')).map(path => `src/${path}`)
  const lib = listFiles(join(sourceRoot, 'lib'))
    .filter(path => !path.endsWith('.map'))
    .map(path => `lib/${path}`)
  return [...src, ...lib].sort()
}

function verifyBuildManifest(root: string): void {
  const manifest = JSON.parse(readFileSync(join(root, 'omnimux-build.json'), 'utf8')) as BuildManifest
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string }
  if (pkg.name !== identity.name
    || pkg.version !== identity.version
    || manifest.package !== identity.name
    || manifest.version !== identity.version
    || manifest.repository !== identity.repository
    || manifest.commit !== identity.commit
    || manifest.patchSha256 !== sha256(patchPath)
    || manifest.lockfileSha256 !== identity.upstreamLockSha256
    || manifest.packageManager !== identity.packageManager) {
    throw new Error('dsh-better-sidebar build provenance does not match the pinned contract')
  }
  const recordedFiles = Object.keys(manifest.files).sort()
  const actualFiles = buildArtifactFiles(root)
  for (const entry of ['lib/index.js', 'lib/client.js', 'lib/client-registry.js']) {
    if (!actualFiles.includes(entry)) throw new Error(`dsh-better-sidebar is missing the built runtime entry ${entry}`)
  }
  if (JSON.stringify(recordedFiles) !== JSON.stringify(actualFiles)) {
    throw new Error('dsh-better-sidebar build provenance file inventory mismatch')
  }
  for (const [path, expectedHash] of Object.entries(manifest.files)) {
    const contents = readFileSync(join(root, path))
    if (createHash('sha256').update(contents).digest('hex') !== expectedHash) {
      throw new Error(`dsh-better-sidebar build provenance hash mismatch: ${path}`)
    }
    if (path.startsWith('lib/') && path.endsWith('.js') && absoluteCssModule.test(contents.toString('utf8'))) {
      throw new Error(`dsh-better-sidebar has an absolute CSS module ID in ${path}`)
    }
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function listFiles(root: string): string[] {
  const files: string[] = []
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'))
    }
  }
  visit(root)
  return files.sort()
}

function runCorepackPnpm(args: readonly string[], cwd: string): string {
  const pnpmArgs = [identity.packageManager, ...args]
  if (process.platform !== 'win32') return run('corepack', pnpmArgs, cwd)
  return run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `corepack ${pnpmArgs.join(' ')}`], cwd)
}

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: 'true', npm_config_ignore_scripts: 'true' },
  })
  if (result.status === 0) return result.stdout ?? ''
  const status = result.status === null
    ? result.signal ?? result.error?.message ?? 'unknown'
    : String(result.status)
  throw new Error([
    `dsh-better-sidebar: ${command} ${args.join(' ')} failed (${status})`,
    result.error === undefined ? undefined : `error: ${result.error.message}`,
    `stdout:\n${result.stdout === '' ? '<empty>' : (result.stdout ?? '<empty>').trimEnd()}`,
    `stderr:\n${result.stderr === '' ? '<empty>' : (result.stderr ?? '<empty>').trimEnd()}`,
  ].filter(Boolean).join('\n'))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.argv[2]
  if (process.argv.length !== 3 || (mode !== '--write' && mode !== '--check' && mode !== '--check-installed')) {
    throw new Error('usage: node scripts/better-sidebar/build-patched-sidebar.mts <--write|--check|--check-installed>')
  }
  const desktopManifestPath = join(appRoot, 'dsh-desktop-next/package.json')
  const desktopManifest = JSON.parse(readFileSync(desktopManifestPath, 'utf8')) as { dependencies?: Record<string, string> }
  const archiveSpec = `file:../vendor/better-sidebar/${identity.name}-${identity.version}.tgz`
  if (desktopManifest.dependencies?.[identity.name] !== archiveSpec) {
    throw new Error(`dsh-desktop-next must use ${identity.name} from ${archiveSpec}`)
  }
  const workRoot = mkdtempSync(join(tmpdir(), 'omnimux-sidebar-'))
  try {
    if (mode === '--write') {
      const { tarballPath } = buildPatchedBetterSidebar(workRoot)
      mkdirSync(dirname(vendoredArchive), { recursive: true })
      copyFileSync(tarballPath, vendoredArchive)
    } else {
      const packedRoot = unpackArchive(vendoredArchive, workRoot)
      verifyBuildManifest(packedRoot)
      if (mode === '--check-installed') {
        const requireFromDesktop = createRequire(desktopManifestPath)
        const installed = dirname(requireFromDesktop.resolve(`${identity.name}/package.json`))
        verifyInstalledBetterSidebar(installed, packedRoot)
      }
    }
    const outcome = mode === '--write' ? 'archive built' : mode === '--check-installed' ? 'desktop installation verified' : 'archive verified'
    console.log(`dsh-better-sidebar ${identity.version} (${identity.commit.slice(0, 12)}): ${outcome}`)
  } finally {
    rmSync(workRoot, { recursive: true, force: true })
  }
}
