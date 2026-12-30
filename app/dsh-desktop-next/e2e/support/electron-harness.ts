import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import {
  E2E_BACKGROUND_CHROMIUM_SWITCHES,
  E2E_BACKGROUND_ENV,
  resolveE2eBackgroundMode,
  resolveHarnessE2eBackgroundMode,
} from '../../src/e2e-background.ts'
import { LEGACY_OMNIMUX_PROFILE, NextProfiles, OMNIMUX_PRODUCT_BUNDLES } from '../../src/profiles.ts'
import { RETIRED_LEGACY_BUNDLES, SUPPORTED_LEGACY_BUNDLES } from './legacy-profile-fixture.ts'
import {
  attachRuntimeOracle,
  assertDiagnosticsClean,
  type RuntimeOracle,
  type RuntimeOracleOptions,
} from './runtime-oracle.ts'

export interface GoldenSandbox {
  readonly name: string
  readonly rootDir: string
  readonly homeDir: string
  readonly dshHome: string
  readonly desktopNextHome: string
  readonly tmpDir: string
  cleanup(): Promise<void>
}

export interface LaunchGoldenOptions {
  /** Reserved for the fixed historical adoption fixture. */
  profileMode?: 'historical-upgrade'
  gatewayBaseUrl?: string
  env?: Record<string, string | undefined>
  args?: readonly string[]
  oracleOptions?: RuntimeOracleOptions
  launchTimeoutMs?: number
  readyTimeoutMs?: number
  enableTracing?: boolean
}

export interface GoldenElectronSession {
  readonly sandbox: GoldenSandbox
  readonly app: ElectronApplication
  readonly page: Page
  readonly oracle: RuntimeOracle
  readonly mainPid: number | undefined
  getOpenedExternalUrls(): Promise<string[]>
  clearOpenedExternalUrls(): Promise<void>
  waitForOpenedExternalUrl(predicate?: (url: string) => boolean, timeoutMs?: number): Promise<string>
  dismissPreviewNoticeIfPresent(timeoutMs?: number): Promise<boolean>
  assertAllProductBundlesPresent(): Promise<string[]>
  captureFailureArtifacts(label: string): Promise<string>
  killSigkill(options?: { skipOracleAssert?: boolean }): Promise<void>
  close(options?: {
    skipOracleAssert?: boolean
    skipDiagnosticsAssert?: boolean
    allowedDiagnosticPatterns?: readonly RegExp[]
    requireDiagnosticsNonEmpty?: boolean
  }): Promise<void>
}

const DESKTOP_NEXT_DIR = resolve(import.meta.dirname, '../..')
const REPO_ROOT = resolve(DESKTOP_NEXT_DIR, '../..')
const LOCATION_OVERRIDE_RECORD = join(DESKTOP_NEXT_DIR, '.desktop-next', 'home', 'desktop-next-location.json')

function resolveElectronExecutable(): string {
  const require = createRequire(join(DESKTOP_NEXT_DIR, 'package.json'))
  return require('electron') as string
}

function getMainEntryPath(): string {
  const mainEntry = join(DESKTOP_NEXT_DIR, 'lib/main.js')
  if (!existsSync(mainEntry)) {
    throw new Error(
      `Built Desktop entrypoint not found at ${mainEntry}. Run "corepack pnpm --dir plugins run build:all && cd app && corepack yarn build" first.`,
    )
  }
  return mainEntry
}

function readExpectedTiers(): string[] {
  const tiersPath = join(REPO_ROOT, 'app/config/plugin-tiers.json')
  const raw = JSON.parse(readFileSync(tiersPath, 'utf8')) as {
    tiers?: { infrastructure?: string[]; preview?: string[] }
  }
  const expected = new Set<string>([
    ...(raw.tiers?.infrastructure ?? []),
    ...(raw.tiers?.preview ?? []),
  ])
  return [...expected].sort()
}

export function findProfilePackageJsons(rootDirs: readonly string[]): string[] {
  const matches: string[] = []
  const visit = (dir: string, depth: number) => {
    if (depth > 4 || !existsSync(dir)) return
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === '.git') continue
      const full = join(dir, entry)
      if (entry === 'package.json') {
        matches.push(full)
        continue
      }
      visit(full, depth + 1)
    }
  }
  for (const root of rootDirs) {
    visit(root, 0)
  }
  return matches
}

function sanitizeFilename(label: string): string {
  return label.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'failure'
}

function listPosixProcesses(): Array<{ pid: number; ppid: number; command: string }> {
  if (process.platform === 'win32') return []
  try {
    const raw = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
    const rows: Array<{ pid: number; ppid: number; command: string }> = []
    for (const line of raw.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)
      if (!match) continue
      const pid = Number(match[1])
      const ppid = Number(match[2])
      const command = match[3] ?? ''
      if (Number.isInteger(pid) && Number.isInteger(ppid)) {
        rows.push({ pid, ppid, command })
      }
    }
    return rows
  } catch {
    return []
  }
}

export function collectDescendantPids(rootPid: number): number[] {
  const rows = listPosixProcesses()
  const childrenByParent = new Map<number, number[]>()
  for (const row of rows) {
    const list = childrenByParent.get(row.ppid) ?? []
    list.push(row.pid)
    childrenByParent.set(row.ppid, list)
  }
  const seen = new Set<number>([rootPid])
  const queue = [rootPid]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const child of childrenByParent.get(current) ?? []) {
      if (!seen.has(child)) {
        seen.add(child)
        queue.push(child)
      }
    }
  }
  return [...seen]
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function waitForProcessesToExit(
  trackedPids: readonly number[],
  sandboxRoot: string,
  timeoutMs = 5_000,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const aliveTracked = trackedPids.filter(pid => isPidAlive(pid))
    const matchingSandbox = listPosixProcesses().filter(
      row => row.pid !== process.pid && row.command.includes(sandboxRoot),
    )
    if (aliveTracked.length === 0 && matchingSandbox.length === 0) {
      return []
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100))
  }

  const survivingProcs = listPosixProcesses()
  const commandByPid = new Map(survivingProcs.map(row => [row.pid, row.command]))
  const remaining: string[] = []
  for (const pid of trackedPids) {
    if (isPidAlive(pid)) {
      const cmd = commandByPid.get(pid)
      remaining.push(cmd ? `pid:${String(pid)} (${cmd.slice(0, 140)})` : `pid:${String(pid)}`)
    }
  }
  for (const row of survivingProcs) {
    if (row.pid !== process.pid && row.command.includes(sandboxRoot)) {
      remaining.push(`sandbox-pid:${String(row.pid)} (${row.command.slice(0, 120)})`)
    }
  }
  return remaining
}

export function isDetachedSandboxCrashpad(
  row: { ppid: number; command: string },
  electronExecutable: string,
  crashDatabase: string,
): boolean {
  if (row.ppid !== 1) return false
  const executable = resolve(dirname(electronExecutable), '../Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler')
  if (!row.command.startsWith(`${executable} `)) return false
  const databases = row.command.slice(executable.length + 1).split(/ +(?=--)/u)
    .filter(option => option.startsWith('--database='))
  return databases.length === 1 && databases[0] === `--database=${crashDatabase}`
}

async function removeWithRetry(targetDir: string): Promise<void> {
  const delays = [0, 75, 200, 500]
  let lastError: unknown
  for (const delay of delays) {
    if (delay > 0) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, delay))
    }
    try {
      rmSync(targetDir, { recursive: true, force: true })
      return
    } catch (error) {
      lastError = error
    }
  }
  if (lastError) {
    throw lastError
  }
}

export function createGoldenSandbox(name: string, options: { initialPreferences?: Record<string, unknown> } = {}): GoldenSandbox {
  const safeName = sanitizeFilename(name).slice(0, 24)
  const rootDir = mkdtempSync(join(tmpdir(), `omnimux-e2e-${safeName}-`))
  const homeDir = join(rootDir, 'home')
  const dshHome = join(rootDir, 'dsh-home')
  const desktopNextHome = join(rootDir, 'desktop-next-home')
  const tmpDir = join(rootDir, 'tmp')

  const configDir = join(homeDir, '.config')
  const documentsDir = join(homeDir, 'Documents')
  const localShareDir = join(homeDir, '.local', 'share')
  const cacheDir = join(homeDir, '.cache')
  const macAppSupportDir = join(homeDir, 'Library', 'Application Support')

  for (const dir of [homeDir, configDir, documentsDir, localShareDir, cacheDir, macAppSupportDir, dshHome, desktopNextHome, tmpDir]) {
    mkdirSync(dir, { recursive: true })
  }

  writeFileSync(join(configDir, 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n', 'utf8')

  const prefs = { port: 0, ...(options.initialPreferences ?? {}) }
  writeFileSync(join(desktopNextHome, 'desktop-preferences.json'), JSON.stringify(prefs, null, 2), 'utf8')

  const sandbox: GoldenSandbox = {
    name,
    rootDir,
    homeDir,
    dshHome,
    desktopNextHome,
    tmpDir,
    async cleanup() {
      await removeWithRetry(rootDir)
    },
  }
  assertSandboxIsolation(sandbox)
  return sandbox
}

function isWithinDir(candidate: string, parent: string): boolean {
  const c = resolve(candidate)
  const p = resolve(parent)
  return c === p || c.startsWith(p.endsWith(sep) ? p : `${p}${sep}`)
}

export function assertSandboxIsolation(sandbox: GoldenSandbox): void {
  const realHome = homedir()
  const prodDsh = join(realHome, '.omnimux')
  const prodAppSupport = join(realHome, 'Library', 'Application Support', 'OmniMux')
  for (const field of [sandbox.rootDir, sandbox.homeDir, sandbox.dshHome, sandbox.desktopNextHome, sandbox.tmpDir]) {
    if (!isWithinDir(field, sandbox.rootDir)) {
      throw new Error(`Sandbox path escaped rootDir: ${field}`)
    }
    if (isWithinDir(field, prodDsh) || isWithinDir(field, prodAppSupport)) {
      throw new Error(`Refusing to run E2E sandbox inside host OmniMux data dir: ${field}`)
    }
  }
  if (resolve(sandbox.homeDir) === resolve(realHome)) {
    throw new Error('Refusing to run E2E sandbox with real user HOME')
  }
}

export function buildIsolatedSandboxEnv(
  sandbox: GoldenSandbox,
  options: { gatewayBaseUrl?: string; env?: Record<string, string | undefined> } = {},
): Record<string, string> {
  assertSandboxIsolation(sandbox)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.OMNIMUX_SITE_URL
  delete env.OMNIMUX_ACCESS_TOKEN
  delete env.OMNIMUX_API_KEY
  delete env.OMNIMUX_TOKEN
  delete env.OMNIMUX_BYOK_API_KEY
  delete env.OMNIMUX_ANALYTICS_ENABLED
  delete env.DSH_NEXT_RELEASE_CHANNEL
  delete env.HTTP_PROXY
  delete env.HTTPS_PROXY
  delete env.ALL_PROXY
  delete env.http_proxy
  delete env.https_proxy
  delete env.all_proxy

  Object.assign(env, {
    HOME: sandbox.homeDir,
    TMPDIR: sandbox.tmpDir,
    TEMP: sandbox.tmpDir,
    TMP: sandbox.tmpDir,
    XDG_CONFIG_HOME: join(sandbox.homeDir, '.config'),
    XDG_DATA_HOME: join(sandbox.homeDir, '.local', 'share'),
    XDG_CACHE_HOME: join(sandbox.homeDir, '.cache'),
    DSH_HOME: sandbox.dshHome,
    DSH_DESKTOP_NEXT_HOME: sandbox.desktopNextHome,
    DSH_DESKTOP_NEXT_LOCATION_ROOT: join(sandbox.rootDir, 'location-root'),
    DSH_TELEMETRY_DISABLED: '1',
    OMNIMUX_ANALYTICS_DISABLED: '1',
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
    ...(options.gatewayBaseUrl ? { OMNIMUX_SITE_URL: options.gatewayBaseUrl } : {}),
  })
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  if (process.platform === 'linux' && env.OMNIMUX_E2E_LOCALE === 'en') {
    env.LANG = 'en_US.UTF-8'
  }
  const backgroundMode = resolveHarnessE2eBackgroundMode(env, process.platform)
  if (backgroundMode !== 'off') env[E2E_BACKGROUND_ENV] = backgroundMode
  else delete env[E2E_BACKGROUND_ENV]
  return env
}

export interface FocusEmulationCdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  detach(): Promise<void>
}

export async function detachFocusCdpSession(
  session: FocusEmulationCdpSession | undefined,
  timeoutMs = 1_500,
): Promise<void> {
  if (!session) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      session.detach(),
      new Promise<void>(resolveTimeout => {
        timer = setTimeout(resolveTimeout, timeoutMs)
      }),
    ])
  } catch (error) {
    console.warn(`[golden-e2e] focus CDP detach skipped: ${String(error)}`)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function enableFocusEmulation(
  createSession: () => Promise<FocusEmulationCdpSession>,
  timeoutMs = 1_500,
): Promise<FocusEmulationCdpSession | undefined> {
  let cdp: FocusEmulationCdpSession | undefined
  try {
    cdp = await createSession()
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    return cdp
  } catch (error) {
    if (cdp) await detachFocusCdpSession(cdp, timeoutMs)
    console.warn(`[golden-e2e] focus emulation setup skipped: ${String(error)}`)
    return undefined
  }
}

function readActiveProfile(sandbox: GoldenSandbox): {
  name: string
  bundles: string[]
  dependencies: Record<string, unknown>
} {
  try {
    const profiles = new NextProfiles(sandbox.desktopNextHome)
    const name = profiles.active
    const activePackage = join(profiles.directory(name), 'package.json')
    const parsed = JSON.parse(readFileSync(activePackage, 'utf8')) as {
      dsh?: { profile?: { bundles?: unknown } }
      dependencies?: Record<string, unknown>
    }
    const bundles = parsed.dsh?.profile?.bundles
    if (!Array.isArray(bundles) || bundles.some(bundle => typeof bundle !== 'string')) {
      throw new Error('Invalid bundle list')
    }
    return { name, bundles, dependencies: parsed.dependencies ?? {} }
  } catch {
    throw new Error('Unable to read the bundle list from the active Desktop profile')
  }
}

function assertHistoricalProfile(sandbox: GoldenSandbox, stage: 'before' | 'after'): void {
  const { name, bundles, dependencies } = readActiveProfile(sandbox)
  const persisted = existsSync(join(sandbox.desktopNextHome, 'desktop-next.json'))
  if (name !== LEGACY_OMNIMUX_PROFILE || (stage === 'after' && !persisted)) {
    throw new Error('Historical Golden launch must use the adopted legacy OmniMux profile')
  }

  if (stage === 'before' && !persisted) {
    const original = [...SUPPORTED_LEGACY_BUNDLES, ...RETIRED_LEGACY_BUNDLES]
    const hasHistoricalBundles = bundles.length === original.length && original.every(bundle => bundles.includes(bundle))
    if (!hasHistoricalBundles || RETIRED_LEGACY_BUNDLES.some(bundle => !Object.hasOwn(dependencies, bundle))) {
      throw new Error('Historical Golden launch requires the original selected bundles and retired dependency declarations')
    }
    return
  }

  const keepsSupportedSelection = bundles.length === SUPPORTED_LEGACY_BUNDLES.length
    && SUPPORTED_LEGACY_BUNDLES.every((bundle, index) => bundles[index] === bundle)
  if (!keepsSupportedSelection || RETIRED_LEGACY_BUNDLES.some(bundle => Object.hasOwn(dependencies, bundle))) {
    throw new Error('Historical Golden launch must preserve the supported selection and retire obsolete dependencies')
  }
}

export async function launchGoldenElectron(
  sandbox: GoldenSandbox,
  options: LaunchGoldenOptions = {},
): Promise<GoldenElectronSession> {
  const executablePath = resolveElectronExecutable()
  const mainEntry = getMainEntryPath()
  const launchTimeoutMs = options.launchTimeoutMs ?? 45_000
  const readyTimeoutMs = options.readyTimeoutMs ?? 45_000

  const env = buildIsolatedSandboxEnv(sandbox, {
    gatewayBaseUrl: options.gatewayBaseUrl,
    env: options.env,
  })

  if (existsSync(LOCATION_OVERRIDE_RECORD)) {
    throw new Error(
      `Refusing to launch golden Electron while manual location override file exists at ${LOCATION_OVERRIDE_RECORD}`,
    )
  }

  if (env.DSH_DESKTOP_NEXT_HOME !== sandbox.desktopNextHome) {
    throw new Error('Golden Electron must use the isolated Desktop profile home')
  }
  const historicalUpgrade = options.profileMode === 'historical-upgrade'
  if (historicalUpgrade) assertHistoricalProfile(sandbox, 'before')

  // The location record belongs to this sandbox, including across a restart.
  // Never remove another Desktop instance's last-home marker in the checkout.
  if (env.DSH_DESKTOP_NEXT_LOCATION_ROOT !== join(sandbox.rootDir, 'location-root')) {
    throw new Error('Golden Electron must use its isolated data directory location')
  }

  const backgroundMode = resolveE2eBackgroundMode(env)
  const launchArgs = [
    mainEntry,
    ...(process.platform === 'darwin' && env.OMNIMUX_E2E_LOCALE === 'en'
      ? ['-AppleLanguages', '(en)']
      : []),
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ...(backgroundMode !== 'off' ? E2E_BACKGROUND_CHROMIUM_SWITCHES : []),
    ...(options.args ?? []),
  ]

  const app = await _electron.launch({
    executablePath,
    args: launchArgs,
    env,
    timeout: launchTimeoutMs,
  })

  const childProc = app.process()
  const mainPid = childProc.pid
  const capturedStderr: string[] = []
  childProc.stderr?.on('data', chunk => {
    capturedStderr.push(String(chunk))
    if (capturedStderr.length > 100) capturedStderr.shift()
  })

  await app.evaluate(({ shell }) => {
    const globalObj = globalThis as Record<string, unknown>
    const captured: string[] = []
    globalObj.__omnimuxOpenedExternalUrls = captured
    const descriptor = Object.getOwnPropertyDescriptor(shell, 'openExternal')
    const replacement = async (url: string) => {
      captured.push(String(url))
    }
    if (!descriptor || descriptor.writable) {
      ;(shell as { openExternal: typeof shell.openExternal }).openExternal = replacement
      return
    }
    if (descriptor.configurable) {
      Object.defineProperty(shell, 'openExternal', {
        configurable: true,
        writable: true,
        value: replacement,
      })
      return
    }
    throw new Error('Cannot intercept shell.openExternal: property is non-writable and non-configurable')
  })

  const tracingEnabled = options.enableTracing ?? true
  if (tracingEnabled) {
    try {
      await app.context().tracing.start({ screenshots: true, snapshots: true })
    } catch {
      // Tracing is best-effort on Electron BrowserContext.
    }
  }

  const page = await app.firstWindow({ timeout: readyTimeoutMs })
  let focusCdpSession = backgroundMode !== 'off'
    ? await enableFocusEmulation(() => app.context().newCDPSession(page))
    : undefined
  const oracle = attachRuntimeOracle(page, options.oracleOptions)

  await page.waitForFunction(
    () => location.href.startsWith('dsh-app://') && document.readyState !== 'loading',
    undefined,
    { timeout: readyTimeoutMs },
  )

  let closed = false

  const getOpenedExternalUrls = async (): Promise<string[]> => {
    return await app.evaluate(() => {
      const urls = (globalThis as Record<string, unknown>).__omnimuxOpenedExternalUrls
      return Array.isArray(urls) ? [...(urls as string[])] : []
    })
  }

  const clearOpenedExternalUrls = async (): Promise<void> => {
    await app.evaluate(() => {
      const globalObj = globalThis as Record<string, unknown>
      if (Array.isArray(globalObj.__omnimuxOpenedExternalUrls)) {
        ;(globalObj.__omnimuxOpenedExternalUrls as string[]).length = 0
      }
    })
  }

  const waitForOpenedExternalUrl = async (
    predicate: (url: string) => boolean = () => true,
    timeoutMs = 15_000,
  ): Promise<string> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const urls = await getOpenedExternalUrls()
      const hit = urls.find(predicate)
      if (hit) return hit
      await new Promise(resolveDelay => setTimeout(resolveDelay, 50))
    }
    const existing = await getOpenedExternalUrls()
    throw new Error(
      `Timed out after ${String(timeoutMs)}ms waiting for shell.openExternal match. Captured: ${JSON.stringify(existing)}`,
    )
  }

  const dismissPreviewNoticeIfPresent = async (timeoutMs = 3_000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const clicked = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"], dialog')
        if (!dialog) return false
        const text = dialog.textContent ?? ''
        if (!/(?:内测声明|预览版说明|Preview Notice|Beta Notice)/u.test(text)) return false
        const buttons = Array.from(dialog.querySelectorAll('button'))
        const target = buttons.find(btn => /^(?:继续|Continue)$/u.test((btn.textContent ?? '').trim()))
        if (!target) return false
        target.click()
        return true
      })
      if (clicked) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, 150))
        return true
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 150))
    }
    return false
  }

  const assertAllProductBundlesPresent = async (): Promise<string[]> => {
    const expectedFromTiers = readExpectedTiers()
    const missingInCodeConstant = expectedFromTiers.filter(pkg => !OMNIMUX_PRODUCT_BUNDLES.includes(pkg))
    if (missingInCodeConstant.length > 0) {
      throw new Error(
        `OMNIMUX_PRODUCT_BUNDLES is missing tier packages from app/config/plugin-tiers.json: ${missingInCodeConstant.join(', ')}`,
      )
    }

    const { bundles: observedBundles } = readActiveProfile(sandbox)
    const missingInRuntime = OMNIMUX_PRODUCT_BUNDLES.filter(pkg => !observedBundles.includes(pkg))
    if (missingInRuntime.length > 0) {
      throw new Error(
        `Materialized Desktop profile stripped OMNIMUX_PRODUCT_BUNDLES: ${missingInRuntime.join(', ')}`,
      )
    }
    return observedBundles
  }

  const captureFailureArtifacts = async (label: string): Promise<string> => {
    const baseOutDir = process.env.OMNIMUX_E2E_ARTIFACT_DIR
      ? resolve(process.env.OMNIMUX_E2E_ARTIFACT_DIR)
      : join(tmpdir(), 'omnimux-e2e-failures')
    const outDir = join(baseOutDir, `${sanitizeFilename(label)}-${String(Date.now())}`)
    mkdirSync(outDir, { recursive: true })

    try {
      if (!page.isClosed()) {
        await page.screenshot({ path: join(outDir, 'screenshot.png'), fullPage: true })
        writeFileSync(join(outDir, 'dom.html'), await page.content(), 'utf8')
      }
    } catch {
      // Best-effort capture if renderer is already gone.
    }

    try {
      if (tracingEnabled) {
        await app.context().tracing.stop({ path: join(outDir, 'trace.zip') })
      }
    } catch {
      // Ignore if tracing was already stopped.
    }

    const logsDir = join(sandbox.desktopNextHome, 'logs')
    if (existsSync(logsDir)) {
      const destLogs = join(outDir, 'logs')
      mkdirSync(destLogs, { recursive: true })
      for (const file of readdirSync(logsDir)) {
        try {
          copyFileSync(join(logsDir, file), join(destLogs, file))
        } catch {
          // Ignore locked/vanished log file.
        }
      }
    }

    if (capturedStderr.length > 0) {
      writeFileSync(join(outDir, 'stderr.txt'), capturedStderr.join(''), 'utf8')
    }
    return outDir
  }

  async function waitForGoldenElectronExit(trackedPids: readonly number[], timeoutMs: number): Promise<string[]> {
    const remaining = await waitForProcessesToExit(trackedPids, sandbox.rootDir, timeoutMs)
    if (remaining.length === 0 || process.platform !== 'darwin'
      || (childProc.exitCode === null && childProc.signalCode === null)) return remaining

    // Crashpad can be reparented to launchd before Electron's remaining process
    // tree is sampled. It has finished serving this closed sandbox instance.
    const crashDatabase = join(sandbox.desktopNextHome, 'electron-user-data', 'Crashpad')
    const handlers = listPosixProcesses().filter(row => isDetachedSandboxCrashpad(row, executablePath, crashDatabase))
    for (const { pid } of handlers) {
      try { process.kill(pid, 'SIGTERM') }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    return handlers.length > 0 ? waitForProcessesToExit(trackedPids, sandbox.rootDir, timeoutMs) : remaining
  }

  const close: GoldenElectronSession['close'] = async (closeOptions = {}) => {
    if (closed) return
    closed = true

    const trackedPids = mainPid ? collectDescendantPids(mainPid) : []
    oracle.detach()
    const pendingFocusCdp = focusCdpSession
    focusCdpSession = undefined
    await detachFocusCdpSession(pendingFocusCdp, 1_500)

    try {
      if (tracingEnabled) {
        await app.context().tracing.stop()
      }
    } catch {
      // Ignore tracing stop failures on shutdown.
    }

    try {
      if (!page.isClosed()) {
        await Promise.race([
          page.close(),
          new Promise<void>(resolveTimeout => setTimeout(resolveTimeout, 2_000)),
        ])
      }
    } catch {
      // Page may already be closing or closed.
    }

    const exitPromise =
      childProc.exitCode === null && childProc.signalCode === null
        ? new Promise<boolean>(resolveExit => {
            childProc.once('exit', () => {
              resolveExit(true)
            })
          })
        : Promise.resolve(true)

    try {
      await Promise.race([
        app.evaluate(({ app: electronApp }) => {
          electronApp.quit()
        }),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 3_000)),
      ])
    } catch {
      // App may already be closing or closed.
    }

    const exitedCleanly = await Promise.race([
      exitPromise,
      new Promise<boolean>(resolveTimeout => setTimeout(() => { resolveTimeout(false) }, 10_000)),
    ])

    if (!exitedCleanly) {
      try {
        await Promise.race([
          app.close(),
          new Promise(resolveTimeout => setTimeout(resolveTimeout, 5_000)),
        ])
      } catch {
        // Fallback PID cleanup below verifies exit.
      }
    }


    const leftover = await waitForGoldenElectronExit(trackedPids, 5_000)
    if (leftover.length > 0) {
      for (const pid of trackedPids) {
        if (isPidAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            // Already dead.
          }
        }
      }
      throw new Error(`Orphan Electron/Host process(es) survived close(): ${leftover.join(', ')}`)
    }

    if (!closeOptions.skipOracleAssert) {
      oracle.assertClean(`golden session ${sandbox.name}`)
    }
    if (!closeOptions.skipDiagnosticsAssert) {
      assertDiagnosticsClean(sandbox.desktopNextHome, {
        allowedPatterns: closeOptions.allowedDiagnosticPatterns,
        requireNonEmpty: closeOptions.requireDiagnosticsNonEmpty ?? true,
      })
    }
  }

  const killSigkill: GoldenElectronSession['killSigkill'] = async (killOptions = {}) => {
    if (closed) return
    closed = true

    const trackedPids = mainPid ? collectDescendantPids(mainPid) : []
    oracle.detach()
    const pendingFocusCdp = focusCdpSession
    focusCdpSession = undefined
    if (!killOptions.skipOracleAssert) {
      oracle.assertClean(`golden session ${sandbox.name} (before SIGKILL)`)
    }

    for (const pid of trackedPids) {
      if (isPidAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Already dead.
        }
      }
    }

    await detachFocusCdpSession(pendingFocusCdp, 1_000)

    try {
      await Promise.race([
        app.close(),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 2_000)),
      ])
    } catch {
      // Expected after SIGKILL.
    }

    const leftover = await waitForGoldenElectronExit(trackedPids, 8_000)
    if (leftover.length > 0) {
      throw new Error(`Orphan Electron/Host process(es) survived SIGKILL: ${leftover.join(', ')}`)
    }
  }

  try {
    if (historicalUpgrade) assertHistoricalProfile(sandbox, 'after')
    else await assertAllProductBundlesPresent()
  } catch (error) {
    try {
      await close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'Golden profile validation and Electron cleanup failed')
    }
    throw error
  }

  return {
    sandbox,
    app,
    page,
    oracle,
    mainPid,
    getOpenedExternalUrls,
    clearOpenedExternalUrls,
    waitForOpenedExternalUrl,
    dismissPreviewNoticeIfPresent,
    assertAllProductBundlesPresent,
    captureFailureArtifacts,
    killSigkill,
    close,
  }
}
