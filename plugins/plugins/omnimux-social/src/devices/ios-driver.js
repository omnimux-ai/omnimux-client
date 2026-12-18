import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { IOS_PLATFORM_BUNDLE_IDS } from '../constants.js'
import { SocialError } from '../errors.js'
import { buildFiveStepDiagnostics } from './diagnostics.js'
import { checkIosHostToolchain, discoverLocalIosDevices, resolvePrivateLanHost, validateDevicePort, validateLanHost } from './ios-discovery.js'
import { createIosObserveAndBatch } from './ios-observe-batch.js'
import { createWdaClient, isLikelyWdaStatus } from './ios-wda-client.js'

const COMMON_WDA_PROBE_PORTS = Object.freeze([8100, 8101, 8200])

const execFileAsync = promisify(nodeExecFile)

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function validateCliIdentifier(raw, fieldName) {
  const val = String(raw || '').trim()
  if (!val || val.startsWith('-') || /[\s\u0000-\u001f]/.test(val)) {
    throw new SocialError('invalid-input', `Invalid ${fieldName}`)
  }
  return val
}

function validateBundleId(raw) {
  const val = String(raw || '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(val)) {
    throw new SocialError('invalid-input', 'Invalid iOS App bundleId')
  }
  return val
}

/**
 * Local iOS device driver supervising USB iproxy port forwards, WDA REST/MJPEG clients,
 * CoreDevice fallbacks, and per-device exclusive leases.
 */
export function createIosDeviceDriver({
  devicesStore,
  platform = process.platform,
  execFileImpl = execFileAsync,
  spawnImpl = nodeSpawn,
  fetchImpl = fetch,
  lookupImpl,
  wdaClientFactory = createWdaClient,
  logger,
} = {}) {
  const usbTunnels = new Map()
  const tunnelLocks = new Map()
  const clients = new Map()
  const leases = new Map()
  let disposed = false

  const observeBatch = createIosObserveAndBatch({
    devicesStore,
    platform,
    execFileImpl,
    ensureUsbTunnels,
    clientFor,
    getScreenshot,
    performAction,
    launchPlatformApp,
    logger,
  })

  function getLease(deviceId) {
    return leases.get(deviceId) || null
  }

  function getAllLeases() {
    return Object.fromEntries([...leases.entries()])
  }

  function acquireLease({ deviceId, accountId, purpose = 'interactive', forceSwitch = false, allowDowngrade = false, caller = 'ui' } = {}) {
    if (!deviceId) throw new SocialError('invalid-input', 'deviceId is required for device lease')
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required for device lease')
    const callerRole = caller === 'agent' ? 'agent' : 'ui'
    const cur = leases.get(deviceId)
    if (cur && cur.accountId !== accountId) {
      if (cur.purpose === 'publish') {
        throw new SocialError(
          'device-busy',
          `设备正在执行账号 ${cur.accountId} 的发布任务，当前不可切换占用`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
        )
      }
      if (callerRole === 'agent' && cur.ownerCaller === 'ui') {
        throw new SocialError(
          'device-busy',
          `设备当前由账号 ${cur.accountId} 的用户界面交互占用，AI 不可切换占用`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
        )
      }
      if (!forceSwitch) {
        throw new SocialError(
          'device-busy',
          `设备正被账号 ${cur.accountId} 占用，请确认是否切换接管该设备`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: true },
        )
      }
    }
    const nextPurpose =
      cur && cur.accountId === accountId && cur.purpose === 'publish' && !allowDowngrade
        ? 'publish'
        : purpose
    const nextOwnerCaller =
      cur && cur.accountId === accountId && cur.ownerCaller === 'ui'
        ? 'ui'
        : callerRole
    const next = {
      deviceId,
      accountId,
      purpose: nextPurpose,
      ownerCaller: nextOwnerCaller,
      acquiredAt: cur && cur.accountId === accountId ? cur.acquiredAt : new Date().toISOString(),
    }
    leases.set(deviceId, next)
    return next
  }

  function releaseLease({ deviceId, accountId, caller = 'ui' } = {}) {
    if (!deviceId) return { released: false }
    const cur = leases.get(deviceId)
    if (!cur) return { released: false }
    const callerRole = caller === 'agent' ? 'agent' : 'ui'
    if (callerRole === 'agent') {
      if (!accountId || typeof accountId !== 'string' || !accountId.trim()) {
        throw new SocialError('invalid-input', 'accountId is required when releasing a device lease as an agent')
      }
      if (cur.purpose === 'publish') {
        throw new SocialError('device-busy', '设备正在执行发布任务，AI 不可提前释放发布租约')
      }
      if (cur.ownerCaller === 'ui') {
        throw new SocialError('device-busy', '设备当前由用户界面持有，AI 不可释放用户租约')
      }
      if (cur.accountId !== accountId.trim()) {
        return { released: false, reason: 'held_by_other_account', holder: cur.accountId }
      }
    } else if (accountId && cur.accountId !== accountId) {
      return { released: false, reason: 'held_by_other_account', holder: cur.accountId }
    }
    leases.delete(deviceId)
    return { released: true, previous: cur }
  }

  function releaseLeasesForAccount(accountId) {
    if (!accountId) return 0
    let count = 0
    for (const [deviceId, cur] of leases.entries()) {
      if (cur.accountId === accountId) {
        leases.delete(deviceId)
        count += 1
      }
    }
    return count
  }

  function clientFor(device) {
    const resolvedHost = device.transport === 'usb' ? '127.0.0.1' : (device.host || '127.0.0.1')
    const key = `${device.id}:${device.transport}:${resolvedHost}:${device.wdaPort}:${device.mjpegPort}`
    if (!clients.has(key)) {
      clients.set(
        key,
        wdaClientFactory({
          host: resolvedHost,
          wdaPort: device.wdaPort || 8100,
          mjpegPort: device.mjpegPort || 9100,
          fetchImpl,
          lookupImpl,
          logger,
        }),
      )
    }
    return clients.get(key)
  }

  async function stopUsbTunnels(deviceId) {
    const entry = usbTunnels.get(deviceId)
    if (!entry) return false
    usbTunnels.delete(deviceId)
    for (const child of [entry.wdaChild, entry.mjpegChild]) {
      if (!child || child.killed) continue
      try {
        child.kill('SIGTERM')
      } catch (err) {
        logger?.warn?.('omnimux-social: iproxy SIGTERM warning', { deviceId, error: err?.message })
      }
    }
    await waitMs(80)
    for (const child of [entry.wdaChild, entry.mjpegChild]) {
      if (!child || child.exitCode !== null || child.signalCode !== null) continue
      try {
        child.kill('SIGKILL')
      } catch (err) {
        logger?.warn?.('omnimux-social: iproxy SIGKILL warning', { deviceId, error: err?.message })
      }
    }
    return true
  }

  function spawnIproxy(localPort, devicePort, udid, deviceId) {
    const cleanUdid = validateCliIdentifier(udid, 'udid')
    const child = spawnImpl('iproxy', [`${localPort}:${devicePort}`, '-u', cleanUdid], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    })
    if (child?.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', () => {})
      child.stderr.resume?.()
    }
    child.on?.('error', (err) => {
      logger?.warn?.('omnimux-social: iproxy process error', { deviceId, localPort, devicePort, error: err?.message })
    })
    return child
  }

  async function ensureUsbTunnels(device, remoteWdaPort = device.deviceWdaPort || 8100) {
    if (device.transport !== 'usb' || !device.udid) return { started: false, skipped: true }
    const inflight = tunnelLocks.get(device.id)
    if (inflight) return inflight
    const targetRemoteWdaPort = Number(remoteWdaPort) || 8100
    const task = (async () => {
      const existing = usbTunnels.get(device.id)
      if (
        existing &&
        existing.udid === device.udid &&
        existing.wdaPort === device.wdaPort &&
        existing.remoteWdaPort === targetRemoteWdaPort &&
        existing.mjpegPort === device.mjpegPort &&
        existing.wdaChild?.exitCode == null &&
        existing.wdaChild?.killed !== true
      ) {
        return { started: true, reused: true }
      }
      await stopUsbTunnels(device.id)
      const toolchain = await checkIosHostToolchain({ platform, execFileImpl })
      if (!toolchain.supported || !toolchain.tools.iproxy.available) {
        return {
          started: false,
          reason: toolchain.supported ? 'iproxy-missing' : 'unsupported-host',
        }
      }
      const wdaChild = spawnIproxy(device.wdaPort, targetRemoteWdaPort, device.udid, device.id)
      const mjpegChild = spawnIproxy(device.mjpegPort, 9100, device.udid, device.id)
      usbTunnels.set(device.id, {
        udid: device.udid,
        wdaPort: device.wdaPort,
        remoteWdaPort: targetRemoteWdaPort,
        mjpegPort: device.mjpegPort,
        wdaChild,
        mjpegChild,
      })
      await waitMs(150)
      return { started: true, reused: false }
    })().finally(() => {
      if (tunnelLocks.get(device.id) === task) {
        tunnelLocks.delete(device.id)
      }
    })
    tunnelLocks.set(device.id, task)
    return task
  }

  async function getHostStatus() {
    return checkIosHostToolchain({ platform, execFileImpl })
  }

  async function discover() {
    return discoverLocalIosDevices({ platform, execFileImpl, logger })
  }

  async function getHealth(deviceId) {
    const device = await devicesStore.getById(deviceId)
    const toolchain = await checkIosHostToolchain({ platform, execFileImpl })
    const checkedAt = new Date().toISOString()

    let discoveredMatch = null
    if (toolchain.supported && device.udid) {
      const disc = await discoverLocalIosDevices({ platform, execFileImpl, timeoutSeconds: 5, logger }).catch(() => ({
        devices: [],
      }))
      discoveredMatch = (disc.devices || []).find(
        (d) =>
          (d.udid && d.udid.toLowerCase() === String(device.udid).toLowerCase()) ||
          (device.coreDeviceId && d.coreDeviceId === device.coreDeviceId),
      ) || null
    }

    if (device.transport === 'usb' && toolchain.supported) {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: ensureUsbTunnels warning during health check', {
          deviceId: device.id,
          error: err?.message,
        })
      })
    }

    let activeDevice = device
    let client = clientFor(activeDevice)
    let wdaStatus = null
    let locked = null
    let screenInfo = null
    let activeApp = null
    let batteryInfo = null
    let wdaError = null
    let primaryErrCode = null

    try {
      const candidateStatus = await client.getStatus()
      if (!isLikelyWdaStatus(candidateStatus)) {
        throw new SocialError('wda-unavailable', 'Endpoint did not return a valid WebDriverAgent status')
      }
      wdaStatus = candidateStatus
      const [lockedRes, screenRes, activeRes, batteryRes] = await Promise.all([
        client.isLocked().catch((err) => {
          logger?.warn?.('omnimux-social: wda isLocked fallback', { deviceId: device.id, error: err?.message })
          return null
        }),
        client.getScreenInfo().catch((err) => {
          logger?.warn?.('omnimux-social: wda getScreenInfo fallback', { deviceId: device.id, error: err?.message })
          return null
        }),
        client.getActiveApp().catch((err) => {
          logger?.warn?.('omnimux-social: wda getActiveApp fallback', { deviceId: device.id, error: err?.message })
          return null
        }),
        typeof client.getBatteryInfo === 'function'
          ? client.getBatteryInfo()
          : Promise.resolve(null),
      ])
      locked = lockedRes
      screenInfo = screenRes
      activeApp = activeRes
      batteryInfo = batteryRes
    } catch (err) {
      primaryErrCode = err?.code || null
      wdaError = err instanceof Error ? err.message : String(err)
    }

    let detectedHost = null
    let detectedWdaPort = null
    let detectedDeviceWdaPort = null

    if (!wdaStatus) {
      const probeCandidate = async (candHost, candPort) => {
        const probeClient = wdaClientFactory({
          host: candHost,
          wdaPort: candPort,
          mjpegPort: device.mjpegPort || 9100,
          fetchImpl,
          lookupImpl,
          timeoutMs: 1800,
          logger,
        })
        const statusPayload = await probeClient.getStatus()
        if (!isLikelyWdaStatus(statusPayload)) {
          throw new SocialError('wda-unavailable', 'Endpoint did not return a valid WebDriverAgent status')
        }
        return { candHost, candPort, statusPayload }
      }

      if (device.transport === 'wifi' && device.host) {
        const resolveFailure = primaryErrCode === 'device-offline' || primaryErrCode === 'invalid-input'
        const candidates = []
        if (!resolveFailure) {
          for (const port of COMMON_WDA_PROBE_PORTS) {
            if (port !== device.wdaPort) candidates.push({ candHost: device.host, candPort: port })
          }
        } else if (discoveredMatch?.tunnelIpAddress && discoveredMatch.tunnelIpAddress !== device.host) {
          const portSet = new Set([device.wdaPort || 8100, ...COMMON_WDA_PROBE_PORTS])
          for (const port of portSet) {
            candidates.push({ candHost: discoveredMatch.tunnelIpAddress, candPort: port })
          }
        }
        if (candidates.length > 0) {
          const results = await Promise.allSettled(
            candidates.map((c) => probeCandidate(c.candHost, c.candPort)),
          )
          const hit = results.find((r) => r.status === 'fulfilled')?.value || null
          if (hit) {
            detectedWdaPort = hit.candPort
            if (hit.candHost !== device.host) detectedHost = hit.candHost
            activeDevice = {
              ...device,
              host: detectedHost || device.host,
              wdaPort: detectedWdaPort,
            }
            client = clientFor(activeDevice)
            wdaStatus = hit.statusPayload
            wdaError = null
            const [lockedRes, screenRes, activeRes, batteryRes] = await Promise.all([
              client.isLocked().catch(() => null),
              client.getScreenInfo().catch(() => null),
              client.getActiveApp().catch(() => null),
              typeof client.getBatteryInfo === 'function' ? client.getBatteryInfo() : Promise.resolve(null),
            ])
            locked = lockedRes
            screenInfo = screenRes
            activeApp = activeRes
            batteryInfo = batteryRes
          }
        }
      } else if (device.transport === 'usb' && toolchain.supported && discoveredMatch?.tunnelIpAddress) {
        const currentRemote = device.deviceWdaPort || 8100
        const candidatePorts = COMMON_WDA_PROBE_PORTS.filter((p) => p !== currentRemote)
        const results = await Promise.allSettled(
          candidatePorts.map((port) => probeCandidate(discoveredMatch.tunnelIpAddress, port)),
        )
        const hit = results.find((r) => r.status === 'fulfilled')?.value || null
        if (hit) {
          await ensureUsbTunnels(device, hit.candPort).catch((err) => {
            logger?.warn?.('omnimux-social: ensureUsbTunnels fallback port warning', {
              deviceId: device.id,
              remotePort: hit.candPort,
              error: err?.message,
            })
          })
          try {
            wdaStatus = await client.getStatus()
            if (isLikelyWdaStatus(wdaStatus)) {
              detectedDeviceWdaPort = hit.candPort
              wdaError = null
              const [lockedRes, screenRes, activeRes, batteryRes] = await Promise.all([
                client.isLocked().catch(() => null),
                client.getScreenInfo().catch(() => null),
                client.getActiveApp().catch(() => null),
                typeof client.getBatteryInfo === 'function' ? client.getBatteryInfo() : Promise.resolve(null),
              ])
              locked = lockedRes
              screenInfo = screenRes
              activeApp = activeRes
              batteryInfo = batteryRes
            } else {
              wdaStatus = null
            }
          } catch (err) {
            wdaStatus = null
            wdaError = err instanceof Error ? err.message : String(err)
          }
        }
      }
    }

    const batteryLevel =
      typeof batteryInfo?.level === 'number' && Number.isFinite(batteryInfo.level)
        ? batteryInfo.level
        : null

    const wdaReady = Boolean(wdaStatus)
    let status = 'offline'
    let problem = null

    if (!toolchain.supported && device.transport === 'usb') {
      status = 'offline'
      problem = toolchain.reason
    } else if (wdaReady) {
      status = locked ? 'locked' : 'ready'
    } else if (discoveredMatch) {
      if (discoveredMatch.pairingState && discoveredMatch.pairingState !== 'paired') {
        status = 'needs_trust'
        problem = '请在 iPhone 上解锁并点击「信任此电脑」完成配对'
      } else if (discoveredMatch.developerModeEnabled === false) {
        status = 'needs_developer_mode'
        problem = '请在 iPhone 设置 > 隐私与安全性 > 开发者模式 中开启开发者模式'
      } else if (discoveredMatch.reachable || discoveredMatch.connectionState === 'connected') {
        status = 'connected_no_wda'
        problem = '设备已连接，但 WebDriverAgent 未就绪（请先通过 Xcode 启动 WDA Runner）'
      } else {
        status = 'offline'
        problem = `设备处于 ${discoveredMatch.connectionState || 'disconnected'} 状态`
      }
    } else {
      status = 'offline'
      problem = wdaError || '未检测到物理设备或 WDA 端口不可达'
    }

    const updated = await devicesStore.update(device.id, {
      status,
      wdaReady,
      lastCheckedAt: checkedAt,
      lastError: problem,
      ...(batteryLevel !== null ? { batteryLevel } : {}),
      ...(detectedHost ? { host: detectedHost } : {}),
      ...(detectedWdaPort ? { wdaPort: detectedWdaPort } : {}),
      ...(detectedDeviceWdaPort ? { deviceWdaPort: detectedDeviceWdaPort } : {}),
      ...(discoveredMatch?.osVersion ? { osVersion: discoveredMatch.osVersion } : {}),
      ...(discoveredMatch?.model ? { model: discoveredMatch.model } : {}),
      ...(discoveredMatch?.coreDeviceId ? { coreDeviceId: discoveredMatch.coreDeviceId } : {}),
    })

    return {
      ok: true,
      device: updated,
      toolchain,
      discovered: discoveredMatch,
      wdaReady,
      locked,
      screenInfo,
      activeApp,
      batteryLevel: batteryLevel ?? updated.batteryLevel ?? null,
      lease: getLease(device.id),
      problem,
    }
  }

  async function connect(deviceId) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device)
    }
    return getHealth(deviceId)
  }

  async function disconnect(deviceId, { caller = 'ui', force = false } = {}) {
    const device = await devicesStore.getById(deviceId)
    const cur = leases.get(device.id)
    const callerRole = caller === 'agent' ? 'agent' : 'ui'
    if (cur && !force) {
      if (cur.purpose === 'publish') {
        throw new SocialError('device-busy', `设备正在执行账号 ${cur.accountId} 的发布任务，当前不可断开连接`)
      }
      if (callerRole === 'agent' && cur.ownerCaller === 'ui') {
        throw new SocialError('device-busy', '设备当前由用户界面持有，AI 不可断开设备连接')
      }
    }
    await stopUsbTunnels(device.id)
    leases.delete(device.id)
    observeBatch.clearDeviceState(device.id)
    const updated = await devicesStore.update(device.id, { status: 'offline', wdaReady: false })
    return { ok: true, device: updated }
  }

  async function captureWithDevicectl(device) {
    const rawTarget = device.coreDeviceId || device.udid
    if (platform !== 'darwin' || !rawTarget) return null
    const target = validateCliIdentifier(rawTarget, 'device target')
    const tmpDir = await mkdtemp(join(tmpdir(), 'omx-ios-cap-'))
    const pngPath = join(tmpDir, 'screen.png')
    try {
      await execFileImpl('xcrun', ['devicectl', 'device', 'capture', 'screenshot', '--device', target, '--destination', pngPath], {
        timeout: 8000,
      })
      return await readFile(pngPath)
    } catch (err) {
      logger?.warn?.('omnimux-social: devicectl capture fallback failed', {
        deviceId: device.id,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: devicectl capture cleanup warning', { error: rmErr?.message })
      })
    }
  }

  async function getScreenshot(deviceId) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on screenshot', { error: err?.message })
      })
    }
    const client = clientFor(device)
    try {
      const buffer = await client.getScreenshot()
      return { buffer, mimeType: 'image/png', via: 'wda' }
    } catch (wdaErr) {
      const fallbackBuf = await captureWithDevicectl(device)
      if (fallbackBuf) {
        return { buffer: fallbackBuf, mimeType: 'image/png', via: 'devicectl' }
      }
      throw wdaErr
    }
  }

  async function openMjpegStream(deviceId, signal) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on stream', { error: err?.message })
      })
    }
    return clientFor(device).openMjpegStream(signal)
  }

  async function performAction(deviceId, action = {}) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on action', { error: err?.message })
      })
    }
    const client = clientFor(device)
    const kind = String(action.action || action.type || '').trim()

    switch (kind) {
      case 'tap': {
        if (action.elementIndex != null) {
          const target = observeBatch.resolveElementTap(device.id, action.elementIndex, action.observationId)
          const tapped = await client.tap({ x: target.x, y: target.y })
          return {
            ...tapped,
            elementIndex: Number(action.elementIndex),
            label: target.element?.label || '',
            observationId: target.observationId,
          }
        }
        return client.tap({ x: action.x, y: action.y })
      }
      case 'enter':
        return client.pressEnter()
      case 'update_settings':
        return client.updateSettings(action.settings)
      case 'swipe':
        return client.swipe({
          startX: action.startX,
          startY: action.startY,
          endX: action.endX,
          endY: action.endY,
          durationMs: action.durationMs,
        })
      case 'type':
        return client.typeText({ text: action.text ?? action.value })
      case 'pasteboard':
        try {
          return await client.setPasteboard({ content: action.text ?? action.content ?? '' })
        } catch (wdaErr) {
          const rawTarget = device.coreDeviceId || device.udid
          if (platform === 'darwin' && rawTarget) {
            const target = validateCliIdentifier(rawTarget, 'device target')
            const tmpDir = await mkdtemp(join(tmpdir(), 'omx-ios-pb-'))
            const txtPath = join(tmpDir, 'pasteboard.txt')
            try {
              await writeFile(txtPath, String(action.text ?? action.content ?? ''), { encoding: 'utf8', mode: 0o600 })
              await execFileImpl('xcrun', [
                'devicectl', 'device', 'pasteboard', 'copy', '--device', target, '--file', txtPath,
              ], { timeout: 6000 })
              return { ok: true, via: 'devicectl', wdaReady: false }
            } catch (devErr) {
              logger?.warn?.('omnimux-social: devicectl pasteboard fallback failed', { error: devErr?.message })
            } finally {
              await rm(tmpDir, { recursive: true, force: true }).catch((rmErr) => {
                logger?.warn?.('omnimux-social: devicectl pasteboard temp dir cleanup warning', { error: rmErr?.message })
              })
            }
          }
          throw wdaErr
        }
      case 'home':
        return client.pressHome()
      case 'wake':
        return client.wake()
      case 'unlock':
        return client.unlock()
      case 'active_app':
        return { ok: true, activeApp: await client.getActiveApp() }
      case 'source':
        return { ok: true, source: await client.getPageSource() }
      case 'screen_info':
        return { ok: true, screenInfo: await client.getScreenInfo() }
      default:
        throw new SocialError('invalid-input', `Unsupported iOS device action "${kind}"`)
    }
  }

  async function launchPlatformApp(deviceId, targetPlatform, customBundleId) {
    const device = await devicesStore.getById(deviceId)
    const rawBundleId = customBundleId || IOS_PLATFORM_BUNDLE_IDS[targetPlatform]
    if (!rawBundleId) {
      throw new SocialError('platform-unsupported', `No iOS App bundle ID configured for platform "${targetPlatform}"`)
    }
    const bundleId = validateBundleId(rawBundleId)
    const rawDeviceTarget = device.coreDeviceId || device.udid
    const validatedTarget = rawDeviceTarget ? validateCliIdentifier(rawDeviceTarget, 'device target') : ''
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on launchApp', { error: err?.message })
      })
    }
    const client = clientFor(device)
    try {
      await client.launchApp({ bundleId })
      return { ok: true, bundleId, via: 'wda', wdaReady: true }
    } catch (wdaErr) {
      if (platform === 'darwin' && validatedTarget) {
        try {
          await execFileImpl('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', validatedTarget, bundleId], {
            timeout: 8000,
          })
          return {
            ok: true,
            bundleId,
            via: 'devicectl',
            wdaReady: false,
            warning: '已通过 CoreDevice 拉起应用，但 WDA 未连接（实时点击/自动导相册受限）',
          }
        } catch (devErr) {
          logger?.warn?.('omnimux-social: devicectl launch fallback failed', { error: devErr?.message })
        }
      }
      throw wdaErr
    }
  }

  async function importStagedMedia(deviceId, mediaItem) {
    if (!mediaItem || !mediaItem.absolutePath) {
      throw new SocialError('media-invalid', 'Staged media item with absolutePath is required')
    }
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on importMedia', { error: err?.message })
      })
    }
    return clientFor(device).importMedia({
      filePath: mediaItem.absolutePath,
      fileName: mediaItem.fileName,
      mimeType: mediaItem.mimeType,
    })
  }

  async function getTunnelStatus(deviceId) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport !== 'usb') {
      return {
        ok: true,
        deviceId: device.id,
        transport: device.transport,
        applicable: false,
        wdaAlive: false,
        mjpegAlive: false,
        wdaPort: device.wdaPort || 8100,
        mjpegPort: device.mjpegPort || 9100,
      }
    }
    const entry = usbTunnels.get(device.id) || null
    const wdaAlive = Boolean(entry?.wdaChild && !entry.wdaChild.killed && entry.wdaChild.exitCode === null)
    const mjpegAlive = Boolean(entry?.mjpegChild && !entry.mjpegChild.killed && entry.mjpegChild.exitCode === null)
    return {
      ok: true,
      deviceId: device.id,
      transport: 'usb',
      applicable: true,
      wdaAlive,
      mjpegAlive,
      wdaPort: entry?.wdaPort || device.wdaPort || 8100,
      mjpegPort: entry?.mjpegPort || device.mjpegPort || 9100,
      udid: entry?.udid || device.udid || null,
    }
  }

  async function probeEndpoint({ transport = 'wifi', host, wdaPort = 8100, mjpegPort = 9100 } = {}) {
    const normalizedTransport = String(transport || 'wifi').trim().toLowerCase() || 'wifi'
    const validHost = validateLanHost(host || '')
    const { resolvedIp } = await resolvePrivateLanHost(validHost, { lookupImpl })
    const validWdaPort = validateDevicePort(wdaPort, 'wdaPort')
    const validMjpegPort = validateDevicePort(mjpegPort, 'mjpegPort')
    const probeClient = wdaClientFactory({
      host: validHost,
      wdaPort: validWdaPort,
      mjpegPort: validMjpegPort,
      fetchImpl,
      lookupImpl,
      logger,
    })

    const startedAt = Date.now()
    let wdaReady = false
    let screenInfo = null
    let locked = null
    let activeApp = null
    let batteryLevel = null
    let problem = null

    try {
      const statusPayload = await probeClient.getStatus()
      wdaReady = isLikelyWdaStatus(statusPayload)
      if (!wdaReady) {
        problem = 'Endpoint did not return a valid WebDriverAgent status'
      } else {
        const [lockedRes, screenRes, activeRes, batteryRes] = await Promise.all([
          probeClient.isLocked().catch((err) => {
            logger?.warn?.('omnimux-social: probeEndpoint isLocked warning', { host: validHost, error: err?.message })
            return null
          }),
          probeClient.getScreenInfo().catch((err) => {
            logger?.warn?.('omnimux-social: probeEndpoint getScreenInfo warning', { host: validHost, error: err?.message })
            return null
          }),
          probeClient.getActiveApp().catch((err) => {
            logger?.warn?.('omnimux-social: probeEndpoint getActiveApp warning', { host: validHost, error: err?.message })
            return null
          }),
          typeof probeClient.getBatteryInfo === 'function' ? probeClient.getBatteryInfo() : Promise.resolve(null),
        ])
        locked = lockedRes
        screenInfo = screenRes
        activeApp = activeRes
        batteryLevel = typeof batteryRes?.level === 'number' && Number.isFinite(batteryRes.level) ? batteryRes.level : null
      }
    } catch (err) {
      wdaReady = false
      problem = err instanceof Error ? err.message : String(err)
    }

    return {
      ok: true,
      transport: normalizedTransport,
      host: validHost,
      resolvedIp,
      wdaPort: validWdaPort,
      mjpegPort: validMjpegPort,
      wdaReady,
      latencyMs: Math.max(0, Date.now() - startedAt),
      screenInfo,
      locked,
      activeApp,
      batteryLevel,
      problem,
    }
  }

  async function diagnose(deviceId) {
    const health = await getHealth(deviceId)
    const tunnelState = await getTunnelStatus(deviceId)
    const diag = buildFiveStepDiagnostics({
      device: health.device,
      toolchain: health.toolchain,
      discovered: health.discovered,
      tunnelState,
      wdaProbe: {
        ready: Boolean(health.wdaReady),
        error: health.problem,
        host: health.device?.host || null,
      },
      locked: health.locked,
      batteryLevel: health.batteryLevel ?? health.device?.batteryLevel ?? null,
      activeApp: health.activeApp,
      errorText: health.problem,
    })
    const diagnosedAt = new Date().toISOString()
    const device = await devicesStore.update(health.device.id, {
      lastDiagnosedAt: diagnosedAt,
    })
    return {
      ok: true,
      device,
      health,
      tunnelState,
      diagnosedAt,
      ...diag,
    }
  }

  async function updateWdaSettings(deviceId, settings) {
    const device = await devicesStore.getById(deviceId)
    if (device.transport === 'usb') {
      await ensureUsbTunnels(device).catch((err) => {
        logger?.warn?.('omnimux-social: usb tunnel ensure warning on updateWdaSettings', { error: err?.message })
      })
    }
    return clientFor(device).updateSettings(settings)
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    leases.clear()
    observeBatch.clearAll()
    const ids = [...usbTunnels.keys()]
    await Promise.allSettled(ids.map((id) => stopUsbTunnels(id)))
    clients.clear()
  }

  return {
    getHostStatus,
    discover,
    connect,
    disconnect,
    getHealth,
    getTunnelStatus,
    probeEndpoint,
    diagnose,
    getScreenshot,
    openMjpegStream,
    observe: observeBatch.observe,
    performBatchActions: observeBatch.performBatchActions,
    updateWdaSettings,
    performAction,
    launchPlatformApp,
    importStagedMedia,
    acquireLease,
    releaseLease,
    releaseLeasesForAccount,
    getLease,
    getAllLeases,
    dispose,
  }
}
