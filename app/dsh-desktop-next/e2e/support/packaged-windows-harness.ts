import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { installAndVerifyWindowsPayload } from '../../scripts/verify-win-installer.ts'
import { assertSandboxIsolation, buildIsolatedSandboxEnv, type GoldenSandbox } from './electron-harness.ts'
import { attachRuntimeOracle, type RuntimeOracle, type RuntimeOracleOptions } from './runtime-oracle.ts'
import {
  PackagedSmokeFailureError,
  assertCleanAppExit,
  assertSanitizedDiagnostics,
  assertSanitizedRuntimeOracle,
  classifyPackagedSmokeError,
  existingPackagedRuns,
  failPackagedLaunch,
  packagedDiagnostics,
  sanitizeSurvivingProcessNames,
  type HostExitSummary,
} from './packaged-smoke-diagnostics.ts'

interface LaunchPackagedWindowsOptions {
  readonly executablePath: string
  readonly gatewayBaseUrl: string
  readonly env?: Record<string, string | undefined>
  readonly oracleOptions?: RuntimeOracleOptions
  readonly launchTimeoutMs?: number
}

interface PackagedWindowsSession {
  readonly page: Page
  readonly lastQuitElapsedMs?: number
  readonly hostExit?: HostExitSummary
  dismissPreviewNoticeIfPresent(timeoutMs?: number): Promise<boolean>
  close(options?: {
    skipOracleAssert?: boolean
    skipDiagnosticsAssert?: boolean
    allowedDiagnosticPatterns?: readonly RegExp[]
    requireDiagnosticsNonEmpty?: boolean
  }): Promise<void>
}

interface WindowsProcess {
  pid: number
  parentPid: number
  creationTime: string
  path: string | null
}

const preparedExecutables = new Map<string, { active: boolean }>()
const QUIT_GRACE_MS = 18_000
const PROCESS_QUERY = String.raw`
  $ErrorActionPreference = 'Stop'
  $OutputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath | ForEach-Object {
    @{
      pid = $_.ProcessId
      parentPid = $_.ParentProcessId
      creationTime = [string]$_.CreationDate.Ticks
      path = $_.ExecutablePath
    }
  })
  ConvertTo-Json -InputObject $rows -Compress
`

function assertNativeHostedRunner(): string {
  const scratch = process.env.RUNNER_TEMP
  if (process.platform !== 'win32' || process.arch !== 'x64'
    || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || !scratch || !isAbsolute(scratch)) {
    throw new Error('Windows packaged smoke requires a disposable GitHub-hosted Windows x64 runner')
  }
  return scratch
}

/** Verify the live installation against the build's physical win-unpacked payload. */
export async function preparePackagedWindowsInstaller(installerPath: string): Promise<Awaited<ReturnType<typeof installAndVerifyWindowsPayload>>> {
  const scratch = assertNativeHostedRunner()
  const installer = resolve(installerPath)
  const unpacked = join(dirname(installer), 'win-unpacked')
  const icon = fileURLToPath(new URL('../../build/app-icon.ico', import.meta.url))
  const installed = await installAndVerifyWindowsPayload(installer, unpacked, icon, scratch)
  try {
    const asar = statSync(join(installed.appPath, 'resources', 'app.asar'))
    if (!asar.isFile() || asar.size === 0) {
      throw new Error('Installed Windows app.asar is not a non-empty file')
    }
    const executablePath = realpathSync.native(installed.executablePath)
    const state = { active: false }
    preparedExecutables.set(executablePath, state)
    return {
      ...installed,
      executablePath,
      dispose() {
        if (state.active) throw new Error('Cannot remove the installed Windows app before it has stopped')
        installed.dispose()
        preparedExecutables.delete(executablePath)
      },
    }
  } catch (error) {
    installed.dispose()
    throw error
  }
}

function windowsTool(path: string): string {
  const root = process.env.SystemRoot ?? process.env.WINDIR
  if (!root || !isAbsolute(root)) throw new Error('Cannot locate the Windows system tools directory')
  return join(root, 'System32', path)
}

class ProcessQueryTimeout extends Error {}

function listWindowsProcesses(): WindowsProcess[] {
  let output: string
  try {
    output = execFileSync(windowsTool('WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, windowsHide: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT') throw new ProcessQueryTimeout('Windows process query timed out')
    throw new Error('Unable to inventory owned Windows smoke processes')
  }
  return JSON.parse(output.replace(/^\uFEFF/u, '')) as WindowsProcess[]
}

function isInside(path: string, directory: string): boolean {
  const suffix = relative(directory, path)
  return suffix !== '' && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
}

function ownedWindowsProcesses(appPath: string, tracked: Map<number, string>): WindowsProcess[] {
  const processes = listWindowsProcesses()
  const owned = new Map<number, WindowsProcess>()
  for (const entry of processes) {
    if (tracked.get(entry.pid) === entry.creationTime || (entry.path && isInside(entry.path, appPath))) {
      owned.set(entry.pid, entry)
    }
  }
  for (const parent of owned.values()) {
    for (const child of processes) {
      if (child.parentPid === parent.pid && child.creationTime >= parent.creationTime && !owned.has(child.pid)) {
        owned.set(child.pid, child)
      }
    }
  }
  for (const entry of owned.values()) tracked.set(entry.pid, entry.creationTime)
  return [...owned.values()]
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

async function waitForMainExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!hasExited(child) && Date.now() < deadline) await delay(100)
}

interface StopOwnedWindowsResult {
  forced: boolean
  quitElapsedMs: number
  survivingProcessNames: string[]
}

export async function stopOwnedWindowsApp(
  child: ChildProcess,
  appPath: string,
  tracked: Map<number, string>,
  browser?: Browser,
  page?: Page,
  onQuitElapsed?: (elapsedMs: number) => void,
): Promise<StopOwnedWindowsResult> {
  const startedAt = Date.now()
  let quitElapsedMs: number | undefined
  const targets: string[] = []
  function inventory(initial = false): WindowsProcess[] {
    try { return ownedWindowsProcesses(appPath, tracked) } catch (error) {
      // Before Quit no lifecycle command has run and a timed-out query has not populated tracked.
      if (initial && error instanceof ProcessQueryTimeout) {
        console.warn('Initial Windows process query timed out before Quit. Repeating the full query once.')
        return inventory()
      }
      throw new PackagedSmokeFailureError('process-inventory', {}, error)
    }
  }
  function forceStop(pid: number, name: string) {
    targets.push(name)
    killOwnedWindowsTree(pid)
  }
  try {
    inventory(true)
    const quitStartedAt = Date.now()

    if (!hasExited(child) && page && !page.isClosed()) {
      // This is the existing renderer command used by the desktop's Quit action.
      void page.evaluate(() => window.desktopNext?.command({ type: 'quit' })).catch(() => {})
      await waitForMainExit(child, QUIT_GRACE_MS)
    }
    quitElapsedMs = Math.max(0, Date.now() - quitStartedAt)
    onQuitElapsed?.(quitElapsedMs)

    // Retain descendants which are already reparented after the app exits.
    let remaining = inventory()
    if (hasExited(child) && remaining.length > 0) {
      // Consoles may outlive their client. Share the original Quit deadline, including inventory time.
      const deadline = quitStartedAt + QUIT_GRACE_MS
      const firstWait = Math.min(1_000, deadline - Date.now())
      if (firstWait > 0) await delay(firstWait)
      remaining = inventory()
      const remainingGrace = deadline - Date.now()
      if (remaining.length > 0 && remainingGrace > 0) await delay(remainingGrace)
    }
    if (remaining.length === 0 && hasExited(child)) {
      return { forced: false, quitElapsedMs, survivingProcessNames: [] }
    }

    // A helper can exit between the grace-period scan and the pre-kill inventory.
    // Count every termination attempt, even if the target exits before taskkill runs.
    if (child.pid && !hasExited(child)) {
      forceStop(child.pid, 'omnimux')
      await waitForMainExit(child, 3_000)
    }
    for (const entry of inventory()) {
      forceStop(entry.pid, entry.path ?? 'unknown')
    }
    const survivingProcessNames = sanitizeSurvivingProcessNames(targets)
    const stillRemaining = inventory()
    if (!hasExited(child) || stillRemaining.length > 0) {
      const remainingNames = sanitizeSurvivingProcessNames(stillRemaining.map(entry => entry.path ?? 'unknown'))
      throw new PackagedSmokeFailureError('process-survived', {
        exitCode: child.exitCode,
        quitElapsedMs,
        survivingProcessNames: remainingNames.length > 0 ? remainingNames : survivingProcessNames,
      })
    }
    return { forced: targets.length > 0, quitElapsedMs, survivingProcessNames }
  } catch (error) {
    if (child.pid && !hasExited(child)) {
      // A live ChildProcess handle identifies the launch root when process inventory fails.
      forceStop(child.pid, 'omnimux')
      await waitForMainExit(child, 3_000)
    }
    const detail = classifyPackagedSmokeError(error)
    throw new PackagedSmokeFailureError(detail.category, {
      ...detail,
      exitCode: child.exitCode,
      quitElapsedMs: quitElapsedMs ?? Math.max(0, Date.now() - startedAt),
      forcedProcessNames: sanitizeSurvivingProcessNames(targets),
    }, error)
  } finally {
    const closing = browser?.close().catch(() => {})
    if (closing) await Promise.race([closing, delay(2_000, undefined, { ref: false })])
  }
}

function killOwnedWindowsTree(pid: number): void {
  try {
    execFileSync(windowsTool('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
      timeout: 5_000, windowsHide: true, stdio: 'ignore',
    })
  } catch {
    // The next process inventory verifies whether its owned targets still exist.
  }
}

function buildWindowsSandboxEnv(sandbox: GoldenSandbox, options: LaunchPackagedWindowsOptions): Record<string, string> {
  const gateway = new URL(options.gatewayBaseUrl)
  if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1' || !gateway.port
    || gateway.username || gateway.password || gateway.pathname !== '/' || gateway.search || gateway.hash) {
    throw new Error('Windows packaged smoke requires the local scripted gateway')
  }
  const env = buildIsolatedSandboxEnv(sandbox, { env: options.env })
  const roaming = join(sandbox.homeDir, 'AppData', 'Roaming')
  const local = join(sandbox.homeDir, 'AppData', 'Local')
  const drive = parse(sandbox.homeDir).root
  for (const path of [roaming, local]) mkdirSync(path, { recursive: true })
  const overrides = {
    HOME: sandbox.homeDir,
    HOMEDRIVE: drive.slice(0, -1),
    HOMEPATH: sandbox.homeDir.slice(drive.length - 1),
    USERPROFILE: sandbox.homeDir,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TEMP: sandbox.tmpDir,
    TMP: sandbox.tmpDir,
    TMPDIR: sandbox.tmpDir,
    DSH_HOME: sandbox.dshHome,
    DSH_DESKTOP_NEXT_HOME: sandbox.desktopNextHome,
    DSH_DESKTOP_NEXT_LOCATION_ROOT: join(sandbox.rootDir, 'location-root'),
    OMNIMUX_SITE_URL: gateway.origin,
    OMNIMUX_BASE_URL: `${gateway.origin}/v1`,
  }
  // Windows environment keys are case insensitive, including names inherited from the runner.
  const removed = new Set([
    ...Object.keys(overrides), 'ELECTRON_RUN_AS_NODE', 'OMNIMUX_ACCESS_TOKEN', 'OMNIMUX_API_KEY',
    'OMNIMUX_TOKEN', 'OMNIMUX_BYOK_API_KEY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
  ])
  for (const key of Object.keys(env)) if (removed.has(key.toUpperCase())) delete env[key]
  return Object.assign(env, overrides)
}

export function readCdpPort(portFile: string): number | undefined {
  let text: string
  try {
    text = readFileSync(portFile, 'utf8')
  } catch (error) {
    // Chromium may still be creating the file. Use the existing launch deadline.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EBUSY') return undefined
    throw new PackagedSmokeFailureError('launch-port-file', {}, error)
  }
  const firstLine = /^(\d+)\r?\n/u.exec(text)?.[1]
  if (!firstLine) return undefined
  const port = Number(firstLine)
  return port > 0 && port <= 65535 ? port : undefined
}

export async function waitForPage(
  child: ChildProcess,
  spawnFailure: () => boolean,
  portFile: string,
  timeoutMs: number,
  setBrowser: (browser: Browser) => void,
): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  let browser: Browser | undefined
  while (Date.now() < deadline) {
    if (spawnFailure()) throw new PackagedSmokeFailureError('launch-spawn')
    if (hasExited(child)) throw new PackagedSmokeFailureError('launch-exit', { exitCode: child.exitCode })
    const port = browser ? undefined : readCdpPort(portFile)
    if (port !== undefined) {
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`, { timeout: 1_000 })
        setBrowser(browser)
      } catch {
        // The port file can appear before Electron accepts a CDP connection.
      }
    }
    for (const context of browser?.contexts() ?? []) {
      const page = context.pages().find(candidate => candidate.url().startsWith('dsh-app://app/'))
      if (page) return page
    }
    await delay(100)
  }
  throw new Error(`Installed Windows app did not expose its dsh-app renderer over CDP after ${String(timeoutMs)} ms`)
}

export async function launchPackagedWindowsApp(
  sandbox: GoldenSandbox,
  options: LaunchPackagedWindowsOptions,
): Promise<PackagedWindowsSession> {
  assertNativeHostedRunner()
  assertSandboxIsolation(sandbox)
  const executablePath = realpathSync.native(options.executablePath)
  const installation = preparedExecutables.get(executablePath)
  if (!installation) throw new Error('Windows packaged smoke requires a verified NSIS installation')
  if (installation.active) throw new Error('The verified Windows installation already has an active smoke session')
  const appPath = dirname(executablePath)
  const portFile = join(sandbox.desktopNextHome, 'electron-user-data', 'DevToolsActivePort')
  rmSync(portFile, { force: true })
  const priorRuns = existingPackagedRuns(sandbox.desktopNextHome)
  const child = spawn(executablePath, ['--remote-debugging-port=0'], {
    cwd: sandbox.tmpDir,
    env: buildWindowsSandboxEnv(sandbox, options),
    stdio: 'ignore',
  })
  installation.active = true
  let spawnFailed = false
  child.on('error', () => { spawnFailed = true })
  const mainPid = child.pid
  const diagnostics = packagedDiagnostics(sandbox.desktopNextHome, mainPid, priorRuns)
  const timeoutMs = options.launchTimeoutMs ?? 50_000
  let browser: Browser | undefined
  let page: Page | undefined
  let oracle: RuntimeOracle | undefined
  const tracked = new Map<number, string>()
  let lastQuitElapsedMs: number | undefined
  const closeApp = async () => {
    try {
      const result = await stopOwnedWindowsApp(
        child,
        appPath,
        tracked,
        browser,
        page,
        elapsedMs => {
          lastQuitElapsedMs = elapsedMs
        },
      )
      lastQuitElapsedMs = result.quitElapsedMs
      return result
    } finally {
      installation.active = false
    }
  }

  try {
    page = await waitForPage(child, () => spawnFailed, portFile, timeoutMs, value => { browser = value })
    if (!browser || !mainPid) throw new PackagedSmokeFailureError('launch-cdp')
    const target = page
    const sessionOracle = attachRuntimeOracle(target, options.oracleOptions)
    oracle = sessionOracle
    await target.waitForFunction(() => (
      location.protocol === 'dsh-app:' && location.hostname === 'app' && document.readyState !== 'loading'
      && typeof window.desktopNext?.state === 'function' && typeof window.desktopNext.command === 'function'
    ), undefined, { timeout: timeoutMs })

    let closed = false
    return {
      page: target,
      get hostExit() { return diagnostics.hostExit },
      get lastQuitElapsedMs() {
        return lastQuitElapsedMs
      },
      async dismissPreviewNoticeIfPresent(timeout = 3_000) {
        const notice = target.locator('[role="dialog"], dialog')
          .filter({ hasText: /内测声明|预览版说明|Preview Notice|Beta Notice/u })
          .getByRole('button', { name: /^(?:继续|Continue)$/u })
        try { await notice.waitFor({ state: 'visible', timeout }) } catch (error) {
          if (error instanceof Error && error.name === 'TimeoutError') return false
          throw error
        }
        await notice.click({ timeout })
        return true
      },
      async close(closeOptions = {}) {
        if (closed) return
        closed = true
        sessionOracle.detach()
        const closeResult = await closeApp()
        const readDiagnostics = () => diagnostics.read(closeOptions.allowedDiagnosticPatterns)
        assertCleanAppExit(child.exitCode, closeResult, {
          oracle: sessionOracle,
          skipOracle: closeOptions.skipOracleAssert,
          skipDiagnostics: closeOptions.skipDiagnosticsAssert,
          readDiagnostics,
        })
        if (!closeOptions.skipOracleAssert) {
          assertSanitizedRuntimeOracle(sessionOracle, undefined, closeResult.quitElapsedMs)
        }
        if (!closeOptions.skipDiagnosticsAssert) {
          assertSanitizedDiagnostics(readDiagnostics, {
            requireNonEmpty: closeOptions.requireDiagnosticsNonEmpty ?? true,
            emptyPredicate: summary => summary.totalEntries === 0,
            quitElapsedMs: closeResult.quitElapsedMs,
          })
        }
      },
    }
  } catch (error) {
    oracle?.detach()
    const failure = error instanceof PackagedSmokeFailureError || (error instanceof Error && error.name === 'TimeoutError')
      ? error
      : new PackagedSmokeFailureError(page ? 'launch-renderer' : 'launch-cdp', {}, error)
    if (mainPid) return failPackagedLaunch(failure, child, diagnostics, closeApp)
    installation.active = false
    throw failure
  }
}
