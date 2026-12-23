import { ChildProcess } from 'node:child_process'
import { basename, join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { stopOwnedWindowsApp } from '../../e2e/support/packaged-windows-harness.ts'

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFileSync: run,
}))
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(), setTimeout: async () => {},
}))
afterEach(() => {
  run.mockReset()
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
  await expect(stopOwnedWindowsApp(child, app, new Map())).rejects.toThrow('Unable to inventory')
})

it('does not target a new process reusing a helper PID', async () => {
  const replacement = { ...helper, parentPid: 9, creationTime: '102' }
  const { child, killed } = fixture([[main, helper], [helper], [helper], [replacement], [replacement]])
  const result = await stopOwnedWindowsApp(child, app, new Map())
  expect(killed).toEqual([])
  expect(result.forced).toBe(false)
})
