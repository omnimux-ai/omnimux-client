#!/usr/bin/env node
/**
 * scripts/verify-model-contract-bundles.mjs
 *
 * Enforce single-source-of-truth convergence for generative model contracts:
 * 1. Every plugin consuming `lib/generation-core.js` has build wiring, packaged
 *    access (files whitelist or pre-esbuild generation), and byte-parity with
 *    `@omnimux/generation-capabilities` (`source-sha256` banner).
 * 2. Every plugin consuming `lib/model-contracts.js` has build wiring, packaged
 *    access, and byte-parity with `@omnimux/client-shared/model-contracts`.
 * 3. Plugin `src/` directories cannot re-declare local copies of converged
 *    maps/helpers or re-introduce middle-dot BYOK badges.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GENERATION_CORE_ROOT,
  buildGenerationCoreBundle,
  discoverGenerationCoreConsumers,
} from '../packages/generation-capabilities/scripts/bundle.mjs'
import {
  CLIENT_SHARED_ROOT,
  buildModelContractsBundle,
  discoverModelContractsConsumers,
} from '../packages/client-shared/scripts/bundle-model-contracts.mjs'
import { stripJsComments } from './verify-dsw-tokens.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const defaultPluginsWorkspaceRoot = resolve(here, '..')

const BUILD_WIRING_SCRIPTS = ['scripts/build-client.mjs', 'scripts/build.mjs', 'scripts/build-host.mjs']

const TARGET_MODEL_CONTRACT_IDENTIFIERS =
  'LEGACY_OPERATION_MAP|BYOK_PROVIDER_DISPLAY_MAP|BRAND_NAME_MAP|MIME_ALIAS_MAP|ASPECT_RATIO_GEOMETRIES|IMAGE_QUALITY_POPOVER_LABELS|IMAGE_BACKGROUND_LABELS|DEFAULT_VIDEO_RESOLUTIONS|DEFAULT_VIDEO_RATIOS|sanitizePricing|sanitizeErrorPricing|formatPriceLabel|formatBillingLabel|formatPointsLabel|formatPriceChip|formatOptionLabel|formatConstraintOptionLabel|durationIsValid'
const CANDIDATE_PREFILTER_RE = new RegExp(`(?:${TARGET_MODEL_CONTRACT_IDENTIFIERS}|自备|\\\\u)`)

function resolveTransformEsbuild(workspaceRoot, injected) {
  if (injected && typeof injected.transformSync === 'function') return injected
  for (const manifest of [
    join(workspaceRoot, 'package.json'),
    resolve(here, '..', 'package.json'),
  ]) {
    if (!existsSync(manifest)) continue
    try {
      const mod = createRequire(manifest)('esbuild')
      if (mod && typeof mod.transformSync === 'function') return mod
    } catch {
      // try next root candidate
    }
  }
  return null
}

function loaderForPath(filePath) {
  if (filePath.endsWith('.tsx')) return 'tsx'
  if (filePath.endsWith('.ts')) return 'ts'
  if (filePath.endsWith('.jsx') || filePath.endsWith('.js')) return 'jsx'
  return 'js'
}

function normalizeSourceForScan(raw, filePath, esbuild) {
  if (!esbuild) return stripJsComments(raw)
  try {
    return esbuild.transformSync(raw, {
      loader: loaderForPath(filePath),
      format: 'esm',
      jsx: 'preserve',
      legalComments: 'none',
      charset: 'utf8',
    }).code
  } catch {
    return stripJsComments(raw)
  }
}

function buildDuplicateHelperRegex(namesPattern) {
  return new RegExp(
    `(?:\\bfunction\\s+${namesPattern}\\s*(?:<[^>]*>)?\\s*\\(|\\b(?:const|let|var)\\s+${namesPattern}\\s*(?::[^=\\n]*(?:=>[^=\\n]*)*)?=\\s*(?:async\\s*)?(?:<[^>]*>\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=>{\\n]*(?:=>[^=>{\\n]*)*)?=>|[A-Za-z_$][\\w$]*\\s*=>))`,
  )
}

const DUPLICATE_MODEL_CONTRACT_CONST_RE =
  /\b(?:export\s+)?(?:const|let|var)\s+(?:LEGACY_OPERATION_MAP|BYOK_PROVIDER_DISPLAY_MAP|BRAND_NAME_MAP|MIME_ALIAS_MAP)\s*(?::[^=\n]*(?:=>[^=\n]*)*)?=/
const DUPLICATE_MEDIA_PARAM_LITERAL_RE =
  /\b(?:export\s+)?(?:const|let|var)\s+(?:ASPECT_RATIO_GEOMETRIES|IMAGE_QUALITY_POPOVER_LABELS|IMAGE_BACKGROUND_LABELS|DEFAULT_VIDEO_RESOLUTIONS|DEFAULT_VIDEO_RATIOS)\s*(?::[^=\n]*)?=\s*(?:Object\.freeze\s*\(\s*)?[\[{]/
const DUPLICATE_MODEL_CONTRACT_HELPER_RE = buildDuplicateHelperRegex(
  '(?:sanitizePricing|sanitizeErrorPricing|formatPriceLabel|formatBillingLabel|formatPointsLabel|formatPriceChip|formatOptionLabel|formatConstraintOptionLabel)',
)
const DUPLICATE_DURATION_IS_VALID_RE = buildDuplicateHelperRegex('(?:durationIsValid)')
const FORBIDDEN_BYOK_DOT_BADGE_RE = /自备\s*API\s*Key\s*·\s*直连专线/

function scriptMatches(pluginDir, relScript, pattern) {
  const scriptPath = join(pluginDir, relScript)
  if (!existsSync(scriptPath)) return false
  return pattern.test(readFileSync(scriptPath, 'utf8'))
}

function buildScriptRunsGeneratorBeforeBundle(pluginDir, relScript, pattern) {
  const scriptPath = join(pluginDir, relScript)
  if (!existsSync(scriptPath)) return false
  const body = readFileSync(scriptPath, 'utf8')
    .replace(/^\s*import\b[^\n]*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
  const genMatch = pattern.exec(body)
  if (!genMatch) return false
  const bundleMatch = /\b(?:esbuild\.)?build\s*\(\s*\{/.exec(body)
  if (!bundleMatch) return true
  return genMatch.index < bundleMatch.index
}

function hasBuildWiring(pluginDir, manifest, pattern) {
  const buildScript = typeof manifest.scripts?.build === 'string' ? manifest.scripts.build : ''
  if (pattern.test(buildScript)) return true
  for (const relScript of BUILD_WIRING_SCRIPTS) {
    if (buildScript.includes(relScript) && scriptMatches(pluginDir, relScript, pattern)) {
      return true
    }
  }
  return false
}

function hasPackagedBundleAccess(pluginDir, manifest, relBundle, generatorCallRe) {
  const files = Array.isArray(manifest.files) ? manifest.files : []
  const isExcluded = files.some((item) => item === `!${relBundle}` || item === `!./${relBundle}`)
  const hasExplicit = files.some((item) => item === relBundle || item === `./${relBundle}`)
  const hasCompiledLibDir = files.some((item) => item === 'lib' || item === './lib' || item === 'lib/' || item === './lib/')
  if (!isExcluded && (hasExplicit || hasCompiledLibDir)) return true

  const buildScript = typeof manifest.scripts?.build === 'string' ? manifest.scripts.build : ''
  const normalizedMain = typeof manifest.main === 'string' ? manifest.main.replace(/^\.\//, '') : ''
  const hasDistMain = normalizedMain === 'dist/index.js'
  const hasDistFile = files.some((item) => ['dist/index.js', './dist/index.js', 'dist', './dist', 'dist/', './dist/'].includes(item))
  if (hasDistMain && hasDistFile && buildScriptRunsGeneratorBeforeBundle(pluginDir, 'scripts/build-host.mjs', generatorCallRe)) {
    return true
  }

  // Compiled browser/node plugins (e.g. omnimux-viewer) inline lib/generation-core.js via esbuild during build.
  const shipsCompiledArtifacts =
    !files.some((f) => f === 'src' || f === 'src/')
    && (files.includes('lib/client.js') || files.includes('./lib/client.js') || files.includes('lib/index.js') || files.includes('./lib/index.js'))
  if (shipsCompiledArtifacts) {
    for (const relScript of BUILD_WIRING_SCRIPTS) {
      if (buildScript.includes(relScript) && buildScriptRunsGeneratorBeforeBundle(pluginDir, relScript, generatorCallRe)) {
        return true
      }
    }
  }

  return false
}

function collectSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'openreel' || entry.name === 'dist' || entry.name === 'lib') continue
      collectSourceFiles(join(dir, entry.name), out)
      continue
    }
    if (!entry.isFile()) continue
    const name = entry.name
    if (name.endsWith('.d.ts') || /\.(?:test|spec)\.(?:c|m)?(?:js|ts)x?$/.test(name)) continue
    if (/\.(?:js|mjs|ts|tsx|jsx)$/.test(name)) {
      out.push(join(dir, name))
    }
  }
  return out
}

function verifyNoDuplicateModelContracts(pluginsWorkspaceRoot, problems, esbuild) {
  const pluginsRoot = join(pluginsWorkspaceRoot, 'plugins')
  const packagesRoot = join(pluginsWorkspaceRoot, 'packages')

  if (existsSync(pluginsRoot)) {
    for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const pluginDir = join(pluginsRoot, entry.name)
      const srcDir = join(pluginDir, 'src')
      for (const filePath of collectSourceFiles(srcDir)) {
        const raw = readFileSync(filePath, 'utf8')
        if (!CANDIDATE_PREFILTER_RE.test(raw)) continue
        const content = normalizeSourceForScan(raw, filePath, esbuild)
        const relPath = relative(pluginDir, filePath).split(sep).join('/')
        const repoRel = `${entry.name}/${relPath}`

        if (DUPLICATE_MODEL_CONTRACT_CONST_RE.test(content) || DUPLICATE_MEDIA_PARAM_LITERAL_RE.test(content)) {
          problems.push(`[${entry.name}] duplicate model-contract map declaration in ${relPath}: import from shared model-contracts or generation-core instead`)
        }
        if (DUPLICATE_MODEL_CONTRACT_HELPER_RE.test(content)) {
          problems.push(`[${entry.name}] duplicate model-contract helper in ${relPath}: import from lib/model-contracts.js or @omnimux/client-shared/model-contracts instead`)
        }
        if (
          DUPLICATE_DURATION_IS_VALID_RE.test(content)
          && repoRel !== 'omnimux-workflow/src/shared/validation/videoParamNormalization.ts'
        ) {
          problems.push(`[${entry.name}] duplicate durationIsValid helper in ${relPath}: reuse shared videoParamNormalization.ts / checkParameterMember instead`)
        }
        if (FORBIDDEN_BYOK_DOT_BADGE_RE.test(content)) {
          problems.push(`[${entry.name}] forbidden middle-dot BYOK badge in ${relPath}: use BYOK_DEFAULT_BADGE ('自备 API Key / 直连专线')`)
        }
      }
    }
  }

  if (existsSync(packagesRoot)) {
    for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const pkgDir = join(packagesRoot, entry.name)
      const srcDir = join(pkgDir, 'src')
      for (const filePath of collectSourceFiles(srcDir)) {
        const raw = readFileSync(filePath, 'utf8')
        if (!/(?:自备|\\u)/.test(raw)) continue
        const content = normalizeSourceForScan(raw, filePath, esbuild)
        const relPath = relative(pkgDir, filePath).split(sep).join('/')
        if (FORBIDDEN_BYOK_DOT_BADGE_RE.test(content)) {
          problems.push(`[packages/${entry.name}] forbidden middle-dot BYOK badge in ${relPath}: use slash separator`)
        }
      }
    }
  }
}

function verifyConsumers({
  pluginsRoot,
  consumers,
  relBundle,
  bannerPrefix,
  built,
  wiringRe,
  generatorCallRe,
  rebuildHint,
  pkgLabel,
  problems,
}) {
  const expectedBanner = `${bannerPrefix} ${built.sha256}`
  for (const pluginDir of consumers) {
    const name = relative(pluginsRoot, pluginDir)
    const manifestPath = join(pluginDir, 'package.json')
    let manifest
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (err) {
      problems.push(`[${name}] invalid package.json: ${err?.message}`)
      continue
    }
    if (!hasPackagedBundleAccess(pluginDir, manifest, relBundle, generatorCallRe)) {
      problems.push(`[${name}] package.json "files" or build script must ship/inline "${relBundle}"`)
    }
    if (!hasBuildWiring(pluginDir, manifest, wiringRe)) {
      problems.push(`[${name}] package.json "scripts.build" or build scripts must invoke ${pkgLabel} bundle`)
    }
    const bundlePath = join(pluginDir, relBundle)
    if (!existsSync(bundlePath)) {
      problems.push(`[${name}] missing ${relBundle} (run: ${rebuildHint})`)
      continue
    }
    const actual = readFileSync(bundlePath, 'utf8')
    if (!actual.startsWith(`${expectedBanner}\n`)) {
      problems.push(`[${name}] ${relBundle} banner does not match live ${pkgLabel} digest (${built.sha256.slice(0, 12)})`)
      continue
    }
    if (actual !== built.code) {
      problems.push(`[${name}] ${relBundle} bytes drift from live ${pkgLabel} build`)
    }
  }
}

/**
 * Verify all `@omnimux/generation-capabilities` and `@omnimux/client-shared/model-contracts`
 * consumers and scan for duplicated contract logic across `pluginsWorkspaceRoot`.
 * @param {{
 *   pluginsWorkspaceRoot?: string,
 *   generationCoreRoot?: string,
 *   clientSharedRoot?: string,
 *   esbuild?: typeof import('esbuild'),
 * }} [opts]
 */
export async function verifyModelContractBundles(opts = {}) {
  const workspaceRoot = opts.pluginsWorkspaceRoot ?? defaultPluginsWorkspaceRoot
  const generationCoreRoot = opts.generationCoreRoot ?? join(workspaceRoot, 'packages', 'generation-capabilities')
  const clientSharedRoot = opts.clientSharedRoot ?? join(workspaceRoot, 'packages', 'client-shared')
  const pluginsRoot = join(workspaceRoot, 'plugins')
  const problems = []

  const [builtGenerationCore, builtModelContracts] = await Promise.all([
    buildGenerationCoreBundle({ coreRoot: generationCoreRoot, esbuild: opts.esbuild }),
    buildModelContractsBundle({ clientSharedRoot, esbuild: opts.esbuild }),
  ])

  const generationCoreConsumers = discoverGenerationCoreConsumers(pluginsRoot)
  const modelContractsConsumers = discoverModelContractsConsumers(pluginsRoot)

  verifyNoDuplicateModelContracts(workspaceRoot, problems, resolveTransformEsbuild(workspaceRoot, opts.esbuild))

  verifyConsumers({
    pluginsRoot,
    consumers: generationCoreConsumers,
    relBundle: 'lib/generation-core.js',
    bannerPrefix: '// Generated from @omnimux/generation-capabilities; source-sha256:',
    built: builtGenerationCore,
    wiringRe: /writePluginGenerationCoreBundle|packages\/generation-capabilities\/scripts\/bundle\.mjs/,
    generatorCallRe: /(?:\bwritePluginGenerationCoreBundle\s*\(|packages\/generation-capabilities\/scripts\/bundle\.mjs)/,
    rebuildHint: 'corepack pnpm --dir plugins run build:generation-core',
    pkgLabel: '@omnimux/generation-capabilities',
    problems,
  })

  verifyConsumers({
    pluginsRoot,
    consumers: modelContractsConsumers,
    relBundle: 'lib/model-contracts.js',
    bannerPrefix: '// Generated from @omnimux/client-shared; source-sha256:',
    built: builtModelContracts,
    wiringRe: /writePluginModelContractsBundle|packages\/client-shared\/scripts\/bundle-model-contracts\.mjs|outName:\s*['"]model-contracts\.js['"]/,
    generatorCallRe: /(?:\bwritePluginModelContractsBundle\s*\(|packages\/client-shared\/scripts\/bundle-model-contracts\.mjs|outName:\s*['"]model-contracts\.js['"])/,
    rebuildHint: 'corepack pnpm --dir plugins run build:model-contracts',
    pkgLabel: '@omnimux/client-shared/model-contracts',
    problems,
  })

  return {
    ok: problems.length === 0,
    generationCoreSha256: builtGenerationCore.sha256,
    generationCoreConsumers: generationCoreConsumers.length,
    modelContractsSha256: builtModelContracts.sha256,
    modelContractsConsumers: modelContractsConsumers.length,
    problems,
  }
}

function isCliEntry() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isCliEntry()) {
  const res = await verifyModelContractBundles({
    generationCoreRoot: GENERATION_CORE_ROOT,
    clientSharedRoot: CLIENT_SHARED_ROOT,
  })
  if (!res.ok) {
    for (const problem of res.problems) console.error(`verify-model-contract-bundles: ${problem}`)
    process.exit(1)
  }
  console.log(
    `✅ verify-model-contract-bundles: generation-core=${res.generationCoreConsumers} (${res.generationCoreSha256.slice(0, 12)}), model-contracts=${res.modelContractsConsumers} (${res.modelContractsSha256.slice(0, 12)})`,
  )
}
