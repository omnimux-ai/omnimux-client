import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-dev-store-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('devicesStore ledger', () => {
  it('persists local iOS devices with 0o600 permissions, rejects cloud provider, and allocates non-colliding USB ports', async () => {
    const dir = await makeTempDir()
    const file = join(dir, 'devices.json')
    const store = createDevicesStore({ devicesFile: file })

    await assert.rejects(
      () => store.upsert({ provider: 'cloud', transport: 'usb', udid: '0000-TEST-CLOUD' }),
      { code: 'provider-unavailable' },
    )

    const d1 = await store.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-DEV-0001',
      name: 'Phone 1',
      networkNote: 'Home Fiber A',
      exitTag: 'exit-home-a',
    })
    const d2 = await store.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-DEV-0002',
      name: 'Phone 2',
    })
    const d3 = await store.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.1.90',
      name: 'WiFi Phone',
    })

    assert.equal(d1.wdaPort, 8100)
    assert.equal(d1.mjpegPort, 9100)
    assert.equal(d2.wdaPort, 8101)
    assert.equal(d2.mjpegPort, 9101)
    assert.equal(d3.host, '192.168.1.90')

    const st = await stat(file)
    assert.equal(st.mode & 0o777, 0o600)

    const updated = await store.update(d1.id, { name: 'Studio Primary', networkNote: 'Updated Exit' })
    assert.equal(updated.name, 'Studio Primary')
    assert.equal(updated.networkNote, 'Updated Exit')

    // Re-upserting same USB UDID updates the existing record rather than duplicating
    const upsertedAgain = await store.upsert({
      provider: 'local',
      transport: 'usb',
      udid: '00008110-DEV-0001',
      name: 'Studio Primary 2',
    })
    assert.equal(upsertedAgain.id, d1.id)
    assert.equal((await store.list()).length, 3)

    await store.remove(d2.id)
    assert.equal((await store.list()).length, 2)
    await assert.rejects(() => store.getById(d2.id), { code: 'not-found' })
  })

  it('reads legacy devices.json without new fields and normalizes group, maintenance, and batteryLevel filters', async () => {
    const dir = await makeTempDir()
    const file = join(dir, 'devices.json')
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        devices: [
          {
            id: 'dev_legacy',
            provider: 'local',
            os: 'ios',
            transport: 'usb',
            udid: '00008110-LEGACY-1',
            name: 'Legacy iPhone',
            host: '127.0.0.1',
            wdaPort: 8100,
            mjpegPort: 9100,
            status: 'ready',
          },
        ],
      }),
      { mode: 0o600 },
    )

    const store = createDevicesStore({ devicesFile: file })
    const legacyList = await store.list()
    assert.equal(legacyList.length, 1)
    assert.equal(legacyList[0].group, 'default')
    assert.equal(legacyList[0].maintenance, false)
    assert.equal(legacyList[0].maintenanceReason, null)
    assert.equal(legacyList[0].batteryLevel, null)
    assert.equal(legacyList[0].lastDiagnosedAt, null)

    const updated = await store.update('dev_legacy', {
      group: '  VIP组  ',
      maintenance: true,
      maintenanceReason: 'Swap SIM',
      batteryLevel: 105,
    })
    assert.equal(updated.group, 'VIP组')
    assert.equal(updated.maintenance, true)
    assert.equal(updated.maintenanceReason, 'Swap SIM')
    assert.equal(updated.batteryLevel, 100)

    assert.equal((await store.list({ group: 'VIP组' })).length, 1)
    assert.equal((await store.list({ group: 'default' })).length, 0)
    assert.equal((await store.list({ maintenance: 'true' })).length, 1)
    assert.equal((await store.list({ maintenance: 'false' })).length, 0)

    const cleared = await store.update('dev_legacy', { maintenance: false, group: '   ' })
    assert.equal(cleared.maintenance, false)
    assert.equal(cleared.maintenanceReason, null)
    assert.equal(cleared.group, 'default')
  })
})
