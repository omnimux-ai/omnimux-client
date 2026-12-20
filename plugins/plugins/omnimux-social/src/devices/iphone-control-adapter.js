import { execFile as nodeExecFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { IOS_PLATFORM_BUNDLE_IDS } from '../constants.js'
import { SocialError } from '../errors.js'
import { redactLogLine } from '../redact.js'
import { buildIphoneControlFiveStepDiagnostics } from './diagnostics.js'
import { TEXT_INPUT_KINDS, formatElementSummary, normalizeElementKind } from './ios-element-list.js'
import { SCREEN_TRUST, planBatchExecution } from './ios-screen-trust.js'
import { createWdaClient } from './ios-wda-client.js'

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

function normalizeUdid(udid) {
  return typeof udid === 'string' && udid.trim() ? udid.trim().toLowerCase() : ''
}

function isJpegMagic(buf) {
  return Boolean(buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
}

function extractProfileExpiresAt(snapshot) {
  const rawProfile = snapshot?.device_profile
  if (rawProfile === 'Missing') {
    return null
  }
  let unixSecs = null
  if (rawProfile && typeof rawProfile === 'object' && typeof rawProfile.Expires === 'number') {
    unixSecs = rawProfile.Expires
  } else if (typeof snapshot?.persisted?.profile_expires === 'number') {
    unixSecs = snapshot.persisted.profile_expires
  }
  if (unixSecs !== null && Number.isFinite(unixSecs) && unixSecs > 0) {
    return new Date(unixSecs * 1000).toISOString()
  }
  return null
}

function extractScreenSize(statusData, snapshot, fallbackDevice) {
  const sw = Number(
    statusData?.width ??
    snapshot?.display?.width ??
    snapshot?.display?.points_width ??
    fallbackDevice?.width ??
    fallbackDevice?.screenWidth,
  )
  const sh = Number(
    statusData?.height ??
    snapshot?.display?.height ??
    snapshot?.display?.points_height ??
    fallbackDevice?.height ??
    fallbackDevice?.screenHeight,
  )
  if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
    return { width: Math.round(sw), height: Math.round(sh) }
  }
  return null
}

function extractOsVersion(devInfo) {
  return devInfo?.product_version || devInfo?.ios_version || devInfo?.os_version || null
}

function extractProductType(devInfo) {
  return devInfo?.product_type || devInfo?.productType || null
}

function extractDeviceModel(devInfo) {
  return devInfo?.model || devInfo?.product_type || devInfo?.productType || null
}

function mapControlState(snapshot, statusData) {
  const stateObj = snapshot?.state || {}
  const stateTag = stateObj.state || 'absent'
  const isNative = Boolean(snapshot?.native || statusData?.native)
  const controlMode = ['ready', 'needs_signing', 'wda_starting', 'preparing', 'needs_automation_pin'].includes(stateTag)
    ? (isNative ? 'native' : 'wda')
    : null
  const lockedFlag = statusData
    ? Boolean(statusData.locked === true || statusData.possibly_locked === true)
    : null

  switch (stateTag) {
    case 'ready':
      if (lockedFlag === true) {
        return {
          status: 'locked',
          wdaReady: true,
          controlMode: isNative ? 'native' : 'wda',
          locked: true,
          problem: '设备处于锁屏状态，请先在手机端解锁',
        }
      }
      return {
        status: 'ready',
        wdaReady: true,
        controlMode: isNative ? 'native' : 'wda',
        locked: lockedFlag === false ? false : null,
        problem: null,
      }
    case 'needs_trust':
      return {
        status: 'needs_trust',
        wdaReady: false,
        controlMode: null,
        locked: null,
        problem: '请解锁手机并点击「信任此电脑」，或在终端执行 iphone-control setup',
      }
    case 'developer_mode_off':
      return {
        status: 'needs_developer_mode',
        wdaReady: false,
        controlMode: null,
        locked: null,
        problem: '请在手机设置开启「开发者模式」并重启后重试',
      }
    case 'needs_unlock':
      return {
        status: 'locked',
        wdaReady: false,
        controlMode: null,
        locked: true,
        problem: '手机重启后尚未首次解锁（BFU），隧道无法建立，请先手动解锁',
      }
    case 'needs_automation_pin':
      return {
        status: 'locked',
        wdaReady: false,
        controlMode: 'wda',
        locked: true,
        problem: '手机弹出「Enable UI Automation」密码框，请在手机端输入锁屏密码',
      }
    case 'needs_signing':
      return {
        status: 'connected_no_wda',
        wdaReady: false,
        controlMode: 'wda',
        locked: null,
        problem: 'WDA 尚未签名安装，请在终端运行 iphone-control sign',
      }
    case 'wda_starting': {
      const detail = stateObj.last_error ? `（${redactLogLine(stateObj.last_error)}）` : ''
      return {
        status: 'connected_no_wda',
        wdaReady: false,
        controlMode: 'wda',
        locked: null,
        problem: `WDA 正在启动或重试中${detail}`,
      }
    }
    case 'preparing': {
      const detail = stateObj.last_error ? `（${redactLogLine(stateObj.last_error)}）` : ''
      return {
        status: 'connected_no_wda',
        wdaReady: false,
        controlMode: 'native',
        locked: null,
        problem: `Native 原生控制正在准备中${detail}`,
      }
    }
    case 'claimed_elsewhere':
      return {
        status: 'offline',
        wdaReady: false,
        controlMode: null,
        locked: null,
        problem: `该设备当前由 iphone-control 实例「${stateObj.by || 'other'}」占用`,
      }
    case 'needs_selection':
      return {
        status: 'offline',
        wdaReady: false,
        controlMode: null,
        locked: null,
        problem: '默认实例尚未选定目标设备，请点击「连接设备」',
      }
    default:
      return {
        status: 'offline',
        wdaReady: false,
        controlMode,
        locked: null,
        problem: snapshot?.state_reason ? redactLogLine(snapshot.state_reason) : '未检测到活跃 iphone-control 实例或设备未连接',
      }
  }
}

function mapElementsFromData(data, screen) {
  const rawItems = Array.isArray(data?.elements) ? data.elements : []
  const elements = []
  for (const el of rawItems) {
    if (!el || typeof el !== 'object') continue
    const x = Math.round(Number(el.x) || 0)
    const y = Math.round(Number(el.y) || 0)
    const width = Math.max(0, Math.round(Number(el.width) || 0))
    const height = Math.max(0, Math.round(Number(el.height) || 0))
    const kind = normalizeElementKind(el.type || el.kind || 'Element') || 'Element'
    const label = typeof el.label === 'string' ? el.label.replace(/[\r\n]+/g, ' ').trim() : ''
    elements.push({
      index: elements.length + 1,
      kind,
      label,
      identifier: '',
      x,
      y,
      width,
      height,
      centerX: Math.round(x + width / 2),
      centerY: Math.round(y + height / 2),
      isKey: kind === 'Key',
      isTextInput: TEXT_INPUT_KINDS.has(kind),
      enabled: true,
      focused: false,
    })
  }
  return {
    screen: screen || { width: 390, height: 844 },
    keyboardVisible: elements.some((e) => e.isKey),
    focusedElement: null,
    elements,
    elementSummary: formatElementSummary(elements),
    truncated: Boolean(data?.truncated),
  }
}

function extractDeviceInfoTransport(snapshot, devInfo) {
  const targetLower = normalizeUdid(devInfo?.udid)
  if (targetLower && snapshot?.links && typeof snapshot.links === 'object') {
    for (const [k, links] of Object.entries(snapshot.links)) {
      if (normalizeUdid(k) !== targetLower || !Array.isArray(links)) continue
      if (links.some((l) => typeof l === 'string' && /usb/i.test(l))) return 'usb'
      if (links.some((l) => typeof l === 'string' && /wifi/i.test(l))) return 'wifi'
    }
  }
  const link = snapshot?.link || devInfo?.link || null
  if (typeof link === 'string' && /wifi/i.test(link)) return 'wifi'
  if (link && typeof link === 'object' && ('WiFi' in link || /wifi/i.test(String(link.kind || link.type || '')))) {
    return 'wifi'
  }
  return 'usb'
}

/**
 * External iOS device driver adapter communicating strictly with Derrors/iphone-control over Unix Domain Socket NDJSON.
 * Exposes all 17 non-lease methods matching createIosDeviceDriver plus canHandleDevice() for composite routing.
 */
export function createIphoneControlAdapter({
  devicesStore,
  registry,
  ipc,
  platform = process.platform,
  execFileImpl = execFileAsync,
  wdaClientFactory = createWdaClient,
  logger,
} = {}) {
  const lastObservations = new Map()
  const cachedScreens = new Map()
  const wdaForwardClients = new Map()
  let obsSeq = 0

  function getWdaForwardClient(deviceId, socketPath, udid) {
    const key = `${deviceId}:${socketPath}:${normalizeUdid(udid)}`
    if (!wdaForwardClients.has(key)) {
      const forwardFetch = ipc.createWdaForwardFetch(socketPath, udid, {
        defaultTimeoutMs: 45_000,
      })
      wdaForwardClients.set(
        key,
        wdaClientFactory({
          host: '127.0.0.1',
          wdaPort: 8100,
          mjpegPort: 9100,
          fetchImpl: forwardFetch,
          applyLowLatencyOnSession: false,
          logger,
        }),
      )
    }
    return wdaForwardClients.get(key)
  }

  function clearDeviceCaches(deviceId) {
    lastObservations.delete(deviceId)
    cachedScreens.delete(deviceId)
    const prefix = `${deviceId}:`
    for (const key of [...wdaForwardClients.keys()]) {
      if (key.startsWith(prefix)) wdaForwardClients.delete(key)
    }
  }

  async function resolveTarget(device, { allowDefaultUnpinned = false, requireReady = false } = {}) {
    if (!device?.udid) {
      throw new SocialError('device-offline', '使用 iphone-control 驱动需要登记设备 UDID')
    }
    const resolved = await registry.resolveInstanceForUdid(device.udid, { allowDefaultUnpinned })
    if (!resolved.ok) {
      if (resolved.reason === 'claimed_elsewhere') {
        throw new SocialError(
          'device-offline',
          `该设备当前由 iphone-control 实例「${resolved.claimedBy}」占用`,
          { reason: 'claimed_elsewhere', claimedBy: resolved.claimedBy },
        )
      }
      if (resolved.reason === 'insecure_socket') {
        throw new SocialError(
          'insecure-socket',
          '检测到不安全的 iphone-control 套接字权限或属主，已拒绝连接',
        )
      }
      throw new SocialError(
        'device-offline',
        'daemon_offline: 未检测到控制该设备的活跃 iphone-control 守护进程',
        { reason: resolved.reason },
      )
    }
    if (requireReady && resolved.snapshot?.state?.state !== 'ready') {
      const mapped = mapControlState(resolved.snapshot, null)
      throw new SocialError('wda-unavailable', mapped.problem || 'iphone-control 尚未就绪', {
        daemonState: resolved.snapshot?.state?.state || 'unknown',
      })
    }
    return resolved
  }

  function resolveElementTap(deviceId, elementIndex, observationId = null) {
    const cached = lastObservations.get(deviceId) || null
    if (!cached) {
      throw new SocialError('conflict', 'No cached observation is available; call observe first before tapping by elementIndex', {
        reason: 'missing-observation',
      })
    }
    if (observationId && cached.observationId !== observationId) {
      throw new SocialError(
        'conflict',
        `Observation "${observationId}" is stale (latest is "${cached.observationId}"); call observe again`,
        { reason: 'stale-observation', latestObservationId: cached.observationId },
      )
    }
    const idx = Number(elementIndex)
    const el = cached.elements.find((item) => item.index === idx) || null
    if (!el) {
      throw new SocialError('invalid-input', `Element #${elementIndex} was not found in observation "${cached.observationId}"`)
    }
    return {
      x: el.centerX,
      y: el.centerY,
      element: el,
      bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
      observationId: cached.observationId,
    }
  }

  async function getHostStatus() {
    if (platform === 'win32') {
      return {
        supported: false,
        platform,
        binary: { installed: false, binaryPath: null, version: null, source: null, reason: 'Unsupported OS' },
        runningInstances: 0,
        totalConfiguredInstances: 0,
        untrustedSocketCount: 0,
        instancesSummary: [],
      }
    }
    const [binary, probed] = await Promise.all([
      registry.getBinaryStatus().catch(() => ({ installed: false, binaryPath: null, version: null, source: null, reason: null })),
      registry.probeAllInstances().catch(() => ({ instances: [], activeInstances: [], untrustedSockets: [] })),
    ])
    const active = probed.activeInstances || []
    return {
      supported: platform === 'darwin' || platform === 'linux',
      platform,
      binary,
      runningInstances: active.length,
      totalConfiguredInstances: (probed.instances || []).length,
      untrustedSocketCount: (probed.untrustedSockets || []).length,
      instancesSummary: active.map((inst) => ({
        name: inst.name,
        isDefault: Boolean(inst.isDefault),
        state: inst.snapshot?.state?.state || 'unknown',
        controlMode: inst.snapshot?.native ? 'native' : 'wda',
        controlledUdidSuffix: inst.snapshot?.device?.udid ? `***${String(inst.snapshot.device.udid).slice(-6)}` : null,
      })),
    }
  }

  async function canHandleDevice(device) {
    if (platform === 'win32' || !device) return false
    if (!device.udid) return false
    const resolved = await registry.resolveInstanceForUdid(device.udid, { allowDefaultUnpinned: true }).catch(() => null)
    if (resolved?.ok) return true
    if (resolved?.reason === 'claimed_elsewhere' || resolved?.reason === 'insecure_socket') return true
    return false
  }

  async function discover() {
    if (platform === 'win32') {
      return { supported: false, devices: [], backend: 'iphone_control' }
    }
    const probed = await registry.probeAllInstances()
    const merged = new Map()

    for (const inst of probed.activeInstances || []) {
      const snap = inst.snapshot
      const profileExpiresAt = extractProfileExpiresAt(snap)
      const controlMode = snap.native ? 'native' : 'wda'
      const candidates = []
      if (snap.device && snap.device.udid) {
        candidates.push({ info: snap.device, controlled: true })
      }
      if (Array.isArray(snap.devices)) {
        for (const d of snap.devices) {
          if (d?.udid) candidates.push({ info: d, controlled: normalizeUdid(snap.device?.udid) === normalizeUdid(d.udid) })
        }
      }
      for (const { info, controlled } of candidates) {
        const key = normalizeUdid(info.udid)
        if (!key) continue
        const existing = merged.get(key)
        if (existing && existing.controlled && !controlled) continue
        const transport = extractDeviceInfoTransport(snap, info)
        merged.set(key, {
          udid: info.udid,
          name: info.name || extractDeviceModel(info) || 'iPhone',
          model: extractDeviceModel(info) || 'iPhone',
          productType: extractProductType(info),
          osVersion: extractOsVersion(info),
          transport,
          connectionState: 'connected',
          pairingState: snap.state?.state === 'needs_trust' && controlled ? 'unpaired' : 'paired',
          developerModeEnabled: snap.state?.state === 'developer_mode_off' && controlled ? false : true,
          reachable: true,
          trusted: !(snap.state?.state === 'needs_trust' && controlled),
          activeBackend: 'iphone_control',
          controlMode: controlled ? controlMode : null,
          instanceName: controlled ? inst.name : null,
          profileExpiresAt: controlled ? profileExpiresAt : null,
          daemonState: controlled ? (snap.state?.state || null) : null,
          controlled,
        })
      }
    }

    const devices = [...merged.values()].map(({ controlled: _controlled, ...item }) => item)
    return {
      supported: true,
      backend: 'iphone_control',
      runningInstances: (probed.activeInstances || []).length,
      devices,
    }
  }

  async function getHealth(deviceId) {
    const device = await devicesStore.getById(deviceId)
    const checkedAt = new Date().toISOString()
    const hostStatus = await getHostStatus()

    let resolved = null
    let statusData = null
    let mapped = null
    let problem = null
    let profileExpiresAt = null
    let snapshot = null

    try {
      resolved = await resolveTarget(device, { allowDefaultUnpinned: true })
      snapshot = resolved.snapshot
      profileExpiresAt = extractProfileExpiresAt(snapshot)
      if (snapshot?.state?.state === 'ready' && resolved.controlledByThisInstance) {
        const statusResp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'status' },
          { expectUdid: device.udid, timeoutMs: 4000, cancelOnClose: true },
        ).catch(() => null)
        if (statusResp?.kind === 'text' && statusResp.data?.type === 'status') {
          statusData = statusResp.data
        }
      }
      mapped = mapControlState(snapshot, statusData)
      problem = mapped.problem
    } catch (err) {
      problem = redactLogLine(err instanceof Error ? err.message : String(err))
      mapped = {
        status: 'offline',
        wdaReady: false,
        controlMode: null,
        locked: null,
        problem,
      }
    }

    const screenInfo = extractScreenSize(statusData, snapshot, device)
    const activeApp = statusData?.foreground
      ? { bundleId: statusData.foreground, name: statusData.foreground }
      : null
    const devInfo = snapshot?.device && normalizeUdid(snapshot.device.udid) === normalizeUdid(device.udid)
      ? snapshot.device
      : null

    const resolvedOsVersion = extractOsVersion(devInfo)
    const resolvedModel = extractDeviceModel(devInfo)
    const resolvedProductType = extractProductType(devInfo)

    const updated = await devicesStore.update(device.id, {
      status: mapped.status,
      wdaReady: mapped.wdaReady,
      activeBackend: 'iphone_control',
      controlMode: mapped.controlMode,
      profileExpiresAt,
      instanceName: resolved?.instanceName || null,
      lastCheckedAt: checkedAt,
      lastError: problem,
      ...(resolvedOsVersion ? { osVersion: resolvedOsVersion } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(resolvedProductType ? { productType: resolvedProductType } : {}),
    })

    return {
      ok: true,
      device: updated,
      toolchain: hostStatus,
      discovered: devInfo ? {
        udid: devInfo.udid,
        name: devInfo.name,
        model: resolvedModel,
        productType: resolvedProductType,
        osVersion: resolvedOsVersion,
        transport: extractDeviceInfoTransport(snapshot, devInfo),
        connectionState: 'connected',
        reachable: true,
        pairingState: snapshot?.state?.state === 'needs_trust' ? 'unpaired' : 'paired',
        developerModeEnabled: snapshot?.state?.state !== 'developer_mode_off',
      } : null,
      wdaReady: mapped.wdaReady,
      activeBackend: 'iphone_control',
      controlMode: mapped.controlMode,
      instanceName: resolved?.instanceName || null,
      profileExpiresAt,
      locked: mapped.locked,
      screenInfo,
      activeApp,
      batteryLevel: updated.batteryLevel ?? null,
      snapshot,
      problem,
    }
  }

  async function connect(deviceId) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { allowDefaultUnpinned: true })
    if (resolved.isDefault && !resolved.controlledByThisInstance) {
      await ipc.sendRequest(
        resolved.socketPath,
        { op: 'select_device', device: device.udid, source: 'omnimux-social' },
        { timeoutMs: 8000, cancelOnClose: true },
      )
    }
    return getHealth(deviceId)
  }

  async function disconnect(deviceId) {
    const device = await devicesStore.getById(deviceId)
    clearDeviceCaches(device.id)
    const updated = await devicesStore.update(device.id, {
      status: 'offline',
      wdaReady: false,
      activeBackend: null,
      controlMode: null,
      instanceName: null,
      profileExpiresAt: null,
    })
    return { ok: true, device: updated }
  }

  async function getTunnelStatus(deviceId) {
    const device = await devicesStore.getById(deviceId)
    const resolved = device.udid
      ? await registry.resolveInstanceForUdid(device.udid, { allowDefaultUnpinned: false }).catch(() => null)
      : null
    const socketAlive = Boolean(resolved?.ok)
    const ready = Boolean(resolved?.ok && resolved.snapshot?.state?.state === 'ready')
    const controlMode = resolved?.snapshot?.native ? 'native' : 'wda'
    return {
      ok: true,
      deviceId: device.id,
      transport: device.transport,
      applicable: false,
      managedBy: 'iphone_control',
      instanceName: resolved?.instanceName || null,
      socketAlive,
      wdaAlive: ready,
      mjpegAlive: ready && controlMode === 'wda',
      controlMode: socketAlive ? controlMode : null,
      wdaPort: device.wdaPort || 8100,
      mjpegPort: device.mjpegPort || 9100,
    }
  }

  async function probeEndpoint() {
    throw new SocialError('capability-unsupported', 'LAN WDA endpoint probing is handled by the wda_direct backend')
  }

  async function diagnose(deviceId) {
    const health = await getHealth(deviceId)
    const tunnelState = await getTunnelStatus(deviceId)
    let doctorText = null
    if (health.device?.udid) {
      const resolved = await registry.resolveInstanceForUdid(health.device.udid, { allowDefaultUnpinned: false }).catch(() => null)
      if (resolved?.ok) {
        const docResp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'doctor' },
          { expectUdid: health.device.udid, timeoutMs: 10_000, cancelOnClose: true },
        ).catch(() => null)
        if (docResp?.kind === 'text' && typeof docResp.text === 'string') {
          doctorText = docResp.text
        }
      }
    }
    const diag = buildIphoneControlFiveStepDiagnostics({
      device: health.device,
      hostStatus: health.toolchain,
      snapshot: health.snapshot || null,
      doctorText,
      locked: health.locked,
      batteryLevel: health.batteryLevel ?? health.device?.batteryLevel ?? null,
      activeApp: health.activeApp,
      profileExpiresAt: health.profileExpiresAt || null,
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

  async function getScreenshotWithTarget(device, resolved) {
    const resp = await ipc.sendRequest(
      resolved.socketPath,
      { op: 'screenshot', region: null },
      { expectUdid: device.udid, timeoutMs: 12_000, cancelOnClose: true },
    )
    if (resp?.kind !== 'image' || typeof resp.jpeg_base64 !== 'string' || !resp.jpeg_base64) {
      throw new SocialError('wda-unavailable', 'iphone-control screenshot returned an unexpected payload')
    }
    const buffer = Buffer.from(resp.jpeg_base64, 'base64')
    if (!isJpegMagic(buffer)) {
      throw new SocialError('wda-unavailable', 'iphone-control screenshot payload is not a valid JPEG image')
    }
    return {
      buffer,
      mimeType: 'image/jpeg',
      via: 'iphone_control',
      geometry: resp.geometry || null,
    }
  }

  async function getScreenshot(deviceId) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    return getScreenshotWithTarget(device, resolved)
  }

  async function openMjpegStream(deviceId, signal) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    if (resolved.snapshot?.native === true) {
      throw new SocialError(
        'stream-fallback-snapshot',
        '当前设备运行于 iOS 27+ 原生零 WDA 模式，实时投屏自动降级为快照模式',
        { mode: 'native-hevc', controlMode: 'native' },
      )
    }
    return ipc.openMjpegStream(resolved.socketPath, {
      expectUdid: device.udid,
      signal,
    })
  }

  async function observeWithTarget(device, resolved, options = {}) {
    const includeImage = options.includeImage !== false
    const maxElements = Math.max(1, Math.min(500, Math.round(Number(options.maxElements) || 200)))

    const [elementsResp, statusResp, rawShot] = await Promise.all([
      ipc.sendRequest(
        resolved.socketPath,
        { op: 'list_elements', filter: '', limit: maxElements, max_age_ms: 0, keep_locked: true },
        { expectUdid: device.udid, timeoutMs: 12_000, cancelOnClose: true },
      ),
      ipc.sendRequest(
        resolved.socketPath,
        { op: 'status' },
        { expectUdid: device.udid, timeoutMs: 5000, cancelOnClose: true },
      ).catch(() => null),
      includeImage ? getScreenshotWithTarget(device, resolved) : Promise.resolve(null),
    ])

    const statusData = statusResp?.kind === 'text' && statusResp.data?.type === 'status' ? statusResp.data : null
    const screenSize = extractScreenSize(statusData, resolved.snapshot, cachedScreens.get(device.id))
    if (screenSize) cachedScreens.set(device.id, screenSize)

    const extracted = mapElementsFromData(elementsResp?.data, screenSize || cachedScreens.get(device.id) || null)
    const imageOut = includeImage && rawShot?.buffer
      ? {
          mimeType: rawShot.mimeType || 'image/jpeg',
          base64: rawShot.buffer.toString('base64'),
          bytes: rawShot.buffer.length,
          compressed: true,
          via: rawShot.via || 'iphone_control',
        }
      : null

    obsSeq += 1
    const observationId = `obs_ic_${obsSeq}`
    const capturedAt = new Date().toISOString()
    const appBundleId = String(statusData?.foreground || '')

    lastObservations.set(device.id, {
      observationId,
      deviceId: device.id,
      capturedAt,
      screen: extracted.screen,
      appBundleId,
      keyboardVisible: extracted.keyboardVisible,
      focusedElement: extracted.focusedElement,
      elements: extracted.elements,
    })

    return {
      ok: true,
      deviceId: device.id,
      observationId,
      capturedAt,
      screen: extracted.screen,
      appBundleId,
      keyboardVisible: extracted.keyboardVisible,
      focusedElement: extracted.focusedElement,
      elementCount: extracted.elements.length,
      truncated: extracted.truncated,
      elements: extracted.elements,
      elementSummary: extracted.elementSummary,
      image: imageOut,
    }
  }

  async function observe(deviceId, options = {}) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    return observeWithTarget(device, resolved, options)
  }

  async function updateWdaSettingsWithTarget(device, resolved, settings) {
    if (resolved.snapshot?.native === true) {
      return { ok: true, skipped: true, reason: 'native-mode-no-wda' }
    }
    return getWdaForwardClient(device.id, resolved.socketPath, device.udid).updateSettings(settings)
  }

  async function updateWdaSettings(deviceId, settings) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    return updateWdaSettingsWithTarget(device, resolved, settings)
  }

  async function performActionWithTarget(device, resolved, action = {}) {
    const isNative = resolved.snapshot?.native === true
    const kind = String(action.action || action.type || '').trim()

    switch (kind) {
      case 'tap': {
        let tx = Number(action.x)
        let ty = Number(action.y)
        let meta = {}
        if (action.elementIndex != null) {
          const target = resolveElementTap(device.id, action.elementIndex, action.observationId)
          tx = target.x
          ty = target.y
          meta = {
            elementIndex: Number(action.elementIndex),
            label: target.element?.label || '',
            observationId: target.observationId,
          }
        }
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || tx < 0 || ty < 0) {
          throw new SocialError('invalid-input', 'Tap coordinates must be non-negative numbers')
        }
        await ipc.sendRequest(
          resolved.socketPath,
          { op: 'tap', x: Math.round(tx), y: Math.round(ty) },
          { expectUdid: device.udid, cancelOnClose: true },
        )
        return { ok: true, x: Math.round(tx), y: Math.round(ty), ...meta }
      }
      case 'swipe': {
        const sx = Math.round(Number(action.startX))
        const sy = Math.round(Number(action.startY))
        const ex = Math.round(Number(action.endX))
        const ey = Math.round(Number(action.endY))
        const dur = Math.max(50, Math.min(3000, Math.round(Number(action.durationMs) || 280)))
        if (![sx, sy, ex, ey].every((n) => Number.isFinite(n) && n >= 0)) {
          throw new SocialError('invalid-input', 'Swipe coordinates must be non-negative numbers')
        }
        await ipc.sendRequest(
          resolved.socketPath,
          { op: 'swipe', from: [sx, sy], to: [ex, ey], seconds: dur / 1000 },
          { expectUdid: device.udid, cancelOnClose: true },
        )
        return { ok: true, startX: sx, startY: sy, endX: ex, endY: ey, durationMs: dur }
      }
      case 'type': {
        const str = String(action.text ?? action.value ?? '')
        if (!str) throw new SocialError('invalid-input', 'Text is required for typeText')
        const resp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'type_text', text: str, submit: false },
          { expectUdid: device.udid, cancelOnClose: true },
        )
        return {
          ok: true,
          length: str.length,
          fieldVerified: resp?.outcome?.field_verified ?? null,
        }
      }
      case 'enter':
        await ipc.sendRequest(
          resolved.socketPath,
          { op: 'type_text', text: '', submit: true },
          { expectUdid: device.udid, cancelOnClose: true },
        )
        return { ok: true }
      case 'home':
        await ipc.sendRequest(
          resolved.socketPath,
          { op: 'press_button', button: 'home' },
          { expectUdid: device.udid, cancelOnClose: true },
        )
        return { ok: true }
      case 'active_app': {
        const resp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'status' },
          { expectUdid: device.udid, timeoutMs: 5000, cancelOnClose: true },
        )
        const fg = resp?.data?.type === 'status' ? (resp.data.foreground || '') : ''
        return { ok: true, activeApp: { bundleId: fg, name: fg } }
      }
      case 'screen_info': {
        const resp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'status' },
          { expectUdid: device.udid, timeoutMs: 5000, cancelOnClose: true },
        )
        const info = extractScreenSize(resp?.data?.type === 'status' ? resp.data : null, resolved.snapshot, null)
        return { ok: true, screenInfo: info }
      }
      case 'pasteboard': {
        const content = String(action.text ?? action.content ?? '')
        if (!isNative) {
          return getWdaForwardClient(device.id, resolved.socketPath, device.udid).setPasteboard({ content })
        }
        if (platform === 'darwin' && (device.coreDeviceId || device.udid)) {
          const target = validateCliIdentifier(device.coreDeviceId || device.udid, 'device target')
          const tmpDir = await mkdtemp(join(tmpdir(), 'omx-ic-pb-'))
          const txtPath = join(tmpDir, 'pasteboard.txt')
          try {
            await writeFile(txtPath, content, { encoding: 'utf8', mode: 0o600 })
            await execFileImpl('xcrun', [
              'devicectl', 'device', 'pasteboard', 'copy', '--device', target, '--file', txtPath,
            ], { timeout: 6000 })
            return { ok: true, via: 'devicectl', wdaReady: false }
          } finally {
            await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
          }
        }
        throw new SocialError('capability-unsupported', 'iOS 27+ 原生模式在当前平台不支持独立写入剪贴板')
      }
      case 'wake':
      case 'unlock':
        if (!isNative) {
          const client = getWdaForwardClient(device.id, resolved.socketPath, device.udid)
          return kind === 'wake' ? client.wake() : client.unlock()
        }
        throw new SocialError(
          'capability-unsupported',
          'iOS 27+ 原生模式请直接在手机端解锁（严禁通过外部接口传输锁屏密码）',
        )
      case 'source': {
        if (!isNative) {
          const source = await getWdaForwardClient(device.id, resolved.socketPath, device.udid).getPageSource()
          return { ok: true, source }
        }
        const resp = await ipc.sendRequest(
          resolved.socketPath,
          { op: 'list_elements', filter: '', limit: 200, max_age_ms: 0, keep_locked: true },
          { expectUdid: device.udid, timeoutMs: 12_000, cancelOnClose: true },
        )
        return { ok: true, source: { elements: resp?.data?.elements || [], native: true } }
      }
      case 'update_settings':
        return updateWdaSettingsWithTarget(device, resolved, action.settings)
      default:
        throw new SocialError('invalid-input', `Unsupported iOS device action "${kind}"`)
    }
  }

  async function performAction(deviceId, action = {}) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    return performActionWithTarget(device, resolved, action)
  }

  async function launchPlatformAppWithTarget(device, resolved, targetPlatform, customBundleId) {
    const rawBundleId = customBundleId || IOS_PLATFORM_BUNDLE_IDS[targetPlatform]
    if (!rawBundleId) {
      throw new SocialError('platform-unsupported', `No iOS App bundle ID configured for platform "${targetPlatform}"`)
    }
    const bundleId = validateBundleId(rawBundleId)
    await ipc.sendRequest(
      resolved.socketPath,
      { op: 'launch_app', app: bundleId },
      { expectUdid: device.udid, timeoutMs: 12_000, cancelOnClose: true },
    )
    return {
      ok: true,
      bundleId,
      via: 'iphone_control',
      wdaReady: true,
      controlMode: resolved.snapshot?.native ? 'native' : 'wda',
    }
  }

  async function launchPlatformApp(deviceId, targetPlatform, customBundleId) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    return launchPlatformAppWithTarget(device, resolved, targetPlatform, customBundleId)
  }

  async function performBatchActions(deviceId, params = {}) {
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })

    const cachedObs = lastObservations.get(device.id) || null
    if (params.observationId) {
      if (!cachedObs || cachedObs.observationId !== params.observationId) {
        throw new SocialError(
          'conflict',
          `Observation "${params.observationId}" is stale or unavailable; call observe again`,
          { reason: 'stale-observation', latestObservationId: cachedObs?.observationId || null },
        )
      }
    }

    const plan = planBatchExecution(params.actions, cachedObs, {
      maxActions: 16,
      maxTapsTogether: params.maxTapsTogether ?? 8,
    })

    const stepsOut = []
    let tapBatchesUsed = 0

    for (const chunk of plan.chunks) {
      if (chunk.kind === 'tap_group') {
        const points = chunk.items.map((item) => [Math.round(item.target.x), Math.round(item.target.y)])
        if (points.length > 1) {
          await ipc.sendRequest(
            resolved.socketPath,
            { op: 'tap_sequence', points },
            { expectUdid: device.udid, cancelOnClose: true },
          )
        } else {
          await ipc.sendRequest(
            resolved.socketPath,
            { op: 'tap', x: points[0][0], y: points[0][1] },
            { expectUdid: device.udid, cancelOnClose: true },
          )
        }
        tapBatchesUsed += 1
        for (let k = 0; k < chunk.items.length; k += 1) {
          const item = chunk.items[k]
          stepsOut.push({
            index: item.index,
            action: 'tap',
            ok: true,
            elementIndex: item.target.elementIndex,
            label: item.target.element?.label || '',
            x: points[k][0],
            y: points[k][1],
            coalesced: points.length > 1,
          })
        }
        continue
      }

      const { index, step } = chunk
      switch (step.action) {
        case 'type':
        case 'pasteboard':
        case 'enter':
        case 'swipe':
        case 'home': {
          const res = await performActionWithTarget(device, resolved, step)
          stepsOut.push({ index, action: step.action, ok: true, result: res })
          break
        }
        case 'wait':
          if (step.durationMs > 0) await waitMs(step.durationMs)
          stepsOut.push({ index, action: 'wait', ok: true, durationMs: step.durationMs })
          break
        case 'launch_app': {
          const res = await launchPlatformAppWithTarget(device, resolved, step.platform, step.bundleId)
          stepsOut.push({ index, action: 'launch_app', ok: true, result: res })
          break
        }
        default:
          throw new SocialError('invalid-input', `Unsupported batch action "${step.action}"`)
      }
    }

    if (plan.finalTrust !== SCREEN_TRUST.AS_OBSERVED) {
      lastObservations.delete(device.id)
    }

    const observation = params.observeAfter === true
      ? await observeWithTarget(device, resolved, {
          includeImage: params.includeImage !== false,
          compressImage: params.compressImage !== false,
          maxElements: params.maxElements,
          imageQuality: params.imageQuality,
        })
      : null

    return {
      ok: true,
      deviceId: device.id,
      observationId: cachedObs?.observationId || null,
      executedCount: plan.plannedCount,
      skippedCount: plan.skippedCount,
      finalTrust: plan.finalTrust,
      stopReason: plan.stopReason,
      stoppedAtIndex: plan.stoppedAtIndex,
      tapBatchesUsed,
      steps: stepsOut,
      observation,
    }
  }

  async function importStagedMedia(deviceId, mediaItem) {
    if (!mediaItem || !mediaItem.absolutePath) {
      throw new SocialError('media-invalid', 'Staged media item with absolutePath is required')
    }
    const device = await devicesStore.getById(deviceId)
    const resolved = await resolveTarget(device, { requireReady: false })
    if (resolved.snapshot?.native === true) {
      throw new SocialError(
        'media-import-unsupported',
        'iOS 27+ 原生零 WDA 模式不支持自动写入相册，请按引导手动保存素材到手机相册',
        { controlMode: 'native' },
      )
    }
    return getWdaForwardClient(device.id, resolved.socketPath, device.udid).importMedia({
      filePath: mediaItem.absolutePath,
      fileName: mediaItem.fileName,
      mimeType: mediaItem.mimeType,
    })
  }

  async function dispose() {
    lastObservations.clear()
    cachedScreens.clear()
    wdaForwardClients.clear()
  }

  return {
    getHostStatus,
    canHandleDevice,
    discover,
    connect,
    disconnect,
    getHealth,
    getTunnelStatus,
    probeEndpoint,
    diagnose,
    getScreenshot,
    openMjpegStream,
    observe,
    performBatchActions,
    updateWdaSettings,
    performAction,
    launchPlatformApp,
    importStagedMedia,
    dispose,
  }
}
