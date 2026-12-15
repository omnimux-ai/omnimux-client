import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createIosDeviceDriver } from './ios-driver.js'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-ios-drv-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('ios-driver tunnels, WDA session recovery, leases, and CoreDevice fallbacks', () => {
  it('spawns USB iproxy tunnels cleanly, auto-recreates invalid WDA session, imports media, and kills tunnels on dispose', async () => {
    const dir = await makeTempDir()
    const devicesStore = createDevicesStore({ devicesFile: join(dir, 'devices.json') })
    const device = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-FAKE-0001',
      coreDeviceId: 'CD-FAKE-0001',
      name: 'Lab iPhone',
    })

    const sampleImg = join(dir, 'sample.png')
    await writeFile(sampleImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const spawned = []
    const killed = []
    let sessionCount = 0
    let firstActionAttempt = true

    const driver = createIosDeviceDriver({
      devicesStore,
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        if (cmd === 'iproxy') return { stdout: 'iproxy 2.1.1', stderr: '' }
        if (cmd === 'xcrun' && args.includes('--json-output')) {
          const outIdx = args.indexOf('--json-output') + 1
          await writeFile(
            args[outIdx],
            JSON.stringify({
              result: {
                devices: [
                  {
                    identifier: 'CD-FAKE-0001',
                    properties: {
                      hardware: { reality: 'physical', platform: 'iOS', udid: '00008110-FAKE-0001', productType: 'iPhone15,2' },
                      connection: { transportType: 'wired', state: 'connected', pairingState: 'paired' },
                      software: { osVersionNumber: '18.1' },
                      state: { name: 'Lab iPhone', developerModeStatus: { enabled: {} } },
                    },
                  },
                ],
              },
            }),
          )
          return { stdout: '', stderr: '' }
        }
        return { stdout: 'ok', stderr: '' }
      },
      spawnImpl: (bin, args) => {
        const child = new EventEmitter()
        child.bin = bin
        child.args = args
        child.exitCode = null
        child.signalCode = null
        child.killed = false
        child.kill = (sig) => {
          child.killed = true
          child.signalCode = sig
          killed.push({ bin, args, sig })
          child.emit('exit', 0, sig)
        }
        spawned.push({ bin, args })
        return child
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname === '/status') {
          return new Response(JSON.stringify({ value: { ready: true }, sessionId: 's1' }), { status: 200 })
        }
        if (u.pathname === '/wda/locked') {
          return new Response(JSON.stringify({ value: false }), { status: 200 })
        }
        if (u.pathname === '/wda/screen') {
          return new Response(JSON.stringify({ value: { width: 393, height: 852 } }), { status: 200 })
        }
        if (u.pathname === '/wda/activeAppInfo') {
          return new Response(JSON.stringify({ value: { bundleId: 'com.zhiliaoapp.musically' } }), { status: 200 })
        }
        if (u.pathname === '/session') {
          sessionCount += 1
          return new Response(JSON.stringify({ sessionId: `s${sessionCount + 1}` }), { status: 200 })
        }
        if (u.pathname.includes('/actions')) {
          if (firstActionAttempt) {
            firstActionAttempt = false
            return new Response(JSON.stringify({ value: { error: 'invalid session id' } }), { status: 404 })
          }
          return new Response(JSON.stringify({ value: null }), { status: 200 })
        }
        if (u.pathname === '/wda/import-media') {
          return new Response(JSON.stringify({ value: { assetCount: 1, localIdentifier: 'ASSET-1' } }), { status: 200 })
        }
        return new Response(JSON.stringify({ value: null }), { status: 200 })
      },
    })

    const health = await driver.connect(device.id)
    assert.equal(health.wdaReady, true)
    assert.equal(health.device.status, 'ready')
    assert.equal(spawned.length, 2)
    assert.equal(spawned[0].bin, 'iproxy')

    // Invalid session triggers /session recreation and succeeds cleanly
    const tapRes = await driver.performAction(device.id, { action: 'tap', x: 100, y: 200 })
    assert.equal(tapRes.ok, true)
    assert.equal(sessionCount, 1)

    const imported = await driver.importStagedMedia(device.id, {
      absolutePath: sampleImg,
      fileName: 'sample.png',
      mimeType: 'image/png',
    })
    assert.equal(imported.assetCount, 1)

    await driver.dispose()
    assert.equal(killed.length, 2)
  })

  it('enforces exclusive device lease rules, forceSwitch, devicectl launch fallback, and media-import-unsupported', async () => {
    const dir = await makeTempDir()
    const devicesStore = createDevicesStore({ devicesFile: join(dir, 'devices.json') })
    const device = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.1.55',
      coreDeviceId: 'CD-WIFI-55',
      name: 'WiFi Bench',
    })
    const img = join(dir, 'photo.jpg')
    await writeFile(img, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))

    const execCalls = []
    const driver = createIosDeviceDriver({
      devicesStore,
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        execCalls.push({ cmd, args })
        return { stdout: 'ok', stderr: '' }
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname === '/wda/import-media') {
          return new Response(JSON.stringify({ value: { error: 'unknown command' } }), { status: 404 })
        }
        throw new Error('ECONNREFUSED')
      },
    })

    driver.acquireLease({ deviceId: device.id, accountId: 'acc_1', purpose: 'interactive' })
    assert.throws(
      () => driver.acquireLease({ deviceId: device.id, accountId: 'acc_2', purpose: 'interactive' }),
      (err) => err.code === 'device-busy' && err.details?.canForceSwitch === true,
    )

    const switched = driver.acquireLease({
      deviceId: device.id,
      accountId: 'acc_2',
      purpose: 'publish',
      forceSwitch: true,
    })
    assert.equal(switched.accountId, 'acc_2')
    assert.equal(switched.purpose, 'publish')

    // Active publish lease cannot be stolen even with forceSwitch: true
    assert.throws(
      () => driver.acquireLease({ deviceId: device.id, accountId: 'acc_1', purpose: 'interactive', forceSwitch: true }),
      (err) => err.code === 'device-busy' && err.details?.canForceSwitch === false,
    )

    // Launch falls back cleanly to CoreDevice devicectl when WDA is down
    const launched = await driver.launchPlatformApp(device.id, 'tiktok')
    assert.equal(launched.ok, true)
    assert.equal(launched.via, 'devicectl')
    assert.ok(execCalls.some((c) => c.cmd === 'xcrun' && c.args.includes('process')))

    // 404 on /wda/import-media maps to explicit media-import-unsupported
    await assert.rejects(
      () => driver.importStagedMedia(device.id, { absolutePath: img, fileName: 'photo.jpg', mimeType: 'image/jpeg' }),
      { code: 'media-import-unsupported' },
    )

    await driver.dispose()
  })
})
