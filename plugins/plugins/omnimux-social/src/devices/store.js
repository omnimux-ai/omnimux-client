import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { DEVICE_DRIVER_BACKENDS, DEVICE_OS_LIST, DEVICE_PROVIDERS, DEVICE_TRANSPORTS } from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'
import { validateDevicePort, validateLanHost } from './ios-discovery.js'

const PROVIDER_SET = new Set(DEVICE_PROVIDERS)
const OS_SET = new Set(DEVICE_OS_LIST)
const TRANSPORT_SET = new Set(DEVICE_TRANSPORTS)
const DRIVER_BACKEND_SET = new Set(DEVICE_DRIVER_BACKENDS)
const ACTIVE_BACKEND_SET = new Set(['iphone_control', 'wda_direct'])
const CONTROL_MODE_SET = new Set(['native', 'wda'])
const writeTails = new Map()

function cleanOptionalText(val, maxLen = 160) {
  if (val === undefined || val === null) return null
  const s = String(val).trim()
  if (!s) return null
  return s.slice(0, maxLen)
}

function normalizeProvider(raw) {
  const provider = String(raw || 'local').trim().toLowerCase()
  if (!PROVIDER_SET.has(provider)) {
    throw new SocialError('invalid-input', `Unsupported device provider "${raw}". Allowed: ${DEVICE_PROVIDERS.join(', ')}`)
  }
  if (provider === 'cloud') {
    throw new SocialError('provider-unavailable', '云设备暂未开放，请接入本地 iOS 设备')
  }
  return provider
}

function normalizeOs(raw) {
  const os = String(raw || 'ios').trim().toLowerCase()
  if (!OS_SET.has(os)) {
    throw new SocialError('invalid-input', `Unsupported device OS "${raw}". Only local iOS is currently supported`)
  }
  return os
}

function normalizeTransport(raw) {
  const transport = String(raw || 'usb').trim().toLowerCase()
  if (!TRANSPORT_SET.has(transport)) {
    throw new SocialError('invalid-input', `Unsupported device transport "${raw}". Allowed: ${DEVICE_TRANSPORTS.join(', ')}`)
  }
  return transport
}

function normalizeDriverBackend(raw) {
  if (raw === undefined || raw === null || raw === '') return 'auto'
  const backend = String(raw).trim().toLowerCase()
  if (!DRIVER_BACKEND_SET.has(backend)) {
    throw new SocialError('invalid-input', `Unsupported device driverBackend "${raw}". Allowed: ${DEVICE_DRIVER_BACKENDS.join(', ')}`)
  }
  return backend
}

function normalizeActiveBackend(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  const backend = String(raw).trim().toLowerCase()
  return ACTIVE_BACKEND_SET.has(backend) ? backend : null
}

function normalizeControlMode(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  const mode = String(raw).trim().toLowerCase()
  return CONTROL_MODE_SET.has(mode) ? mode : null
}

function normalizeIsoTimestamp(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  const text = String(raw).trim()
  if (!text) return null
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

function allocateFreePort(usedPorts, basePort) {
  let candidate = basePort
  while (usedPorts.has(candidate) && candidate < 65535) {
    candidate += 1
  }
  usedPorts.add(candidate)
  return candidate
}

/**
 * Atomic 0o600 local iOS device ledger stored under `$DSH_HOME/omnimux/social/devices.json`.
 */
export function createDevicesStore({ devicesFile, now = () => new Date().toISOString(), logger }) {
  const filePath = resolve(devicesFile)

  function cleanGroup(value) {
    const text = cleanOptionalText(value, 64)
    return text || null
  }

  function cleanBatteryLevel(value) {
    if (value === null || value === undefined || value === '') return null
    const num = Number(value)
    if (!Number.isFinite(num)) return null
    return Math.max(0, Math.min(100, Math.round(num)))
  }

  async function readAll() {
    const parsed = await readJsonFile(filePath, { version: 1, devices: [] })
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.devices) ? parsed.devices : null
    if (!items) {
      logger?.warn?.('omnimux-social: devices.json had invalid format; refusing read')
      throw new SocialError('runtime-unavailable', 'Invalid devices ledger format')
    }
    return items
      .filter((d) => d && typeof d === 'object')
      .map((d) => ({
        ...d,
        group: cleanGroup(d.group) || 'default',
        driverBackend: typeof d.driverBackend === 'string' && DRIVER_BACKEND_SET.has(d.driverBackend.trim().toLowerCase())
          ? d.driverBackend.trim().toLowerCase()
          : 'auto',
        activeBackend: normalizeActiveBackend(d.activeBackend),
        controlMode: normalizeControlMode(d.controlMode),
        profileExpiresAt: normalizeIsoTimestamp(d.profileExpiresAt),
        instanceName: cleanOptionalText(d.instanceName, 64),
        maintenance: Boolean(d.maintenance),
        maintenanceReason: cleanOptionalText(d.maintenanceReason, 160),
        batteryLevel: cleanBatteryLevel(d.batteryLevel),
        lastDiagnosedAt: d.lastDiagnosedAt ?? null,
      }))
  }

  async function mutate(update) {
    const write = (writeTails.get(filePath) ?? Promise.resolve()).then(async () => {
      const devices = await readAll()
      const result = update(devices)
      await writeJsonFileAtomic(filePath, { version: 1, devices }, 0o600)
      return result
    })
    const tail = write.then(() => undefined, () => undefined)
    writeTails.set(filePath, tail)
    try {
      return await write
    } finally {
      if (writeTails.get(filePath) === tail) writeTails.delete(filePath)
    }
  }

  async function list(filter = {}) {
    const all = await readAll()
    return all.filter((dev) => {
      if (filter.provider && filter.provider !== 'all' && dev.provider !== filter.provider) return false
      if (filter.transport && filter.transport !== 'all' && dev.transport !== filter.transport) return false
      if (filter.os && filter.os !== 'all' && dev.os !== filter.os) return false
      if (filter.status && filter.status !== 'all' && dev.status !== filter.status) return false
      if (filter.group && filter.group !== 'all' && (dev.group || 'default') !== filter.group) return false
      if (filter.driverBackend && filter.driverBackend !== 'all' && (dev.driverBackend || 'auto') !== filter.driverBackend) return false
      if (filter.maintenance !== undefined && filter.maintenance !== null && filter.maintenance !== '' && filter.maintenance !== 'all') {
        const wantMaint = filter.maintenance === true || filter.maintenance === 'true' || filter.maintenance === '1'
        if (Boolean(dev.maintenance) !== wantMaint) return false
      }
      return true
    })
  }

  async function getById(id) {
    if (!id) throw new SocialError('invalid-input', 'Device id is required')
    const all = await readAll()
    const item = all.find((d) => d.id === id)
    if (!item) throw new SocialError('not-found', `Device "${id}" not found`)
    return item
  }

  async function getByUdid(udid) {
    if (!udid) return null
    const clean = String(udid).trim().toLowerCase()
    const all = await readAll()
    return all.find((d) => typeof d.udid === 'string' && d.udid.trim().toLowerCase() === clean) || null
  }

  async function upsert(input = {}) {
    const provider = normalizeProvider(input.provider || 'local')
    const os = normalizeOs(input.os || 'ios')
    const transport = normalizeTransport(input.transport || (input.host && input.host !== '127.0.0.1' ? 'wifi' : 'usb'))
    const rawUdid = cleanOptionalText(input.udid, 128)
    const cleanHost = transport === 'wifi'
      ? validateLanHost(input.host || '')
      : input.host
        ? validateLanHost(input.host)
        : '127.0.0.1'

    if (transport === 'usb' && !rawUdid && !input.id) {
      throw new SocialError('invalid-input', 'USB iOS device registration requires a device UDID')
    }

    return mutate((devices) => {
      const ts = now()
      let existingIdx = -1
      if (input.id) {
        existingIdx = devices.findIndex((d) => d.id === input.id)
      }
      if (existingIdx === -1 && rawUdid) {
        existingIdx = devices.findIndex((d) => typeof d.udid === 'string' && d.udid.toLowerCase() === rawUdid.toLowerCase())
      }
      if (existingIdx === -1 && transport === 'wifi' && !rawUdid) {
        const targetPort = input.wdaPort !== undefined ? validateDevicePort(input.wdaPort, 'wdaPort') : 8100
        existingIdx = devices.findIndex(
          (d) => d.transport === 'wifi' && d.host === cleanHost && d.wdaPort === targetPort,
        )
      }

      const usedWda = new Set(devices.filter((_, i) => i !== existingIdx).map((d) => d.wdaPort).filter(Boolean))
      const usedMjpeg = new Set(devices.filter((_, i) => i !== existingIdx).map((d) => d.mjpegPort).filter(Boolean))

      const cur = existingIdx >= 0 ? devices[existingIdx] : null
      const defaultWdaPort = transport === 'wifi' ? 8100 : allocateFreePort(usedWda, 8100)
      const defaultMjpegPort = transport === 'wifi' ? 9100 : allocateFreePort(usedMjpeg, 9100)

      const wdaPort = input.wdaPort !== undefined
        ? validateDevicePort(input.wdaPort, 'wdaPort')
        : cur?.wdaPort || defaultWdaPort
      const mjpegPort = input.mjpegPort !== undefined
        ? validateDevicePort(input.mjpegPort, 'mjpegPort')
        : cur?.mjpegPort || defaultMjpegPort
      const deviceWdaPort = input.deviceWdaPort !== undefined && input.deviceWdaPort !== null
        ? validateDevicePort(input.deviceWdaPort, 'deviceWdaPort')
        : (cur?.deviceWdaPort ?? null)

      const record = {
        id: cur?.id || input.id || `dev_${randomUUID().slice(0, 8)}`,
        provider,
        os,
        transport,
        udid: rawUdid || cur?.udid || null,
        coreDeviceId: cleanOptionalText(input.coreDeviceId, 128) ?? cur?.coreDeviceId ?? null,
        name: cleanOptionalText(input.name, 80) || cur?.name || cleanOptionalText(input.model, 80) || 'iPhone',
        model: cleanOptionalText(input.model, 80) || cur?.model || 'iPhone',
        productType: cleanOptionalText(input.productType, 48) ?? cur?.productType ?? null,
        osVersion: cleanOptionalText(input.osVersion, 32) ?? cur?.osVersion ?? null,
        host: cleanHost,
        wdaPort,
        mjpegPort,
        ...(deviceWdaPort ? { deviceWdaPort } : {}),
        networkNote: input.networkNote !== undefined ? (cleanOptionalText(input.networkNote, 160) || '') : (cur?.networkNote || ''),
        exitTag: input.exitTag !== undefined ? cleanOptionalText(input.exitTag, 64) : (cur?.exitTag ?? null),
        group: input.group !== undefined ? (cleanGroup(input.group) || 'default') : (cur?.group || 'default'),
        driverBackend: input.driverBackend !== undefined
          ? normalizeDriverBackend(input.driverBackend)
          : (cur?.driverBackend || 'auto'),
        activeBackend: input.activeBackend !== undefined
          ? normalizeActiveBackend(input.activeBackend)
          : (cur?.activeBackend ?? null),
        controlMode: input.controlMode !== undefined
          ? normalizeControlMode(input.controlMode)
          : (cur?.controlMode ?? null),
        profileExpiresAt: input.profileExpiresAt !== undefined
          ? normalizeIsoTimestamp(input.profileExpiresAt)
          : (cur?.profileExpiresAt ?? null),
        instanceName: input.instanceName !== undefined
          ? cleanOptionalText(input.instanceName, 64)
          : (cur?.instanceName ?? null),
        maintenance: typeof input.maintenance === 'boolean' ? input.maintenance : Boolean(cur?.maintenance),
        maintenanceReason: input.maintenanceReason !== undefined ? cleanOptionalText(input.maintenanceReason, 160) : (cur?.maintenanceReason ?? null),
        batteryLevel: input.batteryLevel !== undefined ? cleanBatteryLevel(input.batteryLevel) : (cur?.batteryLevel ?? null),
        status: cleanOptionalText(input.status, 32) || cur?.status || 'offline',
        wdaReady: typeof input.wdaReady === 'boolean' ? input.wdaReady : Boolean(cur?.wdaReady),
        lastCheckedAt: input.lastCheckedAt ?? cur?.lastCheckedAt ?? null,
        lastDiagnosedAt: input.lastDiagnosedAt !== undefined ? input.lastDiagnosedAt : (cur?.lastDiagnosedAt ?? null),
        lastError: input.lastError !== undefined ? cleanOptionalText(input.lastError, 240) : (cur?.lastError ?? null),
        createdAt: cur?.createdAt || ts,
        updatedAt: ts,
      }

      if (existingIdx >= 0) {
        devices[existingIdx] = record
      } else {
        devices.push(record)
      }
      return record
    })
  }

  async function update(id, patch = {}) {
    if (!id) throw new SocialError('invalid-input', 'Device id is required')
    return mutate((devices) => {
      const idx = devices.findIndex((d) => d.id === id)
      if (idx === -1) throw new SocialError('not-found', `Device "${id}" not found`)
      const cur = devices[idx]
      const next = { ...cur }

      if (patch.provider !== undefined) next.provider = normalizeProvider(patch.provider)
      if (patch.os !== undefined) next.os = normalizeOs(patch.os)
      if (patch.transport !== undefined) next.transport = normalizeTransport(patch.transport)
      if (patch.host !== undefined) next.host = validateLanHost(patch.host)
      if (patch.wdaPort !== undefined) next.wdaPort = validateDevicePort(patch.wdaPort, 'wdaPort')
      if (patch.mjpegPort !== undefined) next.mjpegPort = validateDevicePort(patch.mjpegPort, 'mjpegPort')
      if (patch.deviceWdaPort !== undefined) {
        next.deviceWdaPort = patch.deviceWdaPort === null
          ? null
          : validateDevicePort(patch.deviceWdaPort, 'deviceWdaPort')
      }
      if (patch.name !== undefined) next.name = cleanOptionalText(patch.name, 80) || cur.name
      if (patch.model !== undefined) next.model = cleanOptionalText(patch.model, 80) || cur.model
      if (patch.productType !== undefined) next.productType = cleanOptionalText(patch.productType, 48)
      if (patch.osVersion !== undefined) next.osVersion = cleanOptionalText(patch.osVersion, 32)
      if (patch.udid !== undefined) next.udid = cleanOptionalText(patch.udid, 128)
      if (patch.coreDeviceId !== undefined) next.coreDeviceId = cleanOptionalText(patch.coreDeviceId, 128)
      if (patch.networkNote !== undefined) next.networkNote = cleanOptionalText(patch.networkNote, 160) || ''
      if (patch.exitTag !== undefined) next.exitTag = cleanOptionalText(patch.exitTag, 64)
      if (patch.group !== undefined) next.group = cleanGroup(patch.group) || 'default'
      if (patch.driverBackend !== undefined) next.driverBackend = normalizeDriverBackend(patch.driverBackend)
      if (patch.activeBackend !== undefined) next.activeBackend = normalizeActiveBackend(patch.activeBackend)
      if (patch.controlMode !== undefined) next.controlMode = normalizeControlMode(patch.controlMode)
      if (patch.profileExpiresAt !== undefined) next.profileExpiresAt = normalizeIsoTimestamp(patch.profileExpiresAt)
      if (patch.instanceName !== undefined) next.instanceName = cleanOptionalText(patch.instanceName, 64)
      if (patch.maintenance !== undefined) next.maintenance = Boolean(patch.maintenance)
      if (patch.maintenanceReason !== undefined) {
        next.maintenanceReason = cleanOptionalText(patch.maintenanceReason, 160)
      } else if (patch.maintenance === false) {
        next.maintenanceReason = null
      }
      if (patch.batteryLevel !== undefined) next.batteryLevel = cleanBatteryLevel(patch.batteryLevel)
      if (patch.status !== undefined) next.status = cleanOptionalText(patch.status, 32) || cur.status
      if (patch.wdaReady !== undefined) next.wdaReady = Boolean(patch.wdaReady)
      if (patch.lastCheckedAt !== undefined) next.lastCheckedAt = patch.lastCheckedAt
      if (patch.lastDiagnosedAt !== undefined) next.lastDiagnosedAt = patch.lastDiagnosedAt
      if (patch.lastError !== undefined) next.lastError = cleanOptionalText(patch.lastError, 240)
      next.updatedAt = now()
      devices[idx] = next
      return next
    })
  }

  async function remove(id) {
    if (!id) throw new SocialError('invalid-input', 'Device id is required')
    return mutate((devices) => {
      const idx = devices.findIndex((d) => d.id === id)
      if (idx === -1) throw new SocialError('not-found', `Device "${id}" not found`)
      const [removed] = devices.splice(idx, 1)
      return removed
    })
  }

  return {
    list,
    getById,
    getByUdid,
    upsert,
    update,
    remove,
  }
}
