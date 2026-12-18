import { assertAccountAgentUsable } from '../accounts/permission.js'
import { SocialError } from '../errors.js'

/**
 * Create local iOS device domain actions for SocialDispatcher (`social_devices_manage`
 * and `/omnimux/social/devices*` parity) with #857 `agent_usable` and lease caller guards.
 */
export function createDeviceActions({
  ctx,
  devicesStore,
  deviceDriver,
  accountsStore,
  publishOrchestrator,
  logger,
}) {
  async function findExistingMatchingDevice(rawDevice = {}) {
    const targetId = rawDevice.deviceId || rawDevice.id
    const all = await devicesStore.list().catch(() => [])
    if (targetId) {
      const byId = all.find((d) => d.id === targetId)
      if (byId) return byId
    }
    const cleanUdid = typeof rawDevice.udid === 'string' ? rawDevice.udid.trim().toLowerCase() : ''
    if (cleanUdid) {
      const byUdid = all.find((d) => typeof d.udid === 'string' && d.udid.trim().toLowerCase() === cleanUdid)
      if (byUdid) return byUdid
    }
    const cleanHost = typeof rawDevice.host === 'string' ? rawDevice.host.trim().toLowerCase() : ''
    if (cleanHost) {
      const port = Number(rawDevice.wdaPort || 8100)
      const byEndpoint = all.find(
        (d) =>
          typeof d.host === 'string' &&
          d.host.trim().toLowerCase() === cleanHost &&
          Number(d.wdaPort || 8100) === port,
      )
      if (byEndpoint) return byEndpoint
    }
    return null
  }

  async function manageDevices(params = {}, opts = {}) {
    if (!devicesStore || !deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device subsystem is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const [devices, hostStatus, accounts] = await Promise.all([
          devicesStore.list(params),
          deviceDriver.getHostStatus().catch((err) => {
            logger?.warn?.('omnimux-social: getHostStatus fallback during device list', { error: err?.message })
            return null
          }),
          accountsStore.list().catch((err) => {
            logger?.warn?.('omnimux-social: accountsStore.list fallback during device list', { error: err?.message })
            return []
          }),
        ])
        const leases = deviceDriver.getAllLeases()
        const enriched = devices.map((d) => ({
          ...d,
          lease: leases[d.id] || null,
          boundAccountCount: accounts.filter(
            (a) => a && a.status !== 'archived' && a.runtimeKind === 'device' && a.deviceId === d.id,
          ).length,
        }))
        return {
          ok: true,
          supported: hostStatus?.supported ?? process.platform === 'darwin',
          toolchain: hostStatus,
          devices: enriched,
          leases,
        }
      }
      case 'get': {
        const deviceId = params.deviceId || params.id
        const device = await devicesStore.getById(deviceId)
        const lease = deviceDriver.getLease(device.id)
        const accounts = await accountsStore.list({ runtimeKind: 'device', deviceId: device.id }).catch((err) => {
          logger?.warn?.('omnimux-social: accountsStore.list fallback during device get', {
            deviceId: device.id,
            error: err?.message,
          })
          return []
        })
        return {
          ok: true,
          device: {
            ...device,
            lease,
            boundAccountCount: accounts.filter((a) => a.status !== 'archived').length,
          },
        }
      }
      case 'discover':
        return deviceDriver.discover()
      case 'register':
      case 'upsert': {
        const payload = params.device || params
        if (caller === 'agent') {
          const existing = await findExistingMatchingDevice(payload)
          if (existing) {
            await ctx.assertDeviceIdsUsableForCaller([existing.id], caller)
          }
        }
        const saved = await devicesStore.upsert(payload)
        if (params.autoConnect !== false) {
          try {
            const health = await deviceDriver.connect(saved.id)
            return { ok: true, device: health.device, health }
          } catch (err) {
            const current = await devicesStore.getById(saved.id).catch(() => saved)
            return {
              ok: true,
              device: current,
              warning: err instanceof Error ? err.message : String(err),
            }
          }
        }
        return { ok: true, device: saved }
      }
      case 'update': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const updated = await devicesStore.update(deviceId, params)
        return { ok: true, device: updated }
      }
      case 'connect': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        return deviceDriver.connect(deviceId)
      }
      case 'disconnect': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        return deviceDriver.disconnect(deviceId, { caller })
      }
      case 'health': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        return deviceDriver.getHealth(deviceId)
      }
      case 'release_lease': {
        const deviceId = params.deviceId || params.id
        await devicesStore.getById(deviceId)
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        if (caller === 'agent' && params.accountId) {
          const acc = await accountsStore.getById(params.accountId).catch(() => null)
          if (acc) assertAccountAgentUsable(acc, caller)
        }
        const res = deviceDriver.releaseLease({ deviceId, accountId: params.accountId, caller })
        return { ok: true, deviceId, ...res }
      }
      case 'launch_app': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        return deviceDriver.launchPlatformApp(deviceId, params.platform, params.bundleId)
      }
      case 'remote_action': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const remoteKind = String(params.remoteAction || params.operation || '').trim()
        if (!remoteKind) {
          throw new SocialError(
            'invalid-input',
            'remoteAction is required (tap, swipe, type, enter, pasteboard, home, wake, unlock, active_app, source, screen_info)',
          )
        }
        return deviceDriver.performAction(deviceId, { ...params, action: remoteKind })
      }
      case 'observe': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        if (typeof deviceDriver.observe !== 'function') {
          throw new SocialError('runtime-unavailable', 'iOS device observe capability is not available')
        }
        return deviceDriver.observe(deviceId, {
          includeImage: params.includeImage,
          compressImage: params.compressImage,
          maxElements: params.maxElements,
          imageQuality: params.imageQuality,
        })
      }
      case 'batch_actions': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        if (caller === 'agent') {
          const lease = deviceDriver.getLease?.(deviceId)
          if (lease && (lease.ownerCaller === 'ui' || lease.purpose === 'publish')) {
            throw new SocialError(
              'device-busy',
              `设备当前由账号 ${lease.accountId} 的用户界面或发布任务占用，AI 不可执行批量操作`,
              { deviceId, currentAccountId: lease.accountId, purpose: lease.purpose },
            )
          }
        }
        if (typeof deviceDriver.performBatchActions !== 'function') {
          throw new SocialError('runtime-unavailable', 'iOS device batch_actions capability is not available')
        }
        return deviceDriver.performBatchActions(deviceId, params)
      }
      case 'import_media': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const mediaHash = String(params.mediaHash || '').trim().toLowerCase()
        if (!mediaHash || !/^[a-f0-9]{64}$/.test(mediaHash)) {
          throw new SocialError('invalid-input', 'Valid 64-hex mediaHash from staged media is required')
        }
        if (!publishOrchestrator) {
          throw new SocialError('runtime-unavailable', 'Publish media store is not configured')
        }
        const preview = await publishOrchestrator.openMediaPreview(mediaHash)
        const res = await deviceDriver.importStagedMedia(deviceId, preview)
        return { ok: true, deviceId, mediaHash, ...res }
      }
      case 'remove': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        await devicesStore.getById(deviceId)
        const boundAccounts = (await accountsStore.list()).filter(
          (acc) => acc && acc.status !== 'archived' && acc.runtimeKind === 'device' && acc.deviceId === deviceId,
        )
        if (caller === 'agent') {
          for (const acc of boundAccounts) {
            assertAccountAgentUsable(acc, caller)
          }
        }
        if (boundAccounts.length > 0 && params.detachAccounts !== true) {
          throw new SocialError(
            'conflict',
            `设备仍绑定了 ${boundAccounts.length} 个账号，请先改绑或确认解绑后再移除设备`,
            { deviceId, boundAccounts: boundAccounts.map((a) => ({ id: a.id, handle: a.handle, platform: a.platform })) },
          )
        }
        for (const acc of boundAccounts) {
          await accountsStore.update(acc.id, { deviceId: null }, { caller })
        }
        await deviceDriver.disconnect(deviceId, { caller, force: caller === 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: device disconnect during remove warning', { deviceId, error: err?.message })
        })
        const removed = await devicesStore.remove(deviceId)
        return { ok: true, deleted: removed, detachedCount: boundAccounts.length }
      }
      default:
        throw new SocialError('invalid-input', `Unknown device action "${action}"`)
    }
  }

  async function getDeviceScreenshot(deviceId) {
    if (!deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device driver is not configured')
    }
    return deviceDriver.getScreenshot(deviceId)
  }

  async function openDeviceMjpegStream(deviceId, signal) {
    if (!deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device driver is not configured')
    }
    return deviceDriver.openMjpegStream(deviceId, signal)
  }

  return {
    manageDevices,
    getDeviceScreenshot,
    openDeviceMjpegStream,
  }
}
