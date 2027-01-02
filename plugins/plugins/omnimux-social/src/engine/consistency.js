import { classifyIpPurity } from './ip-purity.js'
import { normalizePersonaOsFamily } from './persona-picker.js'

const COUNTRY_TIMEZONES = Object.freeze({
  US: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix', 'America/Anchorage', 'Pacific/Honolulu', 'US/'],
  GB: ['Europe/London'],
  UK: ['Europe/London'],
  CA: ['America/Toronto', 'America/Vancouver', 'America/Edmonton', 'America/Winnipeg', 'America/Halifax', 'America/Montreal'],
  AU: ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Perth', 'Australia/Brisbane', 'Australia/Adelaide'],
  NZ: ['Pacific/Auckland'],
  DE: ['Europe/Berlin'],
  FR: ['Europe/Paris'],
  ES: ['Europe/Madrid', 'Atlantic/Canary'],
  IT: ['Europe/Rome'],
  NL: ['Europe/Amsterdam'],
  BE: ['Europe/Brussels'],
  CH: ['Europe/Zurich'],
  AT: ['Europe/Vienna'],
  SE: ['Europe/Stockholm'],
  NO: ['Europe/Oslo'],
  DK: ['Europe/Copenhagen'],
  FI: ['Europe/Helsinki'],
  PL: ['Europe/Warsaw'],
  PT: ['Europe/Lisbon', 'Atlantic/Madeira'],
  IE: ['Europe/Dublin'],
  CZ: ['Europe/Prague'],
  GR: ['Europe/Athens'],
  RO: ['Europe/Bucharest'],
  HU: ['Europe/Budapest'],
  JP: ['Asia/Tokyo'],
  KR: ['Asia/Seoul'],
  SG: ['Asia/Singapore'],
  HK: ['Asia/Hong_Kong'],
  TW: ['Asia/Taipei'],
  MO: ['Asia/Macau'],
  CN: ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Urumqi'],
  ID: ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'],
  TH: ['Asia/Bangkok'],
  VN: ['Asia/Ho_Chi_Minh', 'Asia/Saigon'],
  MY: ['Asia/Kuala_Lumpur', 'Asia/Kuching'],
  PH: ['Asia/Manila'],
  IN: ['Asia/Kolkata', 'Asia/Calcutta'],
  AE: ['Asia/Dubai'],
  SA: ['Asia/Riyadh'],
  TR: ['Europe/Istanbul'],
  IL: ['Asia/Jerusalem'],
  BR: ['America/Sao_Paulo', 'America/Fortaleza', 'America/Manaus', 'America/Recife'],
  MX: ['America/Mexico_City', 'America/Tijuana', 'America/Monterrey', 'America/Cancun'],
  AR: ['America/Argentina/Buenos_Aires', 'America/Buenos_Aires'],
  CL: ['America/Santiago'],
  CO: ['America/Bogota'],
  PE: ['America/Lima'],
  ZA: ['Africa/Johannesburg'],
  NG: ['Africa/Lagos'],
  EG: ['Africa/Cairo'],
  UA: ['Europe/Kyiv', 'Europe/Kiev'],
  RU: ['Europe/Moscow', 'Asia/Yekaterinburg', 'Asia/Novosibirsk', 'Asia/Vladivostok'],
})

const COUNTRY_LANGUAGES = Object.freeze({
  US: ['en', 'en-us', 'es-us'],
  GB: ['en', 'en-gb'],
  UK: ['en', 'en-gb'],
  CA: ['en', 'en-ca', 'fr-ca', 'fr'],
  AU: ['en', 'en-au'],
  NZ: ['en', 'en-nz', 'mi'],
  DE: ['de', 'de-de'],
  FR: ['fr', 'fr-fr'],
  ES: ['es', 'es-es'],
  IT: ['it', 'it-it'],
  NL: ['nl', 'nl-nl'],
  BE: ['nl', 'fr', 'nl-be', 'fr-be', 'de-be'],
  CH: ['de', 'fr', 'it', 'de-ch', 'fr-ch', 'it-ch'],
  AT: ['de', 'de-at'],
  SE: ['sv', 'sv-se'],
  NO: ['nb', 'nn', 'no', 'nb-no'],
  DK: ['da', 'da-dk'],
  FI: ['fi', 'sv', 'fi-fi'],
  PL: ['pl', 'pl-pl'],
  PT: ['pt', 'pt-pt'],
  IE: ['en', 'en-ie', 'ga'],
  CZ: ['cs', 'cs-cz'],
  GR: ['el', 'el-gr'],
  RO: ['ro', 'ro-ro'],
  HU: ['hu', 'hu-hu'],
  JP: ['ja', 'ja-jp'],
  KR: ['ko', 'ko-kr'],
  SG: ['en', 'en-sg', 'zh-sg', 'ms-sg', 'ta-sg'],
  HK: ['zh', 'zh-hk', 'zh-hant', 'en-hk', 'en'],
  TW: ['zh', 'zh-tw', 'zh-hant'],
  MO: ['zh', 'zh-mo', 'zh-hant', 'pt-mo'],
  CN: ['zh', 'zh-cn', 'zh-hans'],
  ID: ['id', 'id-id'],
  TH: ['th', 'th-th'],
  VN: ['vi', 'vi-vn'],
  MY: ['ms', 'en-my', 'zh-my', 'en', 'ms-my'],
  PH: ['en', 'en-ph', 'fil', 'tl'],
  IN: ['en', 'en-in', 'hi', 'hi-in'],
  AE: ['ar', 'ar-ae', 'en', 'en-ae'],
  SA: ['ar', 'ar-sa'],
  TR: ['tr', 'tr-tr'],
  IL: ['he', 'he-il', 'en-il', 'ar-il'],
  BR: ['pt', 'pt-br'],
  MX: ['es', 'es-mx'],
  AR: ['es', 'es-ar'],
  CL: ['es', 'es-cl'],
  CO: ['es', 'es-co'],
  PE: ['es', 'es-pe'],
  ZA: ['en', 'en-za', 'af'],
  NG: ['en', 'en-ng'],
  EG: ['ar', 'ar-eg'],
  UA: ['uk', 'uk-ua'],
  RU: ['ru', 'ru-ru'],
})

function normalizeCountry(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase()
}

function matchesTimezone(country, timezone) {
  if (!country || !timezone) return { status: 'skip' }
  const allowed = COUNTRY_TIMEZONES[country]
  if (!allowed) return { status: 'unknown_country' }
  const tz = String(timezone).trim()
  const ok = allowed.some((prefix) => tz === prefix || tz.startsWith(prefix))
  return { status: ok ? 'pass' : 'mismatch', expected: allowed, actual: tz }
}

function matchesLanguage(country, language) {
  if (!country || !language) return { status: 'skip' }
  const allowed = COUNTRY_LANGUAGES[country]
  if (!allowed) return { status: 'unknown_country' }
  const primary = String(language).trim().toLowerCase().split(',')[0]
  const base = primary.split('-')[0]
  const ok = allowed.includes(primary) || allowed.includes(base)
  return { status: ok ? 'pass' : 'mismatch', expected: allowed, actual: primary }
}

function resolveProfileLanguage(profile) {
  if (Array.isArray(profile?.languages)) {
    const first = profile.languages.find((item) => typeof item === 'string' && item.trim())
    if (first) return first.trim()
  }
  const fallback = profile?.language || profile?.locale || profile?.fp?.language || null
  return typeof fallback === 'string' && fallback.trim() ? fallback.trim() : null
}

function checkPersonaHostOs(personaId, hostPlatform) {
  const pid = typeof personaId === 'string' ? personaId.trim() : ''
  if (!pid) return null
  const osFamily = normalizePersonaOsFamily('', pid)
  if (hostPlatform === 'darwin' && osFamily === 'windows') {
    return {
      id: 'persona_host_os',
      level: 'warn',
      message: `跨系统画像预警：当前宿主为 macOS，环境画像 ${personaId} 为 Windows，易触发字体与渲染特征冲突`,
      remediation: '建议在当前系统下新建或切换为 macOS 同系统画像',
    }
  }
  if (hostPlatform === 'win32' && osFamily === 'macos') {
    return {
      id: 'persona_host_os',
      level: 'warn',
      message: `跨系统画像预警：当前宿主为 Windows，环境画像 ${personaId} 为 macOS，易触发字体与渲染特征冲突`,
      remediation: '建议在当前系统下新建或切换为 Windows 同系统画像',
    }
  }
  return null
}

/**
 * Pure static ConsistencyGuard checking account <-> profile/device <-> proxy/exit coherence,
 * IP purity, optional per-account exit-IP drift lock, host-OS persona alignment,
 * and same-platform shared exit IP or device collisions.
 */
export function evaluateAccountConsistency({
  account,
  accounts = [],
  profiles = [],
  proxies = [],
  devices = [],
  hostPlatform = process.platform,
}) {
  if (account?.runtimeKind === 'official_api') {
    return {
      accountId: account.id,
      handle: account.handle,
      platform: account.platform,
      runtimeKind: 'official_api',
      level: 'pass',
      score: 100,
      deviceId: null,
      profileId: null,
      proxyId: null,
      exitIp: null,
      exitCountry: null,
      ipPurity: null,
      alignable: false,
      strictExitIpLock: false,
      boundExitIp: null,
      checks: [],
      remediation: [],
    }
  }
  if (account?.runtimeKind === 'device') {
    const device = account.deviceId
      ? devices.find((d) => d?.id === account.deviceId) || null
      : null
    const checks = []
    const remediation = []
    let score = 100

    if (!device) {
      checks.push({
        id: 'device_bound',
        level: 'warn',
        message: '未绑定本地 iOS 设备',
      })
      remediation.push('在账号详情或添加弹窗中绑定已连接的本地 iPhone')
      score -= 30
    } else {
      checks.push({
        id: 'device_bound',
        level: 'pass',
        message: `已绑定本地设备 ${device.name || device.model || device.id}`,
      })

      if (device.exitTag || device.networkNote) {
        checks.push({
          id: 'device_network_note',
          level: 'pass',
          message: `已记录设备出口备注 ${device.exitTag || device.networkNote}`,
        })
      } else {
        checks.push({
          id: 'device_network_note',
          level: 'warn',
          message: '未填写手机网络出口备注（请在手机端或旁路由独立配网）',
        })
        remediation.push('在运行环境的设备卡片中登记手机网络出口备注，避免同局域网串号')
        score -= 15
      }

      const sameDeviceSamePlatform = accounts.filter((other) => (
        other &&
        other.id !== account.id &&
        other.status !== 'archived' &&
        other.runtimeKind === 'device' &&
        other.deviceId === device.id &&
        other.platform === account.platform
      ))
      if (sameDeviceSamePlatform.length > 0) {
        checks.push({
          id: 'same_platform_device_sharing',
          level: 'warn',
          message: `同设备同平台共绑 ${sameDeviceSamePlatform.length + 1} 个账号，切换发布需人工核对当前登录号`,
        })
        remediation.push('发布前确认手机 App 内已切换至目标账号')
        score -= 15
      } else {
        checks.push({
          id: 'same_platform_device_sharing',
          level: 'pass',
          message: '当前设备该平台仅绑定本账号',
        })
      }

      if (device.exitTag) {
        const collisionPeers = accounts.filter((other) => {
          if (!other || other.id === account.id || other.status === 'archived') return false
          if (other.platform !== account.platform || other.runtimeKind !== 'device') return false
          if (!other.deviceId || other.deviceId === device.id) return false
          const otherDev = devices.find((d) => d?.id === other.deviceId)
          return Boolean(otherDev?.exitTag && otherDev.exitTag === device.exitTag)
        })
        if (collisionPeers.length > 0) {
          checks.push({
            id: 'same_platform_exit_collision',
            level: 'high',
            message: `不同设备同平台共用出口标识 ${device.exitTag}（${collisionPeers.map((p) => p.handle).join(', ')}）`,
          })
          remediation.push('为不同设备的同平台账号配置独立移动或家宽出口')
          score -= 40
        }
      }
    }

    const hasHigh = checks.some((c) => c.level === 'high')
    const hasWarn = checks.some((c) => c.level === 'warn')
    return {
      accountId: account.id,
      handle: account.handle,
      platform: account.platform,
      runtimeKind: 'device',
      level: hasHigh ? 'high' : hasWarn ? 'warn' : 'pass',
      score: Math.max(0, Math.min(100, score)),
      deviceId: device?.id || null,
      profileId: null,
      proxyId: null,
      exitIp: null,
      exitCountry: null,
      ipPurity: null,
      alignable: false,
      strictExitIpLock: false,
      boundExitIp: null,
      checks,
      remediation,
    }
  }

  const profile = account?.profileId
    ? profiles.find((p) => p?.id === account.profileId) || null
    : null
  const proxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
  const proxy = proxyId
    ? proxies.find((px) => px?.id === proxyId) || profile?.proxy || null
    : profile?.proxy || null
  const strictLock = Boolean(account?.strictExitIpLock)
  const boundExitIp = typeof account?.boundExitIp === 'string' && account.boundExitIp.trim()
    ? account.boundExitIp.trim()
    : null

  const checks = []
  const remediation = []
  let score = 100
  let alignable = false
  let ipPurity = null
  let exitIp = null
  let exitCountry = ''

  if (!profile) {
    checks.push({
      id: 'profile_bound',
      level: 'warn',
      message: '未初始化独立浏览器环境',
    })
    remediation.push('在账号详情中初始化专属浏览器环境')
    score -= 25
  } else {
    checks.push({
      id: 'profile_bound',
      level: 'pass',
      message: `已绑定独立浏览器环境 ${profile.name || profile.id}`,
    })
    const hostOsWarning = checkPersonaHostOs(profile.persona_id || profile.persona, hostPlatform)
    if (hostOsWarning) {
      checks.push({
        id: hostOsWarning.id,
        level: hostOsWarning.level,
        message: hostOsWarning.message,
      })
      remediation.push(hostOsWarning.remediation)
      score -= 15
    }
  }

  if (!proxy) {
    if (strictLock) {
      checks.push({
        id: 'proxy_bound',
        level: 'high',
        message: '严格出口 IP 锁已开启，未配置代理禁止启动或发布',
      })
      remediation.push('为账号配置独立代理并测活，或先在防风控页人工确认解锁出口 IP')
      score -= 50
    } else {
      checks.push({
        id: 'proxy_bound',
        level: 'warn',
        message: '未配置独立出口代理',
      })
      remediation.push('为账号或其浏览器环境分配独立代理节点并测活')
      score -= 20
    }
  } else {
    exitIp = typeof proxy.last_ip === 'string' && proxy.last_ip.trim() ? proxy.last_ip.trim() : null
    exitCountry = normalizeCountry(proxy.last_country)
    checks.push({
      id: 'proxy_bound',
      level: 'pass',
      message: `出口节点 ${proxy.name || proxy.host}${exitCountry ? ` (${exitCountry})` : ''}`,
    })

    if (strictLock) {
      if (!boundExitIp) {
        checks.push({
          id: 'exit_ip_drift_lock',
          level: 'warn',
          message: '已开启出口 IP 锁但尚未绑定基准 IP',
        })
        remediation.push('先测活代理并将当前出口 IP 设为锁定基准')
        score -= 15
      } else if (!exitIp) {
        checks.push({
          id: 'exit_ip_drift_lock',
          level: 'high',
          message: '严格出口 IP 锁已开启，需先完成代理测活核对当前出口 IP',
        })
        remediation.push('在运行环境或账号列表执行测活以核对基准出口 IP')
        score -= 40
      } else if (exitIp !== boundExitIp) {
        checks.push({
          id: 'exit_ip_drift_lock',
          level: 'high',
          message: `出口 IP 漂移：当前 ${exitIp} 与锁定基准 ${boundExitIp} 不一致`,
        })
        remediation.push('请恢复原出口节点，或在防风控页人工确认更新或解锁基准 IP')
        score -= 45
      } else {
        checks.push({
          id: 'exit_ip_drift_lock',
          level: 'pass',
          message: `出口 IP 与锁定基准一致 (${boundExitIp})`,
        })
      }
    }

    const tzValue = profile?.timezone || profile?.fp?.timezone || null
    if (profile && tzValue === null) {
      checks.push({
        id: 'timezone_country',
        level: 'pass',
        message: '时区已设为自动跟随出口 IP',
      })
    } else {
      const tzCheck = matchesTimezone(exitCountry, tzValue)
      if (tzCheck.status === 'mismatch') {
        checks.push({
          id: 'timezone_country',
          level: 'warn',
          message: `时区不一致：出口国家 ${exitCountry} 与环境时区 ${tzCheck.actual} 不匹配`,
        })
        remediation.push(`将浏览器环境时区重置为跟随出口（预期 ${tzCheck.expected[0]}）`)
        score -= 20
        if (profile) alignable = true
      } else if (tzCheck.status === 'pass') {
        checks.push({
          id: 'timezone_country',
          level: 'pass',
          message: `时区与代理出口一致 (${tzValue})`,
        })
      }
    }

    const langValue = resolveProfileLanguage(profile)
    if (profile && langValue === null) {
      checks.push({
        id: 'language_country',
        level: 'pass',
        message: '语言已设为自动跟随出口 IP',
      })
    } else {
      const langCheck = matchesLanguage(exitCountry, langValue)
      if (langCheck.status === 'mismatch') {
        checks.push({
          id: 'language_country',
          level: 'warn',
          message: `语言区域偏差：出口国家 ${exitCountry} 与语言 ${langCheck.actual} 不匹配`,
        })
        remediation.push(`将浏览器环境语言重置为跟随出口（预期 ${langCheck.expected[0]}）`)
        score -= 15
        if (profile) alignable = true
      } else if (langCheck.status === 'pass') {
        checks.push({
          id: 'language_country',
          level: 'pass',
          message: `语言配置与出口匹配 (${langValue})`,
        })
      }
    }

    ipPurity = classifyIpPurity({
      org: proxy.last_org || proxy.org || null,
      isp: proxy.last_isp || proxy.isp || null,
      asn: proxy.last_asn || proxy.asn || null,
      suggestedKind: proxy.suggested_kind || proxy.suggestedKind || null,
      notes: proxy.diagnose_notes || proxy.notes_list || null,
    })
    if (ipPurity.isDatacenter) {
      checks.push({
        id: 'ip_purity',
        level: 'warn',
        message: `检测到机房出口（${ipPurity.reason || 'datacenter'}），纯净度较低`,
      })
      remediation.push('建议切换至住宅或移动代理以降低平台风控风险')
      score -= 15
    } else if (ipPurity.kind === 'mobile' || ipPurity.kind === 'residential' || ipPurity.kind === 'residential_isp') {
      checks.push({
        id: 'ip_purity',
        level: 'pass',
        message: `出口纯净度良好 (${ipPurity.score})`,
      })
    }

    const myIps = new Set([exitIp, boundExitIp].filter(Boolean))
    const sharedPeers = accounts.filter((other) => {
      if (!other || other.id === account.id) return false
      if (other.status === 'archived') return false
      if (other.runtimeKind === 'device' || other.runtimeKind === 'official_api') return false
      if (other.platform !== account.platform) return false
      const otherProfile = other.profileId ? profiles.find((p) => p?.id === other.profileId) : null
      const otherProxyId = other.proxyId || otherProfile?.proxy_id || otherProfile?.proxy?.id || null
      const otherProxy = otherProxyId ? proxies.find((px) => px?.id === otherProxyId) : otherProfile?.proxy
      const otherBoundIp = typeof other.boundExitIp === 'string' && other.boundExitIp.trim() ? other.boundExitIp.trim() : null
      const otherLiveIp = typeof otherProxy?.last_ip === 'string' && otherProxy.last_ip.trim() ? otherProxy.last_ip.trim() : null
      if (proxyId && otherProxyId && otherProxyId === proxyId) return true
      if (otherLiveIp && myIps.has(otherLiveIp)) return true
      if (otherBoundIp && myIps.has(otherBoundIp)) return true
      return false
    })

    if (sharedPeers.length > 0) {
      checks.push({
        id: 'shared_exit_density',
        level: 'high',
        message: `同平台出口重叠：与 ${sharedPeers.map((p) => p.handle).join(', ')} 共享同一代理或出口 IP`,
      })
      remediation.push('为同平台多账号分别配置独立代理出口')
      score -= 45
    } else {
      checks.push({
        id: 'shared_exit_density',
        level: 'pass',
        message: '同平台出口唯一，未发现多号共享',
      })
    }
  }

  const hasHigh = checks.some((c) => c.level === 'high')
  const hasWarn = checks.some((c) => c.level === 'warn')
  const level = hasHigh ? 'high' : hasWarn ? 'warn' : 'pass'

  return {
    accountId: account.id,
    handle: account.handle,
    platform: account.platform,
    level,
    score: Math.max(0, Math.min(100, score)),
    profileId: profile?.id || null,
    proxyId: proxyId || null,
    exitIp,
    exitCountry: exitCountry || null,
    ipPurity,
    alignable,
    strictExitIpLock: strictLock,
    boundExitIp,
    checks,
    remediation,
  }
}

export function evaluateMatrixConsistency({ accounts = [], profiles = [], proxies = [], devices = [], hostPlatform = process.platform }) {
  const results = accounts.map((account) =>
    evaluateAccountConsistency({ account, accounts, profiles, proxies, devices, hostPlatform }),
  )

  const clusterMap = new Map()
  for (const res of results) {
    const acc = accounts.find((a) => a && a.id === res.accountId)
    if (!acc || acc.status === 'archived' || acc.runtimeKind === 'device' || acc.runtimeKind === 'official_api') continue
    const keys = new Set([res.exitIp, res.boundExitIp].filter(Boolean))
    if (keys.size === 0 && res.proxyId) keys.add(`proxy:${res.proxyId}`)
    for (const sharedKey of keys) {
      const clusterId = `${res.platform}::${sharedKey}`
      let cluster = clusterMap.get(clusterId)
      if (!cluster) {
        cluster = {
          id: clusterId,
          platform: res.platform,
          exitKey: sharedKey,
          accounts: [],
        }
        clusterMap.set(clusterId, cluster)
      }
      if (!cluster.accounts.some((item) => item.accountId === res.accountId)) {
        cluster.accounts.push({ accountId: res.accountId, handle: res.handle })
      }
    }
  }
  const collisionClusters = [...clusterMap.values()].filter((c) => c.accounts.length >= 2)

  const summary = {
    total: results.length,
    pass: results.filter((r) => r.level === 'pass').length,
    warn: results.filter((r) => r.level === 'warn').length,
    high: results.filter((r) => r.level === 'high').length,
    datacenterCount: results.filter((r) => r.ipPurity?.isDatacenter).length,
    lockedCount: results.filter((r) => r.strictExitIpLock).length,
    driftCount: results.filter((r) => r.checks.some((c) => c.id === 'exit_ip_drift_lock' && c.level === 'high')).length,
    alignableCount: results.filter((r) => r.alignable).length,
  }
  return { summary, results, collisionClusters }
}
