import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createProgressHub } from '../engine/progress-hub.js'
import { createHttpHandler } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeFixture({ onHealth }) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-dev-act-'))
  dirs.push(dir)
  const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const progressHub = createProgressHub({ maxTasks: 50 })
  const deviceDriver = {
    getHostStatus: async () => ({ supported: true, tools: {} }),
    getAllLeases: () => ({}),
    getLease: () => null,
    getHealth: onHealth,
    performAction: async () => ({ ok: true }),
    disconnect: async () => ({ ok: true }),
  }
  const dispatcher = createSocialDispatcher({
    devicesStore,
    deviceDriver,
    accountsStore,
    progressHub,
  })
  const http = createHttpHandler(dispatcher)
  return { devicesStore, progressHub, dispatcher, http }
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Device batch single-flight deduplication and cancellation', () => {
  it('deduplicates concurrent batch calls for the same operation and stops remaining devices on cancel', async () => {
    let healthCalls = 0
    let releaseFirst
    const firstGate = new Promise((resolve) => { releaseFirst = resolve })
    let startedResolve
    const firstStarted = new Promise((resolve) => { startedResolve = resolve })

    const fx = await makeFixture({
      onHealth: async (deviceId) => {
        healthCalls += 1
        if (healthCalls === 1) {
          startedResolve()
          await firstGate
        }
        return { ok: true, wdaReady: true, device: { id: deviceId, status: 'ready' } }
      },
    })

    const ids = []
    for (let i = 1; i <= 4; i += 1) {
      const dev = await fx.devicesStore.upsert({
        provider: 'local',
        os: 'ios',
        transport: 'usb',
        udid: `00008110-DEDUP-0${i}`,
        name: `Dedup Phone ${i}`,
      })
      ids.push(dev.id)
    }

    const r1 = await fx.http.dispatch({
      method: 'POST',
      url: '/omnimux/social/devices/batch',
      body: { operation: 'health', deviceIds: ids, async: true },
    })
    assert.equal(r1.status, 202)
    assert.ok(String(r1.body.taskId || '').startsWith('devbatch_'))
    await firstStarted

    const r2 = await fx.http.dispatch({
      method: 'POST',
      url: '/omnimux/social/devices/batch',
      body: { operation: 'health', deviceIds: ids, async: true },
    })
    assert.equal(r2.status, 202)
    assert.equal(r2.body.deduplicated, true)
    assert.equal(r2.body.taskId, r1.body.taskId)

    const cancel = await fx.http.dispatch({
      method: 'POST',
      url: `/omnimux/social/devices/batch/${r1.body.taskId}/cancel`,
      body: {},
    })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.cancelled, true)

    releaseFirst()
    for (let i = 0; i < 30; i += 1) {
      const task = fx.progressHub.list().find((t) => t.id === r1.body.taskId)
      if (task?.status === 'cancelled') break
      await new Promise((r) => setTimeout(r, 10))
    }
    const doneTask = fx.progressHub.list().find((t) => t.id === r1.body.taskId)
    assert.equal(doneTask?.status, 'cancelled')
    assert.ok(healthCalls <= 2, `expected <= 2 in-flight health calls before cancel took effect, got ${healthCalls}`)
  })
})
