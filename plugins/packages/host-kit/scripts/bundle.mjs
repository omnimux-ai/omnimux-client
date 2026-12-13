#!/usr/bin/env node
/**
 * Bundle `@omnimux/host-kit` into self-contained `<plugin>/lib/host-kit.js` artifacts
 * stamped with a deterministic source digest banner (zero external npm imports).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const HOST_KIT_ROOT = resolve(here, '..')

function collectFiles(dir, prefix, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      collectFiles(join(dir, entry.name), `${prefix}/${entry.name}`, out)
    } else if (entry.isFile()) {
      out.push(`${prefix}/${entry.name}`)
    }
  }
  return out
}

function listDigestInputs(hostKitRoot) {
  const srcFiles = collectFiles(join(hostKitRoot, 'src'), 'src').filter((f) => f.endsWith('.js')).sort()
  const typeFiles = collectFiles(join(hostKitRoot, 'types'), 'types').filter((f) => f.endsWith('.d.ts')).sort()
  return ['package.json', ...srcFiles, ...typeFiles]
}

function loadEsbuild(hostKitRoot) {
  const candidates = [
    resolve(hostKitRoot, '..', '..', 'package.json'),
    resolve(here, '..', '..', '..', 'package.json'),
  ]
  for (const manifest of candidates) {
    if (!existsSync(manifest)) continue
    try {
      const req = createRequire(manifest)
      return req('esbuild')
    } catch {
      // try next root candidate
    }
  }
  const fallbackReq = createRequire(import.meta.url)
  return fallbackReq('esbuild')
}

function resolveEsbuild(hostKitRoot, opts) {
  if (opts.esbuild) return opts.esbuild
  try {
    return loadEsbuild(hostKitRoot)
  } catch (error) {
    if (opts.fallbackEsbuild) return opts.fallbackEsbuild
    throw error
  }
}

/**
 * Compute deterministic SHA-256 across `@omnimux/host-kit` manifest, sources, and types.
 * @param {string} [hostKitRoot]
 * @returns {string}
 */
export function computeHostKitDigest(hostKitRoot = HOST_KIT_ROOT) {
  const hash = createHash('sha256')
  for (const rel of listDigestInputs(hostKitRoot)) {
    const posixRel = rel.split(sep).join('/')
    const normalized = readFileSync(join(hostKitRoot, rel), 'utf8').replace(/\r\n/g, '\n')
    hash.update(posixRel).update('\0').update(normalized, 'utf8').update('\0')
  }
  return hash.digest('hex')
}

/**
 * Compile `@omnimux/host-kit` into a self-contained ESM bundle string.
 * @param {{ hostKitRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild') }} [opts]
 * @returns {Promise<{ sha256: string, code: string }>}
 */
export async function buildHostKitBundle(opts = {}) {
  const hostKitRoot = opts.hostKitRoot ?? HOST_KIT_ROOT
  const esbuild = resolveEsbuild(hostKitRoot, opts)
  const sha256 = computeHostKitDigest(hostKitRoot)
  const result = await esbuild.build({
    absWorkingDir: hostKitRoot,
    entryPoints: ['src/index.js'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    metafile: true,
    logLevel: 'silent',
    banner: { js: `// Generated from @omnimux/host-kit; source-sha256: ${sha256}` },
  })
  const nonBuiltinExternals = Object.values(result.metafile?.outputs ?? {})
    .flatMap((output) => output.imports ?? [])
    .filter((imp) => imp.external && !imp.path.startsWith('node:'))
  if (nonBuiltinExternals.length > 0) {
    throw new Error(`host-kit bundle contains non-builtin external imports: ${nonBuiltinExternals.map((i) => i.path).join(', ')}`)
  }
  const code = result.outputFiles?.[0]?.text
  if (!code) throw new Error('esbuild produced empty @omnimux/host-kit output')
  return { sha256, code }
}

/**
 * Build and write `<destinationDir>/lib/host-kit.js`.
 * Always writes unconditionally so output mtime refreshes for `verify-plugin-builds`.
 * @param {string} destinationDir
 * @param {{ hostKitRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild'), quiet?: boolean }} [opts]
 */
export async function writePluginHostKitBundle(destinationDir, opts = {}) {
  const { sha256, code } = await buildHostKitBundle(opts)
  const outFile = join(resolve(destinationDir), 'lib', 'host-kit.js')
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, code, 'utf8')
  if (!opts.quiet) {
    console.log(`wrote ${outFile} (${Buffer.byteLength(code, 'utf8')} bytes, source-sha256=${sha256.slice(0, 12)})`)
  }
  return { outFile, sha256, code }
}

/**
 * Discover plugin directories under `pluginsRoot` consuming `lib/host-kit.js`.
 * @param {string} [pluginsRoot]
 * @returns {string[]}
 */
export function discoverHostKitConsumers(pluginsRoot = resolve(HOST_KIT_ROOT, '..', '..', 'plugins')) {
  if (!existsSync(pluginsRoot)) return []
  const consumers = []
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const pluginDir = join(pluginsRoot, entry.name)
    const manifestPath = join(pluginDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    let includesBundle = existsSync(join(pluginDir, 'lib', 'host-kit.js'))
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const files = Array.isArray(manifest.files) ? manifest.files : []
      if (files.some((f) => f === 'lib/host-kit.js' || f === './lib/host-kit.js')) {
        includesBundle = true
      }
    } catch {
      // let caller handle invalid JSON if present
    }
    if (includesBundle) consumers.push(pluginDir)
  }
  return consumers.sort()
}

function isCliEntry() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

async function main() {
  const args = process.argv.slice(2)
  const quiet = args.includes('--quiet')
  const all = args.includes('--all')
  const targets = args.filter((a) => !a.startsWith('-'))

  if (all) {
    const pluginsRoot = resolve(HOST_KIT_ROOT, '..', '..', 'plugins')
    const consumers = discoverHostKitConsumers(pluginsRoot)
    const built = await buildHostKitBundle()
    for (const dir of consumers) {
      const outFile = join(dir, 'lib', 'host-kit.js')
      mkdirSync(dirname(outFile), { recursive: true })
      writeFileSync(outFile, built.code, 'utf8')
      if (!quiet) {
        console.log(`wrote ${relative(resolve(HOST_KIT_ROOT, '..', '..'), outFile)} (${Buffer.byteLength(built.code, 'utf8')} bytes)`)
      }
    }
    return
  }

  const targetDir = targets[0] ?? process.cwd()
  await writePluginHostKitBundle(targetDir, { quiet })
}

/**
 * Create an esbuild plugin that redirects sibling `./host-kit.js` imports inside
 * unbuilt plugin TS/JS sources directly to `@omnimux/host-kit` source.
 *
 * @param {{ hostKitRoot?: string, importerDir?: string }} [opts]
 */
export function createHostKitEsbuildPlugin(opts = {}) {
  const hostKitEntry = resolve(opts.hostKitRoot ?? HOST_KIT_ROOT, 'src', 'index.js')
  const importerPrefix = opts.importerDir ? `${resolve(opts.importerDir)}${sep}` : null
  return {
    name: 'omnimux-host-kit-source-resolver',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^\.\/host-kit\.js$/ }, (args) => {
        if (importerPrefix && (!args.importer || !resolve(args.importer).startsWith(importerPrefix))) {
          return null
        }
        return { path: hostKitEntry }
      })
    },
  }
}

if (isCliEntry()) {
  main().catch((error) => {
    console.error(`bundle-host-kit: ${error?.stack || error}`)
    process.exit(1)
  })
}
