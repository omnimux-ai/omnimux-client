import { getPlatformMeta, normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SUPPORTED_PLATFORMS } from '../constants.js'

const RANGE_DAYS = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 })

function sumNullable(values) {
  let seen = false
  let total = 0
  for (const v of values) {
    if (v == null || !Number.isFinite(Number(v))) continue
    seen = true
    total += Number(v)
  }
  return seen ? Math.trunc(total) : null
}

function calcWorkEngagement(work) {
  const likes = work.likeCount || 0
  const comments = work.commentCount || 0
  const shares = work.shareCount || 0
  const collects = work.collectCount || 0
  return likes + comments + shares + collects
}

function calcWorkEr(work) {
  if (!work.viewCount || work.viewCount <= 0) return null
  return calcWorkEngagement(work) / work.viewCount
}

function formatYmd(ms) {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function mondayWeekKey(ms) {
  const d = new Date(ms)
  const day = d.getDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  d.setHours(0, 0, 0, 0)
  return formatYmd(d.getTime())
}

function mondayDayIndex(ms) {
  const day = new Date(ms).getDay()
  return day === 0 ? 6 : day - 1
}

/**
 * Pure local dashboard aggregator across 10 platforms using locally captured browser works
 * and daily stat snapshots. Zero cloud login or fake historical points.
 */
export function buildAnalyticsDashboard({
  accounts = [],
  works = [],
  snapshots = [],
  accountStates = {},
  lastSync = null,
  query = {},
  now = () => Date.now(),
} = {}) {
  const nowMs = now()
  const timeRange = Object.hasOwn(RANGE_DAYS, query.timeRange) ? query.timeRange : '30d'
  const days = RANGE_DAYS[timeRange]
  const rawPlatform = typeof query.platform === 'string' && query.platform.trim() && query.platform !== 'all'
    ? normalizePlatformId(query.platform)
    : 'all'
  const accountFilter = typeof query.accountId === 'string' && query.accountId.trim() && query.accountId !== 'all'
    ? query.accountId.trim()
    : 'all'
  const searchQuery = String(query.searchQuery || query.search || '').trim().toLowerCase()

  const activeAccounts = accounts.filter((a) => a && a.status !== 'archived')
  const filteredAccounts = activeAccounts.filter((a) => {
    if (rawPlatform !== 'all' && a.platform !== rawPlatform) return false
    if (accountFilter !== 'all' && a.id !== accountFilter) return false
    return true
  })
  const filteredAccountIds = new Set(filteredAccounts.map((a) => a.id))
  const accountById = new Map(activeAccounts.map((a) => [a.id, a]))

  const cutoffMs = nowMs - days * 86_400_000
  const cutoffYmd = formatYmd(nowMs - (days - 1) * 86_400_000)

  const filteredWorks = works.filter((w) => {
    if (!w) return false
    if (rawPlatform !== 'all' && w.platform !== rawPlatform) return false
    if (accountFilter !== 'all' && w.accountId !== accountFilter) return false
    if (filteredAccounts.length > 0 && accountById.has(w.accountId) && !filteredAccountIds.has(w.accountId)) return false
    if (w.publishedAtMs != null && w.publishedAtMs < cutoffMs) return false
    if (searchQuery) {
      const acc = accountById.get(w.accountId)
      const hay = `${w.title || ''} ${w.platform} ${acc?.handle || ''} ${acc?.displayName || ''}`.toLowerCase()
      if (!hay.includes(searchQuery)) return false
    }
    return true
  })

  const filteredSnapshots = snapshots
    .filter((s) => {
      if (!s) return false
      if (rawPlatform !== 'all' && s.platform !== rawPlatform) return false
      if (accountFilter !== 'all' && s.accountId !== accountFilter) return false
      if (s.date < cutoffYmd) return false
      return true
    })
    .sort((a, b) => a.date.localeCompare(b.date))

  const reauthAccounts = activeAccounts.filter((acc) => {
    const st = accountStates[acc.id]
    return acc.loginState === 'needs_login' || acc.loginState === 'expired' || st?.status === 'needs_human_auth'
  })

  let emptyState = null
  if (activeAccounts.length === 0) {
    emptyState = {
      code: 'no_accounts',
      action: 'open_accounts',
      reauthCount: 0,
      reauthHandles: [],
    }
  } else if (works.length === 0 && snapshots.length === 0) {
    emptyState = {
      code: 'no_data',
      action: 'sync',
      reauthCount: reauthAccounts.length,
      reauthHandles: reauthAccounts.map((a) => a.handle),
    }
  } else if (reauthAccounts.length > 0) {
    emptyState = {
      code: 'partial_reauth',
      action: 'open_accounts',
      reauthCount: reauthAccounts.length,
      reauthHandles: reauthAccounts.map((a) => a.handle),
    }
  }

  // Follower evolution grouped cleanly by date x platform
  const datesSet = new Set(filteredSnapshots.map((s) => s.date))
  const dates = [...datesSet].sort()
  const snapByPlatformDate = new Map()
  for (const s of filteredSnapshots) {
    if (s.followerCount == null) continue
    const key = `${s.platform}::${s.date}`
    snapByPlatformDate.set(key, (snapByPlatformDate.get(key) || 0) + Number(s.followerCount))
  }

  const latestFollowerByAccount = new Map()
  for (const acc of filteredAccounts) {
    const st = accountStates[acc.id]
    const accSnaps = filteredSnapshots.filter((s) => s.accountId === acc.id && s.followerCount != null)
    const latestSnap = accSnaps.length > 0 ? accSnaps[accSnaps.length - 1] : null
    const count = latestSnap?.followerCount ?? st?.profileStats?.followerCount ?? acc.followerCount ?? null
    if (count != null) latestFollowerByAccount.set(acc.id, Number(count))
  }
  const totalFollowers = latestFollowerByAccount.size > 0
    ? [...latestFollowerByAccount.values()].reduce((acc, v) => acc + v, 0)
    : null

  let followerDiff = null
  if (dates.length >= 2) {
    const sumOnDate = (day) => {
      let sum = 0
      let hasAny = false
      for (const acc of filteredAccounts) {
        const hit = filteredSnapshots.find((s) => s.accountId === acc.id && s.date === day && s.followerCount != null)
        if (hit) {
          sum += Number(hit.followerCount)
          hasAny = true
        }
      }
      return hasAny ? sum : null
    }
    const firstTotal = sumOnDate(dates[0])
    const lastTotal = sumOnDate(dates[dates.length - 1])
    if (firstTotal != null && lastTotal != null) {
      followerDiff = lastTotal - firstTotal
    }
  }

  const totalViews = sumNullable(filteredWorks.map((w) => w.viewCount))
  const totalLikes = sumNullable(filteredWorks.map((w) => w.likeCount))
  const totalComments = sumNullable(filteredWorks.map((w) => w.commentCount))
  const totalShares = sumNullable(filteredWorks.map((w) => w.shareCount))
  const totalCollects = sumNullable(filteredWorks.map((w) => w.collectCount))

  const worksWithViews = filteredWorks.filter((w) => w.viewCount != null && w.viewCount > 0)
  const erDenominator = worksWithViews.reduce((s, w) => s + w.viewCount, 0)
  const erNumerator = worksWithViews.reduce((s, w) => s + calcWorkEngagement(w), 0)
  const engagementRate = erDenominator > 0 ? erNumerator / erDenominator : null

  const rankedForBest = [...filteredWorks].sort((a, b) => {
    const ae = a.viewCount ?? calcWorkEngagement(a)
    const be = b.viewCount ?? calcWorkEngagement(b)
    return be - ae
  })
  const topRaw = rankedForBest[0] || null
  const bestPost = topRaw
    ? {
        postId: topRaw.itemId,
        platform: topRaw.platform,
        title: topRaw.title || topRaw.itemId,
        views: topRaw.viewCount,
        likes: topRaw.likeCount,
        er: calcWorkEr(topRaw),
        publishedAt: topRaw.publishedAt,
        url: topRaw.url,
      }
    : null

  // Platform breakdown across platforms relevant to filtered scope
  const activePlatforms = new Set([
    ...filteredAccounts.map((a) => a.platform),
    ...filteredWorks.map((w) => w.platform),
  ])
  const orderedPlatforms = SUPPORTED_PLATFORMS.filter((p) => (
    rawPlatform !== 'all' ? p === rawPlatform : activePlatforms.has(p)
  ))

  const platformBreakdown = orderedPlatforms.map((platformId) => {
    const meta = getPlatformMeta(platformId)
    const pAccounts = filteredAccounts.filter((a) => a.platform === platformId)
    const pWorks = filteredWorks.filter((w) => w.platform === platformId)
    const pFollowers = sumNullable(pAccounts.map((a) => latestFollowerByAccount.get(a.id) ?? null))
    const pViews = sumNullable(pWorks.map((w) => w.viewCount))
    const pLikes = sumNullable(pWorks.map((w) => w.likeCount))
    const pComments = sumNullable(pWorks.map((w) => w.commentCount))
    const pShares = sumNullable(pWorks.map((w) => w.shareCount))
    const pCollects = sumNullable(pWorks.map((w) => w.collectCount))
    const pWorksViews = pWorks.filter((w) => w.viewCount != null && w.viewCount > 0)
    const pErDenom = pWorksViews.reduce((s, w) => s + w.viewCount, 0)
    const pErNum = pWorksViews.reduce((s, w) => s + calcWorkEngagement(w), 0)
    return {
      platform: platformId,
      label: meta.label || platformId,
      accountsCount: pAccounts.length,
      followersCount: pFollowers,
      postsCount: pWorks.length,
      views: pViews,
      likes: pLikes,
      comments: pComments,
      shares: pShares,
      collects: pCollects,
      er: pErDenom > 0 ? pErNum / pErDenom : null,
    }
  })

  // Basic charts (posts/likes per platform + posts over time)
  const grain = days <= 14 ? 'day' : 'week'
  const bucketMap = new Map()
  for (const w of filteredWorks) {
    if (!w.publishedAtMs) continue
    const key = grain === 'day' ? formatYmd(w.publishedAtMs) : mondayWeekKey(w.publishedAtMs)
    const cur = bucketMap.get(key) || { key, posts: 0, views: 0, likes: 0, comments: 0, shares: 0, collects: 0, erNum: 0, erDen: 0 }
    cur.posts += 1
    if (w.viewCount != null) cur.views += w.viewCount
    if (w.likeCount != null) cur.likes += w.likeCount
    if (w.commentCount != null) cur.comments += w.commentCount
    if (w.shareCount != null) cur.shares += w.shareCount
    if (w.collectCount != null) cur.collects += w.collectCount
    if (w.viewCount != null && w.viewCount > 0) {
      cur.erNum += calcWorkEngagement(w)
      cur.erDen += w.viewCount
    }
    bucketMap.set(key, cur)
  }
  const timeBuckets = [...bucketMap.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((b) => ({
      ...b,
      label: b.key.slice(5),
      er: b.erDen > 0 ? b.erNum / b.erDen : null,
    }))

  // 7x24 heatmap
  const cells = []
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ count: 0, engagement: 0 })))
  for (const w of filteredWorks) {
    if (!w.publishedAtMs) continue
    const d = mondayDayIndex(w.publishedAtMs)
    const h = new Date(w.publishedAtMs).getHours()
    grid[d][h].count += 1
    grid[d][h].engagement += calcWorkEngagement(w)
  }
  let maxScore = 0
  for (let d = 0; d < 7; d += 1) {
    for (let h = 0; h < 24; h += 1) {
      const score = grid[d][h].count > 0
        ? Math.max(grid[d][h].count, Math.round(grid[d][h].engagement / grid[d][h].count))
        : 0
      if (score > maxScore) maxScore = score
      cells.push({ day: d, hour: h, count: grid[d][h].count, engagement: grid[d][h].engagement, score })
    }
  }
  for (const cell of cells) {
    if (cell.score <= 0 || maxScore <= 0) cell.level = 0
    else cell.level = Math.min(4, Math.max(1, Math.ceil((cell.score / maxScore) * 4)))
  }
  const topSlots = [...cells]
    .filter((c) => c.count > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)

  // Follower evolution series per platform
  const followerSeries = orderedPlatforms
    .map((platformId) => {
      const values = dates.map((day) => snapByPlatformDate.get(`${platformId}::${day}`) ?? null)
      if (!values.some((v) => v !== null)) return null
      return {
        platform: platformId,
        label: getPlatformMeta(platformId).label || platformId,
        values,
      }
    })
    .filter(Boolean)

  // Top posts list
  const topPosts = filteredWorks.slice(0, 100).map((w) => {
    const acc = accountById.get(w.accountId)
    return {
      id: w.id,
      itemId: w.itemId,
      accountId: w.accountId,
      handle: acc?.handle || w.accountId,
      platform: w.platform,
      platformLabel: getPlatformMeta(w.platform).label || w.platform,
      title: w.title || w.itemId,
      mediaType: w.mediaType,
      url: w.url,
      publishedAt: w.publishedAt,
      publishedAtMs: w.publishedAtMs,
      views: w.viewCount,
      likes: w.likeCount,
      comments: w.commentCount,
      shares: w.shareCount,
      collects: w.collectCount,
      er: calcWorkEr(w),
    }
  })

  // Strategy: cadence vs ER and age decay
  const cadenceBuckets = {
    '1-2/wk': { posts: [], label: '1-2' },
    '3-5/wk': { posts: [], label: '3-5' },
    '6+/wk': { posts: [], label: '6+' },
  }
  for (const b of bucketMap.values()) {
    const bucketKey = b.posts <= 2 ? '1-2/wk' : b.posts <= 5 ? '3-5/wk' : '6+/wk'
    if (b.erDen > 0) cadenceBuckets[bucketKey].posts.push(b.erNum / b.erDen)
  }
  const cadence = Object.entries(cadenceBuckets).map(([bracket, info]) => ({
    bracket,
    avgEr: info.posts.length > 0 ? info.posts.reduce((s, v) => s + v, 0) / info.posts.length : null,
    sampleWeeks: info.posts.length,
  }))

  const ageWindows = [
    { key: '<24h', minMs: 0, maxMs: 86_400_000 },
    { key: '1-3d', minMs: 86_400_000, maxMs: 3 * 86_400_000 },
    { key: '3-7d', minMs: 3 * 86_400_000, maxMs: 7 * 86_400_000 },
    { key: '7-30d', minMs: 7 * 86_400_000, maxMs: 30 * 86_400_000 },
    { key: '30d+', minMs: 30 * 86_400_000, maxMs: Number.POSITIVE_INFINITY },
  ]
  const decay = ageWindows.map((win) => {
    const inWin = filteredWorks.filter((w) => {
      if (!w.publishedAtMs) return false
      const age = Math.max(0, nowMs - w.publishedAtMs)
      return age >= win.minMs && age < win.maxMs
    })
    return {
      bucket: win.key,
      postsCount: inWin.length,
      views: sumNullable(inWin.map((w) => w.viewCount)) ?? 0,
      engagement: inWin.reduce((s, w) => s + calcWorkEngagement(w), 0),
    }
  })

  return {
    meta: {
      schemaVersion: '2.0.0',
      source: 'local_browser',
      timeRange,
      platform: rawPlatform,
      accountId: accountFilter,
      boundAccountCount: activeAccounts.length,
      supportedPlatforms: [...SUPPORTED_PLATFORMS],
      filterAccounts: activeAccounts.map((a) => ({
        id: a.id,
        handle: a.handle,
        displayName: a.displayName,
        platform: a.platform,
        loginState: a.loginState,
      })),
    },
    syncStatus: {
      lastSyncedAt: lastSync?.lastSyncedAt || null,
      source: lastSync?.source || 'local_browser',
      accountsSynced: lastSync?.accountsSynced || 0,
      lastError: lastSync?.lastError || null,
      accountStates,
    },
    emptyState,
    kpi: {
      engagementRate: { value: engagementRate },
      totalViews: { value: totalViews },
      totalLikes: { value: totalLikes },
      totalFollowers: { value: totalFollowers },
      followerDiff: { value: followerDiff, snapshotDays: dates.length },
      postsCount: { value: filteredWorks.length },
      bestPost,
    },
    basicCharts: {
      postsPerPlatform: platformBreakdown.map((r) => ({ platform: r.platform, label: r.label, value: r.postsCount })),
      likesPerPlatform: platformBreakdown.map((r) => ({ platform: r.platform, label: r.label, value: r.likes })),
      postsOverTime: { grain, buckets: timeBuckets },
    },
    engagementOverTime: {
      grain,
      totals: {
        views: totalViews,
        likes: totalLikes,
        comments: totalComments,
        shares: totalShares,
        collects: totalCollects,
        er: engagementRate,
      },
      buckets: timeBuckets,
    },
    heatmap: {
      cells,
      topSlots,
      maxScore,
    },
    followerEvolution: {
      daysCount: dates.length,
      hasTrend: dates.length >= 2,
      dates,
      series: followerSeries,
    },
    platformBreakdown,
    topPosts,
    strategy: {
      cadence,
      decay,
    },
  }
}
