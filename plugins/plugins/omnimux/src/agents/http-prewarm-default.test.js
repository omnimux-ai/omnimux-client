import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mountHubHttp } from '../host/http.js'
import { parseHubConfig } from '../config.js'

describe('mountHubHttp agent prewarm default', () => {
  it('does not schedule background agent prewarm by default', async () => {
    const scheduled = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = function patchedSetTimeout(fn, delay, ...args) {
      if (delay === 600) scheduled.push(delay)
      return realSetTimeout.call(this, fn, delay, ...args)
    }
    let cleanup
    try {
      const routes = new Map()
      mountHubHttp({
        webServer: {
          register(route) {
            routes.set(route.path, route.handler)
            return () => routes.delete(route.path)
          },
        },
        effect(factory) {
          cleanup = factory()
        },
      }, {
        store: { read: () => null, write() {} },
        identity: { get: () => null },
        siteBaseUrl: 'https://omnimux.ai',
        clientName: 'test',
        hub: parseHubConfig({}),
        brand: {},
        homeDir: '/tmp',
        profile: 'test',
        appsStore: { view: () => ({ apps: [] }) },
        tabsStore: { remove() {} },
        accountMetaStore: {},
        avatarStore: {},
      })
      assert.ok(routes.has('/omnimux/agents'))
      assert.deepEqual(scheduled, [], 'mountHubHttp must not auto-schedule 600ms agent prewarm by default')
    } finally {
      globalThis.setTimeout = realSetTimeout
      cleanup?.()
    }
  })

  it('still schedules background agent prewarm when prewarmAgents is explicitly true', async () => {
    const scheduled = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = function patchedSetTimeout(fn, delay, ...args) {
      if (delay === 600) {
        scheduled.push(delay)
        return { unref() {}, [Symbol.for('mockTimer')]: true }
      }
      return realSetTimeout.call(this, fn, delay, ...args)
    }
    let cleanup
    try {
      mountHubHttp({
        webServer: { register: () => () => {} },
        effect(factory) { cleanup = factory() },
      }, {
        prewarmAgents: true,
        store: { read: () => null, write() {} },
        identity: { get: () => null },
        siteBaseUrl: 'https://omnimux.ai',
        clientName: 'test',
        hub: parseHubConfig({}),
        brand: {},
        homeDir: '/tmp',
        profile: 'test',
        appsStore: { view: () => ({ apps: [] }) },
        tabsStore: { remove() {} },
        accountMetaStore: {},
        avatarStore: {},
      })
      assert.deepEqual(scheduled, [600])
    } finally {
      globalThis.setTimeout = realSetTimeout
      cleanup?.()
    }
  })
})
