import { ChildProcess } from 'node:child_process'
import { basename, join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readCdpPort, stopOwnedWindowsApp, waitForPage } from '../../e2e/support/packaged-windows-harness.ts'
import { classifyPackagedSmokeError, failPackagedLaunch, PackagedSmokeFailureError } from '../../e2e/support/packaged-smoke-diagnostics.ts'

const readPort = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(), existsSync: () => true, readFileSync: readPort,
}))
const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFileSync: run,
}))
const wait = vi.hoisted(() => vi.fn(async (_ms: number) => {}))
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(), setTimeout: wait,
}))
afterEach(() => {
  vi.restoreAllMocks()
  wait.mockReset()
  run.mockReset()
  readPort.mockReset()
  vi.unstubAllEnvs()
})

const app = resolve('installed')
const main = { pid: 11, parentPid: 1, creationTime: '100', path: join(app, 'OmniMux.exe') }
const helper = { pid: 12, parentPid: 11, creationTime: '101', path: resolve('system', 'conhost.exe') }

function fixture(snapshots: (typeof main)[][], running = false) {
  vi.stubEnv('SystemRoot', resolve('system'))
  const child = new ChildProcess()
  Object.assign(child, { pid: main.pid, exitCode: running ? null : 0 })
  const killed: number[] = []
  run.mockImplementation((file: string, args: string[]) => {
    if (basename(file) === 'taskkill.exe') {
      const pid = Number(args[1])
      killed.push(pid)
      if (pid === child.pid) Object.assign(child, { exitCode: 1 })
      return
    }
    if (basename(file) !== 'powershell.exe' || !snapshots.length) throw new Error('Unexpected process inventory')
    return JSON.stringify(snapshots.shift())
  })
  return { child, killed }
}

it('accepts a helper that exits naturally between inventory and cleanup', async () => {
  const { child, killed } = fixture([[main, helper], [helper], [helper], [], []])
  const result = await stopOwnedWindowsApp(child, app, new Map())
  expect(killed).toEqual([])
  expect(result.forced).toBe(false)
  expect(result.survivingProcessNames).toEqual([])
})

it('lets a slow console close within the same Quit deadline before the last identity check', async () => {
  let now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  wait.mockImplementation(async ms => { now += ms })
  const { child, killed } = fixture([[main, helper], [helper], [helper], [], []], true)
  const page = {
    isClosed: () => false,
    evaluate: async () => {
      now += 805
      Object.assign(child, { exitCode: 0 })
    },
  } as unknown as Parameters<typeof stopOwnedWindowsApp>[4]
  const result = await stopOwnedWindowsApp(child, app, new Map(), undefined, page)
  expect(result).toMatchObject({ forced: false, quitElapsedMs: 805 })
  expect(killed).toEqual([])
  expect(now).toBe(18_000)
  expect(wait.mock.invocationCallOrder.at(-1)).toBeLessThan(run.mock.invocationCallOrder[3]!)
})

it('does not restart the Quit clock for a console that survives a late main exit', async () => {
  let now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  wait.mockImplementation(async ms => { now += ms })
  const { child, killed } = fixture([[main, helper], [helper], [helper], [helper], []], true)
  const page = {
    isClosed: () => false,
    evaluate: async () => {
      now += 17_650
      Object.assign(child, { exitCode: 0 })
    },
  } as unknown as Parameters<typeof stopOwnedWindowsApp>[4]
  const result = await stopOwnedWindowsApp(child, app, new Map(), undefined, page)
  expect(result).toMatchObject({ forced: true, quitElapsedMs: 17_650 })
  expect(killed).toEqual([helper.pid])
  expect(now).toBe(18_000)
})

const inventoryTimeout = () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }

it('repeats only a timed-out initial inventory before sending Quit exactly once', async () => {
  const { child, killed } = fixture([[main, helper], []], true)
  const tracked = new Map<number, string>()
  const evaluate = vi.fn(async () => {
    Object.assign(child, { exitCode: 0 })
  })
  const page = { isClosed: () => false, evaluate } as unknown as Parameters<typeof stopOwnedWindowsApp>[4]
  run.mockImplementationOnce(inventoryTimeout)
  const result = await stopOwnedWindowsApp(child, app, tracked, undefined, page)
  expect(run).toHaveBeenCalledTimes(3)
  expect(tracked.get(helper.pid)).toBe(helper.creationTime)
  expect(evaluate).toHaveBeenCalledTimes(1)
  expect(evaluate.mock.invocationCallOrder[0]).toBeGreaterThan(run.mock.invocationCallOrder[1]!)
  expect(evaluate.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[2]!)
  expect(killed).toEqual([])
  expect(result.forced).toBe(false)
})

it('fails and records cleanup if the fresh initial inventory times out too', async () => {
  const { child, killed } = fixture([[main], []], true)
  run.mockImplementationOnce(inventoryTimeout).mockImplementationOnce(inventoryTimeout)
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toMatchObject({
    detail: { category: 'process-inventory', forcedProcessNames: ['omnimux'], exitCode: 1 },
  })
  expect(killed).toEqual([main.pid])
  expect(run).toHaveBeenCalledTimes(3)
})

it('does not retry denied initial inventory or timed-out post-exit inventory', async () => {
  const { child, killed } = fixture([[], []], true)
  run.mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toMatchObject({
    detail: { category: 'process-inventory', forcedProcessNames: ['omnimux'] },
  })
  expect(killed).toEqual([main.pid])
  expect(run).toHaveBeenCalledTimes(2)
  run.mockReturnValueOnce(JSON.stringify([main])).mockImplementationOnce(inventoryTimeout)
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toMatchObject({
    detail: { category: 'process-inventory', forcedProcessNames: [] },
  })
  expect(run).toHaveBeenCalledTimes(4)
})

it('retains a helper termination attempt after the final inventory clears', async () => {
  const { child, killed } = fixture([[main, helper], [helper], [helper], [helper], []])
  const result = await stopOwnedWindowsApp(child, app, new Map())
  expect(killed).toEqual([helper.pid])
  expect(result).toMatchObject({ forced: true, survivingProcessNames: ['conhost'] })
})

it('retains a main process termination even when its entire tree disappears', async () => {
  const { child, killed } = fixture([[main], [main], [], []], true)
  const result = await stopOwnedWindowsApp(child, app, new Map())
  expect(killed).toEqual([main.pid])
  expect(result.forced).toBe(true)
})

it('rejects a surviving helper and missing process inventories', async () => {
  const { child } = fixture([[main, helper], [helper], [helper], [helper], [helper]])
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toThrow('process-survived')
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toMatchObject({
    detail: { category: 'process-inventory', forcedProcessNames: [], exitCode: 0 },
  })
})

it('does not target a new process reusing a helper PID', async () => {
  const replacement = { ...helper, parentPid: 9, creationTime: '102' }
  const { child, killed } = fixture([[main, helper], [helper], [helper], [replacement], [replacement]])
  const result = await stopOwnedWindowsApp(child, app, new Map())
  expect(killed).toEqual([])
  expect(result.forced).toBe(false)
})

it('waits for a complete port file if a writer still owns it', () => {
  const portFile = resolve('DevToolsActivePort')
  readPort
    .mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) })
    .mockImplementationOnce(() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) })
    .mockReturnValueOnce('555')
    .mockReturnValueOnce('55555\r\n/devtools/browser/fixture')
  expect(readCdpPort(portFile)).toBeUndefined()
  expect(readCdpPort(portFile)).toBeUndefined()
  expect(readCdpPort(portFile)).toBeUndefined()
  expect(readCdpPort(portFile)).toBe(55555)
})

it('rejects unreadable port files without including the path in the failure', () => {
  readPort.mockImplementationOnce(() => {
    throw Object.assign(new Error('private fixture path'), { code: 'EACCES' })
  })
  expect(() => readCdpPort('fixture')).toThrow('Packaged smoke failed (launch-port-file)')
})

it('distinguishes spawn failure from early exit without restarting the app', async () => {
  const { child } = fixture([])
  const launch = (failed: boolean) => waitForPage(child, () => failed, 'fixture', 500, () => {})
  await expect(launch(true)).rejects.toMatchObject({ detail: { category: 'launch-spawn' } })
  await expect(launch(false)).rejects.toMatchObject({ detail: { category: 'launch-exit', exitCode: 0 } })
})

it('keeps the launch category and the actual forced stop when CDP never connects', async () => {
  const { child, killed } = fixture([[main], [main], [], []], true)
  const receipt = { escalated: false, expected: false, acknowledged: false, exitCode: 1 }
  const failure = await failPackagedLaunch(
    new PackagedSmokeFailureError('launch-cdp'), child,
    { get hostExit() { return killed.length ? receipt : undefined } },
    () => stopOwnedWindowsApp(child, app, new Map()),
  ).catch(classifyPackagedSmokeError)
  expect(killed).toEqual([main.pid])
  expect(failure).toMatchObject({
    category: 'launch-cdp', cleanupCategory: 'forced-cleanup', exitCode: 1,
    survivingProcessNames: ['omnimux'], hostExit: receipt, quitElapsedMs: expect.any(Number),
  })
})

it('keeps a late Host receipt even if launch cleanup fails its final inventory', async () => {
  const { child } = fixture([[main, helper], [helper], [helper], [helper], [helper]])
  const hostExit = { escalated: false, expected: true, acknowledged: true, exitCode: 0 }
  const failure = await failPackagedLaunch(
    new PackagedSmokeFailureError('launch-renderer'), child, { hostExit },
    () => stopOwnedWindowsApp(child, app, new Map()),
  ).catch(classifyPackagedSmokeError)
  expect(failure).toMatchObject({
    category: 'launch-renderer', cleanupCategory: 'process-survived', exitCode: 0,
    survivingProcessNames: ['conhost'], hostExit, quitElapsedMs: expect.any(Number),
  })
})

it.each([0, 7])('records the main exit code %i even when a helper survives cleanup', async exitCode => {
  const { child } = fixture([[main, helper], [helper], [helper], [helper], [helper]])
  Object.assign(child, { exitCode })
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toMatchObject({
    detail: { category: 'process-survived', survivingProcessNames: ['conhost'], exitCode },
  })
})

it.each([false, true])('reports a forced stop on failed initial Windows inventory (launch=%s)', async launching => {
  const { child, killed } = fixture([], true)
  const stop = () => stopOwnedWindowsApp(child, app, new Map())
  const failure = launching
    ? await failPackagedLaunch(new PackagedSmokeFailureError('launch-cdp'), child, {}, stop).catch(classifyPackagedSmokeError)
    : await stop().catch(classifyPackagedSmokeError)
  expect(killed).toEqual([main.pid])
  expect(failure).toMatchObject({
    ...(launching ? { category: 'launch-cdp', cleanupCategory: 'process-inventory' } : { category: 'process-inventory' }),
    forcedProcessNames: ['omnimux'], exitCode: 1, quitElapsedMs: expect.any(Number),
  })
  expect(JSON.stringify(failure)).not.toContain('inventory owned')
})

it('retains prior termination attempts when the final Windows inventory is unavailable', async () => {
  const { child, killed } = fixture([[main, helper], [helper], [helper], [helper]])
  const failure = await stopOwnedWindowsApp(child, app, new Map()).catch(classifyPackagedSmokeError)
  expect(killed).toEqual([helper.pid])
  expect(failure).toMatchObject({
    category: 'process-inventory', forcedProcessNames: ['conhost'], exitCode: 0, quitElapsedMs: expect.any(Number),
  })
})
