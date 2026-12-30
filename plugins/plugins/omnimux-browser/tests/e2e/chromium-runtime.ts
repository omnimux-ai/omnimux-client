import { existsSync as nodeExistsSync, readdirSync as nodeReaddirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir as nodeHomedir } from 'node:os'
import { join } from 'node:path'

const CHROME_FOR_TESTING_RELATIVE_PATHS: ReadonlyArray<readonly string[]> = [
  ['chrome-linux64', 'chrome'],
  ['chrome-linux-arm64', 'chrome'],
  ['chrome-linux', 'chrome'],
  ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
  ['chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
  ['chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
  ['chrome-win64', 'chrome.exe'],
  ['chrome-win', 'chrome.exe'],
]

export interface ResolveChromiumOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
  readonly platform?: NodeJS.Platform
  readonly existsSync?: (path: string) => boolean
  readonly readdirSync?: (path: string) => string[]
  readonly playwrightExecutablePath?: () => string | undefined
}

export interface EvaluatePairingE2EOptions {
  readonly hasPlaywright: boolean
  readonly executable: string | undefined
  readonly distDir: string
  readonly env?: NodeJS.ProcessEnv
  readonly existsSync?: (path: string) => boolean
}

export type PairingE2EEnvironment =
  | { readonly runnable: true; readonly executable: string; readonly missing: readonly [] }
  | { readonly runnable: false; readonly executable: undefined; readonly missing: readonly string[] }

function isTruthyFlag(value: string | undefined): boolean {
  return value === 'true' || value === '1'
}

export function isStrictE2EEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyFlag(env.CI) || isTruthyFlag(env.OMNIMUX_REQUIRE_BROWSER_E2E)
}

function defaultPlaywrightExecutablePath(): string | undefined {
  const req = createRequire(import.meta.url)
  let pw: { chromium?: { executablePath?: () => string } }
  try {
    pw = req('playwright-core') as { chromium?: { executablePath?: () => string } }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') return undefined
    throw error
  }
  return pw.chromium?.executablePath?.()
}

function defaultCacheRoots(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  platform: NodeJS.Platform,
): string[] {
  const roots: string[] = []
  const explicitCache = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  if (explicitCache && explicitCache !== '0') roots.push(explicitCache)

  if (platform === 'darwin') {
    roots.push(join(homeDir, 'Library', 'Caches', 'ms-playwright'))
  } else if (platform === 'linux') {
    roots.push(join(homeDir, '.cache', 'ms-playwright'))
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homeDir, 'AppData', 'Local')
    roots.push(join(localAppData, 'ms-playwright'))
  }
  return roots
}

/**
 * Resolves a Chrome for Testing binary capable of loading unpacked MV3 extensions.
 * Branded system Chrome (137+) is intentionally excluded because it ignores `--load-extension`.
 */
export function resolveChromiumExecutable(options: ResolveChromiumOptions = {}): string | undefined {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? nodeHomedir()
  const platform = options.platform ?? process.platform
  const checkExists = options.existsSync ?? nodeExistsSync
  const readDir = options.readdirSync ?? ((path: string) => nodeReaddirSync(path))
  const getPlaywrightPath = options.playwrightExecutablePath ?? defaultPlaywrightExecutablePath

  const explicit = env.OMNIMUX_E2E_CHROME_PATH?.trim() || env.CHROME_PATH?.trim()
  if (explicit) {
    // Do not silently fall back when the caller explicitly requested a binary path.
    return checkExists(explicit) ? explicit : undefined
  }

  const playwrightPath = getPlaywrightPath()
  if (playwrightPath && checkExists(playwrightPath)) return playwrightPath

  for (const cacheRoot of defaultCacheRoots(env, homeDir, platform)) {
    if (!checkExists(cacheRoot)) continue
    const dirs = readDir(cacheRoot)
      .filter((entry) => entry.startsWith('chromium-'))
      .sort()
      .reverse()
    for (const dir of dirs) {
      for (const relParts of CHROME_FOR_TESTING_RELATIVE_PATHS) {
        const candidate = join(cacheRoot, dir, ...relParts)
        if (checkExists(candidate)) return candidate
      }
    }
  }
  return undefined
}

export function evaluatePairingE2EEnvironment(options: EvaluatePairingE2EOptions): PairingE2EEnvironment {
  const env = options.env ?? process.env
  const checkExists = options.existsSync ?? nodeExistsSync
  const missing: string[] = []

  if (!options.hasPlaywright) {
    missing.push('playwright-core package not resolvable')
  }
  if (!options.executable || !checkExists(options.executable)) {
    missing.push(
      'Playwright Chromium (Chrome for Testing) binary not found; install via playwright-core install --no-shell chromium or set OMNIMUX_E2E_CHROME_PATH',
    )
  }
  if (!checkExists(join(options.distDir, 'manifest.json'))) {
    missing.push('unpacked extension dist/manifest.json missing; build omnimux-browser first')
  }

  if (missing.length === 0) {
    return { runnable: true, executable: options.executable!, missing: [] }
  }
  if (isStrictE2EEnvironment(env)) {
    throw new Error(`Browser pairing E2E prerequisites missing (strict fail-closed): ${missing.join('; ')}`)
  }
  return { runnable: false, executable: undefined, missing }
}

export function chromiumLaunchArgs(options: {
  readonly extensionDir?: string | undefined
  readonly platform?: NodeJS.Platform
} = {}): string[] {
  const args: string[] = []
  if (options.extensionDir) {
    args.push(`--disable-extensions-except=${options.extensionDir}`)
    args.push(`--load-extension=${options.extensionDir}`)
  }
  args.push('--no-first-run')
  if ((options.platform ?? process.platform) === 'linux') {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage')
  }
  return args
}
