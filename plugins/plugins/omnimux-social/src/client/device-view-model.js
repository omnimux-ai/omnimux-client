const NEEDS_ACTION_STATUSES = new Set([
  'needs_trust',
  'needs_developer_mode',
  'connected_no_wda',
  'locked',
  'error',
])

const NEEDS_ACTION_LABEL_KEY = Object.freeze({
  needs_trust: 'deviceStatusNeedsTrust',
  needs_developer_mode: 'deviceStatusNeedsDevMode',
  connected_no_wda: 'deviceStatusConnectedNoWda',
  locked: 'deviceStatusLocked',
  error: 'deviceStatusNeedsAction',
})

/**
 * Normalize raw device status + maintenance + active lease into 5 mutually exclusive display tiers:
 * maintenance > in_use > needs_action > ready > offline.
 */
export function resolveDeviceDisplayState(device, t = null) {
  const tr = typeof t === 'function' ? t : (k) => k
  if (device?.maintenance) {
    return {
      key: 'maintenance',
      badgeVariant: 'warning',
      labelKey: 'deviceStatusMaintenance',
      label: tr('deviceStatusMaintenance'),
      reasonText: device.maintenanceReason || device.lastError || null,
    }
  }
  if (device?.lease) {
    const purpose = device.lease.purpose === 'publish' ? tr('deviceLeasePublish') : tr('deviceLeaseInteractive')
    return {
      key: 'in_use',
      badgeVariant: 'info',
      labelKey: 'deviceStatusBusy',
      label: tr('deviceStatusBusy'),
      reasonText: purpose,
    }
  }
  if (NEEDS_ACTION_STATUSES.has(device?.status)) {
    const labelKey = NEEDS_ACTION_LABEL_KEY[device.status] || 'deviceStatusNeedsAction'
    return {
      key: 'needs_action',
      badgeVariant: 'warning',
      labelKey,
      label: tr(labelKey),
      reasonText: device?.lastError || null,
    }
  }
  if (device?.status === 'ready') {
    return {
      key: 'ready',
      badgeVariant: 'success',
      labelKey: 'deviceStatusReady',
      label: tr('deviceStatusReady'),
      reasonText: null,
    }
  }
  return {
    key: 'offline',
    badgeVariant: 'neutral',
    labelKey: 'deviceStatusOffline',
    label: tr('deviceStatusOffline'),
    reasonText: device?.lastError || null,
  }
}

export const DEVICE_STATE_PRIORITY = Object.freeze({
  in_use: 0,
  ready: 1,
  needs_action: 2,
  maintenance: 3,
  offline: 4,
})

/**
 * Stably order phones so active and ready physical devices surface ahead of maintenance/offline entries.
 */
export function sortDevicesPhoneFirst(devices = []) {
  return [...devices]
    .map((dev, index) => ({
      dev,
      index,
      rank: DEVICE_STATE_PRIORITY[resolveDeviceDisplayState(dev).key] ?? 99,
    }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.dev)
}

export function getBoundAccountsForDevice(deviceId, accounts = []) {
  if (!deviceId) return []
  return accounts.filter(
    (acc) => acc && acc.status !== 'archived' && acc.runtimeKind === 'device' && acc.deviceId === deviceId,
  )
}

export function filterDevices(devices = [], accounts = [], { search = '', status = 'all', transport = 'all', group = 'all' } = {}) {
  const q = String(search || '').trim().toLowerCase()
  const accountsByDevice = new Map()
  if (q) {
    for (const acc of accounts) {
      if (!acc || acc.status === 'archived' || acc.runtimeKind !== 'device' || !acc.deviceId) continue
      if (!accountsByDevice.has(acc.deviceId)) accountsByDevice.set(acc.deviceId, [])
      accountsByDevice.get(acc.deviceId).push(acc)
    }
  }

  const filtered = devices.filter((dev) => {
    if (!dev) return false
    if (status && status !== 'all') {
      const state = resolveDeviceDisplayState(dev)
      if (state.key !== status) return false
    }
    if (transport && transport !== 'all' && dev.transport !== transport) {
      return false
    }
    if (group && group !== 'all') {
      const devGroup = dev.group || 'default'
      if (devGroup !== group) return false
    }
    if (q) {
      const bound = accountsByDevice.get(dev.id) || []
      const hay = [
        dev.name,
        dev.model,
        dev.id,
        dev.host,
        dev.udid,
        dev.group,
        dev.exitTag,
        dev.networkNote,
        ...bound.flatMap((a) => [a.handle, a.displayName, a.platform]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return sortDevicesPhoneFirst(filtered)
}

export function summarizeDeviceConsistency(device, accounts = [], devices = []) {
  if (!device) {
    return { level: 'low', boundAccounts: [], samePlatformConflicts: [], exitTagCollisions: [] }
  }
  const boundAccounts = getBoundAccountsForDevice(device.id, accounts)
  const byPlatform = new Map()
  for (const acc of boundAccounts) {
    const plat = acc.platform || 'unknown'
    if (!byPlatform.has(plat)) byPlatform.set(plat, [])
    byPlatform.get(plat).push(acc)
  }
  const samePlatformConflicts = []
  for (const [platform, list] of byPlatform.entries()) {
    if (list.length >= 2) {
      samePlatformConflicts.push({ platform, count: list.length, accounts: list })
    }
  }

  const normalizedTag = typeof device.exitTag === 'string' ? device.exitTag.trim().toLowerCase() : ''
  const exitTagCollisions = normalizedTag
    ? devices
        .filter((peer) => peer && peer.id !== device.id && String(peer.exitTag || '').trim().toLowerCase() === normalizedTag)
        .map((peer) => ({
          device: peer,
          boundAccountCount: getBoundAccountsForDevice(peer.id, accounts).length,
        }))
    : []

  const level = samePlatformConflicts.length > 0 ? 'high' : exitTagCollisions.length > 0 ? 'medium' : 'low'
  return {
    level,
    boundAccounts,
    samePlatformConflicts,
    exitTagCollisions,
  }
}

export function formatEndpointSummary(device) {
  if (!device) return '—'
  if (device.transport === 'wifi') {
    return `${device.host || '—'}:${device.wdaPort || 8100}`
  }
  return `127.0.0.1:${device.wdaPort || 8100}`
}

export function isNativeControlMode(device) {
  return Boolean(device && device.activeBackend === 'iphone_control' && device.controlMode === 'native')
}

export function isDeviceNeedsSigning(device) {
  if (!device || isNativeControlMode(device)) return false
  const err = String(device.lastError || '')
  return /needs_signing|尚未签名|iphone-control sign|missing profile|描述文件/i.test(err)
}

/**
 * Returns remaining hours (0 if expired, 1..24 if expiring within 24h), or null when healthy (>24h),
 * native zero-WDA, or not managed by iphone-control.
 */
export function getProfileRemainingHours(device, nowMs = Date.now()) {
  if (!device || device.activeBackend !== 'iphone_control' || isNativeControlMode(device)) return null
  if (!device.profileExpiresAt) return null
  const expiresMs = Date.parse(device.profileExpiresAt)
  if (!Number.isFinite(expiresMs)) return null
  const msLeft = expiresMs - nowMs
  if (msLeft <= 0) return 0
  if (msLeft <= 24 * 3600 * 1000) {
    return Math.max(1, Math.round(msLeft / (3600 * 1000)))
  }
  return null
}

export function formatProfileExpiryText(device, t = null, nowMs = Date.now()) {
  const tr = typeof t === 'function' ? t : (k) => k
  if (!device || device.activeBackend !== 'iphone_control' || isNativeControlMode(device)) return null
  if (!device.profileExpiresAt) {
    return tr('deviceProfileMissingText')
  }
  const expiresMs = Date.parse(device.profileExpiresAt)
  if (!Number.isFinite(expiresMs)) return null
  const msLeft = expiresMs - nowMs
  if (msLeft <= 0) return tr('deviceProfileExpiredShort')
  if (msLeft < 24 * 3600 * 1000) {
    const hours = Math.max(1, Math.round(msLeft / (3600 * 1000)))
    return tr('deviceProfileHoursLeft').replace('{h}', String(hours))
  }
  const days = Math.max(1, Math.floor(msLeft / (24 * 3600 * 1000)))
  return tr('deviceProfileDaysLeft').replace('{d}', String(days))
}

export function formatControlModeLabel(device, t = null) {
  const tr = typeof t === 'function' ? t : (k) => k
  if (!device || device.activeBackend === 'wda_direct' || !device.activeBackend) {
    return tr('deviceDriverControlWdaDirect')
  }
  return device.controlMode === 'native'
    ? tr('deviceDriverControlNative')
    : tr('deviceDriverControlWdaManaged')
}

export function sortDevicesList(devices = [], sortBy = 'status') {
  if (sortBy === 'name') {
    return [...devices].sort((a, b) =>
      String(a?.name || a?.model || a?.id || '').localeCompare(
        String(b?.name || b?.model || b?.id || ''),
        'zh-CN',
      ),
    )
  }
  return sortDevicesPhoneFirst(devices)
}
