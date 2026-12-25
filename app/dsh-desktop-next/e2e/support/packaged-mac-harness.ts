import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { APP_URL } from '../../src/ipc.ts'
import { E2E_BACKGROUND_CHROMIUM_SWITCHES, resolveE2eBackgroundMode } from '../../src/e2e-background.ts'
import {
  assertSandboxIsolation,
  buildIsolatedSandboxEnv,
  collectDescendantPids,
  detachFocusCdpSession,
  enableFocusEmulation,
  isPidAlive,
  waitForProcessesToExit,
  type FocusEmulationCdpSession,
  type GoldenSandbox,
} from './electron-harness.ts'
import {
  attachRuntimeOracle,
  type RuntimeOracle,
  type RuntimeOracleOptions,
} from './runtime-oracle.ts'
import { waitForPackagedHostReady } from './packaged-host-ready.ts'
import {
  PackagedSmokeFailureError,
  assertCleanAppExit,
  assertSanitizedDiagnostics,
  assertSanitizedRuntimeOracle,
  collectBestEffortCloseContext,
  existingPackagedRuns,
  failPackagedLaunch,
  packagedDiagnostics,
  sanitizeSurvivingProcessNames,
  type HostExitSummary,
} from './packaged-smoke-diagnostics.ts'

export interface PackagedBuildInfo {
  product?: string
  version?: string
  channel?: string
  releaseChannel?: string
  shell?: string
  builtAt?: string
  repo?: {
    branch?: string
    commit?: string
    commitShort?: string
    dirty?: boolean
  }
}

export interface LaunchPackagedMacOptions {
  appOrDmgPath: string
  gatewayBaseUrl?: string
  env?: Record<string, string | undefined>
  oracleOptions?: RuntimeOracleOptions
  launchTimeoutMs?: number
  readyTimeoutMs?: number
}

export interface PackagedMacSession {
  readonly sandbox: GoldenSandbox
  readonly appPath: string
  readonly buildInfo: PackagedBuildInfo
  readonly browser: Browser
  readonly page: Page
  readonly oracle: RuntimeOracle
  readonly mainPid: number | undefined
  readonly lastQuitElapsedMs?: number
  readonly hostExit?: HostExitSummary
  dismissPreviewNoticeIfPresent(timeoutMs?: number): Promise<boolean>
  captureFailureArtifacts(label: string): Promise<string>
  killSigkill(options?: { skipOracleAssert?: boolean }): Promise<void>
  close(options?: {
    skipOracleAssert?: boolean
    skipDiagnosticsAssert?: boolean
    allowedDiagnosticPatterns?: readonly RegExp[]
    requireDiagnosticsNonEmpty?: boolean
  }): Promise<void>
}

export interface MountedAppBundle {
  readonly appPath: string
  readonly buildInfo: PackagedBuildInfo
  dispose(): void
}

function sanitizeFilename(label: string): string {
  return label.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'failure'
}

function findDevToolsActivePort(root: string): string | undefined {
  const candidates = [
    join(root, 'electron-user-data', 'DevToolsActivePort'),
    join(root, 'DevToolsActivePort'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const visit = (directory: string, depth: number): string | undefined => {
    if (depth > 3) return undefined
    let names: string[]
    try {
      names = readdirSync(directory)
    } catch {
      return undefined
    }
    for (const name of names) {
      const target = join(directory, name)
      let isDirectory = false
      try {
        isDirectory = statSync(target).isDirectory()
      } catch {
        continue
      }
      if (!isDirectory && name === 'DevToolsActivePort') return target
      if (isDirectory && name !== 'node_modules') {
        const nested = visit(target, depth + 1)
        if (nested !== undefined) return nested
      }
    }
    return undefined
  }
  return visit(root, 0)
}

class FatalWaitError extends Error {}

function readPackagedLogsTail(desktopNextHome: string): string {
  const logsDir = join(desktopNextHome, 'logs')
  if (!existsSync(logsDir)) return '<no logs dir>'
  try {
    const files = readdirSync(logsDir).filter(f => f.endsWith('.jsonl')).sort()
    if (files.length === 0) return '<no jsonl logs>'
    const latest = join(logsDir, files.at(-1)!)
    return readFileSync(latest, 'utf8').split('\n').slice(-20).join('\n')
  } catch (err) {
    return `<log read failed: ${String(err)}>`
  }
}

async function waitFor<T>(
  label: string,
  timeoutMs: number,
  probe: () => T | undefined | Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await probe()
      if (value !== undefined) return value
    } catch (error) {
      if (error instanceof FatalWaitError) throw error
      lastError = error
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100))
  }
  throw new Error(
    `${label} timed out after ${String(timeoutMs)}ms${lastError === undefined ? '' : `: ${lastError instanceof Error ? lastError.message : String(lastError)}`}`,
  )
}

function detachPackagedDmg(mountPoint: string): void {
  try {
    execFileSync('hdiutil', ['detach', mountPoint], { stdio: 'ignore' })
  } catch {
    execFileSync('hdiutil', ['detach', mountPoint, '-force'], { stdio: 'ignore' })
  }
  if (existsSync(mountPoint)) rmdirSync(mountPoint)
}

export function resolvePackagedAppBundle(appOrDmgPath: string): MountedAppBundle {
  const resolved = resolve(appOrDmgPath)
  if (!existsSync(resolved)) {
    throw new Error(`Packaged OmniMux artifact not found at ${resolved}`)
  }

  let mountPoint: string | undefined
  let attached = false
  let appPath = resolved
  try {
    if (resolved.toLowerCase().endsWith('.dmg')) {
      mountPoint = mkdtempSync(join(tmpdir(), 'omnimux-dmg-mount-'))
      execFileSync('hdiutil', ['attach', resolved, '-mountpoint', mountPoint, '-nobrowse', '-readonly'], {
        stdio: 'ignore',
      })
      attached = true
      const apps = readdirSync(mountPoint).filter(entry => entry.endsWith('.app'))
      if (apps.length !== 1) throw new Error(`Expected one app bundle inside the DMG, found ${String(apps.length)}`)
      appPath = join(mountPoint, apps[0]!)
    }

    const executable = join(appPath, 'Contents', 'MacOS', 'OmniMux')
    if (!existsSync(executable)) throw new Error(`Packaged executable not found at ${executable}`)
    const buildInfoPath = join(appPath, 'Contents', 'Resources', 'build-info.json')
    const buildInfo = existsSync(buildInfoPath)
      ? (JSON.parse(readFileSync(buildInfoPath, 'utf8')) as PackagedBuildInfo)
      : {}

    let disposed = false
    return {
      appPath,
      buildInfo,
      dispose() {
        if (disposed) return
        if (mountPoint) detachPackagedDmg(mountPoint)
        disposed = true
      },
    }
  } catch (error) {
    if (mountPoint) {
      try {
        if (attached) detachPackagedDmg(mountPoint)
        else rmdirSync(mountPoint)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Failed to resolve the packaged application and clean up its mount')
      }
    }
    throw error
  }
}

export async function waitForPackagedMacExit(trackedPids: readonly number[], sandboxRoot: string) {
  let leftover = await waitForProcessesToExit(trackedPids, sandboxRoot, 8_000)
  let forced = false
  if (leftover.length > 0) {
    for (const pid of trackedPids) {
      if (isPidAlive(pid)) {
        forced = true
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Already dead.
        }
      }
    }
    leftover = await waitForProcessesToExit(trackedPids, sandboxRoot, 3_000)
  }
  return { forced, leftover }
}

export function isPackagedMacAppTarget(url?: string): boolean {
  return typeof url === 'string' && url.startsWith(APP_URL)
}

export async function launchPackagedMacApp(
  sandbox: GoldenSandbox,
  options: LaunchPackagedMacOptions,
): Promise<PackagedMacSession> {
  assertSandboxIsolation(sandbox)
  const prodOverridePath = join(homedir(), 'Library', 'Application Support', 'OmniMux', 'home', 'desktop-next-location.json')
  if (existsSync(prodOverridePath)) {
    throw new Error(
      `Refusing to launch packaged OmniMux while host location override exists at ${prodOverridePath}`,
    )
  }

  const priorRuns = existingPackagedRuns(sandbox.desktopNextHome)
  const mounted = resolvePackagedAppBundle(options.appOrDmgPath)
  const launchTimeoutMs = options.launchTimeoutMs ?? 45_000
  const readyTimeoutMs = options.readyTimeoutMs ?? 45_000
  const executable = join(mounted.appPath, 'Contents', 'MacOS', 'OmniMux')

  rmSync(join(sandbox.desktopNextHome, 'electron-user-data', 'DevToolsActivePort'), { force: true })
  rmSync(join(sandbox.desktopNextHome, 'DevToolsActivePort'), { force: true })

  const env = buildIsolatedSandboxEnv(sandbox, {
    gatewayBaseUrl: options.gatewayBaseUrl,
    env: options.env,
  })

  const backgroundMode = resolveE2eBackgroundMode(env)
  const capturedStderr: string[] = []
  const capturedStdout: string[] = []
  // Ad-hoc smoke builds change CDHash on every rebuild; without --use-mock-keychain,
  // macOS Keychain blocks Chromium's OSCrypt cookie-store load on loopback WebSockets.
  const launchArgs = [
    '--remote-debugging-port=0',
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ...(backgroundMode !== 'off' ? E2E_BACKGROUND_CHROMIUM_SWITCHES : []),
  ]
  const child: ChildProcess = spawn(executable, launchArgs, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    capturedStdout.push(chunk)
    if (capturedStdout.length > 100) capturedStdout.shift()
  })
  child.stderr?.on('data', (chunk: string) => {
    capturedStderr.push(chunk)
    if (capturedStderr.length > 100) capturedStderr.shift()
  })

  let spawnError: Error | undefined
  child.once('error', error => { spawnError = error })
  const mainPid = child.pid
  const diagnostics = packagedDiagnostics(sandbox.desktopNextHome, mainPid, priorRuns)
  let browser: Browser | undefined
  let focusCdpSession: FocusEmulationCdpSession | undefined
  let closed = false

  try {
    const portFile = await waitFor('DevToolsActivePort', launchTimeoutMs, () => {
      if (spawnError) throw new FatalWaitError(`Packaged OmniMux could not start: ${spawnError.message}`)
      if (child.exitCode !== null) {
        throw new FatalWaitError(
          `Packaged OmniMux exited early (${String(child.exitCode)}): stdout=${capturedStdout.join('').slice(-500)} stderr=${capturedStderr.join('').slice(-500)} logs=${readPackagedLogsTail(sandbox.desktopNextHome)}`,
        )
      }
      return findDevToolsActivePort(sandbox.desktopNextHome)
    })
    const port = Number.parseInt(readFileSync(portFile, 'utf8').split('\n')[0] ?? '', 10)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`Invalid DevToolsActivePort value in ${portFile}`)
    }

    let lastTargetsJson = '[]'
    let lastFetchNote = ''
    await waitFor('CDP dsh-app page target', readyTimeoutMs, async () => {
      if (child.exitCode !== null) {
        throw new FatalWaitError(
          `Packaged OmniMux exited early (${String(child.exitCode)}): stdout=${capturedStdout.join('').slice(-500)} stderr=${capturedStderr.join('').slice(-500)} logs=${readPackagedLogsTail(sandbox.desktopNextHome)}`,
        )
      }
      try {
        const res = await fetch(`http://127.0.0.1:${String(port)}/json/list`)
        lastFetchNote = `http=${String(res.status)}`
        if (!res.ok) return undefined
        const targets = (await res.json()) as Array<{ type?: string; url?: string; title?: string }>
        lastTargetsJson = JSON.stringify(targets.map(t => ({ type: t.type, url: t.url, title: t.title })))
        const readyTarget = targets.find(t => t.type === 'page' && isPackagedMacAppTarget(t.url))
        if (readyTarget) return readyTarget
      } catch (err) {
        lastFetchNote = `fetchErr=${String(err)}`
      }
      return undefined
    }).catch(error => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; ${lastFetchNote}; targets=${lastTargetsJson}; stdout=${capturedStdout.join('').slice(-500)}; stderr=${capturedStderr.join('').slice(-800)}; logs=${readPackagedLogsTail(sandbox.desktopNextHome)}`,
      )
    })

    browser = await waitFor('CDP browser connect', launchTimeoutMs, async () => {
      try {
        return await chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`)
      } catch {
        return undefined
      }
    })

    let lastContextPages = '[]'
    const page = await waitFor('dsh-app renderer page', readyTimeoutMs, async () => {
      const snapshot = browser!.contexts().map(c => c.pages().map(p => p.url()))
      lastContextPages = JSON.stringify(snapshot)
      for (const context of browser!.contexts()) {
        for (const candidate of context.pages()) {
          if (isPackagedMacAppTarget(candidate.url())) return candidate
        }
      }
      return undefined
    }).catch(error => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; targets=${lastTargetsJson}; contextPages=${lastContextPages}; stderr=${capturedStderr.join('').slice(-800)}`,
      )
    })

    const oracle = attachRuntimeOracle(page, options.oracleOptions)
    if (backgroundMode !== 'off') {
      focusCdpSession = await enableFocusEmulation(() => page.context().newCDPSession(page))
    }

    // The main window opens concurrently with the Host. The runtime guide depends on
    // Host plugins and cannot mount in the separate setup or recovery window.
    const readyDeadline = Date.now() + readyTimeoutMs
    await page.waitForFunction(
      appUrl => location.href.startsWith(appUrl) && document.readyState !== 'loading'
        && typeof window.desktopNext?.state === 'function' && typeof window.desktopNext.command === 'function',
      APP_URL,
      { timeout: readyTimeoutMs, polling: 250 },
    )
    await waitForPackagedHostReady(page, readyDeadline - Date.now())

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
        // Ignore capture failures when renderer is already gone.
      }

      const logsDir = join(sandbox.desktopNextHome, 'logs')
      if (existsSync(logsDir)) {
        const destLogs = join(outDir, 'logs')
        mkdirSync(destLogs, { recursive: true })
        for (const file of readdirSync(logsDir)) {
          try {
            copyFileSync(join(logsDir, file), join(destLogs, file))
          } catch {
            // Ignore transient log errors.
          }
        }
      }

      if (capturedStderr.length > 0) {
        writeFileSync(join(outDir, 'stderr.txt'), capturedStderr.join(''), 'utf8')
      }
      if (capturedStdout.length > 0) {
        writeFileSync(join(outDir, 'stdout.txt'), capturedStdout.join(''), 'utf8')
      }
      return outDir
    }

    const killSigkill: PackagedMacSession['killSigkill'] = async (killOptions = {}) => {
      if (closed) return
      closed = true

      const trackedPids = mainPid ? collectDescendantPids(mainPid) : []
      oracle.detach()
      const pendingFocusCdp = focusCdpSession
      focusCdpSession = undefined
      if (!killOptions.skipOracleAssert) {
        oracle.assertClean(`packaged session ${sandbox.name} (before SIGKILL)`)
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
          browser?.close(),
          new Promise(resolveTimeout => setTimeout(resolveTimeout, 2_000)),
        ])
      } catch {
        // Ignore CDP close errors after SIGKILL.
      }

      const leftover = await waitForProcessesToExit(trackedPids, sandbox.rootDir, 8_000)
      mounted.dispose()
      if (leftover.length > 0) {
        throw new Error(`Orphan packaged OmniMux process(es) survived SIGKILL: ${leftover.join(', ')}`)
      }
    }

    let lastQuitElapsedMs: number | undefined
    const close: PackagedMacSession['close'] = async (closeOptions = {}) => {
      if (closed) return
      closed = true

      const trackedPids = mainPid ? collectDescendantPids(mainPid) : []
      oracle.detach()

      const pendingFocusCdp = focusCdpSession
      focusCdpSession = undefined
      await detachFocusCdpSession(pendingFocusCdp, 1_500)

      try {
        await Promise.race([
          browser?.close(),
          new Promise(resolveTimeout => setTimeout(resolveTimeout, 3_000)),
        ])
      } catch {
        // Ignore CDP close errors.
      }

      const quitStartedAt = Date.now()
      if (child.exitCode === null) {
        try {
          child.kill('SIGTERM')
        } catch {
          // Already dead.
        }
      }

      const { forced, leftover } = await waitForPackagedMacExit(trackedPids, sandbox.rootDir)
      const quitElapsedMs = Math.max(0, Date.now() - quitStartedAt)
      lastQuitElapsedMs = quitElapsedMs

      mounted.dispose()
      const readDiagnostics = () => diagnostics.read(closeOptions.allowedDiagnosticPatterns)
      const context = {
        oracle,
        skipOracle: closeOptions.skipOracleAssert,
        skipDiagnostics: closeOptions.skipDiagnosticsAssert,
        readDiagnostics,
      }
      if (leftover.length > 0) {
        throw new PackagedSmokeFailureError('orphan-processes', {
          exitCode: child.exitCode,
          quitElapsedMs,
          orphanProcessNames: sanitizeSurvivingProcessNames(leftover),
          ...collectBestEffortCloseContext(context),
        })
      }
      assertCleanAppExit(child.exitCode, { forced, quitElapsedMs }, context)

      if (!closeOptions.skipOracleAssert) {
        assertSanitizedRuntimeOracle(oracle, `packaged session ${sandbox.name}`, quitElapsedMs)
      }
      if (!closeOptions.skipDiagnosticsAssert) {
        assertSanitizedDiagnostics(readDiagnostics, {
          requireNonEmpty: closeOptions.requireDiagnosticsNonEmpty ?? true,
          emptyPredicate: summary => summary.logFiles.length === 0,
          quitElapsedMs,
        })
      }
    }

    return {
      sandbox,
      appPath: mounted.appPath,
      buildInfo: mounted.buildInfo,
      browser,
      page,
      oracle,
      mainPid,
      get hostExit() { return diagnostics.hostExit },
      get lastQuitElapsedMs() {
        return lastQuitElapsedMs
      },
      dismissPreviewNoticeIfPresent,
      captureFailureArtifacts,
      killSigkill,
      close,
    }
  } catch (error) {
    return failPackagedLaunch(error, child, diagnostics, async () => {
      const startedAt = Date.now()
      let forced = false
      const trackedPids = mainPid ? collectDescendantPids(mainPid) : []
      try {
        await Promise.race([browser?.close(), new Promise(resolveTimeout => setTimeout(resolveTimeout, 2_000))])
      } catch {
        // The process-tree cleanup below is authoritative.
      }
      for (const pid of trackedPids) {
        if (isPidAlive(pid)) {
          try {
            forced = true
            process.kill(pid, 'SIGKILL')
          } catch {
            // Already dead.
          }
        }
      }
      const leftover = await waitForProcessesToExit(trackedPids, sandbox.rootDir, 8_000)
      mounted.dispose()
      const quitElapsedMs = Math.max(0, Date.now() - startedAt)
      if (leftover.length > 0) {
        throw new PackagedSmokeFailureError('orphan-processes', {
          exitCode: child.exitCode,
          quitElapsedMs, orphanProcessNames: sanitizeSurvivingProcessNames(leftover),
        })
      }
      return { forced, quitElapsedMs }
    })
  }
}
