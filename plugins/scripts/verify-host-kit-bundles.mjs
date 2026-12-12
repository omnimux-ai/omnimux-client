#!/usr/bin/env node
/**
 * scripts/verify-host-kit-bundles.mjs
 *
 * Ensures every plugin consuming `lib/host-kit.js`:
 *  1. Declares `"lib/host-kit.js"` in `package.json` `"files"`,
 *  2. Wires regeneration in either `scripts.build` or `scripts/build-client.mjs`, and
 *  3. Ships a `<plugin>/lib/host-kit.js` matching the live `@omnimux/host-kit`
 *     bundle byte-for-byte and source-sha256 digest.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HOST_KIT_ROOT,
  buildHostKitBundle,
  discoverHostKitConsumers,
} from '../packages/host-kit/scripts/bundle.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const defaultPluginsWorkspaceRoot = resolve(here, '..')

function hasBuildWiring(pluginDir, manifest) {
  const buildScript = typeof manifest.scripts?.build === 'string' ? manifest.scripts.build : ''
  if (/packages\/host-kit\/scripts\/bundle\.mjs/.test(buildScript)) return true
  const clientBuildPath = join(pluginDir, 'scripts', 'build-client.mjs')
  if (buildScript.includes('scripts/build-client.mjs') && existsSync(clientBuildPath)) {
    const clientBuild = readFileSync(clientBuildPath, 'utf8')
    return /writePluginHostKitBundle|packages\/host-kit\/scripts\/bundle\.mjs/.test(clientBuild)
  }
  return false
}

/**
 * Verify every `@omnimux/host-kit` bundled consumer in `pluginsWorkspaceRoot`.
 * @param {{ pluginsWorkspaceRoot?: string, hostKitRoot?: string, esbuild?: typeof import('esbuild') }} [opts]
 */
export async function verifyHostKitBundles(opts = {}) {
  const workspaceRoot = opts.pluginsWorkspaceRoot ?? defaultPluginsWorkspaceRoot
  const hostKitRoot = opts.hostKitRoot ?? join(workspaceRoot, 'packages', 'host-kit')
  const pluginsRoot = join(workspaceRoot, 'plugins')
  const { sha256, code } = await buildHostKitBundle({ hostKitRoot, esbuild: opts.esbuild })
  const consumers = discoverHostKitConsumers(pluginsRoot)
  const expectedBanner = `// Generated from @omnimux/host-kit; source-sha256: ${sha256}`
  const problems = []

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
    const files = Array.isArray(manifest.files) ? manifest.files : []
    if (!files.some((item) => item === 'lib/host-kit.js' || item === './lib/host-kit.js')) {
      problems.push(`[${name}] package.json "files" must include "lib/host-kit.js"`)
    }
    if (!hasBuildWiring(pluginDir, manifest)) {
      problems.push(`[${name}] package.json "scripts.build" or scripts/build-client.mjs must invoke @omnimux/host-kit bundle`)
    }
    const bundlePath = join(pluginDir, 'lib', 'host-kit.js')
    if (!existsSync(bundlePath)) {
      problems.push(`[${name}] missing lib/host-kit.js (run: corepack pnpm --dir plugins run build:host-kit)`)
      continue
    }
    const actual = readFileSync(bundlePath, 'utf8')
    if (!actual.startsWith(`${expectedBanner}\n`)) {
      problems.push(`[${name}] lib/host-kit.js banner does not match live @omnimux/host-kit digest (${sha256.slice(0, 12)})`)
      continue
    }
    if (actual !== code) {
      problems.push(`[${name}] lib/host-kit.js bytes drift from live @omnimux/host-kit build`)
    }
  }

  return { ok: problems.length === 0, sha256, consumerCount: consumers.length, problems }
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
  const res = await verifyHostKitBundles({ hostKitRoot: HOST_KIT_ROOT })
  if (!res.ok) {
    for (const problem of res.problems) console.error(`verify-host-kit-bundles: ${problem}`)
    process.exit(1)
  }
  console.log(`✅ verify-host-kit-bundles: ${res.consumerCount} consumer(s) match @omnimux/host-kit (${res.sha256.slice(0, 12)})`)
}
