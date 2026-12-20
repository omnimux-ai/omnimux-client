import { redactLogLine } from '../redact.js'
import { createDeviceLeaseManager } from './lease-manager.js'

function normalizeUdid(udid) {
  return typeof udid === 'string' && udid.trim() ? udid.trim().toLowerCase() : ''
}

/**
 * Composite local iOS device driver router exposing the exact 22-method driver contract.
 * Owns the unified DeviceLeaseManager and dispatches per-device calls to iphone_control or wda_direct.
 */
export function createDeviceDriverRouter({
  devicesStore,
  configStore = null,
  wdaDriver,
  iphoneControlAdapter,
  leaseManager = createDeviceLeaseManager(),
  logger,
} = {}) {
  async function resolveBackendMode(device) {
    const explicit = typeof device?.driverBackend === 'string' ? device.driverBackend.trim().toLowerCase() : ''
    if (explicit === 'iphone_control' || explicit === 'wda_direct') return explicit
    const cfg = configStore ? await configStore.load().catch(() => null) : null
    const cfgDefault = typeof cfg?.defaultDeviceDriverBackend === 'string'
      ? cfg.defaultDeviceDriverBackend.trim().toLowerCase()
      : 'auto'
    if (cfgDefault === 'iphone_control' || cfgDefault === 'wda_direct') return cfgDefault
    return 'auto'
  }

  async function resolveDriverForDevice(device) {
    const mode = await resolveBackendMode(device)
    if (mode === 'wda_direct') {
      return { backend: 'wda_direct', driver: wdaDriver }
    }
    if (mode === 'iphone_control') {
      // Explicit iphone_control mode must never silently fall back to wda_direct.
      return { backend: 'iphone_control', driver: iphoneControlAdapter }
    }
    if (iphoneControlAdapter && typeof iphoneControlAdapter.canHandleDevice === 'function') {
      const canHandle = await iphoneControlAdapter.canHandleDevice(device).catch((err) => {
        logger?.warn?.('omnimux-social: iphone-control auto-route probe failed; falling back to wda_direct', {
          deviceId: device?.id,
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
        return false
      })
      if (canHandle) {
        return { backend: 'iphone_control', driver: iphoneControlAdapter }
      }
    }
    return { backend: 'wda_direct', driver: wdaDriver }
  }

  async function withDeviceDriver(deviceId, fn) {
    const device = await devicesStore.getById(deviceId)
    const { backend, driver } = await resolveDriverForDevice(device)
    return fn(driver, backend, device)
  }

  async function getHostStatus() {
    const [wdaHost, icHost] = await Promise.all([
      wdaDriver.getHostStatus().catch((err) => ({
        supported: false,
        reason: redactLogLine(err instanceof Error ? err.message : String(err)),
      })),
      iphoneControlAdapter
        ? iphoneControlAdapter.getHostStatus().catch((err) => ({
            supported: false,
            binary: { installed: false },
            runningInstances: 0,
            error: redactLogLine(err instanceof Error ? err.message : String(err)),
          }))
        : Promise.resolve(null),
    ])
    const icAvailable = Boolean(icHost && (icHost.runningInstances > 0 || icHost.binary?.installed))
    return {
      ...wdaHost,
      supported: Boolean(wdaHost?.supported || icAvailable),
      ...(icHost ? { iphoneControl: icHost } : {}),
    }
  }

  async function discover() {
    const [wdaRes, icRes] = await Promise.all([
      wdaDriver.discover().catch((err) => {
        logger?.warn?.('omnimux-social: wda_direct discover fallback', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
        return { supported: false, devices: [] }
      }),
      iphoneControlAdapter
        ? iphoneControlAdapter.discover().catch((err) => {
            logger?.warn?.('omnimux-social: iphone_control discover fallback', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
            return { supported: false, devices: [] }
          })
        : Promise.resolve({ supported: false, devices: [] }),
    ])

    const byKey = new Map()

    for (const dev of wdaRes?.devices || []) {
      const key = normalizeUdid(dev?.udid) || dev?.coreDeviceId || dev?.id
      if (!key) continue
      byKey.set(key, {
        ...dev,
        availableBackends: ['wda_direct'],
        recommendedBackend: 'wda_direct',
        activeBackend: dev.activeBackend || null,
        controlMode: dev.controlMode || null,
        profileExpiresAt: dev.profileExpiresAt || null,
        instanceName: dev.instanceName || null,
      })
    }

    for (const dev of icRes?.devices || []) {
      const key = normalizeUdid(dev?.udid) || dev?.coreDeviceId || dev?.id
      if (!key) continue
      const existing = byKey.get(key)
      if (existing) {
        const backends = new Set([...(existing.availableBackends || []), 'iphone_control'])
        byKey.set(key, {
          ...existing,
          ...dev,
          model: dev.model && dev.model !== 'iPhone' ? dev.model : existing.model,
          osVersion: dev.osVersion || existing.osVersion || null,
          availableBackends: [...backends],
          recommendedBackend: 'iphone_control',
        })
      } else {
        byKey.set(key, {
          ...dev,
          availableBackends: ['iphone_control'],
          recommendedBackend: 'iphone_control',
        })
      }
    }

    return {
      ...wdaRes,
      supported: Boolean(wdaRes?.supported || icRes?.supported),
      devices: [...byKey.values()],
    }
  }

  async function connect(deviceId) {
    return withDeviceDriver(deviceId, (driver) => driver.connect(deviceId))
  }

  async function disconnect(deviceId, opts = {}) {
    const device = await devicesStore.getById(deviceId)
    leaseManager.assertCanDisconnect(device.id, opts)
    const { backend, driver } = await resolveDriverForDevice(device)
    const result = await driver.disconnect(device.id, { ...opts, force: true })
    // Tear down opposite backend state unconditionally so switching backends never orphans iproxy tunnels or caches.
    if (backend === 'iphone_control' && wdaDriver?.disconnect) {
      await wdaDriver.disconnect(device.id, { ...opts, force: true }).catch(() => {})
    } else if (backend === 'wda_direct' && iphoneControlAdapter?.disconnect) {
      await iphoneControlAdapter.disconnect(device.id, { ...opts, force: true }).catch(() => {})
    }
    leaseManager.deleteLease(device.id)
    return result
  }

  async function getHealth(deviceId) {
    return withDeviceDriver(deviceId, async (driver, backend) => {
      const res = await driver.getHealth(deviceId)
      return {
        ...res,
        activeBackend: res?.activeBackend || backend,
        lease: leaseManager.getLease(deviceId),
      }
    })
  }

  async function getTunnelStatus(deviceId) {
    return withDeviceDriver(deviceId, (driver) => driver.getTunnelStatus(deviceId))
  }

  async function probeEndpoint(opts) {
    return wdaDriver.probeEndpoint(opts)
  }

  async function diagnose(deviceId) {
    return withDeviceDriver(deviceId, (driver) => driver.diagnose(deviceId))
  }

  async function getScreenshot(deviceId) {
    return withDeviceDriver(deviceId, (driver) => driver.getScreenshot(deviceId))
  }

  async function openMjpegStream(deviceId, signal) {
    return withDeviceDriver(deviceId, (driver) => driver.openMjpegStream(deviceId, signal))
  }

  async function observe(deviceId, opts) {
    return withDeviceDriver(deviceId, (driver) => driver.observe(deviceId, opts))
  }

  async function performBatchActions(deviceId, opts) {
    return withDeviceDriver(deviceId, (driver) => driver.performBatchActions(deviceId, opts))
  }

  async function updateWdaSettings(deviceId, settings) {
    return withDeviceDriver(deviceId, (driver) => driver.updateWdaSettings(deviceId, settings))
  }

  async function performAction(deviceId, action) {
    return withDeviceDriver(deviceId, (driver) => driver.performAction(deviceId, action))
  }

  async function launchPlatformApp(deviceId, platform, customBundleId) {
    return withDeviceDriver(deviceId, (driver) => driver.launchPlatformApp(deviceId, platform, customBundleId))
  }

  async function importStagedMedia(deviceId, mediaItem) {
    return withDeviceDriver(deviceId, (driver) => driver.importStagedMedia(deviceId, mediaItem))
  }

  async function dispose() {
    leaseManager.clearAll()
    await Promise.allSettled([
      wdaDriver?.dispose?.(),
      iphoneControlAdapter?.dispose?.(),
    ])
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
    observe,
    performBatchActions,
    updateWdaSettings,
    performAction,
    launchPlatformApp,
    importStagedMedia,
    acquireLease: leaseManager.acquireLease,
    releaseLease: leaseManager.releaseLease,
    releaseLeasesForAccount: leaseManager.releaseLeasesForAccount,
    getLease: leaseManager.getLease,
    getAllLeases: leaseManager.getAllLeases,
    dispose,
  }
}
