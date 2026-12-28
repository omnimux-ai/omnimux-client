#!/usr/bin/env node
/**
 * Verify a prepared desktop payload carries this repository's product plugins.
 *
 * The Next shell copies the `omnimux*` bundles from `plugins/plugins/*` (through the
 * `link:` specs in `app/dsh-desktop-next/package.json`) when it materializes
 * `app/dsh-desktop-next/.desktop-build/payload`. This check derives the expected
 * plugin set live from `app/dsh-desktop-next/package.json` (or an explicit `--lock`
 * receipt) and proves each package is the local one: version and main-entry bytes
 * match the checkout, no entry is a symbolic link, and `files` exclusions stayed
 * excluded.
 *
 * Usage:
 *   node scripts/verify-packaged-plugins.mjs [--payload <dir>] [--lock <file>] [--repo-root <dir>]
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { desktopPluginSpecs } from './desktop-plugin-specs.mjs'
import { verifyDesktopPluginLinks } from './bundle-lock.mjs'

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function findExcludedExtensionLeaks(rootDir, directory, extension) {
  const startDir = join(rootDir, directory)
  if (!existsSync(startDir)) return []
  const leaks = []
  const walk = (absDir, relPrefix) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const rel = `${relPrefix}/${entry.name}`
      const abs = join(absDir, entry.name)
      if (entry.isDirectory()) {
        walk(abs, rel)
      } else if (entry.name.endsWith(extension)) {
        leaks.push(rel)
      }
    }
  }
  walk(startDir, directory)
  return leaks
}

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function resolveExpectedPlugins(repoRoot, lockPath, specsOverride) {
  if (lockPath) {
    if (!existsSync(lockPath)) throw new Error(`no bundle receipt at ${lockPath}`)
    const desktopManifest = readJson(join(repoRoot, 'app', 'dsh-desktop-next', 'package.json'))
    const expectedNames = (specsOverride ?? desktopPluginSpecs(desktopManifest.dependencies)).map(([name]) => name).sort()
    const lock = readJson(lockPath)
    const plugins = lock.plugins
    if (!Array.isArray(plugins) || plugins.length !== expectedNames.length) {
      throw new Error(`bundle receipt must list ${expectedNames.length} plugins, found ${plugins?.length ?? 0}`)
    }
    const lockNames = plugins.map(plugin => plugin?.name).sort()
    if (lockNames.some((name, index) => name !== expectedNames[index])) {
      throw new Error(`bundle receipt plugin set [${lockNames.join(', ')}] does not match expected [${expectedNames.join(', ')}]`)
    }
    return plugins
  }
  return verifyDesktopPluginLinks(repoRoot, {
    specs: specsOverride,
    allowRootLock: true,
  })
}

/**
 * Verify a prepared desktop payload matches the local plugin checkout.
 * @param {{ repoRoot?: string, payloadRoot?: string, lockPath?: string, specs?: Array<[string, string]> }} [options]
 */
export function verifyPackagedPlugins(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT)
  const payloadRoot = resolve(options.payloadRoot ?? join(repoRoot, 'app', 'dsh-desktop-next', '.desktop-build', 'payload'))
  const lockPath = options.lockPath ? resolve(options.lockPath) : null
  if (!existsSync(payloadRoot)) throw new Error(`no prepared payload at ${payloadRoot}; run the packaging prebuild first`)
  const plugins = resolveExpectedPlugins(repoRoot, lockPath, options.specs)
  const modules = join(payloadRoot, 'node_modules')
  if (!existsSync(modules)) throw new Error(`payload has no node_modules: ${modules}`)

  const problems = []
  const verified = []
  for (const plugin of plugins) {
    const packagedDir = join(modules, plugin.name)
    const localDir = join(repoRoot, ...plugin.path.split('/'))
    if (!existsSync(join(packagedDir, 'package.json'))) {
      problems.push(`${plugin.name}: missing from the payload`)
      continue
    }
    if (lstatSync(packagedDir).isSymbolicLink()) {
      problems.push(`${plugin.name}: payload entry is a symbolic link`)
      continue
    }
    const packaged = readJson(join(packagedDir, 'package.json'))
    const local = readJson(join(localDir, 'package.json'))
    if (packaged.name !== plugin.name) problems.push(`${plugin.name}: packaged manifest names ${String(packaged.name)}`)
    if (packaged.version !== plugin.version) problems.push(`${plugin.name}: payload ${String(packaged.version)} != expected ${plugin.version}`)
    if (local.version !== plugin.version) problems.push(`${plugin.name}: expected ${plugin.version} != checkout ${String(local.version)}`)
    const main = local.main
    if (typeof main !== 'string' || main === '') {
      problems.push(`${plugin.name}: checkout manifest has no main entry`)
      continue
    }
    if (!existsSync(join(packagedDir, main))) {
      problems.push(`${plugin.name}: payload is missing main entry ${main}`)
      continue
    }
    if (!existsSync(join(localDir, main))) {
      problems.push(`${plugin.name}: checkout is missing built main entry ${main}; run the plugin build`)
      continue
    }
    if (digest(join(packagedDir, main)) !== digest(join(localDir, main))) {
      problems.push(`${plugin.name}: payload ${main} does not match the checkout`)
      continue
    }
    for (const pattern of local.files ?? []) {
      if (!pattern.startsWith('!')) continue
      const excluded = pattern.slice(1).replace(/^\.\//u, '')
      const nestedExtension = /^(.+)\/\*\*\/\*(\.[^/]+)$/u.exec(excluded)
      if (nestedExtension !== null) {
        const [, dir, ext] = nestedExtension
        for (const leak of findExcludedExtensionLeaks(packagedDir, dir, ext)) {
          problems.push(`${plugin.name}: excluded pattern ${excluded} matched ${leak}`)
        }
        continue
      }
      const stripped = excluded.replace(/\/(?:\*\*(?:\/\*)?)?$/u, '')
      if (existsSync(join(packagedDir, stripped))) problems.push(`${plugin.name}: excluded path ${excluded} was packaged`)
    }
    verified.push({ name: plugin.name, version: plugin.version, main })
  }
  return { ok: problems.length === 0, payloadRoot, verified, problems }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({
    options: {
      payload: { type: 'string' },
      lock: { type: 'string' },
      'repo-root': { type: 'string' },
    },
    allowPositionals: false,
  })
  try {
    const result = verifyPackagedPlugins({
      repoRoot: values['repo-root'],
      payloadRoot: values.payload,
      lockPath: values.lock,
    })
    for (const item of result.verified) {
      console.log(`  ok ${item.name}@${item.version} (${item.main})`)
    }
    if (!result.ok) {
      for (const problem of result.problems) console.error(`  !! ${problem}`)
      console.error(`verify-packaged-plugins: ${result.problems.length} packaged plugin check(s) failed`)
      process.exit(1)
    }
    console.log(`verify-packaged-plugins: OK — ${result.verified.length} plugins packaged from this repository (${result.payloadRoot})`)
  } catch (error) {
    console.error(`verify-packaged-plugins: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
