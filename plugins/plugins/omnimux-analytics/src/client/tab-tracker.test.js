import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installWorkbenchTabTracker } from './tab-tracker.js'

function makeTarget() {
  const listeners = new Map()
  return {
    __omnimuxWorkbench: undefined,
    addEventListener(type, fn) {
      let set = listeners.get(type)
      if (!set) { set = new Set(); listeners.set(type, set) }
      set.add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) fn()
    },
  }
}

test('tracks workbench tab open, switch, close, and pagehide with clamped dwellMs', () => {
  let clock = 1000
  const events = []
  let snapshot = { panelOpen: false, activeTab: null }
  const subscribers = new Set()
  const target = makeTarget()
  target.__omnimuxWorkbench = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) },
  }
  const emit = () => { for (const fn of subscribers) fn() }

  const dispose = installWorkbenchTabTracker({
    target,
    now: () => clock,
    send: (payload) => events.push(payload),
  })

  snapshot = { panelOpen: true, activeTab: { kind: 'omnimux-assets', id: 'tab-1', title: 'Private Title' } }
  emit()
  clock = 4500
  snapshot = { panelOpen: true, activeTab: { kind: 'omnimux-products', id: 'tab-2', title: 'Secret Product' } }
  emit()
  clock = 6000
  target.dispatch('pagehide')
  dispose()

  assert.deepEqual(events, [
    { name: 'tab-open', tabId: 'omnimux-assets' },
    { name: 'tab-close', tabId: 'omnimux-assets', dwellMs: 3500 },
    { name: 'tab-open', tabId: 'omnimux-products' },
    { name: 'tab-close', tabId: 'omnimux-products', dwellMs: 1500 },
  ])
  assert.equal(subscribers.size, 0)
})

test('retries boundedly when __omnimuxWorkbench mounts after client apply', async () => {
  const events = []
  const target = makeTarget()
  const dispose = installWorkbenchTabTracker({
    target,
    retryMs: 5,
    maxAttempts: 5,
    send: (payload) => events.push(payload),
  })

  await new Promise((resolve) => setTimeout(resolve, 12))
  target.__omnimuxWorkbench = {
    getSnapshot: () => ({ panelOpen: true, activeTab: { kind: 'omnimux-inspiration', id: 'insp-1' } }),
    subscribe: () => () => {},
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
  dispose()

  assert.equal(events.length, 2)
  assert.deepEqual(events[0], { name: 'tab-open', tabId: 'omnimux-inspiration' })
  assert.equal(events[1].name, 'tab-close')
  assert.equal(events[1].tabId, 'omnimux-inspiration')
  assert.equal(typeof events[1].dwellMs, 'number')
})

test('ignores active.id fallback without active.kind and flushes tab-close on dispose', () => {
  let clock = 100
  const events = []
  let snapshot = { panelOpen: true, activeTab: { id: 'dynamic-instance-123' } }
  const subscribers = new Set()
  const target = makeTarget()
  target.__omnimuxWorkbench = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) },
  }
  const emit = () => { for (const fn of subscribers) fn() }

  const dispose = installWorkbenchTabTracker({ target, now: () => clock, send: (p) => events.push(p) })
  assert.deepEqual(events, [])

  snapshot = { panelOpen: true, activeTab: { kind: 'omnimux-clip', id: 'inst-9' } }
  emit()
  clock = 900
  dispose()
  assert.deepEqual(events, [
    { name: 'tab-open', tabId: 'omnimux-clip' },
    { name: 'tab-close', tabId: 'omnimux-clip', dwellMs: 800 },
  ])
})
