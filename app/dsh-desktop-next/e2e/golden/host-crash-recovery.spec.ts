import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEFAULT_PROFILE } from '../../src/desktop-contract.ts'
import { SHELL_URL } from '../../src/ipc.ts'
import { historyFiles } from '../../src/log-history.ts'
import type { LogRecord } from '../../src/log-record.ts'
import {
  collectDescendantPids,
  createGoldenSandbox,
  isPidAlive,
  launchGoldenElectron,
  waitForProcessesToExit,
  type GoldenElectronSession,
} from '../support/electron-harness.ts'
import { readDiagnosticsSummary } from '../support/runtime-oracle.ts'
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

async function readyHost(session: GoldenElectronSession, previousRunId?: string): Promise<LogRecord> {
  await session.dismissPreviewNoticeIfPresent()
  await session.page.getByRole('button', { name: /^(?:跳过|Skip)$/u }).click({ timeout: 15_000 })
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 20_000 })
  const state = await session.page.evaluate(async () => {
    const desktop = await window.desktopNext?.state()
    return { phase: desktop?.phase, home: desktop?.home, selected: desktop?.selected, closeToTray: desktop?.preferences.closeToTray }
  })
  expect(state).toEqual({ phase: 'ready', home: session.sandbox.desktopNextHome, selected: DEFAULT_PROFILE, closeToTray: false })

  const mainPid = session.mainPid
  if (mainPid === undefined) throw new Error('The isolated Electron main PID is unavailable')
  let host: LogRecord | undefined
  await expect.poll(() => {
    const processes = collectDescendantPids(mainPid)
    const records = history(session.sandbox.desktopNextHome)
    const spawn = records.findLast(entry => entry.source === 'host.process' && entry.event === 'spawn'
      && entry.runId !== previousRunId && entry.pid > 1 && entry.pid !== mainPid && processes.includes(entry.pid))
    host = spawn
    return Boolean(spawn && records.some(entry => entry.runId === spawn.runId && entry.sequence > spawn.sequence
      && entry.source === 'desktop.backend' && entry.event === 'phase' && entry.fields?.phase === 'ready'))
  }, { timeout: 8_000, message: 'a live Host descendant has a matching spawn and ready record' }).toBe(true)
  if (!host) throw new Error('Could not identify the ready Host')
  return host
}

it('shows native recovery after an isolated Host crash and reopens the same profile with a new Host', async () => {
  const sandbox = createGoldenSandbox('host-crash-recovery', { initialPreferences: { closeToTray: false } })
  const gateway = await ScriptedGateway.start()
  const launchOptions = { gatewayBaseUrl: gateway.baseUrl, env: { OMNIMUX_BASE_URL: `${gateway.baseUrl}/v1` }, oracleOptions }
  let current: GoldenElectronSession | undefined
  try {
    const first = current = await launchGoldenElectron(sandbox, launchOptions)
    const initialHost = await readyHost(first)
    expect(await first.assertAllProductBundlesPresent()).toContain('omnimux')
    first.oracle.assertClean('before Host crash')
    const mainPid = first.mainPid
    if (mainPid === undefined) throw new Error('The isolated Electron main PID is unavailable')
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
    await recovery.locator('a[href="dsh-recovery://restart"]').waitFor({ state: 'visible', timeout: 10_000 })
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

    // Quit through native Recovery and start a new Electron process with the same isolated data.
    await recovery.locator('a[href="dsh-recovery://quit"]').click()
    await first.close({ skipDiagnosticsAssert: true })
    expect(await waitForProcessesToExit(initialProcesses, sandbox.rootDir)).toEqual([])

    const second = current = await launchGoldenElectron(sandbox, launchOptions)
    const replacementHost = await readyHost(second, initialHost.runId)
    expect(replacementHost.pid).not.toBe(initialHost.pid)
    expect(replacementHost.runId).not.toBe(initialHost.runId)
    expect(await second.assertAllProductBundlesPresent()).toContain('omnimux')
    await second.close({ skipDiagnosticsAssert: true })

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
    current = undefined
  } catch (error) {
    if (!current) throw error
    const artifactDir = await current.captureFailureArtifacts('host-crash-recovery')
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
  } finally {
    try {
      await current?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
    } finally {
      await gateway.close()
      await sandbox.cleanup()
    }
  }
})
