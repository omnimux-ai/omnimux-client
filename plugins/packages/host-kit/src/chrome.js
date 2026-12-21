/**
 * Chromium-family browser discovery and headless launch-flag builders shared
 * across Node Host plugins.
 *
 * Sync and async discovery variants coexist intentionally: callers inside live
 * request/render loops use `locateChromeBrowserAsync` to avoid blocking the
 * event loop, while sync callers use `locateChromeBrowser`. Neither downloads
 * binaries.
 */
import { existsSync, readdirSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Override environment variables pinning an explicit Chrome/Chromium path. */
export const CHROME_OVERRIDE_ENV_VARS = Object.freeze([
  'OMNIMUX_CHROME_PATH',
  'CHROME_PATH',
  'CHROME_BIN',
])

/** macOS application bundle executables, ordered most preferred first. */
export const MAC_CHROME_BINARIES = Object.freeze([
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
])

/** Linux system Chrome/Chromium binary paths, ordered most preferred first. */
export const LINUX_CHROME_BINARIES = Object.freeze([
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
])

/** Windows installation paths relative to `PROGRAMFILES`, `PROGRAMFILES(X86)`, or `LOCALAPPDATA`. */
export const WINDOWS_CHROME_RELATIVE = Object.freeze([
  'Google/Chrome/Application/chrome.exe',
  'Google/Chrome Beta/Application/chrome.exe',
  'Chromium/Application/chrome.exe',
  'Microsoft/Edge/Application/msedge.exe',
])

/** Bare command names resolved against `PATH` (suffixed with `.exe` on `win32`). */
export const CHROME_PATH_COMMANDS = Object.freeze([
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'chrome',
])

function dedupeStrings(values) {
  const seen = new Set()
  const out = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

function collectOverrideCandidates(env) {
  const out = []
  for (const key of CHROME_OVERRIDE_ENV_VARS) {
    const value = String(env?.[key] ?? '').trim()
    if (value) out.push(value)
  }
  return out
}

function collectWindowsInstallCandidates(env) {
  const out = []
  for (const base of [
    env?.PROGRAMFILES,
    env?.['PROGRAMFILES(X86)'],
    env?.LOCALAPPDATA,
  ]) {
    const value = String(base ?? '').trim()
    if (!value) continue
    for (const rel of WINDOWS_CHROME_RELATIVE) {
      out.push(join(value, ...rel.split('/')))
    }
  }
  return out
}

function collectPathCandidates(env, platform, pathDelimiter) {
  const out = []
  const sepChar = pathDelimiter ?? (platform === 'win32' ? ';' : ':')
  const rawPath = String(env?.PATH ?? '')
  for (const command of CHROME_PATH_COMMANDS) {
    const binary = platform === 'win32' ? `${command}.exe` : command
    for (const dir of rawPath.split(sepChar)) {
      if (dir) out.push(join(dir, binary))
    }
  }
  return out
}

function bundleBinaryPaths(base, product, platform, arch = process.arch) {
  if (platform === 'darwin') {
    const archTags = arch === 'x64' ? ['mac-x64', 'mac-arm64'] : ['mac-arm64', 'mac-x64']
    const paths = []
    for (const tag of archTags) {
      if (product === 'chrome') {
        const app = 'Google Chrome for Testing'
        paths.push(join(base, `chrome-${tag}`, `${app}.app`, 'Contents', 'MacOS', app))
      } else {
        paths.push(join(base, `chrome-headless-shell-${tag}`, 'chrome-headless-shell.app', 'Contents', 'MacOS', 'chrome-headless-shell'))
        paths.push(join(base, `chrome-headless-shell-${tag}`, 'chrome-headless-shell'))
      }
    }
    return paths
  }
  if (platform === 'win32') {
    return [join(base, `${product}-win64`, product === 'chrome' ? 'chrome.exe' : 'chrome-headless-shell.exe')]
  }
  return [join(base, `${product}-linux64`, product)]
}

function sortDirEntriesDesc(entries) {
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
}

function listDirSyncSafe(dir) {
  try {
    return sortDirEntriesDesc(readdirSync(dir, { withFileTypes: true }))
  } catch {
    return []
  }
}

async function listDirAsyncSafe(dir, onWarning) {
  try {
    return sortDirEntriesDesc(await readdir(dir, { withFileTypes: true }))
  } catch (err) {
    if (err?.code !== 'ENOENT') onWarning?.(err, dir)
    return []
  }
}

function appendBundleVersions(out, baseDir, platform, arch) {
  out.push(...bundleBinaryPaths(baseDir, 'chrome', platform, arch))
  out.push(...bundleBinaryPaths(baseDir, 'chrome-headless-shell', platform, arch))
}

function cacheCandidatesSync(cacheRoot, platform, arch) {
  const out = []
  const puppeteerRoot = join(cacheRoot, 'puppeteer', 'chrome')
  for (const version of listDirSyncSafe(puppeteerRoot)) {
    const dir = join(puppeteerRoot, version)
    for (const entryArch of listDirSyncSafe(dir)) {
      appendBundleVersions(out, join(dir, entryArch), platform, arch)
    }
  }
  const playwrightRoot = join(cacheRoot, 'ms-playwright')
  for (const build of listDirSyncSafe(playwrightRoot)) {
    if (!build.startsWith('chromium')) continue
    const dir = join(playwrightRoot, build)
    for (const entryArch of listDirSyncSafe(dir)) {
      appendBundleVersions(out, join(dir, entryArch), platform, arch)
    }
  }
  return out
}

async function cacheCandidatesAsync(cacheRoot, platform, arch, onWarning) {
  const out = []
  const puppeteerRoot = join(cacheRoot, 'puppeteer', 'chrome')
  for (const version of await listDirAsyncSafe(puppeteerRoot, onWarning)) {
    const dir = join(puppeteerRoot, version)
    for (const entryArch of await listDirAsyncSafe(dir, onWarning)) {
      appendBundleVersions(out, join(dir, entryArch), platform, arch)
    }
  }
  const playwrightRoot = join(cacheRoot, 'ms-playwright')
  for (const build of await listDirAsyncSafe(playwrightRoot, onWarning)) {
    if (!build.startsWith('chromium')) continue
    const dir = join(playwrightRoot, build)
    for (const entryArch of await listDirAsyncSafe(dir, onWarning)) {
      appendBundleVersions(out, join(dir, entryArch), platform, arch)
    }
  }
  return out
}

/**
 * Build the deduplicated, ordered Chromium binary probe list for `platform`.
 * Reads directories only to expand Puppeteer/Playwright automation caches.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @param {{ homeDir?: string, arch?: string, pathDelimiter?: string }} [opts]
 * @returns {string[]}
 */
export function candidateChromePaths(env = process.env, platform = process.platform, opts = {}) {
  const root = opts.homeDir ?? homedir()
  const arch = opts.arch ?? process.arch
  const out = [...collectOverrideCandidates(env)]

  if (platform === 'darwin') {
    out.push(...MAC_CHROME_BINARIES)
    out.push(...cacheCandidatesSync(join(root, 'Library', 'Caches'), 'darwin', arch))
    out.push(...cacheCandidatesSync(join(root, '.cache'), 'darwin', arch))
  } else if (platform === 'win32') {
    out.push(...collectWindowsInstallCandidates(env))
  } else {
    out.push(...LINUX_CHROME_BINARIES)
    out.push(...cacheCandidatesSync(join(root, '.cache'), 'linux', arch))
  }

  out.push(...collectPathCandidates(env, platform, opts.pathDelimiter))
  return dedupeStrings(out)
}

/**
 * Synchronously locate the first existing Chromium-family binary on this machine.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ platform?: string, homeDir?: string, arch?: string, pathDelimiter?: string, strictOverride?: boolean, isFile?: (path: string) => boolean, onWarning?: (err: unknown, target: string) => void }} [opts]
 * @returns {string | null}
 */
export function locateChromeBrowser(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform
  const strictOverride = opts.strictOverride === true
  const isFile = opts.isFile ?? ((candidate) => existsSync(candidate))
  const onWarning = opts.onWarning

  const probe = (candidates) => {
    for (const candidate of candidates) {
      try {
        if (isFile(candidate)) return candidate
      } catch (err) {
        onWarning?.(err, candidate)
      }
    }
    return null
  }

  if (strictOverride) {
    const overrides = dedupeStrings(collectOverrideCandidates(env))
    if (overrides.length > 0) return probe(overrides)
  }

  return probe(candidateChromePaths(env, platform, opts))
}

/**
 * Asynchronously locate the first Chromium-family executable file without
 * running any synchronous filesystem checks.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ platform?: string, homeDir?: string, arch?: string, pathDelimiter?: string, strictOverride?: boolean, isFile?: (path: string) => boolean | Promise<boolean>, onWarning?: (err: unknown, target: string) => void }} [opts]
 * @returns {Promise<string | null>}
 */
export async function locateChromeBrowserAsync(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform
  const root = opts.homeDir ?? homedir()
  const arch = opts.arch ?? process.arch
  const strictOverride = opts.strictOverride !== false
  const onWarning = opts.onWarning
  const isFile = opts.isFile ?? (async (candidate) => {
    try {
      return (await stat(candidate)).isFile()
    } catch (err) {
      if (err?.code !== 'ENOENT') onWarning?.(err, candidate)
      return false
    }
  })

  const probeAsync = async (candidates) => {
    for (const candidate of candidates) {
      try {
        if (await isFile(candidate)) return candidate
      } catch (err) {
        onWarning?.(err, candidate)
      }
    }
    return null
  }

  const overrides = dedupeStrings(collectOverrideCandidates(env))
  if (strictOverride && overrides.length > 0) {
    return probeAsync(overrides)
  }

  const rawCandidates = [...overrides]
  if (platform === 'darwin') {
    rawCandidates.push(...MAC_CHROME_BINARIES)
    rawCandidates.push(...await cacheCandidatesAsync(join(root, 'Library', 'Caches'), 'darwin', arch, onWarning))
    rawCandidates.push(...await cacheCandidatesAsync(join(root, '.cache'), 'darwin', arch, onWarning))
  } else if (platform === 'win32') {
    rawCandidates.push(...collectWindowsInstallCandidates(env))
  } else {
    rawCandidates.push(...LINUX_CHROME_BINARIES)
    rawCandidates.push(...await cacheCandidatesAsync(join(root, '.cache'), 'linux', arch, onWarning))
  }

  rawCandidates.push(...collectPathCandidates(env, platform, opts.pathDelimiter))
  return probeAsync(dedupeStrings(rawCandidates))
}

/**
 * Build Chrome CLI switches for an isolated, ephemeral headless CDP session.
 *
 * @param {string} userDataDir
 * @param {{ proxyServer?: string | null, width?: number, height?: number, webgl?: boolean, disableDevShmUsage?: boolean, disableNonProxiedUdp?: boolean, extraArgs?: string[] }} [opts]
 * @returns {string[]}
 */
export function buildHeadlessChromeArgs(userDataDir, opts = {}) {
  const width = opts.width ?? 1440
  const height = opts.height ?? 900
  const webgl = opts.webgl === true
  const disableDevShmUsage = opts.disableDevShmUsage === true
  const disableNonProxiedUdp = opts.disableNonProxiedUdp === true
  const proxyServer = typeof opts.proxyServer === 'string' && opts.proxyServer.trim()
    ? opts.proxyServer.trim()
    : null

  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-client-side-phishing-detection',
    '--disable-default-apps',
  ]
  if (disableDevShmUsage) {
    args.push('--disable-dev-shm-usage')
  }
  args.push(
    '--hide-scrollbars',
    '--mute-audio',
    `--window-size=${width},${height}`,
  )
  if (webgl) {
    args.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader')
  } else {
    args.push('--disable-gpu')
  }
  if (proxyServer) {
    args.push(
      `--proxy-server=${proxyServer}`,
      '--proxy-bypass-list=<-loopback>',
      '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    )
  }
  if (disableNonProxiedUdp) {
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp')
  }
  if (Array.isArray(opts.extraArgs) && opts.extraArgs.length > 0) {
    args.push(...opts.extraArgs)
  }
  args.push('about:blank')
  return args
}
