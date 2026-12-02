// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDebuggerBroker } from '../src/background/debugger-broker.ts'
import { InputStateStore } from '../src/background/input-state.ts'
import type { DebuggerApi } from '../src/background/debugger-session.ts'

describe('createDebuggerBroker (ref-counted shared debugger leases)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function fakeDebuggerApi() {
    const attached = new Set<number>()
    const detachListeners = new Set<(source: chrome.debugger.Debuggee, reason: string) => void>()
    const eventListeners = new Set<(source: chrome.debugger.Debuggee, method: string, params?: unknown) => void>()

    const api: DebuggerApi = {
      attach: vi.fn(async (target) => {
        if (target.tabId === undefined) throw new Error('missing tabId')
        attached.add(target.tabId)
      }),
      detach: vi.fn(async (target) => {
        if (target.tabId !== undefined) attached.delete(target.tabId)
      }),
      sendCommand: vi.fn(async (_target, method) => {
        if (method === 'Target.setAutoAttach') return {}
        return {}
      }),
      onEvent: {
        addListener: (fn) => { eventListeners.add(fn) },
        removeListener: (fn) => { eventListeners.delete(fn) },
      },
      onDetach: {
        addListener: (fn) => { detachListeners.add(fn) },
        removeListener: (fn) => { detachListeners.delete(fn) },
      },
    }

    return {
      api,
      attached,
      emitDetach(tabId: number, reason = 'canceled_by_user') {
        attached.delete(tabId)
        for (const fn of [...detachListeners]) fn({ tabId }, reason)
      },
    }
  }

  it('keeps one CDP attachment across input + devtools owners and detaches only after the final owner releases', async () => {
    const { api, attached } = fakeDebuggerApi()
    const broker = createDebuggerBroker({ api, idleDetachMs: 1_000 })

    const inputLease = await broker.acquire(10, 'input')
    expect(attached.has(10)).toBe(true)
    expect(api.attach).toHaveBeenCalledTimes(1)

    const devtoolsLease = await broker.acquire(10, 'devtools', { domains: ['Network'] })
    expect(api.attach).toHaveBeenCalledTimes(1)
    expect(broker.state()).toEqual({ attached: true, tabId: 10, owners: ['input', 'devtools'] })

    await inputLease.release({ immediate: true })
    expect(attached.has(10)).toBe(true)
    expect(api.detach).not.toHaveBeenCalled()
    expect(broker.state().owners).toEqual(['devtools'])

    await devtoolsLease.release({ immediate: true })
    expect(attached.has(10)).toBe(false)
    expect(api.detach).toHaveBeenCalledTimes(1)
    expect(broker.state().attached).toBe(false)
  })

  it('detaches cleanly on external onDetach, detachTab, and detachAll', async () => {
    const { api, attached, emitDetach } = fakeDebuggerApi()
    const broker = createDebuggerBroker({ api, idleDetachMs: 5_000 })

    await broker.acquire(20, 'input')
    await broker.acquire(21, 'devtools')
    expect(attached.size).toBe(2)

    emitDetach(20)
    expect(broker.attachedSession(20)).toBeUndefined()
    expect(broker.attachedSession(21)).toBeDefined()

    await broker.detachAll()
    expect(attached.size).toBe(0)
    expect(broker.attachedSession(21)).toBeUndefined()
    expect(broker.state().attached).toBe(false)
  })

  it('invokes onTabDetached on external onDetach, detachTab, idle detach, and detachAll so per-tab input modifiers reset', async () => {
    const { api, emitDetach } = fakeDebuggerApi()
    const inputStates = new InputStateStore()
    const broker = createDebuggerBroker({
      api,
      idleDetachMs: 1_000,
      onTabDetached: (tabId) => {
        inputStates.reset(tabId)
      },
    })

    inputStates.get(30).setModifier('Control', true)
    await broker.acquire(30, 'input')
    expect(inputStates.get(30).isModifierHeld('Control')).toBe(true)

    emitDetach(30)
    expect(inputStates.get(30).isModifierHeld('Control')).toBe(false)

    inputStates.get(31).setModifier('Shift', true)
    await broker.acquire(31, 'input')
    await broker.detachTab(31)
    expect(inputStates.get(31).isModifierHeld('Shift')).toBe(false)

    inputStates.get(32).setModifier('Alt', true)
    await broker.acquire(32, 'input')
    await broker.detachAll()
    expect(inputStates.get(32).isModifierHeld('Alt')).toBe(false)

    vi.useFakeTimers()
    inputStates.get(33).setModifier('Meta', true)
    const idleLease = await broker.acquire(33, 'input')
    await idleLease.release()
    expect(inputStates.get(33).isModifierHeld('Meta')).toBe(true)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(inputStates.get(33).isModifierHeld('Meta')).toBe(false)
  })
})
