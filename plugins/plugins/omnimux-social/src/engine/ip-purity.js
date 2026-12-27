const DATACENTER_PATTERNS = [
  /\bamazon\b/, /\baws\b/, /\bec2\b/, /\bgoogle cloud\b/, /\bgcp\b/, /\bmicrosoft\b/, /\bazure\b/,
  /\bdigitalocean\b/, /\bvultr\b/, /\bchoopa\b/, /\blinode\b/, /\bakamai connected\b/, /\bhetzner\b/,
  /\bovh\b/, /\bscaleway\b/, /\bonline sas\b/, /\balibaba\b/, /\baliyun\b/, /\btencent cloud\b/,
  /\bhuawei cloud\b/, /\boracle cloud\b/, /\bcloudflare\b/, /\bfastly\b/, /\bleaseweb\b/,
  /\bcontabo\b/, /\bionos\b/, /\bhostinger\b/, /\bkamatera\b/, /\bupcloud\b/, /\brackspace\b/,
  /\bdatacamp\b/, /\bm247\b/, /\bcogent\b/, /\bserverius\b/, /\bpsychz\b/, /\bquadranet\b/,
  /\bzenlayer\b/, /\bequinix metal\b/, /\bcolocrossing\b/, /\bfrantech\b/, /\bbuyvm\b/,
  /\bdedipath\b/, /\bsoftlayer\b/, /\bibm cloud\b/, /\bhosting\b/, /\bdatacenter\b/, /\bdata center\b/,
  /\bvps\b/, /\bserver provider\b/, /\bcolocation\b/, /\bcloud\b/, /1&1/,
]

const MOBILE_PATTERNS = [
  /\bmobile\b/, /\bwireless\b/, /\bcellular\b/, /\bt-mobile\b/, /\bverizon wireless\b/,
  /\bat&t mobility\b/, /\bvodafone\b/, /\bsoftbank\b/, /\bdocomo\b/, /\bkddi\b/,
  /\bchina mobile\b/, /\bchina unicom\b/, /\bchinamobile\b/, /\b4g\b/, /\b5g\b/, /\blte\b/, /\bcarrier\b/,
]

const RESIDENTIAL_ISP_PATTERNS = [
  /\bcomcast\b/, /\bxfinity\b/, /\bcharter\b/, /\bspectrum\b/, /\bcox communications\b/,
  /\bverizon fios\b/, /\bat&t internet\b/, /\bcenturylink\b/, /\bfrontier\b/, /\bbt broadband\b/,
  /\bbritish telecom\b/, /\bvirgin media\b/, /\bsky broadband\b/, /\bdeutsche telekom\b/,
  /\borange s\.?a\b/, /\bfree sas\b/, /\btelefonica\b/, /\bntt communications\b/, /\bocn\b/,
  /\bjcom\b/, /\bkt corp\b/, /\bsk broadband\b/, /\blg uplus\b/, /\bsingtel\b/, /\bstarhub\b/,
  /\brogers\b/, /\bbell canada\b/, /\btelus\b/, /\btelstra\b/, /\boptus\b/, /\bchina telecom\b/,
  /\bresidential\b/, /\bbroadband\b/, /\bfiber\b/, /\bcable\b/,
]

function matchesAny(haystack, patterns) {
  return patterns.some((re) => re.test(haystack))
}

/**
 * Zero-network ASN/ISP exit purity classification from proxy probe metadata.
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
  if (hay && matchesAny(hay, DATACENTER_PATTERNS)) {
    return {
      kind: 'datacenter',
      score: 34,
      isDatacenter: true,
      reason: org || isp || asn,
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
  if (matchesAny(hay, MOBILE_PATTERNS)) {
    return { kind: 'mobile', score: 94, isDatacenter: false, reason: org || isp || asn }
  }
  if (matchesAny(hay, RESIDENTIAL_ISP_PATTERNS)) {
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
