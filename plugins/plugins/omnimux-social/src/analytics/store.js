import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'
import { sanitizeSafeHttpUrl } from '../redact.js'

export const MAX_WORK_HISTORY_POINTS = 60

const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)

function toMetricIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return null
  return Math.trunc(num)
}

function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? Math.trunc(value) : Math.trunc(value * 1000)
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value.trim())
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum > 1e12 ? Math.trunc(asNum) : Math.trunc(asNum * 1000)
    }
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function localYmd(nowMs) {
  const d = new Date(nowMs)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function defaultWorksDoc() {
  return {
    version: 1,
    lastSync: {
      lastSyncedAt: null,
      source: 'local_browser',
      accountsSynced: 0,
      lastError: null,
    },
    accountStates: {},
    works: [],
  }
}

function defaultSnapshotsDoc() {
  return {
    version: 1,
    snapshots: [],
  }
}

function normalizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const atMs = toTimestampMs(entry.at)
  if (!atMs) return null
  const at = new Date(atMs).toISOString()
  const date = typeof entry.date === 'string' && entry.date.trim() ? entry.date.trim() : localYmd(atMs)
  return {
    at,
    date,
    views: toMetricIntOrNull(entry.views),
    likes: toMetricIntOrNull(entry.likes),
    comments: toMetricIntOrNull(entry.comments),
    shares: toMetricIntOrNull(entry.shares),
    collects: toMetricIntOrNull(entry.collects),
  }
}

function normalizeHistoryList(rawHistory) {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return []
  const cleaned = rawHistory.map(normalizeHistoryEntry).filter(Boolean)
  cleaned.sort((a, b) => a.at.localeCompare(b.at))
  return cleaned.slice(-MAX_WORK_HISTORY_POINTS)
}

function normalizeWorkRecord({ accountId, platform, raw = {}, fetchedAtIso }) {
  const itemId = String(raw.itemId || raw.id || '').trim()
  if (!itemId) return null
  const publishedAtMs = toTimestampMs(raw.publishedAtMs ?? raw.publishedAt ?? raw.createTime)
  const publishedAt = publishedAtMs ? new Date(publishedAtMs).toISOString() : null
  return {
    id: `${accountId}::${itemId}`,
    accountId: String(accountId),
    platform,
    itemId,
    title: String(raw.title || raw.desc || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    mediaType: raw.mediaType === 'image' || raw.mediaType === 'images' ? 'image' : raw.mediaType === 'text' ? 'text' : 'video',
    url: sanitizeSafeHttpUrl(raw.url),
    coverUrl: sanitizeSafeHttpUrl(raw.coverUrl),
    publishedAt,
    publishedAtMs,
    viewCount: toMetricIntOrNull(raw.viewCount ?? raw.playCount ?? raw.views),
    likeCount: toMetricIntOrNull(raw.likeCount ?? raw.likes),
    commentCount: toMetricIntOrNull(raw.commentCount ?? raw.comments),
    shareCount: toMetricIntOrNull(raw.shareCount ?? raw.shares),
    collectCount: toMetricIntOrNull(raw.collectCount ?? raw.collects),
    fetchedAt: fetchedAtIso,
  }
}

/**
 * Atomic JSON store for locally collected social works (`analytics-works.json`)
 * and daily follower/engagement snapshots (`analytics-snapshots.json`).
 */
export function createAnalyticsStore({ paths, now = () => Date.now(), logger }) {
  const worksFile = paths.analyticsWorksFile
  const snapshotsFile = paths.analyticsSnapshotsFile
  let writeChain = Promise.resolve()

  function serialize(fn) {
    const next = writeChain.then(fn, fn)
    writeChain = next.catch(() => {})
    return next
  }

  async function readWorksDoc() {
    const raw = await readJsonFile(worksFile, null)
    if (!raw || typeof raw !== 'object') return defaultWorksDoc()
    return {
      version: 1,
      lastSync: raw.lastSync && typeof raw.lastSync === 'object' ? { ...defaultWorksDoc().lastSync, ...raw.lastSync } : defaultWorksDoc().lastSync,
      accountStates: raw.accountStates && typeof raw.accountStates === 'object' ? { ...raw.accountStates } : {},
      works: Array.isArray(raw.works)
        ? raw.works.map((w) => (
          w && typeof w === 'object'
            ? {
                ...w,
                url: sanitizeSafeHttpUrl(w.url),
                coverUrl: sanitizeSafeHttpUrl(w.coverUrl),
                history: normalizeHistoryList(w.history),
              }
            : w
        ))
        : [],
    }
  }

  async function readSnapshotsDoc() {
    const raw = await readJsonFile(snapshotsFile, null)
    if (!raw || typeof raw !== 'object') return defaultSnapshotsDoc()
    return {
      version: 1,
      snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
    }
  }

  function cleanPlatformOrAll(platform) {
    if (!platform || platform === 'all') return 'all'
    const mapped = normalizePlatformId(platform)
    if (!mapped || !PLATFORM_SET.has(mapped)) {
      throw new SocialError('invalid-input', `Unsupported analytics platform "${platform}"`)
    }
    return mapped
  }

  async function recordAccountSync({
    account,
    status = 'ok',
    source = 'local_browser',
    reasonCode = null,
    message = null,
    profileStats = null,
    items = [],
  } = {}) {
    if (!account?.id) throw new SocialError('invalid-input', 'account with id is required')
    const platform = normalizePlatformId(account.platform)
    if (!PLATFORM_SET.has(platform)) {
      throw new SocialError('invalid-input', `Unsupported platform "${account.platform}"`)
    }

    return serialize(async () => {
      const nowMs = now()
      const nowIso = new Date(nowMs).toISOString()
      const worksDoc = await readWorksDoc()
      const snapshotsDoc = await readSnapshotsDoc()

      const existingById = new Map()
      for (const item of worksDoc.works) {
        if (item?.id) existingById.set(item.id, item)
      }

      let upserted = 0
      let added = 0
      for (const raw of items || []) {
        const normalized = normalizeWorkRecord({
          accountId: account.id,
          platform,
          raw,
          fetchedAtIso: nowIso,
        })
        if (!normalized) continue
        const prev = existingById.get(normalized.id)
        if (!prev) {
          added += 1
        }
        const nextViewCount = normalized.viewCount ?? prev?.viewCount ?? null
        const nextLikeCount = normalized.likeCount ?? prev?.likeCount ?? null
        const nextCommentCount = normalized.commentCount ?? prev?.commentCount ?? null
        const nextShareCount = normalized.shareCount ?? prev?.shareCount ?? null
        const nextCollectCount = normalized.collectCount ?? prev?.collectCount ?? null
        const prevHistory = normalizeHistoryList(prev?.history)
        const hasAnyMetric = [nextViewCount, nextLikeCount, nextCommentCount, nextShareCount, nextCollectCount].some((v) => v != null)
        let nextHistory = prevHistory
        if (hasAnyMetric) {
          const point = {
            at: nowIso,
            date: localYmd(nowMs),
            views: nextViewCount,
            likes: nextLikeCount,
            comments: nextCommentCount,
            shares: nextShareCount,
            collects: nextCollectCount,
          }
          const last = prevHistory[prevHistory.length - 1]
          if (
            last &&
            last.date === point.date &&
            last.views === point.views &&
            last.likes === point.likes &&
            last.comments === point.comments &&
            last.shares === point.shares &&
            last.collects === point.collects
          ) {
            nextHistory = [...prevHistory.slice(0, -1), point]
          } else {
            nextHistory = [...prevHistory, point].slice(-MAX_WORK_HISTORY_POINTS)
          }
        }
        existingById.set(normalized.id, {
          ...(prev || {}),
          ...normalized,
          // Keep previously discovered publishedAt / title / url / coverUrl if latest pass missed them
          title: normalized.title || prev?.title || '',
          url: normalized.url || prev?.url || null,
          coverUrl: normalized.coverUrl || prev?.coverUrl || null,
          publishedAt: normalized.publishedAt || prev?.publishedAt || null,
          publishedAtMs: normalized.publishedAtMs ?? prev?.publishedAtMs ?? null,
          viewCount: nextViewCount,
          likeCount: nextLikeCount,
          commentCount: nextCommentCount,
          shareCount: nextShareCount,
          collectCount: nextCollectCount,
          history: nextHistory,
        })
        upserted += 1
      }

      const nextWorks = [...existingById.values()]
      const accountWorks = nextWorks.filter((w) => w.accountId === account.id)
      const prevState = worksDoc.accountStates[account.id] || {}
      const cleanProfileStats = profileStats
        ? {
            followerCount: toMetricIntOrNull(profileStats.followerCount) ?? prevState?.profileStats?.followerCount ?? null,
            followingCount: toMetricIntOrNull(profileStats.followingCount) ?? prevState?.profileStats?.followingCount ?? null,
            totalLikes: toMetricIntOrNull(profileStats.totalLikes) ?? prevState?.profileStats?.totalLikes ?? null,
            worksCount: toMetricIntOrNull(profileStats.worksCount) ?? prevState?.profileStats?.worksCount ?? (accountWorks.length || null),
          }
        : prevState.profileStats || null

      worksDoc.accountStates[account.id] = {
        accountId: account.id,
        platform,
        handle: account.handle || prevState.handle || '',
        displayName: account.displayName || prevState.displayName || '',
        status,
        source,
        reasonCode: reasonCode || null,
        lastSyncedAt: status === 'ok' ? nowIso : (prevState.lastSyncedAt || null),
        lastAttemptAt: nowIso,
        lastError: status === 'ok' ? null : (message || reasonCode || 'sync-failed'),
        profileStats: cleanProfileStats,
      }
      worksDoc.works = nextWorks
      worksDoc.lastSync = {
        lastSyncedAt: nowMs,
        source,
        accountsSynced: Object.values(worksDoc.accountStates).filter((s) => s.status === 'ok').length,
        lastError: status === 'ok' ? null : (message || reasonCode || null),
      }

      await writeJsonFileAtomic(worksFile, worksDoc, 0o600)

      if (status === 'ok' || upserted > 0 || cleanProfileStats?.followerCount != null) {
        const day = localYmd(nowMs)
        const sumField = (field) => {
          const vals = accountWorks.map((w) => w[field]).filter((v) => v != null)
          if (vals.length === 0) return null
          return vals.reduce((acc, v) => acc + v, 0)
        }
        const totalView = sumField('viewCount')
        const totalLike = sumField('likeCount') ?? cleanProfileStats?.totalLikes ?? null
        const totalComment = sumField('commentCount')
        const totalShare = sumField('shareCount')
        const totalCollect = sumField('collectCount')

        const idx = snapshotsDoc.snapshots.findIndex((s) => s.accountId === account.id && s.date === day)
        const existingSnap = idx >= 0 ? snapshotsDoc.snapshots[idx] : null
        const entry = {
          accountId: account.id,
          platform,
          date: day,
          followerCount: cleanProfileStats?.followerCount ?? existingSnap?.followerCount ?? null,
          followingCount: cleanProfileStats?.followingCount ?? existingSnap?.followingCount ?? null,
          worksCount: cleanProfileStats?.worksCount ?? (accountWorks.length || existingSnap?.worksCount || 0),
          totalView: totalView ?? existingSnap?.totalView ?? null,
          totalLike: totalLike ?? existingSnap?.totalLike ?? null,
          totalComment: totalComment ?? existingSnap?.totalComment ?? null,
          totalShare: totalShare ?? existingSnap?.totalShare ?? null,
          totalCollect: totalCollect ?? existingSnap?.totalCollect ?? null,
          updatedAt: nowIso,
        }
        if (idx >= 0) snapshotsDoc.snapshots[idx] = entry
        else snapshotsDoc.snapshots.push(entry)
        await writeJsonFileAtomic(snapshotsFile, snapshotsDoc, 0o600)
      }

      return { ok: status === 'ok', upserted, added, accountState: worksDoc.accountStates[account.id] }
    })
  }

  async function listWorks({ platform = 'all', accountId = 'all', search = '', limit = 500 } = {}) {
    const doc = await readWorksDoc()
    const plat = cleanPlatformOrAll(platform)
    const accFilter = accountId && accountId !== 'all' ? String(accountId) : null
    const q = String(search || '').trim().toLowerCase()
    const cap = Math.max(1, Math.min(2000, Number(limit) || 500))
    const rows = doc.works.filter((w) => {
      if (plat !== 'all' && w.platform !== plat) return false
      if (accFilter && w.accountId !== accFilter) return false
      if (q && !`${w.title || ''} ${w.platform} ${w.itemId}`.toLowerCase().includes(q)) return false
      return true
    })
    rows.sort((a, b) => (b.publishedAtMs || 0) - (a.publishedAtMs || 0))
    return rows.slice(0, cap)
  }

  async function listSnapshots({ platform = 'all', accountId = 'all', days = 90 } = {}) {
    const doc = await readSnapshotsDoc()
    const plat = cleanPlatformOrAll(platform)
    const accFilter = accountId && accountId !== 'all' ? String(accountId) : null
    const minDay = days > 0 ? localYmd(now() - (Math.max(1, Number(days)) - 1) * 86_400_000) : null
    return doc.snapshots
      .filter((s) => {
        if (plat !== 'all' && s.platform !== plat) return false
        if (accFilter && s.accountId !== accFilter) return false
        if (minDay && s.date < minDay) return false
        return true
      })
      .sort((a, b) => a.date.localeCompare(b.date))
  }

  async function readAll() {
    const [worksDoc, snapshotsDoc] = await Promise.all([readWorksDoc(), readSnapshotsDoc()])
    return {
      lastSync: worksDoc.lastSync,
      accountStates: worksDoc.accountStates,
      works: worksDoc.works,
      snapshots: snapshotsDoc.snapshots,
    }
  }

  async function deleteAccountData(accountId) {
    if (!accountId) return { ok: true, removedWorks: 0, removedSnapshots: 0 }
    return serialize(async () => {
      const worksDoc = await readWorksDoc()
      const snapshotsDoc = await readSnapshotsDoc()
      const beforeW = worksDoc.works.length
      worksDoc.works = worksDoc.works.filter((w) => w.accountId !== accountId)
      delete worksDoc.accountStates[accountId]
      const removedWorks = beforeW - worksDoc.works.length
      const beforeS = snapshotsDoc.snapshots.length
      snapshotsDoc.snapshots = snapshotsDoc.snapshots.filter((s) => s.accountId !== accountId)
      const removedSnapshots = beforeS - snapshotsDoc.snapshots.length
      if (removedWorks > 0 || beforeW !== worksDoc.works.length) {
        await writeJsonFileAtomic(worksFile, worksDoc, 0o600)
      } else {
        await writeJsonFileAtomic(worksFile, worksDoc, 0o600).catch((err) => {
          logger?.warn?.('omnimux-social: deleteAccountData works write warning', { error: err?.message })
        })
      }
      if (removedSnapshots > 0) {
        await writeJsonFileAtomic(snapshotsFile, snapshotsDoc, 0o600)
      }
      return { ok: true, removedWorks, removedSnapshots }
    })
  }

  async function getWorkHistory(workId) {
    const id = String(workId || '').trim()
    if (!id) throw new SocialError('invalid-input', 'workId is required')
    const doc = await readWorksDoc()
    const work = doc.works.find((w) => w.id === id)
    if (!work) return null
    return {
      work,
      history: normalizeHistoryList(work.history),
    }
  }

  return {
    recordAccountSync,
    listWorks,
    getWorkHistory,
    listSnapshots,
    readAll,
    deleteAccountData,
  }
}
