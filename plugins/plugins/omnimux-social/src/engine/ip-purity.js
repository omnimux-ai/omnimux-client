const DATACENTER_KEYWORDS = [
  'amazon', 'aws', 'ec2', 'google cloud', 'gcp', 'microsoft', 'azure',
  'digitalocean', 'vultr', 'choopa', 'linode', 'akamai connected', 'hetzner',
  'ovh', 'scaleway', 'online sas', 'alibaba', 'aliyun', 'tencent cloud',
  'huawei cloud', 'oracle cloud', 'cloudflare', 'fastly', 'leaseweb',
  'contabo', 'ionos', '1&1', 'hostinger', 'kamatera', 'upcloud', 'rackspace',
  'datacamp', 'm247', 'cogent', 'serverius', 'psychz', 'quadranet',
  'zenlayer', 'packet', 'equinix metal', 'colocrossing', 'frantech', 'buyvm',
  'dedipath', 'softlayer', 'ibm cloud', 'hosting', 'datacenter', 'data center',
  'vps', 'server provider', 'colocation', 'cloud',
]

const MOBILE_KEYWORDS = [
  'mobile', 'wireless', 'cellular', 'telecom mobile', 't-mobile', 'verizon wireless',
  'at&t mobility', 'vodafone', 'softbank', 'docomo', 'kddi', 'china mobile',
  'china unicom', 'chinamobile', '4g', '5g', 'lte', 'carrier',
]

const RESIDENTIAL_ISP_KEYWORDS = [
  'comcast', 'xfinity', 'charter', 'spectrum', 'cox communications', 'verizon fios',
  'at&t internet', 'centurylink', 'frontier', 'bt broadband', 'british telecom',
  'virgin media', 'sky broadband', 'deutsche telekom', 'orange s.a', 'free sas',
  'telefonica', 'ntt communications', 'ocn', 'jcom', 'kt corp', 'sk broadband',
  'lg uplus', 'singtel', 'starhub', 'rogers', 'bell canada', 'telus', 'telstra',
  'optus', 'china telecom', 'residential', 'broadband', 'fiber', 'cable',
]

function matchesAny(haystack, keywords) {
  return keywords.some((kw) => haystack.includes(kw))
}

/**
 * Zero-network ASN/ISP exit purity classification from proxy probe metadata.
 * @param {{ org?: string|null, isp?: string|null, asn?: string|null, suggestedKind?: string|null, notes?: string[]|string|null }} input
 */
export function classifyIpPurity({ org = null, isp = null, asn = null, suggestedKind = null, notes = null } = {}) {
  const noteList = Array.isArray(notes) ? notes.map((n) => String(n || '').toLowerCase()) : notes ? [String(notes).toLowerCase()] : []
  const hay = [org, isp, asn].filter(Boolean).map((v) => String(v).toLowerCase()).join(' ')
  const hint = typeof suggestedKind === 'string' ? suggestedKind.trim().toLowerCase() : ''

  if (noteList.some((n) => n.includes('datacenter')) || hint === 'datacenter' || hint === 'hosting') {
    return {
      kind: 'datacenter',
      score: 34,
      isDatacenter: true,
      reason: org || isp || asn || 'datacenter_exit',
    }
  }
  if (hint === 'mobile') {
    return { kind: 'mobile', score: 94, isDatacenter: false, reason: org || isp || 'mobile' }
  }
  if (hint === 'residential') {
    return { kind: 'residential', score: 92, isDatacenter: false, reason: org || isp || 'residential' }
  }
  if (!hay) {
    return { kind: 'unknown', score: 62, isDatacenter: false, reason: null }
  }
  if (matchesAny(hay, DATACENTER_KEYWORDS)) {
    return {
      kind: 'datacenter',
      score: 34,
      isDatacenter: true,
      reason: org || isp || asn,
    }
  }
  if (matchesAny(hay, MOBILE_KEYWORDS)) {
    return { kind: 'mobile', score: 94, isDatacenter: false, reason: org || isp || asn }
  }
  if (matchesAny(hay, RESIDENTIAL_ISP_KEYWORDS)) {
    return { kind: 'residential_isp', score: 84, isDatacenter: false, reason: org || isp || asn }
  }
  return { kind: 'unknown', score: 62, isDatacenter: false, reason: org || isp || asn }
}

/**
 * Evaluate exit-IP sharing across active browser accounts (both live proxy IPs and pinned `boundExitIp`)
 * and across proxy pool records before binding or after probing.
 */
export function evaluateExitIpUsage({
  exitIp,
  proxyId = null,
  accounts = [],
  profiles = [],
  proxies = [],
  excludeAccountId = null,
  excludeProfileId = null,
  platform = null,
} = {}) {
  const cleanIp = typeof exitIp === 'string' && exitIp.trim() ? exitIp.trim() : null
  const cleanProxyId = typeof proxyId === 'string' && proxyId.trim() ? proxyId.trim() : null
  if (!cleanIp && !cleanProxyId) {
    return {
      exitIp: null,
      used: false,
      samePlatformConflict: false,
      accountCount: 0,
      samePlatformCount: 0,
      accounts: [],
      proxyCount: 0,
    }
  }

  const profileById = new Map(profiles.filter(Boolean).map((p) => [p.id, p]))
  const proxyById = new Map(proxies.filter(Boolean).map((p) => [p.id, p]))

  const matchingAccounts = []
  for (const acc of accounts) {
    if (!acc || acc.status === 'archived' || acc.runtimeKind === 'device') continue
    if (excludeAccountId && acc.id === excludeAccountId) continue
    if (excludeProfileId && acc.profileId === excludeProfileId) continue
    const profile = acc.profileId ? profileById.get(acc.profileId) || null : null
    const accProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    const accProxy = accProxyId ? proxyById.get(accProxyId) || profile?.proxy || null : profile?.proxy || null
    const accLiveIp = typeof accProxy?.last_ip === 'string' && accProxy.last_ip.trim() ? accProxy.last_ip.trim() : null
    const accBoundIp = typeof acc.boundExitIp === 'string' && acc.boundExitIp.trim() ? acc.boundExitIp.trim() : null

    const ipMatch = Boolean(cleanIp && (accLiveIp === cleanIp || accBoundIp === cleanIp))
    const proxyMatch = Boolean(cleanProxyId && accProxyId === cleanProxyId)
    if (ipMatch || proxyMatch) {
      matchingAccounts.push({
        accountId: acc.id,
        handle: acc.handle,
        platform: acc.platform,
        proxyId: accProxyId,
        matchedBy: ipMatch ? 'exit_ip' : 'proxy_id',
      })
    }
  }

  const samePlatformMatches = platform
    ? matchingAccounts.filter((a) => a.platform === platform)
    : (() => {
        const counts = new Map()
        for (const a of matchingAccounts) counts.set(a.platform, (counts.get(a.platform) || 0) + 1)
        return matchingAccounts.filter((a) => (counts.get(a.platform) || 0) >= 2)
      })()

  const proxyCount = cleanIp
    ? proxies.filter((px) => px && typeof px.last_ip === 'string' && px.last_ip.trim() === cleanIp).length
    : cleanProxyId
      ? proxies.filter((px) => px && px.id === cleanProxyId).length
      : 0

  return {
    exitIp: cleanIp,
    used: matchingAccounts.length > 0,
    samePlatformConflict: platform ? samePlatformMatches.length > 0 : samePlatformMatches.length >= 2,
    accountCount: matchingAccounts.length,
    samePlatformCount: samePlatformMatches.length,
    accounts: matchingAccounts,
    proxyCount,
  }
}
