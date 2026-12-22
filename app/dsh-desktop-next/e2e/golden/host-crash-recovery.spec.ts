import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { expect, it } from 'vitest'
import { DEFAULT_PROFILE } from '../../src/desktop-contract.ts'
import { APP_URL, SHELL_URL } from '../../src/ipc.ts'
import { historyFiles } from '../../src/log-history.ts'
import type { LogRecord } from '../../src/log-record.ts'
import {
  collectDescendantPids,
  createGoldenSandbox,
  isPidAlive,
  launchGoldenElectron,
  waitForProcessesToExit,
  type GoldenSandbox,
  type GoldenElectronSession,
} from '../support/electron-harness.ts'
import { observeElectronRelaunch } from '../support/electron-relaunch.ts'
import { attachRuntimeOracle, readDiagnosticsSummary, type RuntimeOracle } from '../support/runtime-oracle.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const oracleOptions = {
  // A skipped account setup has no session for the Inspiration warm-up.
  allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
  allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
}

function history(desktopHome: string): LogRecord[] {
  const logs = join(desktopHome, 'logs')
  if (!existsSync(logs)) return []
  return historyFiles(logs).sort((a, b) => a.name.localeCompare(b.name)).flatMap(({ file }) => {
    const text = readFileSync(file, 'utf8')
    // The running Desktop may be appending its next record when the file is read.
    return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as LogRecord)
  })
}

async function readyHost(page: Page, sandbox: GoldenSandbox, mainPid: number): Promise<LogRecord> {
  // The shell document is ready before Host plugins have mounted the onboarding controls.
  await page.locator('[data-omnimux-native-runtime]').waitFor({ state: 'visible', timeout: 45_000 })
  await page.getByRole('button', { name: /^(?:跳过|Skip)$/u }).click({ timeout: 15_000 })
  await page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 20_000 })
  const state = await page.evaluate(async () => {
    const desktop = await window.desktopNext?.state()
    return { phase: desktop?.phase, home: desktop?.home, selected: desktop?.selected, closeToTray: desktop?.preferences.closeToTray }
  })
  expect(state).toEqual({ phase: 'ready', home: sandbox.desktopNextHome, selected: DEFAULT_PROFILE, closeToTray: false })

  let host: LogRecord | undefined
  await expect.poll(() => {
    const processes = collectDescendantPids(mainPid)
    const records = history(sandbox.desktopNextHome)
    const run = records.findLast(entry => entry.source === 'electron' && entry.event === 'run.start' && entry.pid === mainPid)
    const spawn = records.findLast(entry => entry.source === 'host.process' && entry.event === 'spawn'
      && entry.runId === run?.runId && entry.pid > 1 && entry.pid !== mainPid && processes.includes(entry.pid))
    host = spawn
    return Boolean(spawn && records.some(entry => entry.runId === spawn.runId && entry.sequence > spawn.sequence
      && entry.source === 'desktop.backend' && entry.event === 'phase' && entry.fields?.phase === 'ready'))
  }, { timeout: 8_000, message: 'a live Host descendant has a matching spawn and ready record' }).toBe(true)
  if (!host) throw new Error('Could not identify the ready Host')
  return host
}

it('restarts from native recovery after an isolated Host crash and opens the same profile with a new Host', async () => {
  const sandbox = createGoldenSandbox('host-crash-recovery', { initialPreferences: { closeToTray: false } })
  const gateway = await ScriptedGateway.start()
  const relaunch = observeElectronRelaunch(sandbox)
  let original: GoldenElectronSession | undefined
  let replacement: { browser: Browser; mainPid: number } | undefined
  let replacementOracle: RuntimeOracle | undefined
  let clickedRestart = false
  try {
    const first = original = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      env: { OMNIMUX_BASE_URL: `${gateway.baseUrl}/v1` },
      args: relaunch.args,
      oracleOptions,
    })
    const child = first.app.process()
    const mainPid = child.pid
    if (mainPid === undefined) throw new Error('The isolated Electron main PID is unavailable')
    await first.dismissPreviewNoticeIfPresent()
    const initialHost = await readyHost(first.page, sandbox, mainPid)
    expect(await first.assertAllProductBundlesPresent()).toContain('omnimux')
    first.oracle.assertClean('before Host crash')
    const initialProcesses = collectDescendantPids(mainPid)
    expect(initialHost.pid).not.toBe(mainPid)
    expect(initialProcesses).toContain(initialHost.pid)
    process.kill(initialHost.pid, 'SIGKILL')

    const recoveryWindow = () => first.app.windows().find(page => {
      const url = new URL(page.url(), SHELL_URL)
      return `${url.protocol}//${url.host}${url.pathname}` === SHELL_URL && url.hash === '#recovery'
    })
    await expect.poll(() => Boolean(recoveryWindow()), {
      timeout: 15_000,
      message: 'the native recovery window opens after the Host exits',
    }).toBe(true)
    const recovery = recoveryWindow()
    if (!recovery) throw new Error('The native recovery window disappeared')
    const restart = recovery.locator('a[href="dsh-recovery://restart"]')
    await restart.waitFor({ state: 'visible', timeout: 10_000 })
    expect(first.page.isClosed()).toBe(true)
    expect(isPidAlive(mainPid)).toBe(true)
    const failure = await recovery.evaluate(async () => {
      const state = await window.desktopNext?.state()
      return { phase: state?.phase, failureStage: state?.failureStage, signal: state?.failureExit?.signal }
    })
    expect(failure).toEqual({ phase: 'recovery', failureStage: 'host-runtime', signal: 'SIGKILL' })
    const details = recovery.locator('[data-recovery-failure-details]')
    await details.locator('summary').click()
    await expect.poll(async () => /\bSIGKILL\b/u.test(await details.locator('pre').innerText()), {
      timeout: 5_000,
      message: 'native recovery shows the Host exit signal',
    }).toBe(true)
    expect(history(sandbox.desktopNextHome)).toContainEqual(expect.objectContaining({
      runId: initialHost.runId,
      pid: initialHost.pid,
      source: 'host.process',
      event: 'exit',
      fields: expect.objectContaining({ signal: 'SIGKILL', expected: false }),
    }))

    const originalProcesses = [...new Set([...initialProcesses, ...collectDescendantPids(mainPid)])]
    relaunch.forgetEndpoint()
    clickedRestart = true
    await restart.click()
    await expect.poll(() => child.exitCode, {
      timeout: 15_000, message: 'native Restart exits the original Electron main process cleanly',
    }).toBe(0)
    await expect.poll(async () => Boolean(replacement ??= await relaunch.connect(mainPid)), {
      timeout: 20_000, message: 'native Restart starts a new owned Electron process',
    }).toBe(true)
    if (!replacement) throw new Error('Could not attach to the relaunched Electron')
    await expect.poll(() => originalProcesses.filter(isPidAlive), {
      timeout: 8_000, message: 'the original Electron and its descendants exit after Restart',
    }).toEqual([])

    const workbench = () => replacement?.browser.contexts().flatMap(context => context.pages())
      .find(page => page.url().startsWith(APP_URL))
    await expect.poll(() => Boolean(workbench()), {
      timeout: 25_000, message: 'the relaunched Electron opens the normal workbench',
    }).toBe(true)
    const page = workbench()
    if (!page) throw new Error('The relaunched workbench disappeared')
    replacementOracle = attachRuntimeOracle(page, oracleOptions)
    const replacementHost = await readyHost(page, sandbox, replacement.mainPid)
    expect(replacementHost.pid).not.toBe(initialHost.pid)
    expect(replacementHost.runId).not.toBe(initialHost.runId)
    expect(await first.assertAllProductBundlesPresent()).toContain('omnimux')
    replacementOracle.assertClean('after native Restart')
    const replacementProcesses = collectDescendantPids(replacement.mainPid)
    await page.evaluate(() => { void window.desktopNext?.command({ type: 'quit' }) })
    expect(await waitForProcessesToExit(replacementProcesses, sandbox.rootDir, 12_000)).toEqual([])
    const records = history(sandbox.desktopNextHome)
    for (const runId of [initialHost.runId, replacementHost.runId]) {
      expect(records.some(entry => entry.runId === runId && entry.source === 'electron' && entry.event === 'run.end')).toBe(true)
    }

    const { errors } = readDiagnosticsSummary(sandbox.desktopNextHome)
    const unexpected = errors.filter(({ entry }) => {
      if (entry.runId !== initialHost.runId) return true
      if (entry.source === 'host.process' && entry.event === 'exit') {
        return entry.pid !== initialHost.pid || entry.fields?.signal !== 'SIGKILL' || entry.fields.expected !== false
      }
      if (entry.source === 'desktop.memory' && entry.event === 'memory.snapshot') {
        const incident = entry.data as { triggers?: Array<{ process: string; pid: number; reason: string; signal: string }>; droppedTriggers?: number } | undefined
        const trigger = incident?.triggers?.[0]
        return incident?.triggers?.length !== 1 || Boolean(incident.droppedTriggers)
          || trigger?.process !== 'host' || trigger.pid !== initialHost.pid
          || trigger.reason !== 'unexpected' || trigger.signal !== 'SIGKILL'
      }
      const detail = entry.error
      const message = typeof detail === 'object' && detail !== null && 'message' in detail ? detail.message : undefined
      return entry.source !== 'desktop' || entry.event !== 'runtime.failed' || entry.fields?.stage !== 'host-runtime'
        || typeof message !== 'string' || !message.startsWith('dsh desktop host was terminated by SIGKILL')
    })
    expect(unexpected.map(({ entry }) => ({ source: entry.source, event: entry.event, level: entry.level }))).toEqual([])
    expect(gateway.getUnexpectedRequests()).toEqual([])
  } catch (error) {
    if (!original) throw error
    const artifactDir = await original.captureFailureArtifacts('host-crash-recovery')
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
  } finally {
    try {
      replacementOracle?.detach()
      await replacement?.browser.close()
      if (clickedRestart) {
        const live = relaunch.killRemaining()
        expect(await waitForProcessesToExit(live, sandbox.rootDir)).toEqual([])
      }
      await original?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
    } finally {
      await gateway.close()
      await sandbox.cleanup()
    }
  }
})
