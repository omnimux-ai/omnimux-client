import { randomUUID } from 'node:crypto'
import { redactAny, redactLogLine } from '../redact.js'

export const IOS_FAILURE_RULES = Object.freeze([
  Object.freeze({
    code: 'developer_mode',
    pattern: /developer mode|enable developer|开发者模式/i,
    summary: 'iPhone 尚未开启开发者模式',
    remediation: '请在手机「设置 > 隐私与安全性 > 开发者模式」中开启并按提示重启后重试',
  }),
  Object.freeze({
    code: 'untrusted_pairing',
    pattern: /untrusted pairing|trust this computer|not paired|pair(ing)?\s*(failed|required|error)?|信任此电脑|尚未信任|未配对/i,
    summary: '设备尚未完成电脑信任配对',
    remediation: '请解锁 iPhone 并在弹窗点击「信任此电脑」，输入锁屏密码后重新扫描',
  }),
  Object.freeze({
    code: 'untrusted_profile',
    pattern: /untrusted developer|verify.*app|未受信任.*开发者|描述文件/i,
    summary: 'WDA 开发者描述文件尚未受信任',
    remediation: '请在手机「设置 > 通用 > VPN 与设备管理」中信任对应开发者证书',
  }),
  Object.freeze({
    code: 'device_locked',
    pattern: /device is locked|passcode|device_locked|\blocked\b|已锁定|处于锁屏/i,
    summary: '设备当前处于锁屏状态',
    remediation: '请解锁设备或开启保持亮屏后再执行操作与发布任务',
  }),
  Object.freeze({
    code: 'apple_license',
    pattern: /license agreement|xcodebuild.*license|许可协议/i,
    summary: '宿主机 Xcode 许可协议尚未确认',
    remediation: '请打开终端执行 sudo xcodebuild -license accept 确认许可协议',
  }),
  Object.freeze({
    code: 'device_not_registered',
    pattern: /not registered|register this device|failed to create provisioning|未注册设备/i,
    summary: '设备 UDID 尚未登记到开发描述文件',
    remediation: '请将该设备加入开发者证书设备列表并重新安装 WDA Runner',
  }),
  Object.freeze({
    code: 'missing_cert',
    pattern: /no signing certificate|code signing|signing failed|未找到.*证书|签名失败/i,
    summary: '宿主机缺少可用的开发签名证书',
    remediation: '请检查 Xcode 签名团队与证书状态后重签 WDA',
  }),
  Object.freeze({
    code: 'missing_ios_platform',
    pattern: /ios.*platform.*not installed|missing.*ios.*sdk|缺少.*ios.*运行/i,
    summary: '宿主机缺少 iOS 平台支持包',
    remediation: '请在 Xcode 设置中下载匹配设备版本的 iOS 平台运行库',
  }),
  Object.freeze({
    code: 'stale_wda_or_port',
    pattern: /ECONNREFUSED|ECONNRESET|ETIMEDOUT|timed out|abort|address already in use|port.*busy|unreachable|WDA\s*未就绪|不可达|已断开/i,
    summary: 'WDA 服务未启动或转发端口已失效',
    remediation: '请确认手机端 WebDriverAgent 正在前台/后台运行，并尝试重建连接或更换端口',
  }),
])

export const IPHONE_CONTROL_FAILURE_RULES = Object.freeze([
  Object.freeze({
    code: 'needs_signing',
    pattern: /needs_signing|尚未签名安装|iphone-control sign/i,
    summary: 'WDA 尚未通过 iphone-control 签名安装',
    remediation: '请在终端运行 iphone-control sign 完成签名与安装后重新检测',
  }),
  Object.freeze({
    code: 'needs_automation_pin',
    pattern: /needs_automation_pin|Enable UI Automation|自动化.*密码框/i,
    summary: '手机正在等待「Enable UI Automation」锁屏密码确认',
    remediation: '请直接在 iPhone 屏幕上输入锁屏密码确认授权，切勿通过插件传入密码',
  }),
  Object.freeze({
    code: 'claimed_elsewhere',
    pattern: /claimed_elsewhere|由实例.+控制|由.*实例.*占用/i,
    summary: '设备当前由另一个 iphone-control 实例独占控制',
    remediation: '请确认目标设备归属的命名实例，待原实例释放后再接入',
  }),
  Object.freeze({
    code: 'profile_expiring',
    pattern: /profile_expiring|描述文件.*即将过期|签名.*过期/i,
    summary: 'WDA 描述文件即将过期或已失效',
    remediation: '请确认 iphone-control 后台续签正常，或在终端运行 iphone-control sign 更新签名',
  }),
  Object.freeze({
    code: 'daemon_offline',
    pattern: /daemon_offline|未检测到.*iphone-control.*守护|ctl\.sock.*不存在/i,
    summary: '未检测到运行中的 iphone-control 守护进程',
    remediation: '请在宿主机安装并启动 iphone-control，或将设备驱动切换为自动/直连 WDA',
  }),
])

function diagnoseIphoneControlError(rawError) {
  const rawText = rawError instanceof Error ? rawError.message : String(rawError || '')
  const cleaned = scrubText(rawText, 320)
  if (!cleaned) return null
  for (const rule of IPHONE_CONTROL_FAILURE_RULES) {
    if (rule.pattern.test(cleaned)) {
      return {
        code: rule.code,
        summary: rule.summary,
        remediation: rule.remediation,
        rawSnippet: cleaned,
      }
    }
  }
  return diagnoseIosDeviceError(rawError)
}

function scrubText(value, maxLen = 280) {
  if (typeof value !== 'string') return ''
  const scrubbed = redactLogLine(value.trim())
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen)}…` : scrubbed
}

export function diagnoseIosDeviceError(rawError) {
  const rawText = rawError instanceof Error ? rawError.message : String(rawError || '')
  const cleaned = scrubText(rawText, 320)
  if (!cleaned) return null
  for (const rule of IOS_FAILURE_RULES) {
    if (rule.pattern.test(cleaned)) {
      return {
        code: rule.code,
        summary: rule.summary,
        remediation: rule.remediation,
        rawSnippet: cleaned,
      }
    }
  }
  return {
    code: 'unknown_device_error',
    summary: cleaned,
    remediation: '请核对设备在线状态、USB 线缆与 WDA 端口连通性后重新自检',
    rawSnippet: cleaned,
  }
}

export function buildFiveStepDiagnostics({
  device = null,
  toolchain = null,
  discovered = null,
  tunnelState = null,
  wdaProbe = null,
  locked = null,
  batteryLevel = null,
  activeApp = null,
  errorText = null,
} = {}) {
  const transport = device?.transport || discovered?.transport || 'usb'
  const rawProblem = scrubText(errorText || wdaProbe?.error || device?.lastError || '', 320)
  const classified = diagnoseIosDeviceError(rawProblem)

  // Step 1: Host toolchain
  const hostSupported = toolchain?.supported !== false
  const hasIproxy = Boolean(toolchain?.tools?.iproxy?.available ?? toolchain?.iproxy?.available)
  const hasDevicectl = Boolean(toolchain?.tools?.devicectl?.available ?? toolchain?.devicectl?.available)
  let step1Status = 'pass'
  let step1Detail = '宿主机 iOS 工具链就绪'
  let step1Remediation = null
  if (!hostSupported && transport !== 'wifi') {
    step1Status = 'fail'
    step1Detail = '当前宿主机不是 macOS，无法接管本地 USB iOS 设备'
    step1Remediation = '请切换至 macOS 工作站连接真机，或改用 Wi-Fi 局域网 WDA 端点'
  } else if (!hostSupported && transport === 'wifi') {
    step1Status = 'skip'
    step1Detail = 'Wi-Fi 局域网设备，不依赖 macOS 本地 USB 工具链'
  } else if (transport === 'usb' && !hasIproxy) {
    step1Status = 'fail'
    step1Detail = '缺少 iproxy（libimobiledevice），无法建立 USB 端口转发'
    step1Remediation = '请在宿主机终端执行 brew install libimobiledevice 后刷新'
  } else if (transport === 'usb' && !hasDevicectl) {
    step1Status = 'warn'
    step1Detail = 'iproxy 可用，但未检测到 devicectl（部分系统版本识别可能受限）'
    step1Remediation = '建议升级 Xcode 命令行工具以补齐 devicectl 发现能力'
  }

  // Step 2: Transport discovery / endpoint presence
  let step2Status = 'pass'
  let step2Detail = transport === 'wifi'
    ? `已配置局域网端点 ${device?.host || wdaProbe?.host || '127.0.0.1'}:${device?.wdaPort || 8100}`
    : '已检测到 USB 在线连接'
  let step2Remediation = null
  if (transport === 'usb' && !discovered) {
    step2Status = 'fail'
    step2Detail = '未在当前宿主机 USB 设备列表中发现该 iPhone'
    step2Remediation = '请重新插拔数据线并解锁 iPhone，再点击「连接设备」'
  } else if (transport === 'wifi' && !(device?.host || wdaProbe?.host)) {
    step2Status = 'fail'
    step2Detail = '缺少局域网 IP 或 .local 主机名'
    step2Remediation = '请在「配置网络」填写设备局域网 IP 后测试连通'
  }

  // Step 3: Trust & Developer Mode
  let step3Status = 'pass'
  let step3Detail = '设备已信任当前宿主机且处于可调试态'
  let step3Remediation = null
  const trustFailure = classified && ['developer_mode', 'untrusted_pairing', 'untrusted_profile', 'device_locked', 'device_not_registered'].includes(classified.code)
  if (trustFailure) {
    step3Status = classified.code === 'device_locked' ? 'warn' : 'fail'
    step3Detail = classified.summary
    step3Remediation = classified.remediation
  } else if (discovered?.trusted === false) {
    step3Status = 'fail'
    step3Detail = '设备尚未信任此电脑'
    step3Remediation = '请解锁手机并点击「信任此电脑」弹窗后重测'
  } else if (locked === true) {
    step3Status = 'warn'
    step3Detail = '设备已锁屏，部分交互与发布操作可能受限'
    step3Remediation = '建议在手机解锁并调长自动锁定时间'
  }

  // Step 4: USB Tunnel / LAN reachability
  let step4Status = 'skip'
  let step4Detail = 'Wi-Fi 局域网直连，无需 USB 转发隧道'
  let step4Remediation = null
  if (transport === 'usb') {
    if (tunnelState?.wdaAlive) {
      step4Status = 'pass'
      step4Detail = `iproxy 隧道运行中（WDA:${tunnelState.wdaPort || device?.wdaPort || 8100} / MJPEG:${tunnelState.mjpegPort || device?.mjpegPort || 9100}）`
    } else if (wdaProbe?.ready) {
      step4Status = 'pass'
      step4Detail = `本地转发端口 ${device?.wdaPort || 8100} 已响应`
    } else {
      step4Status = 'fail'
      step4Detail = 'USB 转发隧道未建立或已退出'
      step4Remediation = '请点击「重连隧道」重新拉起 iproxy 进程'
    }
  }

  // Step 5: WDA /status service
  const wdaReady = Boolean(wdaProbe?.ready)
  let step5Status = wdaReady ? 'pass' : 'fail'
  let step5Detail = wdaReady
    ? `WDA 会话服务就绪${wdaProbe?.latencyMs != null ? `（${wdaProbe.latencyMs}ms）` : ''}`
    : (classified?.summary || 'WDA /status 探活未通过')
  let step5Remediation = wdaReady ? null : (classified?.remediation || '请在 iPhone 上启动 WebDriverAgentRunner 并重试')

  const steps = [
    { id: 'toolchain', label: '宿主机工具链', status: step1Status, detail: scrubText(step1Detail), remediation: step1Remediation ? scrubText(step1Remediation) : null },
    { id: 'transport', label: '物理连接探测', status: step2Status, detail: scrubText(step2Detail), remediation: step2Remediation ? scrubText(step2Remediation) : null },
    { id: 'trust_dev_mode', label: '信任与开发者模式', status: step3Status, detail: scrubText(step3Detail), remediation: step3Remediation ? scrubText(step3Remediation) : null },
    { id: 'tunnel', label: '端口转发隧道', status: step4Status, detail: scrubText(step4Detail), remediation: step4Remediation ? scrubText(step4Remediation) : null },
    { id: 'wda', label: 'WDA 会话服务', status: step5Status, detail: scrubText(step5Detail), remediation: step5Remediation ? scrubText(step5Remediation) : null },
  ]

  let overall = 'ready'
  if (step2Status === 'fail' && transport === 'usb' && !wdaReady) {
    overall = 'offline'
  } else if (steps.some((s) => s.status === 'fail' || s.status === 'warn')) {
    overall = 'needs_action'
  }

  const normalizedBattery = typeof batteryLevel === 'number' && Number.isFinite(batteryLevel)
    ? Math.max(0, Math.min(100, Math.round(batteryLevel)))
    : (typeof device?.batteryLevel === 'number' ? device.batteryLevel : null)

  const udidSuffix = device?.udid ? `***${String(device.udid).slice(-6)}` : null
  const redactedSnapshot = redactAny({
    checkedAt: new Date().toISOString(),
    device: device ? {
      id: device.id,
      name: scrubText(device.name || '', 80),
      model: device.model || null,
      productType: device.productType || null,
      osVersion: device.osVersion || null,
      transport,
      group: device.group || 'default',
      status: device.status || null,
      maintenance: Boolean(device.maintenance),
      maintenanceReason: device.maintenanceReason ? scrubText(device.maintenanceReason, 160) : null,
      exitTag: device.exitTag ? scrubText(device.exitTag, 64) : null,
      host: device.host || null,
      wdaPort: device.wdaPort || 8100,
      mjpegPort: device.mjpegPort || 9100,
      batteryLevel: normalizedBattery,
      udidSuffix,
    } : null,
    toolchain: toolchain ? {
      supported: Boolean(toolchain.supported),
      platform: toolchain.platform || process.platform,
      devicectl: hasDevicectl,
      iproxy: hasIproxy,
    } : null,
    tunnelState: tunnelState || null,
    wdaReady,
    locked: typeof locked === 'boolean' ? locked : null,
    activeApp: activeApp?.bundleId || activeApp?.name || null,
    overall,
    problem: classified || null,
    steps,
  })

  return {
    overall,
    summary: steps.find((s) => s.status === 'fail' || s.status === 'warn')?.detail || '全部 5 项链路检查已通过',
    problem: classified,
    batteryLevel: normalizedBattery,
    activeApp: activeApp || null,
    steps,
    redactedSnapshot,
  }
}

export function buildIphoneControlFiveStepDiagnostics({
  device = null,
  hostStatus = null,
  snapshot = null,
  doctorText = null,
  locked = null,
  batteryLevel = null,
  activeApp = null,
  profileExpiresAt = null,
  errorText = null,
} = {}) {
  const rawProblem = scrubText(errorText || device?.lastError || '', 320)
  const classified = diagnoseIphoneControlError(rawProblem)
  const stateTag = snapshot?.state?.state || null
  const isNative = Boolean(snapshot?.native || device?.controlMode === 'native')
  const runningInstances = Number(hostStatus?.runningInstances ?? 0)
  const binaryInstalled = Boolean(hostStatus?.binary?.installed)

  // Step 1: Host runtime & daemon availability
  let step1Status = 'pass'
  let step1Detail = binaryInstalled
    ? `iphone-control 已就绪（运行实例 ${Math.max(runningInstances, snapshot ? 1 : 0)} 个）`
    : '已连接活跃 iphone-control 守护进程'
  let step1Remediation = null
  if (!binaryInstalled && !snapshot && runningInstances === 0) {
    step1Status = 'fail'
    step1Detail = '未检测到可用的 iphone-control 二进制或活跃守护进程'
    step1Remediation = '请先在本机安装并启动 iphone-control，或切换设备驱动为直连 WDA'
  } else if (hostStatus?.supported === false) {
    step1Status = 'fail'
    step1Detail = '当前宿主机平台不支持 iphone-control Unix Socket IPC'
    step1Remediation = '请在 macOS 或 Linux 宿主机运行，或改用 Wi-Fi 直连 WDA'
  } else if (Number(hostStatus?.untrustedSocketCount || 0) > 0 && !snapshot) {
    step1Status = 'fail'
    step1Detail = '检测到不安全的 iphone-control 套接字权限或属主，已拒绝连接'
    step1Remediation = '请确认 ctl.sock 属主为当前用户且权限为 0600，父目录不可被组或其他用户写入'
  }

  // Step 2: Instance routing & physical presence
  let step2Status = 'pass'
  let step2Detail = snapshot?.instance?.name
    ? `已路由至实例「${snapshot.instance.name}」`
    : '已定位设备所属 iphone-control 实例'
  let step2Remediation = null
  if (!snapshot) {
    step2Status = 'fail'
    step2Detail = classified?.code === 'claimed_elsewhere'
      ? classified.summary
      : '未在活跃 iphone-control 实例中发现该设备'
    step2Remediation = classified?.remediation || '请检查手机连接、命名实例配置或启动 iphone-control 守护进程'
  } else if (stateTag === 'claimed_elsewhere') {
    step2Status = 'fail'
    step2Detail = `设备当前由实例「${snapshot.state.by || 'other'}」独占控制`
    step2Remediation = '请待原实例释放后再接入，或在实例注册表中核对设备归属'
  } else if (stateTag === 'absent') {
    step2Status = 'fail'
    step2Detail = '守护进程当前未检测到物理设备连接'
    step2Remediation = '请重新插拔 USB 数据线或确认 Wi-Fi 同一局域网可达'
  } else if (stateTag === 'needs_selection') {
    step2Status = 'warn'
    step2Detail = '默认实例当前未选定目标设备'
    step2Remediation = '请点击「连接设备」显式选定目标设备'
  }

  // Step 3: Trust, Developer Mode & Lock state
  let step3Status = 'pass'
  let step3Detail = '设备已信任当前宿主机且处于可调试态'
  let step3Remediation = null
  if (stateTag === 'needs_trust') {
    step3Status = 'fail'
    step3Detail = '设备尚未完成电脑信任配对'
    step3Remediation = '请解锁手机点击「信任此电脑」，或在终端运行 iphone-control setup'
  } else if (stateTag === 'developer_mode_off') {
    step3Status = 'fail'
    step3Detail = 'iPhone 尚未开启开发者模式'
    step3Remediation = '请在手机「设置 > 隐私与安全性 > 开发者模式」开启并重启后重试'
  } else if (stateTag === 'needs_unlock') {
    step3Status = 'warn'
    step3Detail = '手机重启后尚未首次解锁（BFU），隧道暂时无法建立'
    step3Remediation = '请直接在手机端解锁屏幕后再试'
  } else if (stateTag === 'needs_automation_pin') {
    step3Status = 'warn'
    step3Detail = 'WDA 正在等待「Enable UI Automation」密码确认'
    step3Remediation = '请直接在 iPhone 屏幕输入锁屏密码完成确认'
  } else if (locked === true) {
    step3Status = 'warn'
    step3Detail = '设备当前处于锁屏状态，部分自动化操作可能受限'
    step3Remediation = '建议在手机端解锁并适当延长自动锁定时间'
  }

  // Step 4: Signing / Provisioning profile
  let step4Status = 'pass'
  let step4Detail = 'WDA 签名与描述文件状态正常'
  let step4Remediation = null
  if (isNative) {
    step4Status = 'skip'
    step4Detail = 'Native 零 WDA 模式，免 WDA 签名证书'
  } else if (stateTag === 'needs_signing') {
    step4Status = 'fail'
    step4Detail = 'WDA 尚未签名安装'
    step4Remediation = '请在终端运行 iphone-control sign 完成签名与安装'
  } else if (profileExpiresAt) {
    const msLeft = Date.parse(profileExpiresAt) - Date.now()
    if (Number.isFinite(msLeft) && msLeft <= 0) {
      step4Status = 'fail'
      step4Detail = 'WDA 描述文件已过期'
      step4Remediation = '请在终端运行 iphone-control sign 重新签名'
    } else if (Number.isFinite(msLeft) && msLeft < 24 * 3600 * 1000) {
      const hoursLeft = Math.max(1, Math.round(msLeft / (3600 * 1000)))
      step4Status = 'warn'
      step4Detail = `WDA 描述文件将在约 ${hoursLeft} 小时内过期`
      step4Remediation = '请留意自动续签状态，或手动运行 iphone-control sign 更新'
    } else if (Number.isFinite(msLeft)) {
      const daysLeft = Math.floor(msLeft / (24 * 3600 * 1000))
      step4Detail = `WDA 签名有效（剩余约 ${daysLeft} 天）`
    }
  } else if (snapshot?.device_profile === 'Missing') {
    step4Status = 'fail'
    step4Detail = '设备上未检测到 WDA 描述文件'
    step4Remediation = '请在终端运行 iphone-control sign 安装并签名 WDA'
  }

  // Step 5: Control plane readiness
  const controlReady = stateTag === 'ready'
  let step5Status = controlReady ? 'pass' : 'fail'
  let step5Detail = controlReady
    ? (isNative ? 'Native 原生控制面就绪（remoteAX + HID）' : 'WDA 托管控制面就绪')
    : (classified?.summary || snapshot?.state_reason || '控制面尚未就绪')
  let step5Remediation = controlReady
    ? null
    : (classified?.remediation || (stateTag === 'wda_starting' || stateTag === 'preparing' ? '驱动正在准备或重连，请稍候再次巡检' : '请参考上述诊断项修复后重试'))

  const steps = [
    { id: 'toolchain', label: '宿主机与守护进程', status: step1Status, detail: scrubText(step1Detail), remediation: step1Remediation ? scrubText(step1Remediation) : null },
    { id: 'transport', label: '实例路由与物理连接', status: step2Status, detail: scrubText(step2Detail), remediation: step2Remediation ? scrubText(step2Remediation) : null },
    { id: 'trust_dev_mode', label: '信任与开发者模式', status: step3Status, detail: scrubText(step3Detail), remediation: step3Remediation ? scrubText(step3Remediation) : null },
    { id: 'signing', label: '签名与控制模式', status: step4Status, detail: scrubText(step4Detail), remediation: step4Remediation ? scrubText(step4Remediation) : null },
    { id: 'control_plane', label: isNative ? 'Native 控制服务' : 'WDA 控制服务', status: step5Status, detail: scrubText(step5Detail), remediation: step5Remediation ? scrubText(step5Remediation) : null },
  ]

  let overall = 'ready'
  if (step2Status === 'fail' && !controlReady) {
    overall = 'offline'
  } else if (steps.some((s) => s.status === 'fail' || s.status === 'warn')) {
    overall = 'needs_action'
  }

  const normalizedBattery = typeof batteryLevel === 'number' && Number.isFinite(batteryLevel)
    ? Math.max(0, Math.min(100, Math.round(batteryLevel)))
    : (typeof device?.batteryLevel === 'number' ? device.batteryLevel : null)
  const udidSuffix = device?.udid ? `***${String(device.udid).slice(-6)}` : null
  const doctorSnippet = doctorText ? scrubText(String(doctorText), 600) : null

  const redactedSnapshot = redactAny({
    checkedAt: new Date().toISOString(),
    backend: 'iphone_control',
    controlMode: isNative ? 'native' : 'wda',
    instanceName: snapshot?.instance?.name || device?.instanceName || null,
    daemonState: stateTag,
    profileExpiresAt: profileExpiresAt || null,
    device: device ? {
      id: device.id,
      name: scrubText(device.name || '', 80),
      model: device.model || null,
      osVersion: device.osVersion || null,
      transport: device.transport || 'usb',
      group: device.group || 'default',
      status: device.status || null,
      maintenance: Boolean(device.maintenance),
      exitTag: device.exitTag ? scrubText(device.exitTag, 64) : null,
      batteryLevel: normalizedBattery,
      udidSuffix,
    } : null,
    wdaReady: controlReady,
    locked: typeof locked === 'boolean' ? locked : null,
    activeApp: activeApp?.bundleId || activeApp?.name || null,
    overall,
    problem: classified || null,
    doctorSnippet,
    steps,
  })

  return {
    overall,
    summary: steps.find((s) => s.status === 'fail' || s.status === 'warn')?.detail || '全部 5 项链路检查已通过',
    problem: classified,
    batteryLevel: normalizedBattery,
    activeApp: activeApp || null,
    steps,
    doctorSnippet,
    redactedSnapshot,
  }
}

export function createDeviceEventLog({ maxPerDevice = 50, now = () => new Date().toISOString() } = {}) {
  const cap = Number.isFinite(Number(maxPerDevice)) && Number(maxPerDevice) >= 1 ? Math.round(Number(maxPerDevice)) : 50
  /** @type {Map<string, Array<object>>} */
  const buckets = new Map()

  function record(deviceId, entry = {}) {
    if (!deviceId) return null
    const id = String(deviceId)
    const item = {
      id: entry.id || `evt_${randomUUID().slice(0, 8)}`,
      timestamp: entry.timestamp || now(),
      kind: String(entry.kind || 'info'),
      level: entry.level === 'error' || entry.level === 'warn' ? entry.level : 'info',
      caller: entry.caller === 'agent' ? 'agent' : 'ui',
      code: entry.code ? String(entry.code) : null,
      message: scrubText(String(entry.message || entry.kind || 'event'), 320),
      detail: entry.detail ? redactAny(entry.detail) : null,
    }
    const cur = buckets.get(id) || []
    const next = [item, ...cur]
    if (next.length > cap) next.length = cap
    buckets.set(id, next)
    return item
  }

  function list(deviceId, limit = cap) {
    if (!deviceId) return []
    const cur = buckets.get(String(deviceId)) || []
    const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(cap, Math.round(Number(limit))) : cap
    return cur.slice(0, n)
  }

  function clear(deviceId) {
    if (!deviceId) return
    buckets.delete(String(deviceId))
  }

  function clearAll() {
    buckets.clear()
  }

  return {
    record,
    list,
    clear,
    clearAll,
  }
}
