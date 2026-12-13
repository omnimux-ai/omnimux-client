/**
 * Find a Chromium-family browser already installed on this machine.
 *
 * Nothing is downloaded and nothing is bundled: the host either has a browser
 * the CDP client can drive, or the screenshot chain degrades to `no-browser`
 * and the import still answers (spec §4, L3).
 */
import { candidateChromePaths, locateChromeBrowser } from '../lib/host-kit.js'

/**
 * The ordered probe list for one platform. Pure: it reads the filesystem only
 * to expand the automation caches, and never throws when they are absent.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @param {{ homeDir?: string, arch?: string, pathDelimiter?: string }} [opts]
 * @returns {string[]}
 */
export function candidatePaths(env = process.env, platform = process.platform, opts = {}) {
  return candidateChromePaths(env, platform, opts)
}

/**
 * The first candidate that really is an executable file.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ platform?: string, homeDir?: string, arch?: string, pathDelimiter?: string, strictOverride?: boolean, isFile?: (path: string) => boolean, onWarning?: (err: unknown, target: string) => void }} [deps]
 * @returns {string | null}
 */
export function locateBrowser(env = process.env, deps = {}) {
  return locateChromeBrowser(env, { strictOverride: false, ...deps })
}
