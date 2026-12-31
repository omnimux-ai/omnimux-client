#!/usr/bin/env node
/**
 * Read the plugin release tiers from their single source of truth.
 *
 * Before this module every consumer kept its own copy of "which plugins ship":
 * the Next preinstall list, the market index generator, and the plugin repo's
 * lifecycle registry all drifted independently. That drift is how a plugin ends
 * up preinstalled while the market hides it, or alpha while the app ships it.
 *
 * Every consumer imports from here. Adding a plugin to a tier is a one-file
 * change; forgetting a consumer is not possible because there is no second list
 * to forget.
 *
 * Tiers:
 *   infrastructure  always preinstalled, never marketable — the services every
 *                   other plugin registers against (the sidebar). Removing one
 *                   breaks the rest, so it is not an optional choice.
 *   preview         preinstalled and listed in the market
 *   beta            internal testing: bundled in the app (not preinstalled or marketed);
 *                   user-facing beta plugins stay visible/off-by-default in Plugin Center
 *                   with a beta name suffix, while headless beta sets listedByDefault=false
 *   alpha           local Dev R&D only: excluded from release app.asar, market index, and npm publish
 *   retired         no longer shipped; a stale reference must fail loudly
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TIERS_PATH = join(ROOT_DIR, 'config', 'plugin-tiers.json')

/** Tier names in shipping order. */
export const TIER_NAMES = ['infrastructure', 'preview', 'beta', 'alpha', 'retired']

/**
 * Read and validate the tier file.
 * @param {string} [path] - Override for tests.
 * @returns {{ infrastructure: string[], preview: string[], beta: string[], retired: string[] }}
 */
export function readPluginTiers(path = TIERS_PATH) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`cannot read the plugin tier config at ${path}: ${error.message}`)
  }
  const tiers = parsed?.tiers
  if (tiers === null || typeof tiers !== 'object') {
    throw new Error(`${path} must declare a "tiers" object`)
  }
  const result = {}
  for (const name of TIER_NAMES) {
    const value = tiers[name]
    if (!Array.isArray(value)) {
      throw new Error(`${path}: tiers.${name} must be an array`)
    }
    for (const entry of value) {
      if (typeof entry !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(entry)) {
        throw new Error(`${path}: tiers.${name} contains an invalid plugin name ${JSON.stringify(entry)}`)
      }
    }
    result[name] = [...value]
  }
  // A plugin in two tiers is a config bug, not a preference: the consumers would
  // disagree about it depending on iteration order.
  const seen = new Map()
  for (const name of TIER_NAMES) {
    for (const entry of result[name]) {
      const previous = seen.get(entry)
      if (previous !== undefined) {
        throw new Error(`${path}: ${entry} appears in both tiers.${previous} and tiers.${name}`)
      }
      seen.set(entry, name)
    }
  }
  return result
}

/**
 * Every plugin the shipped app preinstalls: infrastructure first, then preview.
 * @param {string} [path] - Override for tests.
 * @returns {string[]}
 */
export function preinstalledPlugins(path = TIERS_PATH) {
  const tiers = readPluginTiers(path)
  return [...tiers.infrastructure, ...tiers.preview]
}

/**
 * Plugins the market lists: the preview tier only.
 *
 * Infrastructure is deliberately absent — the sidebar is preinstalled and has no
 * installable market entry, so listing it would offer users a second copy of
 * something they already have.
 * @param {string} [path] - Override for tests.
 * @returns {string[]}
 */
export function marketablePlugins(path = TIERS_PATH) {
  return readPluginTiers(path).preview
}

/**
 * Local Dev R&D-only plugins that must never enter release bundles, market index, or npm.
 * @param {string} [path] - Override for tests.
 * @returns {string[]}
 */
export function devOnlyPlugins(path = TIERS_PATH) {
  return [...readPluginTiers(path).alpha]
}

/**
 * Plugins that must NOT be preinstalled or marketed.
 * @param {string} [path] - Override for tests.
 * @returns {string[]}
 */
export function withheldPlugins(path = TIERS_PATH) {
  const tiers = readPluginTiers(path)
  return [...tiers.beta, ...tiers.alpha, ...tiers.retired]
}

/**
 * The tier a plugin belongs to, or undefined when it is not declared.
 *
 * Undeclared is a failure mode worth surfacing: a plugin that ships without a
 * tier is exactly the drift this file exists to prevent.
 * @param {string} name - Plugin package name.
 * @param {string} [path] - Override for tests.
 * @returns {'infrastructure' | 'preview' | 'beta' | 'alpha' | 'retired' | undefined}
 */
export function tierOf(name, path = TIERS_PATH) {
  const tiers = readPluginTiers(path)
  for (const tier of TIER_NAMES) {
    if (tiers[tier].includes(name)) return tier
  }
  return undefined
}

/**
 * Validate cross-repo alignment between `app/config/plugin-tiers.json`,
 * `app/dsh-desktop-next/package.json`, `plugins/plugins/*`, and runtime
 * `plugins/plugins/omnimux/src/plugin-lifecycle.json`.
 * @param {{ repoRoot?: string, tiersPath?: string }} [options]
 * @returns {{ ok: boolean, problems: string[], tiers: Record<string, string[]> }}
 */
export function verifyPluginTierAlignment(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(ROOT_DIR, '..')
  const tiersPath = options.tiersPath ?? join(repoRoot, 'app', 'config', 'plugin-tiers.json')
  const tiers = readPluginTiers(tiersPath)
  const problems = []

  const desktopDir = join(repoRoot, 'app', 'dsh-desktop-next')
  const desktopPkgPath = join(desktopDir, 'package.json')
  const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'))
  const desktopDeps = new Set(Object.keys(desktopPkg.dependencies ?? {}))

  const workspaceManifests = new Map()
  const localPlugins = new Map()
  const scanWorkspaceGroup = (relGroup, recordAsLocal) => {
    const groupDir = join(repoRoot, ...relGroup)
    if (!existsSync(groupDir)) return
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const pkgDir = join(groupDir, entry.name)
      const pkgPath = join(pkgDir, 'package.json')
      if (!existsSync(pkgPath)) continue
      const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (recordAsLocal) localPlugins.set(entry.name, manifest)
      if (typeof manifest.name === 'string' && manifest.name) {
        workspaceManifests.set(manifest.name, { dir: pkgDir, manifest })
      }
    }
  }
  scanWorkspaceGroup(['plugins', 'plugins'], true)
  scanWorkspaceGroup(['plugins', 'packages'], false)
  scanWorkspaceGroup(['app'], false)

  const lifecyclePath = join(repoRoot, 'plugins', 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json')
  const lifecycle = existsSync(lifecyclePath) ? JSON.parse(readFileSync(lifecyclePath, 'utf8')) : {}

  const bundledExpected = new Set([...tiers.infrastructure, ...tiers.preview, ...tiers.beta])
  for (const name of bundledExpected) {
    if (!desktopDeps.has(name)) {
      problems.push(`${desktopPkgPath}: missing bundled dependency ${name} declared in plugin-tiers.json`)
    }
  }
  const inspectNonDevDeps = (manifest) => {
    const optionalPeers = manifest.peerDependenciesMeta ?? {}
    return [
      ...Object.entries(manifest.dependencies ?? {}),
      ...Object.entries(manifest.optionalDependencies ?? {}),
      ...Object.entries(manifest.peerDependencies ?? {}).filter(([dep]) => optionalPeers[dep]?.optional !== true),
    ]
  }
  for (const [name] of inspectNonDevDeps(desktopPkg)) {
    if (!name.startsWith('omnimux')) continue
    if (!bundledExpected.has(name)) {
      problems.push(`${desktopPkgPath}: unexpected production dependency ${name} outside infrastructure/preview/beta`)
    }
  }

  // Walk production closure (dependencies, optionalDependencies, non-optional peerDependencies)
  // across workspace manifests and installed node_modules so Alpha/retired cannot enter transitively.
  const forbiddenClosureTiers = new Map([
    ...tiers.alpha.map(name => [name, 'alpha']),
    ...tiers.retired.map(name => [name, 'retired']),
  ])
  const resolveDepPackages = (fromDir, depName, spec) => {
    const candidates = []
    const seenContexts = new Set()
    const pushIfNew = (dir, manifest) => {
      let realDir = dir
      try {
        realDir = realpathSync(dir)
      } catch {
        // Keep literal path if realpath is unavailable.
      }
      const contextKey = `${dir}=>${realDir}`
      if (seenContexts.has(contextKey)) return
      seenContexts.add(contextKey)
      candidates.push({ dir, realDir, contextKey, manifest })
    }
    if (typeof spec === 'string' && (spec.startsWith('link:') || spec.startsWith('file:'))) {
      const rawTarget = spec.replace(/^(?:link:|file:)/u, '')
      const targetDir = resolve(fromDir, rawTarget)
      const pkgPath = join(targetDir, 'package.json')
      if (existsSync(pkgPath)) {
        pushIfNew(targetDir, JSON.parse(readFileSync(pkgPath, 'utf8')))
      }
    }
    const searchBases = [fromDir]
    try {
      const realFrom = realpathSync(fromDir)
      if (realFrom !== fromDir) searchBases.push(realFrom)
    } catch {
      // Keep original directory only.
    }
    for (const searchBase of searchBases) {
      for (let cursor = searchBase; ; cursor = dirname(cursor)) {
        const nmPkgPath = join(cursor, 'node_modules', depName, 'package.json')
        if (existsSync(nmPkgPath)) {
          pushIfNew(dirname(nmPkgPath), JSON.parse(readFileSync(nmPkgPath, 'utf8')))
          break
        }
        if (cursor === repoRoot || cursor === dirname(cursor)) break
      }
    }
    const workspacePkg = workspaceManifests.get(depName)
    if (workspacePkg) {
      pushIfNew(workspacePkg.dir, workspacePkg.manifest)
    }
    return candidates
  }
  const desktopReal = realpathSync(desktopDir)
  const visitedContexts = new Set([`${desktopDir}=>${desktopReal}`])
  const queue = [{ dir: desktopDir, manifest: desktopPkg, chain: ['dsh-desktop-next'] }]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const [depName, spec] of inspectNonDevDeps(current.manifest)) {
      const forbiddenTier = forbiddenClosureTiers.get(depName)
      if (forbiddenTier) {
        problems.push(
          `production closure reaches tiers.${forbiddenTier} package ${depName} via ${[...current.chain, depName].join(' -> ')}`,
        )
        continue
      }
      for (const next of resolveDepPackages(current.dir, depName, spec)) {
        const pkgTier = forbiddenClosureTiers.get(next.manifest.name)
        if (pkgTier) {
          problems.push(
            `production closure reaches tiers.${pkgTier} package ${next.manifest.name} via ${[...current.chain, depName].join(' -> ')}`,
          )
          continue
        }
        if (visitedContexts.has(next.contextKey)) continue
        visitedContexts.add(next.contextKey)
        queue.push({ dir: next.dir, manifest: next.manifest, chain: [...current.chain, depName] })
      }
    }
  }

  const declaredLocal = new Set([...tiers.infrastructure, ...tiers.preview, ...tiers.beta, ...tiers.alpha])
  for (const dirName of localPlugins.keys()) {
    if (!declaredLocal.has(dirName)) {
      problems.push(`plugins/plugins/${dirName}: undeclared in app/config/plugin-tiers.json`)
    }
  }

  for (const name of tiers.infrastructure) {
    if (lifecycle[name]?.stage === 'alpha') {
      problems.push(`tiers.infrastructure plugin ${name} cannot be marked stage=alpha in plugin-lifecycle.json`)
    }
  }

  for (const name of tiers.preview) {
    if (!localPlugins.has(name)) {
      problems.push(`tiers.preview plugin ${name} is missing under plugins/plugins/${name}`)
    }
    if (lifecycle[name]?.stage === 'alpha') {
      problems.push(`tiers.preview plugin ${name} cannot be marked stage=alpha in plugin-lifecycle.json`)
    }
  }

  for (const name of tiers.beta) {
    const manifest = localPlugins.get(name)
    if (!manifest) {
      problems.push(`tiers.beta plugin ${name} is missing under plugins/plugins/${name}`)
      continue
    }
    if (manifest.dsh?.bundle?.listedByDefault !== false) {
      if (lifecycle[name]?.stage === 'alpha') {
        problems.push(`tiers.beta plugin ${name} listed by default cannot be marked stage=alpha in plugin-lifecycle.json`)
      }
      const pluginDir = join(repoRoot, 'plugins', 'plugins', name)
      for (const [lang, suffix] of [
        ['zh', '（内测版）'],
        ['en', ' (Beta)'],
      ]) {
        const localePath = join(pluginDir, 'locale', `${lang}.json`)
        let title
        try {
          title = JSON.parse(readFileSync(localePath, 'utf8'))?.meta?.title
        } catch {
          title = undefined
        }
        if (typeof title !== 'string' || !title.endsWith(suffix)) {
          problems.push(`tiers.beta plugin ${name} listed by default must end ${lang}.meta.title with ${JSON.stringify(suffix)}`)
        }
      }
    }
  }

  for (const name of tiers.alpha) {
    if (desktopDeps.has(name)) {
      problems.push(`tiers.alpha plugin ${name} must NOT be in app/dsh-desktop-next/package.json dependencies`)
    }
    const manifest = localPlugins.get(name)
    if (!manifest) {
      problems.push(`tiers.alpha plugin ${name} is missing under plugins/plugins/${name}`)
      continue
    }
    if (manifest.private !== true) {
      problems.push(`tiers.alpha plugin ${name} must set private=true in package.json`)
    }
    if (manifest.dsh?.bundle?.listedByDefault !== false) {
      problems.push(`tiers.alpha plugin ${name} must set dsh.bundle.listedByDefault=false`)
    }
    if (lifecycle[name]?.stage !== 'alpha') {
      problems.push(`tiers.alpha plugin ${name} must set stage=alpha in plugins/plugins/omnimux/src/plugin-lifecycle.json`)
    }
  }

  for (const name of tiers.retired) {
    if (desktopDeps.has(name)) {
      problems.push(`tiers.retired plugin ${name} must NOT be in app/dsh-desktop-next/package.json dependencies`)
    }
    if (localPlugins.has(name)) {
      problems.push(`tiers.retired plugin ${name} still exists under plugins/plugins/${name}`)
    }
  }

  return { ok: problems.length === 0, problems, tiers }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const report = verifyPluginTierAlignment()
    if (!report.ok) {
      for (const problem of report.problems) console.error(`plugin-tiers: ${problem}`)
      process.exitCode = 1
    } else {
      console.log(
        `plugin-tiers: OK (${report.tiers.infrastructure.length} infrastructure, ${report.tiers.preview.length} preview, ${report.tiers.beta.length} beta, ${report.tiers.alpha.length} alpha, ${report.tiers.retired.length} retired)`,
      )
    }
  }
}
