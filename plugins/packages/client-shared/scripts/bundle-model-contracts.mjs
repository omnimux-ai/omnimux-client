#!/usr/bin/env node
/**
 * Bundle `@omnimux/client-shared/model-contracts` into self-contained
 * `<plugin>/lib/model-contracts.js` artifacts stamped with a deterministic
 * source digest banner (zero external runtime imports).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const CLIENT_SHARED_ROOT = resolve(here, '..')

// Keep sourceFiles aligned with omnimux/scripts/build-client.mjs so both Hub
// and Workflow emit byte-identical `lib/model-contracts.js` bundles.
export const MODEL_CONTRACTS_SOURCES = Object.freeze(['src/model-contracts.js'])

function loadEsbuild(clientSharedRoot) {
  const candidates = [
    resolve(clientSharedRoot, '..', '..', 'package.json'),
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

function resolveEsbuild(clientSharedRoot, opts) {
  if (opts.esbuild) return opts.esbuild
  try {
    return loadEsbuild(clientSharedRoot)
  } catch (error) {
    if (opts.fallbackEsbuild) return opts.fallbackEsbuild
    throw error
  }
}

/**
 * Compute deterministic raw-byte SHA-256 over `MODEL_CONTRACTS_SOURCES`.
 * @param {string} [clientSharedRoot]
 * @returns {string}
 */
export function computeModelContractsDigest(clientSharedRoot = CLIENT_SHARED_ROOT) {
  const hash = createHash('sha256')
  for (const file of MODEL_CONTRACTS_SOURCES) {
    hash.update(file).update('\0').update(readFileSync(join(clientSharedRoot, file))).update('\0')
  }
  return hash.digest('hex')
}

/**
 * Compile `@omnimux/client-shared/model-contracts` into a self-contained neutral ESM bundle.
 * @param {{ clientSharedRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild') }} [opts]
 * @returns {Promise<{ sha256: string, code: string }>}
 */
export async function buildModelContractsBundle(opts = {}) {
  const clientSharedRoot = opts.clientSharedRoot ?? CLIENT_SHARED_ROOT
  const esbuild = resolveEsbuild(clientSharedRoot, opts)
  const sha256 = computeModelContractsDigest(clientSharedRoot)
  const result = await esbuild.build({
    absWorkingDir: clientSharedRoot,
    entryPoints: ['src/model-contracts.js'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'silent',
    banner: { js: `// Generated from @omnimux/client-shared; source-sha256: ${sha256}` },
  })
  const hasExternalImports = Object.values(result.metafile?.outputs ?? {})
    .some((output) => (output.imports ?? []).length > 0)
  if (hasExternalImports) {
    throw new Error('model-contracts host bundle contains external runtime imports')
  }
  const code = result.outputFiles?.[0]?.text
  if (!code) throw new Error('esbuild produced no model-contracts host bundle output')
  return { sha256, code }
}

/**
 * Build and write `<destinationDir>/lib/model-contracts.js`.
 * @param {string} destinationDir
 * @param {{ clientSharedRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild'), quiet?: boolean }} [opts]
 */
export async function writePluginModelContractsBundle(destinationDir, opts = {}) {
  const { sha256, code } = await buildModelContractsBundle(opts)
  const outFile = join(resolve(destinationDir), 'lib', 'model-contracts.js')
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, code, 'utf8')
  if (!opts.quiet) {
    console.log(`wrote ${outFile} (${Buffer.byteLength(code, 'utf8')} bytes, source-sha256=${sha256.slice(0, 12)})`)
  }
  return { outFile, sha256, code }
}

/**
 * Discover plugin directories under `pluginsRoot` consuming `lib/model-contracts.js`.
 * @param {string} [pluginsRoot]
 * @returns {string[]}
 */
export function discoverModelContractsConsumers(pluginsRoot = resolve(CLIENT_SHARED_ROOT, '..', '..', 'plugins')) {
  if (!existsSync(pluginsRoot)) return []
  const consumers = []
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const pluginDir = join(pluginsRoot, entry.name)
    const manifestPath = join(pluginDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    let includesBundle = existsSync(join(pluginDir, 'lib', 'model-contracts.js'))
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const files = Array.isArray(manifest.files) ? manifest.files : []
      if (files.some((f) => f === 'lib/model-contracts.js' || f === './lib/model-contracts.js')) {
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
    const pluginsRoot = resolve(CLIENT_SHARED_ROOT, '..', '..', 'plugins')
    const consumers = discoverModelContractsConsumers(pluginsRoot)
    const built = await buildModelContractsBundle()
    for (const dir of consumers) {
      const outFile = join(dir, 'lib', 'model-contracts.js')
      mkdirSync(dirname(outFile), { recursive: true })
      writeFileSync(outFile, built.code, 'utf8')
      if (!quiet) {
        console.log(`wrote ${relative(resolve(CLIENT_SHARED_ROOT, '..', '..'), outFile)} (${Buffer.byteLength(built.code, 'utf8')} bytes)`)
      }
    }
    return
  }

  const targetDir = targets[0] ?? process.cwd()
  await writePluginModelContractsBundle(targetDir, { quiet })
}

if (isCliEntry()) {
  main().catch((error) => {
    console.error(`bundle-model-contracts: ${error?.stack || error}`)
    process.exit(1)
  })
}
