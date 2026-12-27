import { randomUUID } from 'node:crypto'
import { requireConfirm } from '../../lib/host-kit.js'
import { assertAccountAgentUsable } from '../accounts/permission.js'
import { mapWithConcurrency } from '../dispatcher-helpers.js'
import { SocialError } from '../errors.js'
import { createDeviceEventLog } from './diagnostics.js'

const BATCH_MAX_CONCURRENCY = 2
const DEFAULT_BATCH_DEVICE_TIMEOUT_MS = 8000

async function withDeviceTimeout(promise, timeoutMs, label) {
  let timer = null
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new SocialError('runtime-unavailable', `${label}超时（>${timeoutMs}ms）`))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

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
  progressHub = null,
  eventLog = createDeviceEventLog(),
  logger,
}) {
  const activeBatches = new Map()
  const activeBatchByOp = new Map()

  function cancelBatch(taskId) {
    const rawId = String(taskId || '').trim()
    if (!rawId) return { ok: true, cancelled: false, reason: 'invalid_task', taskId: rawId }
    const entry = activeBatches.get(rawId)
    if (!entry) return { ok: true, cancelled: false, reason: 'not_active', taskId: rawId }
    if (!entry.controller.signal.aborted) {
      entry.controller.abort()
    }
    if (activeBatchByOp.get(entry.batchKey) === entry.taskId) {
      activeBatchByOp.delete(entry.batchKey)
    }
    if (progressHub) {
      progressHub.upsert({
        id: entry.taskId,
        kind: 'device_batch',
        label: entry.label,
        status: 'cancelled',
        phase: 'cancelled',
        percent: null,
        detail: '已取消',
      })
    }
    return { ok: true, cancelled: true, taskId: entry.taskId }
  }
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

  function recordEvent(deviceId, entry) {
    try {
      return eventLog?.record?.(deviceId, entry) || null
    } catch (err) {
      logger?.warn?.('omnimux-social: device eventLog record warning', { deviceId, error: err?.message })
      return null
    }
  }

  function assertNotInMaintenance(device, actionName, caller) {
    if (caller === 'agent' && device?.maintenance === true) {
      throw new SocialError(
        'device-in-maintenance',
        device.maintenanceReason
          ? `设备「${device.name || device.id}」处于维护模式（${device.maintenanceReason}），暂不可执行 ${actionName}`
          : `设备「${device.name || device.id}」处于维护模式，暂不可执行 ${actionName}`,
        { deviceId: device.id, action: actionName },
      )
    }
  }

  async function applyMaintenanceState(deviceId, enabled, reason, caller) {
    await devicesStore.getById(deviceId)
    const lease = deviceDriver.getLease(deviceId)
    if (enabled && lease && (lease.purpose === 'publish' || lease.purpose === 'automation')) {
      throw new SocialError(
        'conflict',
        lease.purpose === 'automation'
          ? '设备正在执行自动化任务，请等待完成或取消后再切入维护模式'
          : '设备正在执行发布任务，请等待完成或取消后再切入维护模式',
        { deviceId, lease },
      )
    }
    let releasedLease = false
    if (enabled && lease) {
      const rel = deviceDriver.releaseLease({ deviceId, accountId: lease.accountId, caller })
      releasedLease = Boolean(rel?.released)
    }
    const cleanReason = enabled && typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 160) : null
    const updated = await devicesStore.update(deviceId, {
      maintenance: Boolean(enabled),
      maintenanceReason: Boolean(enabled) ? cleanReason : null,
    })
    recordEvent(deviceId, {
      kind: 'maintenance',
      level: enabled ? 'warn' : 'info',
      caller,
      code: enabled ? 'maintenance_enabled' : 'maintenance_disabled',
      message: enabled ? (cleanReason ? `开启维护模式：${cleanReason}` : '开启维护模式') : '已解除维护模式',
      detail: { releasedLease },
    })
    return {
      ok: true,
      device: updated,
      releasedLease,
    }
  }

  async function removeDeviceInternal(deviceId, { caller, detachAccounts = false }) {
    await devicesStore.getById(deviceId)
    const boundAccounts = (await accountsStore.list()).filter(
      (acc) => acc && acc.status !== 'archived' && acc.runtimeKind === 'device' && acc.deviceId === deviceId,
    )
    if (caller === 'agent') {
      for (const acc of boundAccounts) {
        assertAccountAgentUsable(acc, caller)
      }
    }
    if (boundAccounts.length > 0 && detachAccounts !== true) {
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
    eventLog?.clear?.(deviceId)
    return { ok: true, deleted: removed, detachedCount: boundAccounts.length }
  }

  async function manageDevices(params = {}, opts = {}) {
    if (!devicesStore || !deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device subsystem is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const hasFilter = Boolean(
          (params.provider && params.provider !== 'all') ||
            (params.transport && params.transport !== 'all') ||
            (params.os && params.os !== 'all') ||
            (params.status && params.status !== 'all') ||
            (params.group && params.group !== 'all') ||
            (params.maintenance !== undefined && params.maintenance !== '' && params.maintenance !== 'all'),
        )
        const [devices, allForGroups, hostStatus, accounts] = await Promise.all([
          devicesStore.list(params),
          hasFilter ? devicesStore.list().catch((err) => {
            logger?.warn?.('omnimux-social: devicesStore.list groups fallback', { error: err?.message })
            return []
          }) : Promise.resolve(null),
          deviceDriver.getHostStatus().catch((err) => {
            logger?.warn?.('omnimux-social: getHostStatus fallback during device list', { error: err?.message })
            return null
          }),
          accountsStore.list().catch((err) => {
            logger?.warn?.('omnimux-social: accountsStore.list fallback during device list', { error: err?.message })
            return []
          }),
        ])
        const groupSource = Array.isArray(allForGroups) ? allForGroups : devices
        const groups = [...new Set(
          groupSource
            .map((d) => (typeof d?.group === 'string' ? d.group.trim() : ''))
            .filter((g) => g && g !== 'default'),
        )].sort((a, b) => a.localeCompare(b, 'zh-CN'))
        const leases = deviceDriver.getAllLeases()
        const enriched = devices.map((d) => ({
          ...d,
          group: d.group || 'default',
          driverBackend: d.driverBackend || 'auto',
          activeBackend: d.activeBackend ?? null,
          controlMode: d.controlMode ?? null,
          profileExpiresAt: d.profileExpiresAt ?? null,
          instanceName: d.instanceName ?? null,
          maintenance: Boolean(d.maintenance),
          maintenanceReason: d.maintenanceReason || null,
          batteryLevel: typeof d.batteryLevel === 'number' ? d.batteryLevel : null,
          lastDiagnosedAt: d.lastDiagnosedAt || null,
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
          groups,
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
        const rawPayload = params.device || params
        const payload = { ...rawPayload }
        delete payload.activeBackend
        delete payload.controlMode
        delete payload.profileExpiresAt
        delete payload.instanceName
        delete payload.iphoneControlPath
        delete payload.defaultDeviceDriverBackend
        if (caller === 'agent') {
          const existing = await findExistingMatchingDevice(payload)
          if (existing) {
            await ctx.assertDeviceIdsUsableForCaller([existing.id], caller)
          }
        }
        const saved = await devicesStore.upsert(payload)
        recordEvent(saved.id, {
          kind: 'register',
          level: 'info',
          caller,
          message: `登记设备「${saved.name}」（${saved.transport === 'wifi' ? `${saved.host}:${saved.wdaPort}` : 'USB'}）`,
        })
        if (params.autoConnect !== false) {
          try {
            const health = await deviceDriver.connect(saved.id)
            recordEvent(saved.id, {
              kind: 'connect',
              level: health?.wdaReady ? 'info' : 'warn',
              caller,
              message: health?.wdaReady ? '登记后自动连接就绪' : health?.problem || '登记后自动连接未就绪',
            })
            return { ok: true, device: health.device, health }
          } catch (err) {
            const current = await devicesStore.getById(saved.id).catch((readErr) => {
              logger?.warn?.('omnimux-social: devicesStore.getById fallback after connect error', {
                deviceId: saved.id,
                error: readErr?.message,
              })
              return saved
            })
            const warnMsg = err instanceof Error ? err.message : String(err)
            recordEvent(saved.id, {
              kind: 'connect',
              level: 'warn',
              caller,
              message: warnMsg,
            })
            return {
              ok: true,
              device: current,
              warning: warnMsg,
            }
          }
        }
        return { ok: true, device: saved }
      }
      case 'probe': {
        if (typeof deviceDriver.probeEndpoint !== 'function') {
          throw new SocialError('runtime-unavailable', '设备端点预检驱动未就绪')
        }
        return deviceDriver.probeEndpoint({
          transport: params.transport || 'wifi',
          host: params.host,
          wdaPort: params.wdaPort,
          mjpegPort: params.mjpegPort,
        })
      }
      case 'update': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const updatePatch = { ...params }
        delete updatePatch.activeBackend
        delete updatePatch.controlMode
        delete updatePatch.profileExpiresAt
        delete updatePatch.instanceName
        delete updatePatch.iphoneControlPath
        delete updatePatch.defaultDeviceDriverBackend
        if (params.maintenance !== undefined) {
          await applyMaintenanceState(deviceId, Boolean(params.maintenance), params.reason ?? params.maintenanceReason, caller)
          delete updatePatch.maintenance
          delete updatePatch.maintenanceReason
        }
        const updated = await devicesStore.update(deviceId, updatePatch)
        recordEvent(deviceId, {
          kind: 'update',
          level: 'info',
          caller,
          message: '更新设备配置与网络属性',
        })
        return { ok: true, device: updated }
      }
      case 'connect': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const res = await deviceDriver.connect(deviceId)
        recordEvent(deviceId, {
          kind: 'connect',
          level: res?.wdaReady ? 'info' : 'warn',
          caller,
          message: res?.wdaReady ? '已建立设备隧道与 WDA 连通' : res?.problem || '设备连接未就绪',
        })
        return res
      }
      case 'disconnect': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const res = await deviceDriver.disconnect(deviceId, { caller })
        recordEvent(deviceId, {
          kind: 'disconnect',
          level: 'info',
          caller,
          message: '已断开设备转发隧道并释放本地会话',
        })
        return res
      }
      case 'health': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const res = await deviceDriver.getHealth(deviceId)
        recordEvent(deviceId, {
          kind: 'health',
          level: res?.wdaReady ? 'info' : 'warn',
          caller,
          message: res?.wdaReady ? `巡检通过（${res.device?.status || 'ready'}）` : res?.problem || '巡检发现异常',
        })
        return res
      }
      case 'diagnose': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        if (typeof deviceDriver.diagnose !== 'function') {
          throw new SocialError('runtime-unavailable', '设备链路诊断驱动未就绪')
        }
        const res = await deviceDriver.diagnose(deviceId)
        recordEvent(deviceId, {
          kind: 'diagnose',
          level: res?.overall === 'ready' ? 'info' : 'warn',
          caller,
          code: res?.problem?.code || null,
          message: res?.summary || '完成 5 步链路自检',
        })
        return res
      }
      case 'events': {
        const deviceId = params.deviceId || params.id
        await devicesStore.getById(deviceId)
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        return {
          ok: true,
          deviceId,
          events: eventLog.list(deviceId, params.limit),
        }
      }
      case 'set_maintenance': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const enabled = params.maintenance === undefined ? params.enabled !== false : Boolean(params.maintenance)
        const reason = params.reason ?? params.maintenanceReason
        return applyMaintenanceState(deviceId, enabled, reason, caller)
      }
      case 'release_lease': {
        const deviceId = params.deviceId || params.id
        await devicesStore.getById(deviceId)
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        if (caller === 'agent' && params.accountId) {
          const acc = await accountsStore.getById(params.accountId).catch((err) => {
            logger?.warn?.('omnimux-social: release_lease account lookup fallback', {
              accountId: params.accountId,
              error: err?.message,
            })
            return null
          })
          if (acc) assertAccountAgentUsable(acc, caller)
        }
        const res = deviceDriver.releaseLease({ deviceId, accountId: params.accountId, caller })
        recordEvent(deviceId, {
          kind: 'release_lease',
          level: 'info',
          caller,
          message: res?.released ? '已手动释放设备独占租约' : '当前无活跃租约可释放',
        })
        return { ok: true, deviceId, ...res }
      }
      case 'launch_app': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const device = await devicesStore.getById(deviceId)
        assertNotInMaintenance(device, 'launch_app', caller)
        const res = await deviceDriver.launchPlatformApp(deviceId, params.platform, params.bundleId)
        recordEvent(deviceId, {
          kind: 'launch_app',
          level: res?.warning ? 'warn' : 'info',
          caller,
          message: res?.bundleId ? `启动应用 ${res.bundleId}` : `启动平台 ${params.platform || 'app'}`,
        })
        return res
      }
      case 'remote_action': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const device = await devicesStore.getById(deviceId)
        assertNotInMaintenance(device, 'remote_action', caller)
        const remoteKind = String(params.remoteAction || params.operation || '').trim()
        if (!remoteKind) {
          throw new SocialError(
            'invalid-input',
            'remoteAction is required (tap, swipe, type, enter, pasteboard, home, wake, unlock, active_app, source, screen_info)',
          )
        }
        const res = await deviceDriver.performAction(deviceId, { ...params, action: remoteKind })
        recordEvent(deviceId, {
          kind: 'remote_action',
          level: 'info',
          caller,
          message: `执行远程交互 ${remoteKind}`,
        })
        return res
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
        const device = await devicesStore.getById(deviceId)
        assertNotInMaintenance(device, 'batch_actions', caller)
        if (caller === 'agent') {
          const lease = deviceDriver.getLease?.(deviceId)
          if (lease && (lease.ownerCaller === 'ui' || lease.purpose === 'publish' || lease.purpose === 'automation')) {
            throw new SocialError(
              'device-busy',
              `设备当前由账号 ${lease.accountId} 的用户界面、发布或自动化任务占用，AI 不可执行批量操作`,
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
        const device = await devicesStore.getById(deviceId)
        assertNotInMaintenance(device, 'import_media', caller)
        const mediaHash = String(params.mediaHash || '').trim().toLowerCase()
        if (!mediaHash || !/^[a-f0-9]{64}$/.test(mediaHash)) {
          throw new SocialError('invalid-input', 'Valid 64-hex mediaHash from staged media is required')
        }
        if (!publishOrchestrator) {
          throw new SocialError('runtime-unavailable', 'Publish media store is not configured')
        }
        const preview = await publishOrchestrator.openMediaPreview(mediaHash)
        const res = await deviceDriver.importStagedMedia(deviceId, preview)
        recordEvent(deviceId, {
          kind: 'import_media',
          level: 'info',
          caller,
          message: `推送暂存媒体至相册（${mediaHash.slice(0, 8)}）`,
        })
        return { ok: true, deviceId, mediaHash, ...res }
      }
      case 'batch':
      case 'batch_health': {
        const operation = action === 'batch_health' ? 'health' : String(params.operation || 'health').trim()
        const validOps = new Set(['health', 'wake', 'home', 'update_meta', 'set_maintenance', 'disconnect', 'remove'])
        if (!validOps.has(operation)) {
          throw new SocialError('invalid-input', `不支持的批量操作 "${operation}"`)
        }
        if (operation === 'remove') {
          const guard = requireConfirm(params.confirm, 'devices_batch_remove')
          if (guard) return guard
        }
        const rawIds = Array.isArray(params.deviceIds)
          ? [...new Set(params.deviceIds.map((v) => String(v || '').trim()).filter(Boolean))]
          : []
        let targetIds = rawIds
        if (targetIds.length === 0) {
          if (operation === 'health' && !params.deviceIds) {
            const all = await devicesStore.list(params)
            targetIds = all.map((d) => d.id)
          } else {
            throw new SocialError('invalid-input', '请至少选择一台设备执行批量操作')
          }
        }
        const timeoutMs =
          Number.isFinite(Number(params.timeoutMs)) && Number(params.timeoutMs) > 0
            ? Math.min(30000, Math.max(50, Math.round(Number(params.timeoutMs))))
            : DEFAULT_BATCH_DEVICE_TIMEOUT_MS
        const publishBlockedOps = new Set(['wake', 'home', 'set_maintenance', 'disconnect', 'remove'])

        const batchKey = `${operation}|${[...targetIds].sort().join(',')}`
        const existingTaskId = activeBatchByOp.get(batchKey)
        const existingBatch = existingTaskId ? activeBatches.get(existingTaskId) : null
        if (existingBatch && !existingBatch.controller.signal.aborted) {
          if (params.async === true) {
            return {
              ok: true,
              accepted: true,
              deduplicated: true,
              taskId: existingBatch.taskId,
              operation,
              total: existingBatch.total,
            }
          }
          const summary = await existingBatch.promise
          return {
            ok: true,
            deduplicated: true,
            operation,
            ...summary,
          }
        }

        const taskId = `devbatch_${randomUUID().slice(0, 8)}`
        const controller = new AbortController()
        const batchLabel = `设备批量${operation === 'health' ? '巡检' : '运维'}`
        const trackProgress = params.async === true && Boolean(progressHub)

        const runBatch = async () => {
          let completed = 0
          const results = await mapWithConcurrency(targetIds, BATCH_MAX_CONCURRENCY, async (deviceId) => {
            if (controller.signal.aborted) {
              return {
                deviceId,
                ok: false,
                status: 'cancelled',
                reasonCode: 'cancelled',
                error: '批量操作已取消',
              }
            }
            let outcome
            try {
              await devicesStore.getById(deviceId)
              try {
                await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
              } catch (permErr) {
                outcome = {
                  deviceId,
                  ok: false,
                  status: 'skipped',
                  reasonCode: permErr?.code || 'account-not-usable',
                  error: permErr instanceof Error ? permErr.message : String(permErr),
                }
              }
              if (!outcome) {
                const curDevice = await devicesStore.getById(deviceId)
                const lease = deviceDriver.getLease(deviceId)
                if (caller === 'agent' && curDevice.maintenance && (operation === 'wake' || operation === 'home')) {
                  outcome = {
                    deviceId,
                    ok: false,
                    status: 'skipped',
                    reasonCode: 'device-in-maintenance',
                    error: '设备处于维护模式',
                  }
                } else if (lease && lease.purpose === 'publish' && publishBlockedOps.has(operation)) {
                  outcome = {
                    deviceId,
                    ok: false,
                    status: 'skipped',
                    reasonCode: 'device-busy',
                    error: '设备正在执行发布任务，已自动跳过',
                  }
                } else if (operation === 'health') {
                  const res = await withDeviceTimeout(deviceDriver.getHealth(deviceId), timeoutMs, '设备巡检')
                  recordEvent(deviceId, {
                    kind: 'health',
                    level: res?.wdaReady ? 'info' : 'warn',
                    caller,
                    message: res?.wdaReady ? `批量巡检通过（${res.device?.status || 'ready'}）` : res?.problem || '批量巡检发现异常',
                  })
                  outcome = { deviceId, ok: true, status: 'succeeded', device: res.device, wdaReady: res.wdaReady }
                } else if (operation === 'wake' || operation === 'home') {
                  await withDeviceTimeout(
                    deviceDriver.performAction(deviceId, { action: operation }),
                    timeoutMs,
                    operation === 'wake' ? '唤醒设备' : '返回主屏',
                  )
                  recordEvent(deviceId, {
                    kind: 'remote_action',
                    level: 'info',
                    caller,
                    message: `批量执行 ${operation}`,
                  })
                  outcome = { deviceId, ok: true, status: 'succeeded' }
                } else if (operation === 'update_meta') {
                  const metaPatch = {}
                  if (params.group !== undefined) metaPatch.group = params.group
                  if (params.networkNote !== undefined) metaPatch.networkNote = params.networkNote
                  if (params.exitTag !== undefined) metaPatch.exitTag = params.exitTag
                  const updated = await devicesStore.update(deviceId, metaPatch)
                  recordEvent(deviceId, {
                    kind: 'update',
                    level: 'info',
                    caller,
                    message: '批量更新分组/网络备注',
                  })
                  outcome = { deviceId, ok: true, status: 'succeeded', device: updated }
                } else if (operation === 'set_maintenance') {
                  const res = await applyMaintenanceState(
                    deviceId,
                    params.maintenance === undefined ? true : Boolean(params.maintenance),
                    params.reason ?? params.maintenanceReason,
                    caller,
                  )
                  outcome = { deviceId, ok: true, status: 'succeeded', device: res.device, releasedLease: res.releasedLease }
                } else if (operation === 'disconnect') {
                  await withDeviceTimeout(deviceDriver.disconnect(deviceId, { caller }), timeoutMs, '断开设备')
                  recordEvent(deviceId, {
                    kind: 'disconnect',
                    level: 'info',
                    caller,
                    message: '批量断开设备隧道',
                  })
                  outcome = { deviceId, ok: true, status: 'succeeded' }
                } else if (operation === 'remove') {
                  try {
                    const removed = await removeDeviceInternal(deviceId, {
                      caller,
                      detachAccounts: params.detachAccounts === true,
                    })
                    outcome = { deviceId, ok: true, status: 'succeeded', detachedCount: removed.detachedCount }
                  } catch (rmErr) {
                    if (rmErr instanceof SocialError && rmErr.code === 'conflict') {
                      outcome = {
                        deviceId,
                        ok: false,
                        status: 'skipped',
                        reasonCode: 'conflict',
                        error: rmErr.message,
                      }
                    } else {
                      throw rmErr
                    }
                  }
                }
              }
            } catch (err) {
              outcome = {
                deviceId,
                ok: false,
                status: 'failed',
                reasonCode: err instanceof SocialError ? err.code : 'runtime-unavailable',
                error: err instanceof Error ? err.message : String(err),
              }
            }
            completed += 1
            if (trackProgress && !controller.signal.aborted) {
              const pct = targetIds.length > 0 ? Math.min(99, Math.round((completed / targetIds.length) * 100)) : 99
              progressHub.upsert({
                id: taskId,
                kind: 'device_batch',
                label: batchLabel,
                status: 'running',
                phase: operation,
                percent: pct,
                detail: `${completed}/${targetIds.length}`,
              })
            }
            return outcome
          })

          const succeeded = results.filter((r) => r.status === 'succeeded').length
          const skipped = results.filter((r) => r.status === 'skipped').length
          const failed = results.filter((r) => r.status === 'failed').length
          const cancelled = controller.signal.aborted
          if (trackProgress) {
            progressHub.upsert({
              id: taskId,
              kind: 'device_batch',
              label: batchLabel,
              status: cancelled ? 'cancelled' : (failed > 0 && succeeded === 0 ? 'failed' : 'completed'),
              phase: cancelled ? 'cancelled' : 'done',
              percent: cancelled ? null : 100,
              detail: cancelled
                ? `已取消（${completed}/${targetIds.length}）`
                : `完成 ${succeeded}/${targetIds.length}（跳过 ${skipped}，失败 ${failed}）`,
            })
          }
          return {
            total: targetIds.length,
            succeeded,
            skipped,
            failed,
            cancelled,
            results,
          }
        }

        const batchPromise = runBatch().finally(() => {
          if (activeBatches.get(taskId)?.promise === batchPromise) {
            activeBatches.delete(taskId)
          }
          if (activeBatchByOp.get(batchKey) === taskId) {
            activeBatchByOp.delete(batchKey)
          }
        })
        activeBatches.set(taskId, {
          taskId,
          batchKey,
          operation,
          label: batchLabel,
          total: targetIds.length,
          controller,
          promise: batchPromise,
        })
        activeBatchByOp.set(batchKey, taskId)

        if (trackProgress) {
          progressHub.upsert({
            id: taskId,
            kind: 'device_batch',
            label: batchLabel,
            status: 'running',
            phase: 'queued',
            percent: 0,
            detail: `0/${targetIds.length}`,
          })
          void batchPromise.catch((err) => {
            logger?.warn?.('omnimux-social: async device batch error', { taskId, error: err?.message })
            if (!controller.signal.aborted) {
              progressHub.upsert({
                id: taskId,
                kind: 'device_batch',
                label: batchLabel,
                status: 'failed',
                phase: 'error',
                percent: 100,
                detail: err instanceof Error ? err.message : String(err),
              })
            }
          })
          return {
            ok: true,
            accepted: true,
            taskId,
            operation,
            total: targetIds.length,
          }
        }

        const batchSummary = await batchPromise
        return {
          ok: true,
          operation,
          ...batchSummary,
        }
      }
      case 'cancel_batch': {
        return cancelBatch(params.taskId)
      }
      case 'remove': {
        const deviceId = params.deviceId || params.id
        await ctx.assertDeviceIdsUsableForCaller([deviceId], caller)
        const guard = requireConfirm(params.confirm, 'device_remove')
        if (guard) return guard
        return removeDeviceInternal(deviceId, {
          caller,
          detachAccounts: params.detachAccounts === true,
        })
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
    cancelBatch,
    getDeviceScreenshot,
    openDeviceMjpegStream,
  }
}
