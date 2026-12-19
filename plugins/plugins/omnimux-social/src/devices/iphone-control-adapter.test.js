import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { assertDevicesAgentUsable } from '../accounts/permission.js'
import { SocialError, httpStatusForError } from '../errors.js'
import { createConfigStore } from '../engine/config-store.js'
import { createDeviceActions } from './device-actions.js'
import { createDeviceDriverRouter } from './driver-router.js'
import { createIphoneControlAdapter } from './iphone-control-adapter.js'
import { createIphoneControlIpc, verifyExternalSocketTrust } from './iphone-control-ipc.js'
import { createIphoneControlRegistry, discoverConfiguredInstances } from './iphone-control-registry.js'
import { createDeviceLeaseManager } from './lease-manager.js'
import { createDevicesStore } from './store.js'

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const TEST_UID = typeof process.geteuid === 'function' ? process.geteuid() : 0

async function safeRm(dir) {
  for (let i = 0; i < 4; i += 1) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if (i === 3 || (err?.code !== 'ENOTEMPTY' && err?.code !== 'EBUSY')) throw err
      await new Promise((r) => setTimeout(r, 40 * (i + 1)))
    }
  }
}

async function readStreamAll(webStream) {
  const reader = webStream.getReader()
  const parts = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) parts.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock?.()
  }
  return Buffer.concat(parts)
}

function encodeChunked(buf) {
  const body = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const mid = Math.max(1, Math.floor(body.length / 2))
  const c1 = body.subarray(0, mid)
  const c2 = body.subarray(mid)
  return Buffer.concat([
    Buffer.from(`${c1.length.toString(16)}\r\n`),
    c1,
    Buffer.from('\r\n'),
    Buffer.from(`${c2.length.toString(16)}\r\n`),
    c2,
    Buffer.from('\r\n0\r\n\r\n'),
  ])
}

async function startFakeDaemon({
  dir,
  fileName = 'ctl.sock',
  mode = 0o600,
  dirMode = 0o755,
  snapshot,
  native = false,
  mjpegMode = 'single',
  wdaChunked = false,
  onRequest = null,
}) {
  await mkdir(dir, { recursive: true })
  await chmod(dir, dirMode)
  const socketPath = join(dir, fileName)
  const requests = []
  const wdaRequests = []
  const activeSockets = new Set()

  const server = net.createServer((sock) => {
    activeSockets.add(sock)
    sock.on('close', () => activeSockets.delete(sock))
    let buf = Buffer.alloc(0)
    let rawMode = null
    let customHandled = false

    const handleRawWda = (data) => {
      const headEnd = data.indexOf('\r\n\r\n')
      if (headEnd === -1) return false
      const headText = data.subarray(0, headEnd).toString('latin1')
      const rest = data.subarray(headEnd + 4)
      const lines = headText.split('\r\n')
      const [method, path] = (lines.shift() || '').split(' ')
      const clLine = lines.find((l) => /^content-length:/i.test(l))
      const expectedLen = clLine ? Number(clLine.split(':')[1].trim()) : 0
      if (rest.length < expectedLen) return false
      const bodyStr = rest.subarray(0, expectedLen).toString('utf8')
      wdaRequests.push({ method, path, body: bodyStr ? JSON.parse(bodyStr) : null })

      let respObj = { sessionId: 'sess-1', value: null }
      if (method === 'POST' && path === '/session') {
        respObj = { sessionId: 'sess-1', value: { sessionId: 'sess-1' } }
      } else if (path === '/wda/import-media') {
        respObj = { value: { assetCount: 1, localIdentifier: 'PHASSET-123' } }
      } else if (path.endsWith('/wda/setPasteboard')) {
        respObj = { value: null }
      } else if (path === '/wda/wake' || path === '/wda/unlock') {
        respObj = { value: null }
      } else if (path.endsWith('/appium/settings')) {
        respObj = { value: { waitForIdleTimeout: 0 } }
      } else if (path.startsWith('/source')) {
        respObj = { value: { type: 'XCUIElementTypeApplication', children: [] } }
      }

      const jsonBuf = Buffer.from(JSON.stringify(respObj), 'utf8')
      if (wdaChunked) {
        sock.write(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`)
        sock.write(encodeChunked(jsonBuf))
      } else {
        sock.write(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${jsonBuf.length}\r\nConnection: close\r\n\r\n`,
        )
        sock.write(jsonBuf)
      }
      sock.end()
      return true
    }

    sock.on('data', async (chunk) => {
      if (customHandled) return
      const cBuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      buf = Buffer.concat([buf, cBuf])

      if (rawMode === 'wda_forward') {
        handleRawWda(buf)
        return
      }

      const nl = buf.indexOf(0x0a)
      if (nl === -1) return
      const reqLine = buf.subarray(0, nl).toString('utf8')
      buf = buf.subarray(nl + 1)
      let req
      try {
        req = JSON.parse(reqLine)
      } catch {
        sock.end(`${JSON.stringify({ kind: 'error', message: 'bad json' })}\n`)
        return
      }
      requests.push(req)

      if (onRequest) {
        const custom = await onRequest(req, sock)
        if (custom === 'HANDLED') {
          customHandled = true
          return
        }
        if (custom && typeof custom === 'object') {
          sock.write(`${JSON.stringify(custom)}\n`)
          sock.end()
          return
        }
      }

      if (req.expect_udid && snapshot?.device?.udid && req.op !== 'daemon' && req.op !== 'select_device') {
        if (req.expect_udid.toLowerCase() !== snapshot.device.udid.toLowerCase()) {
          sock.write(`${JSON.stringify({
            kind: 'error',
            message: '正在控制的设备或连接变了',
            failure: { delivery: 'not_sent', stage: 'preflight' },
          })}\n`)
          sock.end()
          return
        }
      }

      switch (req.op) {
        case 'daemon':
          sock.end(`${JSON.stringify({ kind: 'text', text: JSON.stringify(snapshot) })}\n`)
          return
        case 'status':
          sock.end(`${JSON.stringify({
            kind: 'text',
            text: 'ok',
            data: {
              type: 'status',
              wda_ready: true,
              locked: false,
              possibly_locked: false,
              foreground: 'com.xingin.discover',
              width: 390,
              height: 844,
              native,
            },
          })}\n`)
          return
        case 'doctor':
          sock.end(`${JSON.stringify({ kind: 'text', text: 'doctor: all checks ok' })}\n`)
          return
        case 'select_device':
          if (snapshot && req.device) {
            snapshot.device = (snapshot.devices || []).find((d) => d.udid === req.device) || snapshot.device
          }
          sock.end(`${JSON.stringify({ kind: 'text', text: 'selected' })}\n`)
          return
        case 'screenshot':
          sock.end(`${JSON.stringify({
            kind: 'image',
            jpeg_base64: JPEG_HEADER.toString('base64'),
            caption: '390x844',
            geometry: { width: 390, height: 844 },
          })}\n`)
          return
        case 'list_elements':
          sock.end(`${JSON.stringify({
            kind: 'text',
            text: 'elements',
            data: {
              type: 'elements',
              elements: [
                { type: 'Button', label: '发布', x: 100, y: 700, width: 190, height: 44 },
                { type: 'TextField', label: '标题', x: 20, y: 120, width: 350, height: 40 },
                { type: 'Key', label: '1', x: 20, y: 580, width: 90, height: 48 },
                { type: 'Key', label: '2', x: 120, y: 580, width: 90, height: 48 },
              ],
              matched_count: 4,
              truncated: false,
            },
          })}\n`)
          return
        case 'tap':
        case 'tap_sequence':
        case 'swipe':
        case 'press_button':
        case 'launch_app':
          sock.end(`${JSON.stringify({ kind: 'text', text: 'ok' })}\n`)
          return
        case 'type_text':
          sock.end(`${JSON.stringify({
            kind: 'text',
            text: 'typed',
            outcome: { field_verified: true },
          })}\n`)
          return
        case 'mjpeg_stream': {
          const boundary = '--BoundaryString'
          const frame1 = Buffer.concat([
            Buffer.from(`${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${JPEG_HEADER.length}\r\n\r\n`),
            JPEG_HEADER,
            Buffer.from('\r\n'),
          ])
          const frame2 = Buffer.concat([
            Buffer.from(`${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${JPEG_HEADER.length}\r\n\r\n`),
            JPEG_HEADER,
            Buffer.from('\r\n'),
          ])
          const handshake = Buffer.from(`${JSON.stringify({ kind: 'text', text: 'streaming' })}\n`)
          const httpHeaders = Buffer.from(
            `HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=${boundary}\r\n\r\n`,
          )
          if (mjpegMode === 'single') {
            sock.write(Buffer.concat([handshake, httpHeaders, frame1]))
            setTimeout(() => {
              if (!sock.destroyed) {
                sock.write(frame2)
                sock.end()
              }
            }, 25)
          } else {
            sock.write(handshake)
            setTimeout(() => !sock.destroyed && sock.write(httpHeaders.subarray(0, 20)), 10)
            setTimeout(() => !sock.destroyed && sock.write(httpHeaders.subarray(20)), 20)
            setTimeout(() => !sock.destroyed && sock.write(frame1), 30)
            setTimeout(() => {
              if (!sock.destroyed) {
                sock.write(frame2)
                sock.end()
              }
            }, 45)
          }
          return
        }
        case 'wda_forward':
          rawMode = 'wda_forward'
          sock.write(`${JSON.stringify({ kind: 'text', text: 'streaming' })}\n`)
          if (buf.length > 0) handleRawWda(buf)
          return
        default:
          sock.end(`${JSON.stringify({ kind: 'error', message: `unknown op ${req.op}` })}\n`)
      }
    })
  })

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(socketPath, resolvePromise)
  })
  await chmod(socketPath, mode)

  return {
    socketPath,
    requests,
    wdaRequests,
    close: async () => {
      for (const s of activeSockets) s.destroy()
      await new Promise((resolvePromise) => server.close(() => resolvePromise()))
    },
  }
}

function makeSnapshot({
  udid = '00008130-AAAA11112222',
  name = 'iPhone 15 Pro',
  productType = 'iPhone16,1',
  productVersion = '18.2',
  state = { state: 'ready' },
  native = false,
  instanceName = 'default',
  deviceProfile = undefined,
  profileExpires = Math.floor(Date.now() / 1000) + 5 * 86400,
  display = { id: 'disp-1', width: 393, height: 852, rotation: 0 },
  devices = null,
  links = null,
  elsewhere = {},
  pinned = null,
} = {}) {
  const dev = { udid, name, product_type: productType, product_version: productVersion }
  return {
    version: '0.5.2',
    state,
    device: dev,
    link: 'usb',
    links: links ?? { [udid]: ['usb'] },
    devices: devices ?? [dev],
    display,
    pinned,
    device_profile: deviceProfile !== undefined ? deviceProfile : { Expires: profileExpires },
    persisted: { profile_expires: profileExpires },
    native,
    instance: { name: instanceName, id: instanceName, socket: '/tmp/fake.sock', data_dir: '/tmp', root: '/tmp', boot_id: 'b1', selection_generation: 1 },
    elsewhere,
  }
}

function makeFakeWdaDriver(devicesStore, leaseManager, calls) {
  return {
    getHostStatus: async () => {
      calls.push('wda.getHostStatus')
      return { supported: true, platform: 'darwin', tools: { iproxy: { available: true }, devicectl: { available: true } } }
    },
    discover: async () => {
      calls.push('wda.discover')
      return { supported: true, devices: [{ udid: '00008130-AAAA11112222', name: 'USB Phone', model: 'iPhone 15 Pro', transport: 'usb' }] }
    },
    connect: async (id) => {
      calls.push(`wda.connect:${id}`)
      const device = await devicesStore.update(id, { status: 'ready', wdaReady: true, activeBackend: 'wda_direct' })
      return { ok: true, device, wdaReady: true }
    },
    disconnect: async (id, opts) => {
      leaseManager.assertCanDisconnect(id, opts)
      calls.push(`wda.disconnect:${id}`)
      leaseManager.deleteLease(id)
      const device = await devicesStore.update(id, { status: 'offline', wdaReady: false })
      return { ok: true, device }
    },
    getHealth: async (id) => {
      calls.push(`wda.getHealth:${id}`)
      const device = await devicesStore.getById(id)
      return { ok: true, device, wdaReady: true, problem: null }
    },
    getTunnelStatus: async (id) => {
      calls.push(`wda.getTunnelStatus:${id}`)
      return { ok: true, deviceId: id, applicable: true, wdaAlive: true }
    },
    probeEndpoint: async (opts) => {
      calls.push(`wda.probeEndpoint:${opts?.host}`)
      return { ok: true, wdaReady: true, host: opts?.host }
    },
    diagnose: async (id) => {
      calls.push(`wda.diagnose:${id}`)
      return { ok: true, overall: 'ready', steps: [] }
    },
    getScreenshot: async (id) => {
      calls.push(`wda.getScreenshot:${id}`)
      return { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png', via: 'wda' }
    },
    openMjpegStream: async (id) => {
      calls.push(`wda.openMjpegStream:${id}`)
      return { headers: new Headers({ 'content-type': 'multipart/x-mixed-replace; boundary=--b' }), body: new ReadableStream() }
    },
    observe: async (id) => {
      calls.push(`wda.observe:${id}`)
      return { ok: true, deviceId: id, observationId: 'obs_wda_1', elements: [] }
    },
    performBatchActions: async (id) => {
      calls.push(`wda.performBatchActions:${id}`)
      return { ok: true, deviceId: id }
    },
    updateWdaSettings: async (id) => {
      calls.push(`wda.updateWdaSettings:${id}`)
      return { ok: true }
    },
    performAction: async (id, action) => {
      calls.push(`wda.performAction:${id}:${action?.action}`)
      return { ok: true }
    },
    launchPlatformApp: async (id, p) => {
      calls.push(`wda.launchPlatformApp:${id}:${p}`)
      return { ok: true }
    },
    importStagedMedia: async (id) => {
      calls.push(`wda.importStagedMedia:${id}`)
      return { ok: true, assetCount: 1 }
    },
    acquireLease: leaseManager.acquireLease,
    releaseLease: leaseManager.releaseLease,
    releaseLeasesForAccount: leaseManager.releaseLeasesForAccount,
    getLease: leaseManager.getLease,
    getAllLeases: leaseManager.getAllLeases,
    dispose: async () => {
      calls.push('wda.dispose')
    },
  }
}

describe('iphone-control external driver adapter', () => {
  const tempDirs = []
  const servers = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop().close()
    }
    while (tempDirs.length > 0) {
      await safeRm(tempDirs.pop())
    }
  })

  async function makeTempRoot() {
    const dir = await mkdtemp(join('/tmp', 'omx-ic-'))
    tempDirs.push(dir)
    return dir
  }

  it('enforces fail-closed external socket trust verification', async () => {
    const root = await makeTempRoot()
    const validDir = join(root, 'valid-0755')
    const daemon = await startFakeDaemon({
      dir: validDir,
      dirMode: 0o755,
      mode: 0o600,
      snapshot: makeSnapshot(),
    })
    servers.push(daemon)

    // Valid 0600 socket inside 0755 user-owned directory succeeds.
    const ok = await verifyExternalSocketTrust(daemon.socketPath, { home: root, uid: TEST_UID })
    assert.equal(ok.ok, true)
    assert.equal(ok.socketMode, 0o600)
    assert.equal(ok.dirMode, 0o755)

    // Symlink socket fails closed.
    const symSock = join(validDir, 'sym.sock')
    await symlink(daemon.socketPath, symSock)
    await assert.rejects(
      () => verifyExternalSocketTrust(symSock, { home: root, uid: TEST_UID }),
      (err) => err instanceof SocialError && err.code === 'insecure-socket',
    )

    // Loose socket permissions (0644 and 0666) fail closed.
    await chmod(daemon.socketPath, 0o644)
    await assert.rejects(
      () => verifyExternalSocketTrust(daemon.socketPath, { home: root, uid: TEST_UID }),
      (err) => err instanceof SocialError && err.code === 'insecure-socket',
    )
    await chmod(daemon.socketPath, 0o666)
    await assert.rejects(
      () => verifyExternalSocketTrust(daemon.socketPath, { home: root, uid: TEST_UID }),
      (err) => err instanceof SocialError && err.code === 'insecure-socket',
    )
    await chmod(daemon.socketPath, 0o600)

    // Group/world-writable parent directory fails closed.
    const looseDir = join(root, 'loose-dir')
    const looseDaemon = await startFakeDaemon({
      dir: looseDir,
      dirMode: 0o777,
      mode: 0o600,
      snapshot: makeSnapshot(),
    })
    servers.push(looseDaemon)
    await assert.rejects(
      () => verifyExternalSocketTrust(looseDaemon.socketPath, { home: root, uid: TEST_UID }),
      (err) => err instanceof SocialError && err.code === 'insecure-socket',
    )

    // Intermediate symlink inside user-owned root fails closed.
    const realSub = join(root, 'real-sub', 'inst')
    const realDaemon = await startFakeDaemon({
      dir: realSub,
      dirMode: 0o700,
      mode: 0o600,
      snapshot: makeSnapshot(),
    })
    servers.push(realDaemon)
    const symSub = join(root, 'link-sub')
    await symlink(join(root, 'real-sub'), symSub)
    await assert.rejects(
      () => verifyExternalSocketTrust(join(symSub, 'inst', 'ctl.sock'), { home: root, uid: TEST_UID }),
      (err) => err instanceof SocialError && err.code === 'insecure-socket',
    )
  })

  it('sends expect_udid and cancel_on_close, preserves failure delivery/stage, and enforces timeout', async () => {
    const root = await makeTempRoot()
    const daemon = await startFakeDaemon({
      dir: join(root, 'd'),
      snapshot: makeSnapshot({ udid: 'UDID-EXPECTED-1' }),
      onRequest: (req) => {
        if (req.op === 'tap' && req.x === 999) {
          return new Promise(() => {}) // never reply to trigger timeout
        }
        return null
      },
    })
    servers.push(daemon)
    const ipc = createIphoneControlIpc({ home: root, uid: TEST_UID })

    await ipc.sendRequest(daemon.socketPath, { op: 'tap', x: 10, y: 20 }, { expectUdid: 'UDID-EXPECTED-1' })
    const last = daemon.requests[daemon.requests.length - 1]
    assert.equal(last.expect_udid, 'UDID-EXPECTED-1')
    assert.equal(last.cancel_on_close, true)

    await assert.rejects(
      () => ipc.sendRequest(daemon.socketPath, { op: 'tap', x: 10, y: 20 }, { expectUdid: 'UDID-WRONG' }),
      (err) =>
        err instanceof SocialError &&
        err.code === 'device-offline' &&
        err.details?.delivery === 'not_sent' &&
        err.details?.stage === 'preflight',
    )

    await assert.rejects(
      () => ipc.sendRequest(daemon.socketPath, { op: 'tap', x: 999, y: 1 }, { timeoutMs: 120 }),
      (err) => err instanceof SocialError && err.code === 'ipc-timeout',
    )
  })

  it('supports full iOS 17-26 WDA mode including observe, tap_sequence, MJPEG relay, and WdaForward bridge', async () => {
    const root = await makeTempRoot()
    const runtimeDir = join(root, 'run')
    const sockDir = join(runtimeDir, 'iphone-control')
    const udid = '00008130-WDA0001'
    const daemon = await startFakeDaemon({
      dir: sockDir,
      snapshot: makeSnapshot({ udid, native: false, instanceName: 'default' }),
      native: false,
      mjpegMode: 'single',
      wdaChunked: true,
    })
    servers.push(daemon)

    const env = { HOME: root, XDG_RUNTIME_DIR: runtimeDir, PATH: '' }
    const ipc = createIphoneControlIpc({ home: root, env, uid: TEST_UID })
    const registry = createIphoneControlRegistry({ ipc, home: root, env, uid: TEST_UID })
    const devicesStore = createDevicesStore({ devicesFile: join(root, 'devices.json') })
    const adapter = createIphoneControlAdapter({ devicesStore, registry, ipc })

    const mediaFile = join(root, 'clip.jpg')
    await writeFile(mediaFile, JPEG_HEADER)

    const dev = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid,
      name: 'Test WDA Phone',
      driverBackend: 'iphone_control',
    })

    const disc = await adapter.discover()
    assert.equal(disc.devices.length, 1)
    assert.equal(disc.devices[0].activeBackend, 'iphone_control')
    assert.equal(disc.devices[0].controlMode, 'wda')

    const health = await adapter.connect(dev.id)
    assert.equal(health.wdaReady, true)
    assert.equal(health.controlMode, 'wda')
    assert.equal(health.activeBackend, 'iphone_control')
    assert.equal(health.device.osVersion, '18.2')
    assert.equal(health.device.model, 'iPhone16,1')
    assert.equal(health.device.productType, 'iPhone16,1')
    assert.ok(health.profileExpiresAt)
    assert.equal(health.device.status, 'ready')

    const diag = await adapter.diagnose(dev.id)
    assert.equal(diag.overall, 'ready')
    assert.equal(diag.steps.length, 5)
    assert.ok(diag.doctorSnippet.includes('doctor: all checks ok'))

    const shot = await adapter.getScreenshot(dev.id)
    assert.equal(shot.mimeType, 'image/jpeg')
    assert.deepEqual(shot.buffer, JPEG_HEADER)

    const obs = await adapter.observe(dev.id)
    assert.ok(obs.observationId.startsWith('obs_ic_'))
    assert.equal(obs.elementCount, 4)
    assert.equal(obs.elements[0].label, '发布')
    assert.equal(obs.elements[0].centerX, 195)
    assert.equal(obs.image.mimeType, 'image/jpeg')

    await adapter.performAction(dev.id, { action: 'tap', elementIndex: 1, observationId: obs.observationId })
    await adapter.performAction(dev.id, { action: 'swipe', startX: 100, startY: 500, endX: 100, endY: 200, durationMs: 300 })
    const typed = await adapter.performAction(dev.id, { action: 'type', text: 'hello' })
    assert.equal(typed.fieldVerified, true)
    await adapter.performAction(dev.id, { action: 'enter' })
    await adapter.performAction(dev.id, { action: 'home' })
    await adapter.launchPlatformApp(dev.id, 'xhs')

    // Consecutive keypad taps remain as_observed under ScreenTrust and coalesce into tap_sequence.
    const batch = await adapter.performBatchActions(dev.id, {
      observationId: obs.observationId,
      actions: [
        { action: 'tap', elementIndex: 3 },
        { action: 'tap', elementIndex: 4 },
      ],
    })
    assert.equal(batch.ok, true)
    assert.equal(batch.tapBatchesUsed, 1)
    assert.ok(daemon.requests.some((r) => r.op === 'tap_sequence' && r.points.length === 2))

    // WdaForward bridge with chunked HTTP responses.
    const imported = await adapter.importStagedMedia(dev.id, {
      absolutePath: mediaFile,
      fileName: 'clip.jpg',
      mimeType: 'image/jpeg',
    })
    assert.equal(imported.ok, true)
    assert.equal(imported.localIdentifier, 'PHASSET-123')
    assert.equal(imported.assetCount, 1)

    await adapter.performAction(dev.id, { action: 'pasteboard', text: 'draft caption' })
    await adapter.performAction(dev.id, { action: 'wake' })
    await adapter.performAction(dev.id, { action: 'unlock' })
    await adapter.updateWdaSettings(dev.id, { waitForIdleTimeout: 0 })
    assert.ok(daemon.wdaRequests.some((r) => r.path === '/wda/import-media'))
    assert.ok(daemon.wdaRequests.some((r) => r.path.endsWith('/wda/setPasteboard')))
    assert.ok(daemon.wdaRequests.some((r) => r.path === '/wda/wake'))
    assert.ok(daemon.wdaRequests.some((r) => r.path === '/wda/unlock'))
    assert.ok(daemon.wdaRequests.some((r) => r.path.endsWith('/appium/settings')))

    // MJPEG single-chunk relay (handshake + HTTP headers + first JPEG frame concatenated).
    const mjpeg = await adapter.openMjpegStream(dev.id)
    assert.match(mjpeg.headers.get('content-type') || '', /^multipart\/x-mixed-replace/i)
    const body = await readStreamAll(mjpeg.body)
    assert.ok(body.includes(JPEG_HEADER))
    assert.ok(body.indexOf(JPEG_HEADER) !== body.lastIndexOf(JPEG_HEADER), 'expected 2 JPEG frames relayed')
  })

  it('handles split-chunk MJPEG headers, AbortController cancel, and abrupt socket destroy', async () => {
    const root = await makeTempRoot()
    const daemon = await startFakeDaemon({
      dir: join(root, 'split'),
      snapshot: makeSnapshot({ udid: 'UDID-SPLIT', native: false }),
      mjpegMode: 'split',
    })
    servers.push(daemon)
    const ipc = createIphoneControlIpc({ home: root, uid: TEST_UID })

    const stream = await ipc.openMjpegStream(daemon.socketPath, { expectUdid: 'UDID-SPLIT' })
    assert.match(stream.headers.get('content-type') || '', /^multipart\/x-mixed-replace/i)
    const body = await readStreamAll(stream.body)
    assert.ok(body.includes(JPEG_HEADER))

    // Verify AbortController terminates an open stream cleanly.
    const hangDaemon = await startFakeDaemon({
      dir: join(root, 'hang'),
      snapshot: makeSnapshot({ udid: 'UDID-HANG', native: false }),
      onRequest: (req, sock) => {
        if (req.op === 'mjpeg_stream') {
          sock.write(`${JSON.stringify({ kind: 'text', text: 'streaming' })}\n`)
          sock.write('HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=--b\r\n\r\n')
          return 'HANDLED'
        }
        return null
      },
    })
    servers.push(hangDaemon)
    const ac = new AbortController()
    const abortStream = await ipc.openMjpegStream(hangDaemon.socketPath, { expectUdid: 'UDID-HANG', signal: ac.signal })
    const abortPromise = readStreamAll(abortStream.body).catch(() => Buffer.alloc(0))
    setTimeout(() => ac.abort(), 25)
    await abortPromise

    // Verify abrupt server socket.destroy() ends consumer stream instead of hanging.
    const crashDaemon = await startFakeDaemon({
      dir: join(root, 'crash'),
      snapshot: makeSnapshot({ udid: 'UDID-CRASH', native: false }),
      onRequest: (req, sock) => {
        if (req.op === 'mjpeg_stream') {
          sock.write(`${JSON.stringify({ kind: 'text', text: 'streaming' })}\n`)
          sock.write('HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=--b\r\n\r\n')
          setTimeout(() => sock.destroy(), 25)
          return 'HANDLED'
        }
        return null
      },
    })
    servers.push(crashDaemon)
    const crashStream = await ipc.openMjpegStream(crashDaemon.socketPath, { expectUdid: 'UDID-CRASH' })
    const crashEnded = await Promise.race([
      readStreamAll(crashStream.body).then(() => 'ended', () => 'errored'),
      new Promise((r) => setTimeout(() => r('timeout'), 1500)),
    ])
    assert.notEqual(crashEnded, 'timeout', 'abrupt socket destroy must not hang MJPEG stream')
  })

  it('hardens WdaForward against smuggling, truncated bodies, malformed chunks, HEAD/204, and oversized responses', async () => {
    const root = await makeTempRoot()
    let mode = 'normal'
    const daemon = await startFakeDaemon({
      dir: join(root, 'wda-sec'),
      snapshot: makeSnapshot({ udid: 'UDID-SEC', native: false }),
      onRequest: (req, sock) => {
        if (req.op === 'wda_forward') {
          sock.write(`${JSON.stringify({ kind: 'text', text: 'streaming' })}\n`)
          sock.once('data', () => {
            if (mode === 'truncated') {
              sock.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort')
            } else if (mode === 'head') {
              sock.write('HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n')
            } else if (mode === 'bad_chunk_trailer') {
              sock.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhelloXX0\r\n\r\n')
            } else if (mode === 'te_and_cl') {
              sock.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 5\r\n\r\n5\r\nhello\r\n0\r\n\r\n')
            } else if (mode === 'oversize') {
              sock.write('HTTP/1.1 200 OK\r\nContent-Length: 64\r\n\r\n' + 'x'.repeat(64))
            } else if (mode === 'chunked_ok') {
              sock.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n')
            }
            sock.end()
          })
          return 'HANDLED'
        }
        return null
      },
    })
    servers.push(daemon)
    const ipc = createIphoneControlIpc({ home: root, uid: TEST_UID })
    const f = ipc.createWdaForwardFetch(daemon.socketPath, 'UDID-SEC', { maxResponseBytes: 32, defaultTimeoutMs: 1000 })

    // Invalid method / protocol rejected before socket connection.
    await assert.rejects(
      () => f('http://127.0.0.1:8100/status', { method: 'GET\r\nEvil: 1' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    await assert.rejects(
      () => f('file:///etc/passwd'),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    mode = 'truncated'
    await assert.rejects(() => f('http://127.0.0.1:8100/status'), (err) => err instanceof SocialError && err.code === 'wda-unavailable')

    mode = 'head'
    const headRes = await f('http://127.0.0.1:8100/status', { method: 'HEAD' })
    assert.equal(headRes.status, 200)

    mode = 'bad_chunk_trailer'
    await assert.rejects(() => f('http://127.0.0.1:8100/status'), (err) => err instanceof SocialError && err.code === 'wda-unavailable')

    mode = 'te_and_cl'
    await assert.rejects(() => f('http://127.0.0.1:8100/status'), (err) => err instanceof SocialError && err.code === 'wda-unavailable')

    mode = 'oversize'
    await assert.rejects(() => f('http://127.0.0.1:8100/status'), (err) => err instanceof SocialError && err.code === 'wda-unavailable')

    mode = 'chunked_ok'
    const okRes = await f('http://127.0.0.1:8100/status', { headers: { 'transfer-encoding': 'chunked' } })
    assert.equal(okRes.headers.get('transfer-encoding'), null)
    assert.equal(await okRes.text(), 'hello')
  })

  it('reports explicit graceful fallbacks on iOS 27+ Native mode (native: true)', async () => {
    const root = await makeTempRoot()
    const runtimeDir = join(root, 'run')
    const udid = '00008140-NATIVE27'
    const daemon = await startFakeDaemon({
      dir: join(runtimeDir, 'iphone-control'),
      snapshot: makeSnapshot({ udid, native: true, productVersion: '27.0', deviceProfile: 'Missing' }),
      native: true,
    })
    servers.push(daemon)

    const env = { HOME: root, XDG_RUNTIME_DIR: runtimeDir, PATH: '' }
    const ipc = createIphoneControlIpc({ home: root, env, uid: TEST_UID })
    const registry = createIphoneControlRegistry({ ipc, home: root, env, uid: TEST_UID })
    const devicesStore = createDevicesStore({ devicesFile: join(root, 'devices.json') })
    const adapter = createIphoneControlAdapter({ devicesStore, registry, ipc, platform: 'linux' })

    const dev = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid,
      name: 'iOS 27 Phone',
    })

    const health = await adapter.getHealth(dev.id)
    assert.equal(health.status, undefined)
    assert.equal(health.device.status, 'ready')
    assert.equal(health.wdaReady, true)
    assert.equal(health.controlMode, 'native')
    assert.equal(health.profileExpiresAt, null)

    // Non-JPEG screenshot payload must be rejected.
    const badShotDaemon = await startFakeDaemon({
      dir: join(root, 'bad-shot'),
      snapshot: makeSnapshot({ udid: 'UDID-BAD-SHOT', native: false }),
      onRequest: (req) => (req.op === 'screenshot' ? { kind: 'image', jpeg_base64: Buffer.from('not-a-jpeg').toString('base64'), caption: '' } : null),
    })
    servers.push(badShotDaemon)
    const badShotEnv = { HOME: root, XDG_RUNTIME_DIR: join(root, 'bad-shot-run'), PATH: '' }
    await mkdir(join(badShotEnv.XDG_RUNTIME_DIR, 'iphone-control'), { recursive: true })
    await writeFile(join(root, '.local', 'share', 'iphone-control', 'registry-anchor.json'), JSON.stringify({ registry: join(root, 'bad-reg'), root }))
      .catch(async () => {
        await mkdir(join(root, '.local', 'share', 'iphone-control'), { recursive: true })
        await writeFile(join(root, '.local', 'share', 'iphone-control', 'registry-anchor.json'), JSON.stringify({ registry: join(root, 'bad-reg'), root }))
      })
    await mkdir(join(root, 'bad-reg'), { recursive: true })
    await writeFile(join(root, 'bad-reg', 'badshot.env'), `SOCKET=${badShotDaemon.socketPath}\nUDID=UDID-BAD-SHOT\n`)
    const badIpc = createIphoneControlIpc({ home: root, env: badShotEnv, uid: TEST_UID })
    const badReg = createIphoneControlRegistry({ ipc: badIpc, home: root, env: badShotEnv, uid: TEST_UID })
    const badAdapter = createIphoneControlAdapter({ devicesStore, registry: badReg, ipc: badIpc, platform: 'linux' })
    const badDev = await devicesStore.upsert({ provider: 'local', os: 'ios', transport: 'usb', udid: 'UDID-BAD-SHOT', name: 'Bad Shot' })
    await assert.rejects(
      () => badAdapter.getScreenshot(badDev.id),
      (err) => err instanceof SocialError && err.code === 'wda-unavailable',
    )

    const settingsRes = await adapter.updateWdaSettings(dev.id, { waitForIdleTimeout: 0 })
    assert.equal(settingsRes.skipped, true)
    assert.equal(settingsRes.reason, 'native-mode-no-wda')

    await assert.rejects(
      () => adapter.openMjpegStream(dev.id),
      (err) => err instanceof SocialError && err.code === 'stream-fallback-snapshot' && httpStatusForError(err) === 409,
    )

    const mediaFile = join(root, 'media.jpg')
    await writeFile(mediaFile, JPEG_HEADER)
    await assert.rejects(
      () => adapter.importStagedMedia(dev.id, { absolutePath: mediaFile, fileName: 'media.jpg', mimeType: 'image/jpeg' }),
      (err) => err instanceof SocialError && err.code === 'media-import-unsupported',
    )

    await assert.rejects(
      () => adapter.performAction(dev.id, { action: 'unlock' }),
      (err) => err instanceof SocialError && err.code === 'capability-unsupported',
    )
    await assert.rejects(
      () => adapter.performAction(dev.id, { action: 'pasteboard', text: 'abc' }),
      (err) => err instanceof SocialError && err.code === 'capability-unsupported',
    )
  })

  it('routes multiple named instances by UDID without cross-device leakage and ignores symlink/bad .env files', async () => {
    const root = await makeTempRoot()
    const registryDir = join(root, 'instances')
    const dataHome = join(root, '.local', 'share', 'iphone-control')
    await mkdir(registryDir, { recursive: true })
    await mkdir(dataHome, { recursive: true })

    const daemonA = await startFakeDaemon({
      dir: join(root, 'inst-a'),
      snapshot: makeSnapshot({ udid: 'UDID-PHONE-A', name: 'Phone A', instanceName: 'phone-a' }),
    })
    const daemonB = await startFakeDaemon({
      dir: join(root, 'inst-b'),
      snapshot: makeSnapshot({
        udid: 'UDID-PHONE-B',
        name: 'Phone B',
        instanceName: 'phone-b',
        links: { 'UDID-PHONE-B': ['wifi'] },
        elsewhere: { 'UDID-PHONE-C': { controlled: 'phone-c' } },
      }),
    })
    servers.push(daemonA, daemonB)

    // Tampered 0666 socket configured for UDID-TAMPER must fail closed even while phone-a/phone-b are healthy.
    const tamperedDaemon = await startFakeDaemon({
      dir: join(root, 'inst-tamper'),
      mode: 0o666,
      snapshot: makeSnapshot({ udid: 'UDID-TAMPER', name: 'Tampered', instanceName: 'phone-t' }),
    })
    servers.push(tamperedDaemon)

    await writeFile(
      join(dataHome, 'registry-anchor.json'),
      JSON.stringify({ registry: registryDir, root: join(root, 'data-root') }),
    )
    await writeFile(join(registryDir, 'phone-a.env'), `export SOCKET="${daemonA.socketPath}"\nUDID=UDID-PHONE-A\nINSTANCE_ID=id-a\n`)
    await writeFile(join(registryDir, 'phone-b.env'), `SOCKET=${daemonB.socketPath}\nUDID=UDID-PHONE-B\nINSTANCE_ID=id-b\n`)
    await writeFile(join(registryDir, 'phone-t.env'), `SOCKET=${tamperedDaemon.socketPath}\nUDID=UDID-TAMPER\nINSTANCE_ID=id-t\n`)
    await writeFile(join(registryDir, 'bad_name.env'), `SOCKET=${daemonA.socketPath}\nUDID=UDID-BAD\n`)
    await symlink(join(registryDir, 'phone-a.env'), join(registryDir, 'sym-inst.env'))

    const env = { HOME: root, PATH: '' }
    const configured = await discoverConfiguredInstances({ env, home: root })
    const names = configured.map((i) => i.name)
    assert.deepEqual(names, ['default', 'phone-a', 'phone-b', 'phone-t'])

    const ipc = createIphoneControlIpc({ home: root, env, uid: TEST_UID })
    const registry = createIphoneControlRegistry({ ipc, home: root, env, uid: TEST_UID })
    const devicesStore = createDevicesStore({ devicesFile: join(root, 'devices.json') })
    const adapter = createIphoneControlAdapter({ devicesStore, registry, ipc })

    const disc = await adapter.discover()
    const wifiDev = disc.devices.find((d) => d.udid === 'UDID-PHONE-B')
    assert.equal(wifiDev?.transport, 'wifi')

    const tamperedRes = await registry.resolveInstanceForUdid('UDID-TAMPER', { allowDefaultUnpinned: true })
    assert.equal(tamperedRes.ok, false)
    assert.equal(tamperedRes.reason, 'insecure_socket')
    assert.equal(await adapter.canHandleDevice({ udid: 'UDID-TAMPER' }), true)

    const devA = await devicesStore.upsert({ provider: 'local', os: 'ios', transport: 'usb', udid: 'UDID-PHONE-A', name: 'A' })
    const devB = await devicesStore.upsert({ provider: 'local', os: 'ios', transport: 'usb', udid: 'UDID-PHONE-B', name: 'B' })
    const devC = await devicesStore.upsert({ provider: 'local', os: 'ios', transport: 'usb', udid: 'UDID-PHONE-C', name: 'C' })

    await adapter.performAction(devA.id, { action: 'tap', x: 11, y: 22 })
    await adapter.performAction(devB.id, { action: 'tap', x: 33, y: 44 })

    assert.ok(daemonA.requests.some((r) => r.op === 'tap' && r.x === 11 && r.expect_udid === 'UDID-PHONE-A'))
    assert.ok(!daemonA.requests.some((r) => r.op === 'tap' && r.x === 33))
    assert.ok(daemonB.requests.some((r) => r.op === 'tap' && r.x === 33 && r.expect_udid === 'UDID-PHONE-B'))
    assert.ok(!daemonB.requests.some((r) => r.op === 'tap' && r.x === 11))

    // claimed_elsewhere maps cleanly without sending action to phone-b.
    const healthC = await adapter.getHealth(devC.id)
    assert.equal(healthC.device.status, 'offline')
    assert.match(healthC.problem || '', /phone-c/)
    assert.ok(!daemonB.requests.some((r) => r.op === 'tap' && r.expect_udid === 'UDID-PHONE-C'))
  })

  it('routes auto/explicit/wda_direct backends, shares lease manager, and preserves #857 and maintenance guards', async () => {
    const root = await makeTempRoot()
    const runtimeDir = join(root, 'run')
    const env = { HOME: root, XDG_RUNTIME_DIR: runtimeDir, PATH: '' }

    const configStore = createConfigStore({ configFile: join(root, 'config.json') })
    const devicesStore = createDevicesStore({ devicesFile: join(root, 'devices.json') })
    const accountsStore = createAccountsStore({ accountsFile: join(root, 'accounts.json') })
    const leaseManager = createDeviceLeaseManager()
    const wdaCalls = []
    const wdaDriver = makeFakeWdaDriver(devicesStore, leaseManager, wdaCalls)

    const ipc = createIphoneControlIpc({ home: root, env, uid: TEST_UID })
    const registry = createIphoneControlRegistry({ configStore, ipc, home: root, env, uid: TEST_UID })
    const icAdapter = createIphoneControlAdapter({ devicesStore, registry, ipc })
    const router = createDeviceDriverRouter({
      devicesStore,
      configStore,
      wdaDriver,
      iphoneControlAdapter: icAdapter,
      leaseManager,
    })

    const devAuto = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: 'UDID-ROUTER-1',
      name: 'Router Auto',
      driverBackend: 'auto',
    })
    const devExplicitIc = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: 'UDID-ROUTER-2',
      name: 'Router IC',
      driverBackend: 'iphone_control',
    })
    const devDirect = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: 'UDID-ROUTER-1',
      name: 'Router Direct',
      driverBackend: 'wda_direct',
    }).catch(() => null)
    // Register distinct UDID for explicit wda_direct comparison.
    assert.equal(devDirect.id, devAuto.id) // upsert deduplicated by UDID; reset devAuto to auto
    await devicesStore.update(devAuto.id, { driverBackend: 'auto' })
    const devWdaOnly = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: 'UDID-ROUTER-WDA',
      name: 'Router WDA Only',
      driverBackend: 'wda_direct',
    })

    // 1. Daemon offline: auto falls back to wda_direct; explicit iphone_control does NOT fall back.
    const autoHealthOffline = await router.getHealth(devAuto.id)
    assert.equal(autoHealthOffline.activeBackend, 'wda_direct')
    assert.ok(wdaCalls.includes(`wda.getHealth:${devAuto.id}`))

    const explicitHealthOffline = await router.getHealth(devExplicitIc.id)
    assert.equal(explicitHealthOffline.activeBackend, 'iphone_control')
    assert.equal(explicitHealthOffline.device.status, 'offline')
    assert.ok(!wdaCalls.includes(`wda.getHealth:${devExplicitIc.id}`))

    // 2. Start daemon owning UDID-ROUTER-1: auto routes to iphone_control; wda_direct stays on wda_direct.
    const daemon = await startFakeDaemon({
      dir: join(runtimeDir, 'iphone-control'),
      snapshot: makeSnapshot({ udid: 'UDID-ROUTER-1', native: false }),
    })
    servers.push(daemon)

    const autoHealthOnline = await router.getHealth(devAuto.id)
    assert.equal(autoHealthOnline.activeBackend, 'iphone_control')
    assert.equal(autoHealthOnline.wdaReady, true)

    const wdaOnlyHealth = await router.getHealth(devWdaOnly.id)
    assert.equal(wdaOnlyHealth.activeBackend, 'wda_direct')

    // 3. Shared lease manager prevents disconnect during publish lease and blocks agent releasing ui lease.
    router.acquireLease({ deviceId: devAuto.id, accountId: 'acc_1', purpose: 'publish', caller: 'ui' })
    await assert.rejects(
      () => router.disconnect(devAuto.id, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'device-busy',
    )
    router.releaseLease({ deviceId: devAuto.id, accountId: 'acc_1', caller: 'ui' })
    router.acquireLease({ deviceId: devAuto.id, accountId: 'acc_1', purpose: 'interactive', caller: 'ui' })
    await assert.rejects(
      () => router.disconnect(devAuto.id, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'device-busy',
    )

    // 4. Policy guards (#857 agent_usable=false, maintenance: true, and runtime path stripping) in device-actions.
    const actions = createDeviceActions({
      ctx: {
        assertDeviceIdsUsableForCaller: async (ids, caller) => {
          if (caller === 'agent') {
            assertDevicesAgentUsable(await accountsStore.list(), ids, caller)
          }
        },
      },
      devicesStore,
      deviceDriver: router,
      accountsStore,
    })

    const lockedAcc = await accountsStore.create({
      platform: 'xhs',
      handle: 'locked-owner',
      runtimeKind: 'device',
      deviceId: devAuto.id,
    })
    await accountsStore.update(lockedAcc.id, { agent_usable: false }, { caller: 'ui' })

    await assert.rejects(
      () => actions.manageDevices({ action: 'remote_action', deviceId: devAuto.id, remoteAction: 'home' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )

    await accountsStore.update(lockedAcc.id, { agent_usable: true }, { caller: 'ui' })
    await actions.manageDevices({ action: 'set_maintenance', deviceId: devAuto.id, maintenance: true, reason: 'cooling' }, { caller: 'ui' })
    await assert.rejects(
      () => actions.manageDevices({ action: 'remote_action', deviceId: devAuto.id, remoteAction: 'home' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'device-in-maintenance',
    )

    // Ensure caller cannot spoof activeBackend or iphoneControlPath via register or update.
    const registered = await actions.manageDevices({
      action: 'register',
      autoConnect: false,
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: 'UDID-SPOOF-REG',
      activeBackend: 'iphone_control',
      iphoneControlPath: '/evil/reg',
    }, { caller: 'agent' })
    assert.equal(registered.device.activeBackend, null)
    const updated = await actions.manageDevices({
      action: 'update',
      deviceId: devAuto.id,
      activeBackend: 'wda_direct',
      iphoneControlPath: '/evil/bin',
    }, { caller: 'agent' })
    assert.equal(updated.device.activeBackend, 'iphone_control')
    assert.equal((await configStore.load()).iphoneControlPath, null)

    // Cross-backend disconnect tears down opposite wda_direct backend unconditionally even without activeBackend flag.
    await devicesStore.update(devAuto.id, { activeBackend: null, driverBackend: 'iphone_control' })
    wdaCalls.length = 0
    router.releaseLease({ deviceId: devAuto.id, accountId: 'acc_1', caller: 'ui' })
    await router.disconnect(devAuto.id, { caller: 'ui' })
    assert.ok(wdaCalls.includes(`wda.disconnect:${devAuto.id}`))
  })
})
