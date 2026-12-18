import { evaluateAccountConsistency } from '../engine/consistency.js'
import { SocialError } from '../errors.js'
import { sanitizeSafeHttpUrl } from '../redact.js'

export function buildDeviceCaptionText(record) {
  const parts = []
  const title = String(record?.title || '').trim()
  const caption = String(record?.caption || '').trim()
  if (title && title !== caption && !caption.startsWith(title)) {
    parts.push(title)
  }
  if (caption) {
    parts.push(caption)
  }
  const tags = Array.isArray(record?.tags)
    ? record.tags.map((tag) => String(tag).trim()).filter(Boolean).map((tag) => (tag.startsWith('#') ? tag : `#${tag}`))
    : []
  if (tags.length > 0) {
    parts.push(tags.join(' '))
  }
  return parts.join('\n').trim()
}

export async function preflightDeviceTask({
  account,
  device,
  allAccounts = [],
  allDevices = [],
  deviceDriver,
  riskController,
  exitKey,
  adapter,
}) {
  if (!device) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'device-required',
      studioUrl: adapter.studioUrl,
      message: '请先为该账号绑定本地 iOS 设备后再发布',
    }
  }
  if (device.maintenance === true) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'device-in-maintenance',
      studioUrl: adapter.studioUrl,
      message: device.maintenanceReason
        ? `设备处于维护模式（${device.maintenanceReason}），请先解除维护或改绑其他设备`
        : '设备处于维护模式，请先解除维护或改绑其他设备',
    }
  }
  if (!deviceDriver) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'runtime-unavailable',
      studioUrl: adapter.studioUrl,
      message: '本地 iOS 设备驱动未初始化',
    }
  }

  const consistency = evaluateAccountConsistency({
    account,
    accounts: allAccounts,
    devices: allDevices,
  })
  if (consistency.level === 'high') {
    const highMessages = (consistency.checks || [])
      .filter((c) => c && c.level === 'high' && c.message)
      .map((c) => c.message)
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'consistency-high-risk',
      studioUrl: adapter.studioUrl,
      message: highMessages.join('; ') || consistency.remediation?.join('; ') || '高防关联风险阻断预检',
    }
  }

  const riskGate = await riskController.checkPreflight({ account, exitKey })
  if (!riskGate.allowed) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: riskGate.code,
      studioUrl: adapter.studioUrl,
      message: riskGate.reason,
    }
  }

  let health
  try {
    health = await deviceDriver.connect(device.id)
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: err instanceof SocialError ? err.code : 'device-offline',
      studioUrl: adapter.studioUrl,
      message: err instanceof Error ? err.message : String(err),
    }
  }

  if (health.device?.status === 'needs_trust' || health.device?.status === 'needs_developer_mode') {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: health.device.status,
      studioUrl: adapter.studioUrl,
      message: health.problem || '请先在 iPhone 完成设备信任与开发者模式授权',
    }
  }
  if (health.locked) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'device_locked',
      studioUrl: adapter.studioUrl,
      message: 'iPhone 当前处于锁屏状态，请解锁或打开投屏解锁后重试',
    }
  }
  if (!health.wdaReady && !health.discovered?.reachable) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'device-offline',
      studioUrl: adapter.studioUrl,
      message: health.problem || '本地 iOS 设备未连接或 WDA 未启动',
    }
  }

  const peers = allAccounts.filter(
    (other) =>
      other &&
      other.id !== account.id &&
      other.status !== 'archived' &&
      other.runtimeKind === 'device' &&
      other.deviceId === device.id &&
      other.platform === account.platform,
  )
  const switchHint = peers.length > 0
    ? `请确认手机内 ${account.platform} 当前登录账号为 ${account.handle}`
    : null

  return {
    ok: true,
    status: 'preflight',
    reasonCode: health.wdaReady ? 'device_preflight_passed' : 'device_preflight_partial_no_wda',
    studioUrl: adapter.studioUrl,
    message: switchHint || (health.wdaReady ? '本地 iOS 设备预检通过' : '设备已在线但 WDA 未就绪，发布需人工配合'),
  }
}

export async function prepareDevicePublish({
  account,
  device,
  record,
  mediaStore,
  deviceDriver,
  adapter,
  caller = 'ui',
  logger,
}) {
  if (!device || !deviceDriver) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'device-required',
      studioUrl: adapter.studioUrl,
      message: '未绑定可用的本地 iOS 设备',
    }
  }
  if (device.maintenance) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'device-in-maintenance',
      studioUrl: adapter.studioUrl,
      message: device.maintenanceReason
        ? `设备「${device.name || device.id}」正在维护中（${device.maintenanceReason}），请先解除维护模式`
        : `设备「${device.name || device.id}」正在维护中，请先解除维护模式`,
    }
  }

  deviceDriver.acquireLease({
    deviceId: device.id,
    accountId: account.id,
    purpose: 'publish',
    forceSwitch: false,
    caller,
  })

  const mediaItems = Array.isArray(record?.media) ? record.media : []
  let importedCount = 0
  let manualMediaRequired = false
  let manualMediaReason = null

  try {
    for (const item of mediaItems) {
      const staged = item?.sha256 && mediaStore
        ? await mediaStore.openMediaPreview(item.sha256)
        : item?.objectPath
          ? { absolutePath: item.objectPath, fileName: item.fileName, mimeType: item.mimeType }
          : null
      if (!staged?.absolutePath) {
        throw new SocialError('media-invalid', 'Staged media object could not be resolved for iOS import')
      }
      try {
        await deviceDriver.importStagedMedia(device.id, staged)
        importedCount += 1
      } catch (err) {
        if (err instanceof SocialError && (err.code === 'media-import-unsupported' || err.code === 'wda-unavailable')) {
          manualMediaRequired = true
          manualMediaReason = err.message
          break
        }
        throw err
      }
    }

    const captionText = buildDeviceCaptionText(record)
    let pasteboardSynced = false
    if (captionText) {
      try {
        await deviceDriver.performAction(device.id, { action: 'pasteboard', text: captionText })
        pasteboardSynced = true
      } catch (err) {
        logger?.warn?.('omnimux-social: device pasteboard sync warning', {
          deviceId: device.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    let launched = false
    let launchWarning = null
    try {
      const launchRes = await deviceDriver.launchPlatformApp(device.id, record.platform)
      launched = Boolean(launchRes?.ok)
      launchWarning = launchRes?.warning || null
    } catch (err) {
      logger?.warn?.('omnimux-social: device launchPlatformApp warning', {
        deviceId: device.id,
        platform: record.platform,
        error: err instanceof Error ? err.message : String(err),
      })
      launchWarning = err instanceof Error ? err.message : String(err)
    }

    // Preserve publish lease through awaiting_confirm / manual media handoff until confirm or cancel
    if (manualMediaRequired) {
      return {
        ok: false,
        status: 'needs_human_auth',
        handoffMode: 'device_assisted',
        injected: false,
        reasonCode: 'device_media_import_manual',
        studioUrl: adapter.studioUrl,
        message: `${manualMediaReason}${pasteboardSynced ? '；文案已写入手机剪贴板' : ''}`,
      }
    }

    const summaryBits = []
    if (importedCount > 0) summaryBits.push(`已推送 ${importedCount} 项素材至手机相册`)
    if (pasteboardSynced) summaryBits.push('文案已写入剪贴板')
    if (launched) summaryBits.push('已唤起目标平台应用')
    if (launchWarning) summaryBits.push(launchWarning)

    return {
      ok: true,
      status: 'awaiting_confirm',
      handoffMode: 'device_assisted',
      injected: true,
      reasonCode: 'device_ready_for_publish',
      studioUrl: adapter.studioUrl,
      message: summaryBits.join('，') || 'iOS 设备已准备就绪，请在投屏窗完成发布并确认',
    }
  } catch (err) {
    deviceDriver.releaseLease({ deviceId: device.id, accountId: account.id, caller: 'ui' })
    throw err
  }
}

export async function confirmDevicePublish({
  account,
  device,
  deviceDriver,
  adapter,
  publishedUrl = null,
}) {
  if (device && deviceDriver) {
    deviceDriver.releaseLease({ deviceId: device.id, accountId: account.id, caller: 'ui' })
  }
  const cleanUrl = sanitizeSafeHttpUrl(publishedUrl)
  return {
    ok: true,
    status: 'published',
    reasonCode: 'device_publish_confirmed',
    studioUrl: adapter.studioUrl,
    publishedUrl: cleanUrl,
    message: '已确认在 iOS 设备完成发布',
  }
}
