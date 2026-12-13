const COUNTRY_TIMEZONES = Object.freeze({
  US: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix', 'US/'],
  GB: ['Europe/London'],
  UK: ['Europe/London'],
  DE: ['Europe/Berlin'],
  FR: ['Europe/Paris'],
  JP: ['Asia/Tokyo'],
  KR: ['Asia/Seoul'],
  SG: ['Asia/Singapore'],
  CA: ['America/Toronto', 'America/Vancouver', 'America/Edmonton'],
  AU: ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Perth'],
  BR: ['America/Sao_Paulo'],
  ID: ['Asia/Jakarta'],
  TH: ['Asia/Bangkok'],
  VN: ['Asia/Ho_Chi_Minh', 'Asia/Saigon'],
  MY: ['Asia/Kuala_Lumpur'],
  PH: ['Asia/Manila'],
})

const COUNTRY_LANGUAGES = Object.freeze({
  US: ['en', 'en-us', 'es-us'],
  GB: ['en', 'en-gb'],
  UK: ['en', 'en-gb'],
  DE: ['de', 'de-de'],
  FR: ['fr', 'fr-fr'],
  JP: ['ja', 'ja-jp'],
  KR: ['ko', 'ko-kr'],
  SG: ['en', 'en-sg', 'zh-sg'],
  CA: ['en', 'en-ca', 'fr-ca'],
  AU: ['en', 'en-au'],
  BR: ['pt', 'pt-br'],
  ID: ['id', 'id-id'],
  TH: ['th', 'th-th'],
  VN: ['vi', 'vi-vn'],
  MY: ['ms', 'en-my', 'zh-my'],
  PH: ['en', 'en-ph', 'fil'],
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

/**
 * Pure static ConsistencyGuard checking account <-> profile/device <-> proxy/exit coherence
 * and same-platform shared exit IP or device collisions.
 */
export function evaluateAccountConsistency({ account, accounts = [], profiles = [], proxies = [], devices = [] }) {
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

  const checks = []
  const remediation = []
  let score = 100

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
  }

  if (!proxy) {
    checks.push({
      id: 'proxy_bound',
      level: 'warn',
      message: '未配置独立出口代理',
    })
    remediation.push('为账号或其浏览器环境分配独立代理节点并测活')
    score -= 20
  } else {
    const exitIp = proxy.last_ip || null
    const exitCountry = normalizeCountry(proxy.last_country)
    checks.push({
      id: 'proxy_bound',
      level: 'pass',
      message: `出口节点 ${proxy.name || proxy.host}${exitCountry ? ` (${exitCountry})` : ''}`,
    })

    const tzValue = profile?.timezone || profile?.fp?.timezone || null
    const tzCheck = matchesTimezone(exitCountry, tzValue)
    if (tzCheck.status === 'mismatch') {
      checks.push({
        id: 'timezone_country',
        level: 'warn',
        message: `时区不一致：出口国家 ${exitCountry} 与环境时区 ${tzCheck.actual} 不匹配`,
      })
      remediation.push(`将浏览器环境时区对齐至 ${tzCheck.expected[0]}`)
      score -= 20
    } else if (tzCheck.status === 'pass') {
      checks.push({
        id: 'timezone_country',
        level: 'pass',
        message: `时区与代理出口一致 (${tzValue})`,
      })
    }

    const langValue = profile?.language || profile?.locale || profile?.fp?.language || null
    const langCheck = matchesLanguage(exitCountry, langValue)
    if (langCheck.status === 'mismatch') {
      checks.push({
        id: 'language_country',
        level: 'warn',
        message: `语言区域偏差：出口国家 ${exitCountry} 与语言 ${langCheck.actual} 不匹配`,
      })
      remediation.push(`调整浏览器环境 Accept-Language 至 ${langCheck.expected[0]}`)
      score -= 15
    } else if (langCheck.status === 'pass') {
      checks.push({
        id: 'language_country',
        level: 'pass',
        message: `语言配置与出口匹配 (${langValue})`,
      })
    }

    const sharedPeers = accounts.filter((other) => {
      if (!other || other.id === account.id) return false
      if (other.status === 'archived') return false
      if (other.platform !== account.platform) return false
      const otherProfile = other.profileId ? profiles.find((p) => p?.id === other.profileId) : null
      const otherProxyId = other.proxyId || otherProfile?.proxy_id || otherProfile?.proxy?.id || null
      const otherProxy = otherProxyId ? proxies.find((px) => px?.id === otherProxyId) : otherProfile?.proxy
      if (proxyId && otherProxyId && otherProxyId === proxyId) return true
      if (exitIp && otherProxy?.last_ip && otherProxy.last_ip === exitIp) return true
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
    proxyId: proxy?.id || null,
    checks,
    remediation,
  }
}

export function evaluateMatrixConsistency({ accounts = [], profiles = [], proxies = [], devices = [] }) {
  const results = accounts.map((account) =>
    evaluateAccountConsistency({ account, accounts, profiles, proxies, devices }),
  )
  const summary = {
    total: results.length,
    pass: results.filter((r) => r.level === 'pass').length,
    warn: results.filter((r) => r.level === 'warn').length,
    high: results.filter((r) => r.level === 'high').length,
  }
  return { summary, results }
}
