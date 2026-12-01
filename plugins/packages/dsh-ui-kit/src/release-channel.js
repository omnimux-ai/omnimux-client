import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const VALID_CHANNELS = new Set(['development', 'production'])

function readMarkerChannel(filePath) {
  let raw
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    return 'production'
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 'production'
  }
  if (typeof parsed?.channel === 'string' && VALID_CHANNELS.has(parsed.channel)) {
    return parsed.channel
  }
  return 'production'
}

function collectMarkerPaths({ moduleUrl, home, dshHome }) {
  const candidates = []
  if (moduleUrl) {
    try {
      const moduleDir = dirname(fileURLToPath(moduleUrl))
      const packageRoot = moduleDir.endsWith('/src') || moduleDir.endsWith('\\src') || moduleDir.endsWith('/lib') || moduleDir.endsWith('\\lib')
        ? dirname(moduleDir)
        : moduleDir
      const packageParent = dirname(packageRoot)
      candidates.push(join(packageParent, 'omnimux', 'src', 'release-channel.json'))
      candidates.push(join(packageParent, '..', '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'))
    } catch {
      // Ignore malformed non-file URLs.
    }
  }
  const base = [home, dshHome, process.env.DSH_HOME].find(v => typeof v === 'string' && v.length > 0)
  if (base) {
    candidates.push(join(base, 'profiles', 'omnimux', '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json'))
    candidates.push(join(base, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src', 'release-channel.json'))
  }
  return [...new Set(candidates)]
}

/**
 * Resolve runtime release channel for Alpha plugins (`production` vs `development`).
 * Fail-closed: any `production` signal (explicit config, env, sibling or profile
 * `omnimux/src/release-channel.json`, or malformed marker file) wins immediately.
 * @param {{ moduleUrl?: string, config?: { releaseChannel?: unknown, home?: unknown, dshHome?: unknown } }} [options]
 * @returns {'production' | 'development'}
 */
export function resolvePluginReleaseChannel(options = {}) {
  const config = options.config ?? {}
  if (config.releaseChannel !== undefined && config.releaseChannel !== 'development') {
    return 'production'
  }
  if (process.env.OMNIMUX_RELEASE_CHANNEL !== undefined && process.env.OMNIMUX_RELEASE_CHANNEL !== 'development') {
    return 'production'
  }
  const resolved = []
  for (const filePath of collectMarkerPaths({ moduleUrl: options.moduleUrl, home: config.home, dshHome: config.dshHome })) {
    const channel = readMarkerChannel(filePath)
    if (channel === 'production') return 'production'
    if (channel) resolved.push(channel)
  }
  if (resolved.includes('development')) {
    return 'development'
  }
  if (config.releaseChannel === 'development' || process.env.OMNIMUX_RELEASE_CHANNEL === 'development') {
    return 'development'
  }
  return 'production'
}

/**
 * Return true when an Alpha plugin is running under production release channel and must remain inactive.
 * @param {{ moduleUrl?: string, config?: { releaseChannel?: unknown, home?: unknown, dshHome?: unknown } }} [options]
 * @returns {boolean}
 */
export function isProductionReleaseChannel(options = {}) {
  return resolvePluginReleaseChannel(options) === 'production'
}
