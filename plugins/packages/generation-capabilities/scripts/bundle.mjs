#!/usr/bin/env node
/**
 * Bundle `@omnimux/generation-capabilities` into self-contained
 * `<plugin>/lib/generation-core.js` artifacts stamped with a deterministic
 * source digest banner (zero external runtime imports).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const GENERATION_CORE_ROOT = resolve(here, '..')

export const GENERATION_CORE_SOURCES = Object.freeze([
  'package.json',
  'src/assets.js',
  'src/candidate.js',
  'src/codes.js',
  'src/index.js',
  'src/parameters.js',
  'src/projection.js',
  'src/units.js',
  'types/index.d.ts',
])

function loadEsbuild(coreRoot) {
  const candidates = [
    resolve(coreRoot, '..', '..', 'package.json'),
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

function resolveEsbuild(coreRoot, opts) {
  if (opts.esbuild) return opts.esbuild
  try {
    return loadEsbuild(coreRoot)
  } catch (error) {
    if (opts.fallbackEsbuild) return opts.fallbackEsbuild
    throw error
  }
}

/**
 * Compute deterministic LF-normalized SHA-256 across `@omnimux/generation-capabilities`
 * manifest, sources, and types (matching cross-platform package parity tests).
 * @param {string} [coreRoot]
 * @returns {string}
 */
export function computeGenerationCoreDigest(coreRoot = GENERATION_CORE_ROOT) {
  const hash = createHash('sha256')
  for (const file of GENERATION_CORE_SOURCES) {
    const posixFile = file.split(sep).join('/')
    const normalized = readFileSync(join(coreRoot, file), 'utf8').replace(/\r\n/g, '\n')
    hash.update(posixFile).update('\0').update(normalized, 'utf8').update('\0')
  }
  return hash.digest('hex')
}

/**
 * Compile `@omnimux/generation-capabilities` into a self-contained neutral ESM bundle.
 * @param {{ coreRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild') }} [opts]
 * @returns {Promise<{ sha256: string, code: string }>}
 */
export async function buildGenerationCoreBundle(opts = {}) {
  const coreRoot = opts.coreRoot ?? GENERATION_CORE_ROOT
  const esbuild = resolveEsbuild(coreRoot, opts)
  const sha256 = computeGenerationCoreDigest(coreRoot)
  const result = await esbuild.build({
    absWorkingDir: coreRoot,
    entryPoints: ['src/index.js'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'silent',
    banner: { js: `// Generated from @omnimux/generation-capabilities; source-sha256: ${sha256}` },
  })
  const hasExternalImports = Object.values(result.metafile?.outputs ?? {})
    .some((output) => (output.imports ?? []).length > 0)
  if (hasExternalImports) {
    throw new Error('generation core bundle contains external runtime imports')
  }
  const rawCode = result.outputFiles?.[0]?.text
  if (!rawCode) throw new Error('esbuild produced no generation core output')
  const code = rawCode.replace(/\r\n/g, '\n')
  return { sha256, code }
}

/**
 * Build and write `<destinationDir>/lib/generation-core.js`.
 * @param {string} destinationDir
 * @param {{ coreRoot?: string, esbuild?: typeof import('esbuild'), fallbackEsbuild?: typeof import('esbuild'), quiet?: boolean }} [opts]
 */
export async function writePluginGenerationCoreBundle(destinationDir, opts = {}) {
  const { sha256, code } = await buildGenerationCoreBundle(opts)
  const outFile = join(resolve(destinationDir), 'lib', 'generation-core.js')
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, code, 'utf8')
  if (!opts.quiet) {
    console.log(`wrote ${outFile} (${Buffer.byteLength(code, 'utf8')} bytes, source-sha256=${sha256.slice(0, 12)})`)
  }
  return { outFile, sha256, code }
}

/**
 * Discover plugin directories under `pluginsRoot` consuming `lib/generation-core.js`.
 * @param {string} [pluginsRoot]
 * @returns {string[]}
 */
export function discoverGenerationCoreConsumers(pluginsRoot = resolve(GENERATION_CORE_ROOT, '..', '..', 'plugins')) {
  if (!existsSync(pluginsRoot)) return []
  const consumers = []
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const pluginDir = join(pluginsRoot, entry.name)
    const manifestPath = join(pluginDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    let includesBundle = existsSync(join(pluginDir, 'lib', 'generation-core.js'))
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const files = Array.isArray(manifest.files) ? manifest.files : []
      if (files.some((f) => f === 'lib/generation-core.js' || f === './lib/generation-core.js')) {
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
    const pluginsRoot = resolve(GENERATION_CORE_ROOT, '..', '..', 'plugins')
    const consumers = discoverGenerationCoreConsumers(pluginsRoot)
    const built = await buildGenerationCoreBundle()
    for (const dir of consumers) {
      const outFile = join(dir, 'lib', 'generation-core.js')
      mkdirSync(dirname(outFile), { recursive: true })
      writeFileSync(outFile, built.code, 'utf8')
      if (!quiet) {
        console.log(`wrote ${relative(resolve(GENERATION_CORE_ROOT, '..', '..'), outFile)} (${Buffer.byteLength(built.code, 'utf8')} bytes)`)
      }
    }
    return
  }

  const targetDir = targets[0] ?? process.cwd()
  await writePluginGenerationCoreBundle(targetDir, { quiet })
}

if (isCliEntry()) {
  main().catch((error) => {
    console.error(`bundle-generation-core: ${error?.stack || error}`)
    process.exit(1)
  })
}
