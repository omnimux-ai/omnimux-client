#!/usr/bin/env node
/**
 * Bundle `@omnimux/client-shared/model-contracts` into self-contained
 * `<plugin>/lib/model-contracts.js` artifacts stamped with a deterministic
 * source digest banner (zero external runtime imports).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const CLIENT_SHARED_ROOT = resolve(here, '..')

// Keep sourceFiles aligned with omnimux/scripts/build-client.mjs so both Hub
// and Workflow emit byte-identical `lib/model-contracts.js` bundles.
export const MODEL_CONTRACTS_SOURCES = Object.freeze([
  'src/model-contracts.js',
  'src/model-contracts/aspect-geometry.js',
  'src/model-contracts/parameter-policy.js',
  'src/model-contracts/pricing-estimate.js',
  'src/model-contracts/reference-duration.js',
])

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
 * Compute deterministic LF-normalized SHA-256 over arbitrary `@omnimux/client-shared` source files.
 * @param {string} [clientSharedRoot]
 * @param {readonly string[]} [sourceFiles]
 * @returns {string}
 */
export function computeClientSharedDigest(
  clientSharedRoot = CLIENT_SHARED_ROOT,
  sourceFiles = MODEL_CONTRACTS_SOURCES,
) {
  const hash = createHash('sha256')
  for (const file of sourceFiles) {
    const posixFile = file.split(sep).join('/')
    const normalized = readFileSync(join(clientSharedRoot, file), 'utf8').replace(/\r\n/g, '\n')
    hash.update(posixFile).update('\0').update(normalized, 'utf8').update('\0')
  }
  return hash.digest('hex')
}

/**
 * Compute deterministic LF-normalized SHA-256 over `MODEL_CONTRACTS_SOURCES`.
 * @param {string} [clientSharedRoot]
 * @returns {string}
 */
export function computeModelContractsDigest(clientSharedRoot = CLIENT_SHARED_ROOT) {
  return computeClientSharedDigest(clientSharedRoot, MODEL_CONTRACTS_SOURCES)
}

/**
 * Compile a `@omnimux/client-shared` entry into a self-contained neutral ESM bundle.
 * @param {{
 *   clientSharedRoot?: string,
 *   entry?: string,
 *   sourceFiles?: readonly string[],
 *   outName?: string,
 *   esbuild?: typeof import('esbuild'),
 *   fallbackEsbuild?: typeof import('esbuild'),
 *   logLevel?: import('esbuild').LogLevel,
 * }} [opts]
 * @returns {Promise<{ sha256: string, code: string }>}
 */
export async function buildClientSharedBundle(opts = {}) {
  const clientSharedRoot = opts.clientSharedRoot ?? CLIENT_SHARED_ROOT
  const entry = opts.entry ?? 'src/model-contracts.js'
  const sourceFiles = opts.sourceFiles ?? MODEL_CONTRACTS_SOURCES
  const outName = opts.outName ?? 'model-contracts.js'
  const logLevel = opts.logLevel ?? 'silent'
  const esbuild = resolveEsbuild(clientSharedRoot, opts)
  const sha256 = computeClientSharedDigest(clientSharedRoot, sourceFiles)
  const result = await esbuild.build({
    absWorkingDir: clientSharedRoot,
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel,
    banner: { js: `// Generated from @omnimux/client-shared; source-sha256: ${sha256}` },
  })
  const hasExternalImports = Object.values(result.metafile?.outputs ?? {})
    .some((output) => (output.imports ?? []).length > 0)
  if (hasExternalImports) {
    throw new Error(`${outName} host bundle contains external runtime imports`)
  }
  const rawCode = result.outputFiles?.[0]?.text
  if (!rawCode) throw new Error(`esbuild produced no ${outName} host bundle output`)
  const code = rawCode.replace(/\r\n/g, '\n')
  return { sha256, code }
}

/**
 * Compile `@omnimux/client-shared/model-contracts` into a self-contained neutral ESM bundle.
 * @param {{ clientSharedRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild'), logLevel?: import('esbuild').LogLevel }} [opts]
 * @returns {Promise<{ sha256: string, code: string }>}
 */
export async function buildModelContractsBundle(opts = {}) {
  return buildClientSharedBundle({
    ...opts,
    entry: 'src/model-contracts.js',
    sourceFiles: MODEL_CONTRACTS_SOURCES,
    outName: 'model-contracts.js',
  })
}

/**
 * Build and write `<destinationDir>/lib/<outName>`.
 * @param {string} destinationDir
 * @param {{
 *   clientSharedRoot?: string,
 *   entry?: string,
 *   sourceFiles?: readonly string[],
 *   outName?: string,
 *   esbuild?: typeof import('esbuild'),
 *   fallbackEsbuild?: typeof import('esbuild'),
 *   logLevel?: import('esbuild').LogLevel,
 *   quiet?: boolean,
 * }} [opts]
 */
export async function writeClientSharedBundle(destinationDir, opts = {}) {
  const outName = opts.outName ?? 'model-contracts.js'
  const { sha256, code } = await buildClientSharedBundle({ ...opts, outName })
  const outFile = join(resolve(destinationDir), 'lib', outName)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, code, 'utf8')
  if (!opts.quiet) {
    console.log(`wrote ${outFile} (${Buffer.byteLength(code, 'utf8')} bytes, source-sha256=${sha256.slice(0, 12)})`)
  }
  return { outFile, sha256, code }
}

/**
 * Build and write `<destinationDir>/lib/model-contracts.js`.
 * @param {string} destinationDir
 * @param {{ clientSharedRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild'), logLevel?: import('esbuild').LogLevel, quiet?: boolean }} [opts]
 */
export async function writePluginModelContractsBundle(destinationDir, opts = {}) {
  return writeClientSharedBundle(destinationDir, {
    ...opts,
    entry: 'src/model-contracts.js',
    sourceFiles: MODEL_CONTRACTS_SOURCES,
    outName: 'model-contracts.js',
  })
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
