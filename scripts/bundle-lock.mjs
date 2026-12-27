#!/usr/bin/env node
/**
 * Live verifier for the OmniMux desktop plugins resolved from this repository.
 *
 * The committed root `bundle.lock.json` file is retired because it created
 * spurious merge conflicts across unrelated parallel plugin PRs. This script
 * validates `app/dsh-desktop-next/package.json` against `plugins/plugins/*`
 * directly on disk and fails closed if the retired root `bundle.lock.json` is
 * reintroduced.
 *
 * Usage:
 *   node scripts/bundle-lock.mjs --check          # verify live links & absent root lock
 *   node scripts/bundle-lock.mjs --write <path>   # write a non-root receipt JSON
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { desktopPluginSpecs } from './desktop-plugin-specs.mjs'

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function resolvePluginEntry(repoRoot, name, spec) {
  const desktopDir = join(repoRoot, 'app', 'dsh-desktop-next')
  const pluginsRoot = join(repoRoot, 'plugins', 'plugins')
  if (typeof spec !== 'string' || (!spec.startsWith('link:') && !spec.startsWith('file:'))) {
    throw new Error(`${name} must use a local link:/file: spec, found ${JSON.stringify(spec)}`)
  }
  const target = resolve(desktopDir, spec.slice(spec.indexOf(':') + 1))
  const rel = relative(pluginsRoot, target)
  if (rel === '' || rel.startsWith('..') || rel.includes(`${sep}..${sep}`)) {
    throw new Error(`${name} resolves outside plugins/plugins: ${target}`)
  }
  const manifestFile = join(target, 'package.json')
  if (!existsSync(manifestFile)) {
    throw new Error(`${name} has no package.json at ${relative(repoRoot, target)}`)
  }
  const manifest = readJson(manifestFile)
  if (manifest.name !== name) {
    throw new Error(`${rel}: manifest name ${JSON.stringify(manifest.name)} does not match ${name}`)
  }
  if (typeof manifest.version !== 'string' || manifest.version === '') {
    throw new Error(`${rel}: manifest has no version`)
  }
  return {
    name,
    version: manifest.version,
    path: `plugins/plugins/${rel.split(sep).join('/')}`,
    spec,
    target,
  }
}

function gitTrackedFiles(repoRoot, directory) {
  const rel = relative(repoRoot, directory).split(sep).join('/')
  const result = spawnSync('git', ['-C', repoRoot, 'ls-files', '-z', '--', rel], { encoding: 'buffer' })
  if (result.error || result.status !== 0) return undefined
  return result.stdout.toString('utf8').split('\0').filter(Boolean).sort()
}

function contentHash(repoRoot, directory) {
  const hash = createHash('sha256')
  const files = gitTrackedFiles(repoRoot, directory)
  if (!files) throw new Error(`cannot list tracked files for ${relative(repoRoot, directory)}`)
  for (const file of files) {
    const path = join(repoRoot, file)
    const stats = lstatSync(path)
    hash.update(file)
    hash.update('\0')
    if (stats.isSymbolicLink()) {
      hash.update(`link:${readlinkSync(path)}`)
    } else if (stats.isDirectory()) {
      hash.update('directory')
    } else {
      hash.update(readFileSync(path))
    }
    hash.update('\0')
  }
  return `sha256:${hash.digest('hex')}`
}

/**
 * Verify that `bundle.lock.json` is absent from repo root and every desktop
 * `omnimux*` dependency resolves cleanly inside `plugins/plugins/*`.
 * @param {string} [repoRoot]
 * @param {{ specs?: Array<[string, string]>, allowRootLock?: boolean }} [options]
 * @returns {Array<{ name: string, version: string, path: string, spec: string }>}
 */
function hasRootLockEntry(rootLockPath) {
  try {
    lstatSync(rootLockPath)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

export function verifyDesktopPluginLinks(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const rootLockPath = join(repoRoot, 'bundle.lock.json')
  if (options.allowRootLock !== true && hasRootLockEntry(rootLockPath)) {
    throw new Error('bundle.lock.json is retired and must not exist at repository root; delete it')
  }
  const specs = options.specs ?? desktopPluginSpecs(readJson(join(repoRoot, 'app', 'dsh-desktop-next', 'package.json')).dependencies)
  return specs.map(([name, spec]) => {
    const { target: _target, ...entry } = resolvePluginEntry(repoRoot, name, spec)
    return entry
  })
}

/**
 * Build a live bundle receipt object with tracked-file SHA-256 hashes.
 * @param {string} [repoRoot]
 * @param {{ specs?: Array<[string, string]> }} [options]
 */
export function buildBundleManifest(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const plugins = verifyDesktopPluginLinks(repoRoot, options).map(entry => ({
    ...entry,
    contentHash: contentHash(repoRoot, join(repoRoot, ...entry.path.split('/'))),
  }))
  return {
    schemaVersion: 1,
    source: {
      repository: 'omnimux-ai/omnimux-client',
      pluginsRoot: 'plugins/plugins',
    },
    plugins,
  }
}

function parseWritePath(argv) {
  const idx = argv.indexOf('--write')
  if (idx === -1) return null
  const outPath = argv[idx + 1]
  if (!outPath || outPath.startsWith('-')) {
    throw new Error('--write requires a destination file path outside repository root bundle.lock.json')
  }
  return outPath
}

function main(argv = process.argv.slice(2)) {
  const writeArg = parseWritePath(argv)
  if (writeArg !== null) {
    const outPath = resolve(DEFAULT_REPO_ROOT, writeArg)
    if (outPath === join(DEFAULT_REPO_ROOT, 'bundle.lock.json')) {
      throw new Error('refusing to write retired root bundle.lock.json; choose a build output path instead')
    }
    const manifest = buildBundleManifest(DEFAULT_REPO_ROOT)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`bundle-lock: wrote receipt ${relative(DEFAULT_REPO_ROOT, outPath)} (${manifest.plugins.length} plugins)`)
    return
  }
  const plugins = verifyDesktopPluginLinks(DEFAULT_REPO_ROOT)
  console.log(`bundle-lock: OK — ${plugins.length} desktop plugins verified live`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main()
  } catch (error) {
    console.error(`bundle-lock: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
