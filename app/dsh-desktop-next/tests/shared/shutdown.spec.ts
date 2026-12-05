import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDesktopExitCoordinator,
  createDesktopShutdown,
  DESKTOP_QUIT_FORCE_EXIT_MS,
  finalizeDesktopQuit,
  installShutdownRequests,
  type DesktopQuitEvent,
  type DesktopQuitSource,
  type DesktopSignalSource,
} from '../../src/shutdown.ts'

afterEach(() => { vi.useRealTimers() })

describe('application shutdown requests', () => {
  it('relaunches only a successful exit after a mode change', () => {
    const beforeExit = vi.fn()
    const native = {
      prepareToQuit: vi.fn(),
      relaunch: vi.fn(),
      exit: vi.fn(),
    }
    const coordinator = createDesktopExitCoordinator(native, beforeExit)

    coordinator.requestRelaunch()
    coordinator.finish(0)

    expect(beforeExit).toHaveBeenCalledOnce()
    expect(native.prepareToQuit).toHaveBeenCalledOnce()
    expect(native.relaunch).toHaveBeenCalledOnce()
    expect(native.exit).toHaveBeenCalledWith(0)
  })

  it('does not relaunch a failed generation', () => {
    const native = {
      prepareToQuit: vi.fn(),
      relaunch: vi.fn(),
      exit: vi.fn(),
    }
    const coordinator = createDesktopExitCoordinator(native, () => {})

    coordinator.requestRelaunch()
    coordinator.finish(1)

    expect(native.relaunch).not.toHaveBeenCalled()
    expect(native.exit).toHaveBeenCalledWith(1)
  })

  it('passes an explicit one-shot argument list to a successful relaunch', () => {
    const native = {
      prepareToQuit: vi.fn(),
      relaunch: vi.fn(),
      exit: vi.fn(),
    }
    const coordinator = createDesktopExitCoordinator(native, () => {})

    coordinator.requestRelaunch(['desktop-main.cjs', '--dsh-desktop-recovery'])
    coordinator.finish(0)

    expect(native.relaunch).toHaveBeenCalledWith([
      'desktop-main.cjs',
      '--dsh-desktop-recovery',
    ])
  })

  it('exits after graceful disposal and ignores later completions', async () => {
    const dispose = vi.fn(async () => {})
    const exit = vi.fn()
    const shutdown = createDesktopShutdown(dispose, exit)

    await shutdown.request(0)
    await shutdown.request(1)

    expect(dispose).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('forces a wedged shutdown after the grace period', async () => {
    vi.useFakeTimers()
    const exit = vi.fn()
    const shutdown = createDesktopShutdown(
      () => new Promise<void>(() => {}),
      exit,
      25,
    )
    const request = shutdown.request(0)

    await vi.advanceTimersByTimeAsync(25)

    expect(request).toBeInstanceOf(Promise)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('marks a failed disposal so a requested relaunch cannot proceed', async () => {
    const exit = vi.fn()
    const shutdown = createDesktopShutdown(
      async () => { throw new Error('dispose failed') },
      exit,
    )

    await shutdown.request(0)

    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('escalates a repeated request without waiting for disposal', async () => {
    let finish!: () => void
    const dispose = () => new Promise<void>((resolve) => { finish = resolve })
    const exit = vi.fn()
    const shutdown = createDesktopShutdown(dispose, exit, 5_000)
    const first = shutdown.request(0)
    await Promise.resolve()

    void shutdown.request(130)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(130)

    finish()
    await first
    expect(exit).toHaveBeenCalledOnce()
  })

  it('routes native quit and process signals through one removable coordinator', () => {
    const signalListeners = new Map<string, () => void>()
    const appListeners = new Map<string, (...args: never[]) => void>()
    const signals: DesktopSignalSource = {
      on: (event, listener) => signalListeners.set(event, listener),
      off: (event, listener) => {
        if (signalListeners.get(event) === listener) signalListeners.delete(event)
      },
    }
    const app: DesktopQuitSource = {
      on: (event, listener) => appListeners.set(event, listener as (...args: never[]) => void),
      off: (event, listener) => {
        if (appListeners.get(event) === listener) appListeners.delete(event)
      },
    }
    const requestQuit = vi.fn()
    const remove = installShutdownRequests(signals, app, requestQuit)
    const quitEvent = { preventDefault: vi.fn() }

    signalListeners.get('SIGINT')?.()
    signalListeners.get('SIGTERM')?.()
    ;(appListeners.get('before-quit') as ((event: DesktopQuitEvent) => void) | undefined)?.(quitEvent)
    appListeners.get('window-all-closed')?.()

    expect(requestQuit.mock.calls).toEqual([[130], [0], [0]])
    expect(quitEvent.preventDefault).toHaveBeenCalledOnce()

    remove()
    expect(signalListeners.size).toBe(0)
    expect(appListeners.size).toBe(0)
  })

  it('destroys remaining windows, preserves relaunch ordering before quit, and forces exit(0) if quit stalls', async () => {
    vi.useFakeTimers()
    const order: string[] = []
    const liveWin = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(() => { order.push('destroy:live') }),
    }
    const deadWin = {
      isDestroyed: vi.fn(() => true),
      destroy: vi.fn(() => { order.push('destroy:dead') }),
    }
    const relaunch = vi.fn(() => { order.push('relaunch') })
    const quit = vi.fn(() => { order.push('quit') })
    const exit = vi.fn((code: number) => { order.push(`exit:${code}`) })

    const cancel = finalizeDesktopQuit({
      windows: [liveWin, deadWin, undefined],
      relaunch,
      quit,
      exit,
    })

    expect(liveWin.destroy).toHaveBeenCalledOnce()
    expect(deadWin.destroy).not.toHaveBeenCalled()
    expect(order).toEqual(['destroy:live', 'relaunch', 'quit'])
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(DESKTOP_QUIT_FORCE_EXIT_MS - 1)
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
    cancel()

    const exitAfterWillQuit = vi.fn()
    let willQuitCb: (() => void) | undefined
    finalizeDesktopQuit({
      windows: [],
      onWillQuit: cb => { willQuitCb = cb },
      quit: () => { willQuitCb?.() },
      exit: exitAfterWillQuit,
    })
    await vi.advanceTimersByTimeAsync(DESKTOP_QUIT_FORCE_EXIT_MS + 100)
    expect(exitAfterWillQuit).not.toHaveBeenCalled()
  })
})

it('property #631: successful native quit destroys live windows and exits exactly once only if will-quit stalls', async () => {
  vi.useFakeTimers()

  await fc.assert(fc.asyncProperty(
    fc.array(fc.constantFrom('live', 'closed', 'missing'), { maxLength: 5 }),
    fc.boolean(),
    fc.constantFrom('early', 'last-ms', 'stalled'),
    async (windowStates, relaunch, willQuit) => {
      const order: string[] = []
      const windows = windowStates.map((state, index) => state === 'missing' ? undefined : {
        isDestroyed: () => state === 'closed',
        destroy: () => { order.push(`destroy:${index}`) },
      })
      let onWillQuit: (() => void) | undefined
      const cancel = finalizeDesktopQuit({
        windows,
        relaunch: relaunch ? () => { order.push('relaunch') } : undefined,
        onWillQuit: cb => { onWillQuit = cb },
        quit: () => {
          order.push('quit')
          if (willQuit === 'early') onWillQuit?.()
        },
        exit: code => { order.push(`exit:${code}`) },
      })
      try {
        const expected = windowStates.flatMap((state, index) => state === 'live' ? [`destroy:${index}`] : [])
        if (relaunch) expected.push('relaunch')
        expected.push('quit')

        await vi.advanceTimersByTimeAsync(DESKTOP_QUIT_FORCE_EXIT_MS - 1)
        expect(order).toEqual(expected)
        if (willQuit === 'last-ms') onWillQuit?.()
        if (willQuit === 'stalled') expected.push('exit:0')
        await vi.advanceTimersByTimeAsync(DESKTOP_QUIT_FORCE_EXIT_MS + 1)
        expect(order).toEqual(expected)
      } finally {
        cancel()
      }
    },
  ), {
    seed: 631,
    numRuns: 32,
    examples: [[['live', 'closed', 'missing'], true, 'stalled'], [[], false, 'early']],
  })
})
