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
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HOST_KIT_ROOT,
  buildHostKitBundle,
  discoverHostKitConsumers,
} from '../packages/host-kit/scripts/bundle.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const defaultPluginsWorkspaceRoot = resolve(here, '..')

function buildDuplicateHelperRegex(namesPattern) {
  return new RegExp(
    `(?:\\bfunction\\s+${namesPattern}\\s*(?:<[^>]*>)?\\s*\\(|\\b(?:const|let|var)\\s+${namesPattern}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:<[^>]*>\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=>{}\\n]+)?=>|[A-Za-z_$][\\w$]*\\s*=>))`,
  )
}

const BUILD_WIRING_SCRIPTS = ['scripts/build-client.mjs', 'scripts/build.mjs', 'scripts/build-host.mjs']
const DUPLICATE_SSRF_HELPER_RE = buildDuplicateHelperRegex(
  '(?:expandIpv6Words|isBlockedIpv4|isBlockedIpv6|isPrivateIpv4|isPrivateIpv6|isSyntheticProxyIpv4|isAlternativeNumericIpv4|isAlternativeNumericIpv4Host|isPrivateOrLoopbackHost)',
)
const DUPLICATE_SKILL_HELPER_RE = buildDuplicateHelperRegex(
  '(?:resolvePhysicalDir|parseFrontmatterBoolean|parseInvocationPolicy|loadBundledSkills|registerBundledSkills)',
)
const DUPLICATE_HTTP_AUTH_HELPER_RE = buildDuplicateHelperRegex('(?:hostRequestRejection|requestRejection)')
const DUPLICATE_DSH_HOME_HELPER_RE = buildDuplicateHelperRegex('(?:resolveDshHome)')
const DUPLICATE_TOOL_HELPER_RE = buildDuplicateHelperRegex(
  '(?:objectParams|sanitizeLosslessJson|toLosslessJson|safeJsonOutput|requireConfirm)',
)
const DUPLICATE_SOCIAL_CDN_CONST_RE =
  /\b(?:export\s+)?(?:const|let|var)\s+(?:REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES|TIKTOK_SHOP_CDN_SUFFIXES)\s*(?::[^=]+)?=/
const DUPLICATE_SOCIAL_CDN_HELPER_RE = buildDuplicateHelperRegex(
  '(?:isReviewedSocialMediaCdnHost|isTikTokShopCdnHost|extractTikTokShopProductId|extractTikTokShopRegion)',
)
const DUPLICATE_SOCIAL_URL_HELPER_RE = buildDuplicateHelperRegex('(?:hostMatchesDomain|synthesizedPostUrl)')
const DUPLICATE_CHROME_CDP_HELPER_RE = buildDuplicateHelperRegex(
  '(?:cacheCandidates|cacheCandidatesAsync|bundleBinary|bundleBinaryPaths|candidateChromePaths|locateChromeBrowser|locateChromeBrowserAsync|buildHeadlessChromeArgs|parseDevToolsActivePort|readDevToolsActivePort|waitForDevToolsActivePort|createLoopbackCdpClient)',
)

function scriptInvokesHostKit(pluginDir, relScript) {
  const scriptPath = join(pluginDir, relScript)
  if (!existsSync(scriptPath)) return false
  return /writePluginHostKitBundle|packages\/host-kit\/scripts\/bundle\.mjs/.test(readFileSync(scriptPath, 'utf8'))
}

function buildHostRunsHostKitBeforeBundle(pluginDir) {
  const scriptPath = join(pluginDir, 'scripts', 'build-host.mjs')
  if (!existsSync(scriptPath)) return false
  const body = readFileSync(scriptPath, 'utf8').replace(/^\s*import\b[^\n]*$/gm, '')
  const hostKitMatch = /(?:\bwritePluginHostKitBundle\s*\(|packages\/host-kit\/scripts\/bundle\.mjs)/.exec(body)
  if (!hostKitMatch) return false
  const bundleMatch = /\besbuild\.build\s*\(|\bbuild\s*\(/.exec(body)
  if (!bundleMatch) return true
  return hostKitMatch.index < bundleMatch.index
}

function hasBuildWiring(pluginDir, manifest) {
  const buildScript = typeof manifest.scripts?.build === 'string' ? manifest.scripts.build : ''
  if (/packages\/host-kit\/scripts\/bundle\.mjs/.test(buildScript)) return true
  for (const relScript of BUILD_WIRING_SCRIPTS) {
    if (buildScript.includes(relScript) && scriptInvokesHostKit(pluginDir, relScript)) {
      return true
    }
  }
  return false
}

function hasPackagedHostKitAccess(pluginDir, manifest) {
  const files = Array.isArray(manifest.files) ? manifest.files : []
  const isHostKitExcluded = files.some((item) => item === '!lib/host-kit.js' || item === '!./lib/host-kit.js')
  const hasExplicitBundle = files.some((item) => item === 'lib/host-kit.js' || item === './lib/host-kit.js')
  const hasCompiledLibDir = files.some((item) => item === 'lib' || item === './lib' || item === 'lib/' || item === './lib/')
  if (!isHostKitExcluded && (hasExplicitBundle || hasCompiledLibDir)) return true

  const normalizedMain = typeof manifest.main === 'string' ? manifest.main.replace(/^\.\//, '') : ''
  const hasDistMain = normalizedMain === 'dist/index.js'
  const hasDistFile = files.some((item) => ['dist/index.js', './dist/index.js', 'dist', './dist', 'dist/', './dist/'].includes(item))
  return hasDistMain && hasDistFile && buildHostRunsHostKitBeforeBundle(pluginDir)
}

function collectPluginSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'openreel' || entry.name === 'dist' || entry.name === 'lib') continue
      collectPluginSourceFiles(join(dir, entry.name), out)
      continue
    }
    if (!entry.isFile()) continue
    const name = entry.name
    if (name.endsWith('.d.ts') || /\.(?:test|spec)\.(?:c|m)?(?:js|ts)x?$/.test(name)) continue
    if (/\.(?:js|mjs|ts)$/.test(name)) {
      out.push(join(dir, name))
    }
  }
  return out
}

function verifyNoDuplicateHostKitHelpers(pluginsRoot, consumerNames, problems) {
  if (!existsSync(pluginsRoot)) return
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const pluginDir = join(pluginsRoot, entry.name)
    const srcDir = join(pluginDir, 'src')
    const isConsumer = consumerNames.has(entry.name)
    for (const filePath of collectPluginSourceFiles(srcDir)) {
      const content = readFileSync(filePath, 'utf8')
      const relPath = relative(pluginDir, filePath).split(sep).join('/')
      if (DUPLICATE_SSRF_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate SSRF helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (DUPLICATE_SKILL_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate host-kit skill helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (isConsumer && DUPLICATE_HTTP_AUTH_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate HTTP auth helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (isConsumer && DUPLICATE_DSH_HOME_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate resolveDshHome helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (isConsumer && DUPLICATE_TOOL_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate host-kit tool helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (DUPLICATE_SOCIAL_CDN_CONST_RE.test(content) || DUPLICATE_SOCIAL_CDN_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate social CDN/Shop helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
      if (isConsumer && DUPLICATE_SOCIAL_URL_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate social URL helper in ${relPath}: import from dsh-ui-kit/social-platforms instead`)
      }
      if (DUPLICATE_CHROME_CDP_HELPER_RE.test(content)) {
        problems.push(`[${entry.name}] duplicate host-kit Chrome/CDP helper in ${relPath}: import from lib/host-kit.js (@omnimux/host-kit) instead`)
      }
    }
  }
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
  const consumerNames = new Set(consumers.map((dir) => relative(pluginsRoot, dir)))
  const expectedBanner = `// Generated from @omnimux/host-kit; source-sha256: ${sha256}`
  const problems = []

  verifyNoDuplicateHostKitHelpers(pluginsRoot, consumerNames, problems)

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
    if (!hasPackagedHostKitAccess(pluginDir, manifest)) {
      problems.push(`[${name}] package.json "files" must include "lib/host-kit.js" (or compiled "lib" / bundled "dist/index.js")`)
    }
    if (!hasBuildWiring(pluginDir, manifest)) {
      problems.push(`[${name}] package.json "scripts.build" or build scripts must invoke @omnimux/host-kit bundle`)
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
