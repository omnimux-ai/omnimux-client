/**
 * Use-case orchestration for the rival-accounts module.
 *
 * This is where the pieces meet: identity parsing (import + dedup), one refresh
 * cycle under the cost contract, the post list, "add to session" payloads and
 * "convert to inspiration". Every dependency is injected, so the whole service
 * runs offline and the cost contract can be asserted from the outside.
 *
 * The refresh body lives here rather than in the scheduler: the scheduler owns
 * *when* a refresh runs, this owns *what* it does, and reading them side by side
 * is how the "exactly two cloud calls" rule stays auditable.
 */

import { existsSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { alignMediaExtension, downloadMedia, isKnownUnrenderableCover } from '../downloader.js'
import { isReviewedSocialMediaCdnHost } from '../url-policy.js'
import { DEFAULT_COVER_EXT, RIVAL_MEDIA_DIR_NAME } from './constants.js'
import { detectInputKind, parseRivalIdentity, rivalIdentityValue } from './rival-identity.js'
import { advanceMetrics, averageRecentViews, buildAccountProfile, computeAnalysis, computeMonitor } from './rival-analyze.js'
import { markPotential } from './rival-potential.js'
import { mergeAccountPosts, paginateFeed, sortFeedRows } from './rival-feed.js'
import { rivalMediaFilename, rivalMediaUrl, sanitizeId } from './rival-paths.js'
import { RivalRemoteError } from './rival-remote.js'
import { readBudgetOverrun } from './rival-accounts-store.js'
import {
  BUDGET_REASONS,
  CLIENT_POLL_INTERVAL_MS,
  CLOUD_RIVAL_PLATFORMS,
  IDENTITY_KINDS,
  LIMIT_CALLS_PER_ACCOUNT_CYCLE,
  POSTS_PER_REFRESH,
  REFRESH_INTERVAL_CHOICES,
  RIVAL_ERROR_CODES,
  RIVAL_LOCALE_KEYS,
} from './constants.js'

export class RivalServiceError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   * @param {{ reason?: string, detail?: unknown }} [meta]
   */
  constructor(code, message, status = 400, meta = {}) {
    super(message)
    this.name = 'RivalServiceError'
    this.code = code
    this.status = status
    this.reason = meta.reason
    this.detail = meta.detail
  }
}

const NON_IMAGE_MEDIA_EXT_RE = /\.(?:mp4|webm|mov|m4v|heic|heif)$/i

/** @param {unknown} value */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {number} nowMs
 * @param {number} hours
 * @returns {string | null}
 */
function nextRefreshAt(nowMs, hours) {
  if (!(hours > 0)) return null
  return new Date(nowMs + hours * 3_600_000).toISOString()
}

/**
 * Account ids the feed request asked for, in the order given.
 *
 * `undefined`, `''` and `'all'` all mean "every monitored account" — the client
 * omits the parameter in that case, and a hand-written request is allowed to
 * spell the default out. Duplicates collapse to the first occurrence, so a
 * repeated id cannot produce the same account twice in one feed.
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeRequestedIds(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',')
  const ids = []
  const seen = new Set()
  for (const entry of raw) {
    const id = typeof entry === 'string' ? entry.trim() : ''
    if (!id || id === 'all' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * @param {{
 *   store: any,
 *   remote: any,
 *   paths?: any,
 *   now?: () => number,
 *   fetcher?: typeof fetch,
 *   resolver?: Function,
 *   downloadMediaImpl?: typeof downloadMedia,
 *   importUrl?: (payload: { url: string, tags?: string[], auto_analyze?: boolean }) => Promise<any>,
 * }} deps
 */
export function createRivalAccountsService(deps) {
  const store = deps.store
  const remote = deps.remote
  const paths = deps.paths
  const fetcher = deps.fetcher
  const resolver = deps.resolver
  const downloadMediaImpl = typeof deps.downloadMediaImpl === 'function' ? deps.downloadMediaImpl : downloadMedia
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const importUrl = typeof deps.importUrl === 'function' ? deps.importUrl : null

  function isExternalHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim())
  }

  function resolveAccountMediaDir(accountId) {
    if (!paths?.mediaDir) return null
    const safeAccountId = sanitizeId(accountId)
    const baseRoot = paths?.inspiration?.mediaDir
      ? join(paths.inspiration.mediaDir, RIVAL_MEDIA_DIR_NAME)
      : (basename(paths.mediaDir) === RIVAL_MEDIA_DIR_NAME
        ? paths.mediaDir
        : join(paths.mediaDir, RIVAL_MEDIA_DIR_NAME))
    return join(baseRoot, safeAccountId)
  }

  function existingLocalMediaUrl(accountId, candidateUrl) {
    if (typeof candidateUrl !== 'string') return null
    const accountDir = resolveAccountMediaDir(accountId)
    if (!accountDir) return null
    const safeAccountId = sanitizeId(accountId)
    const prefix = `/omnimux/inspiration/local/media/${RIVAL_MEDIA_DIR_NAME}/${safeAccountId}/`
    if (!candidateUrl.startsWith(prefix)) return null
    const fileName = candidateUrl.slice(prefix.length).split('?')[0]
    if (!fileName || fileName.includes('/') || fileName.includes('..')) return null
    if (NON_IMAGE_MEDIA_EXT_RE.test(fileName)) return null
    return existsSync(join(accountDir, fileName)) ? candidateUrl : null
  }

  async function localizeMediaUrl(accountId, remoteUrl, prefix) {
    const targetDir = resolveAccountMediaDir(accountId)
    if (!targetDir || !isExternalHttpUrl(remoteUrl)) return remoteUrl
    try {
      const downloaded = await downloadMediaImpl(remoteUrl, targetDir, {
        prefix,
        ext: DEFAULT_COVER_EXT,
        fetcher,
        resolver,
        allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
      })
      if (downloaded) {
        const aligned = alignMediaExtension(downloaded)
        if (isKnownUnrenderableCover(aligned)) {
          try {
            unlinkSync(aligned)
          } catch (cleanupErr) {
            console.debug?.('[rival-accounts-service] cleanup unrenderable cover failed:', cleanupErr?.message || cleanupErr)
          }
          return remoteUrl
        }
        return `/omnimux/inspiration/local/media/${RIVAL_MEDIA_DIR_NAME}/${sanitizeId(accountId)}/${basename(aligned)}`
      }
    } catch (err) {
      console.warn(`[rival-accounts-service] localize ${prefix} failed, keeping remote URL:`, err?.message || err)
    }
    return remoteUrl
  }

  function canCollectPlatform(platform) {
    return typeof remote?.supportsPlatform === 'function'
      ? remote.supportsPlatform(platform)
      : CLOUD_RIVAL_PLATFORMS.includes(platform)
  }

  function isLocalSocial() {
    return typeof remote?.isLocalSocialActive === 'function' && remote.isLocalSocialActive()
  }

  function collectionSource() {
    return typeof remote?.collectionSource === 'function' ? remote.collectionSource() : 'cloud'
  }

  function supportedPlatforms() {
    return typeof remote?.supportedPlatforms === 'function' ? remote.supportedPlatforms() : [...CLOUD_RIVAL_PLATFORMS]
  }

  /**
   * One refresh cycle: `user` (call 1), then `posts` (call 2), then local
   * marking and aggregation. No other cloud access exists on this path.
   *
   * The per-cycle cost guard throws on a third call, so a future edit that
   * "just needs one more lookup" fails loudly here instead of quietly spending
   * quota.
   *
   * Two "nothing came back" answers are distinguished on purpose: the `user`
   * sentinel and the `posts` sentinel are `no-content` failures, while an empty
   * `posts` list is a successful refresh with no new rows — a brand-new account
   * must not be backed off into the terminal `error` state for having no posts.
   * @param {{ account: Record<string, any>, signal?: AbortSignal }} input
   */
  async function runCycle({ account, signal } = {}) {
    const assertNotAborted = () => {
      if (signal?.aborted) {
        const reason = signal.reason
        if (reason instanceof Error) throw reason
        const err = new Error('账号采集已取消')
        err.code = RIVAL_ERROR_CODES.CLOUD_ERROR
        throw err
      }
    }
    // 抖音/小红书可导入但云端没有采集能力：仅在当前激活的采集通道也不支持该平台时
    // 才直接终态失败，`callsUsed: 0` 让调用方看到这条路径没有花采集额度。
    if (!canCollectPlatform(account.platform)) {
      throw new RivalRemoteError(
        RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED,
        '该平台暂不支持自动刷新（云端采集未接入）',
        { callsUsed: 0 },
      )
    }
    const cycle = remote.createCycle({ account })
    const value = rivalIdentityValue(account)
    let user
    try {
      user = await cycle.fetchUser({
        platform: account.platform,
        value,
        handle: account.handle,
        profileUrl: account.profile_url,
      })
    } catch (err) {
      throw withCalls(err, cycle.calls())
    }
    if (user.status === 'empty') {
      throw new RivalRemoteError(RIVAL_ERROR_CODES.NO_CONTENT, '云端未返回该账号资料', { callsUsed: cycle.calls() })
    }
    if (user.status !== 'ok' || !isPlainObject(user.profile)) {
      throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, '云端账号资料格式无法识别，请稍后重试', { callsUsed: cycle.calls() })
    }
    let posts
    try {
      posts = await cycle.fetchPosts({
        platform: account.platform,
        value,
        handle: account.handle,
        profileUrl: account.profile_url,
      })
    } catch (err) {
      throw withCalls(err, cycle.calls())
    }
    // The cloud answered with its no-content sentinel: there is nothing to
    // store, so the cycle is a `no-content` failure (design §7.2). An empty
    // *list* is not this case — it is a successful refresh with no new rows.
    if (posts.status === 'no-content') {
      throw new RivalRemoteError(RIVAL_ERROR_CODES.NO_CONTENT, '云端未返回该账号的动态内容', { callsUsed: cycle.calls() })
    }
    if (posts.status !== 'ok' || !Array.isArray(posts.rows)) {
      throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, '云端作品数据格式无法识别，请稍后重试', { callsUsed: cycle.calls() })
    }
    const rows = (posts.rows || []).slice(0, POSTS_PER_REFRESH)
    const cfg = typeof store.readConfig === 'function'
      ? store.readConfig()
      : (typeof store.getConfig === 'function' ? store.getConfig() : null)
    const mediaCfg = cfg?.media_download || {}
    const shouldLocalizeCover = mediaCfg.cover !== false && Boolean(paths?.mediaDir)
    const shouldLocalizeAvatar = mediaCfg.avatar !== false && Boolean(paths?.mediaDir)
    const existingPostsByKey = new Map()
    const readPostsFn = typeof store.readPosts === 'function'
      ? () => store.readPosts(account.id)
      : (typeof store.listPosts === 'function' ? () => store.listPosts(account.id) : null)
    if (shouldLocalizeCover && readPostsFn) {
      try {
        const currentPosts = readPostsFn()
        for (const p of Array.isArray(currentPosts) ? currentPosts : (currentPosts?.items || [])) {
          if (!p || typeof p !== 'object') continue
          for (const rawKey of [p.id, p.external_id, p.post_id, p.url, p.source_url]) {
            const k = rawKey ? String(rawKey) : ''
            if (k && !existingPostsByKey.has(k)) existingPostsByKey.set(k, p)
          }
        }
      } catch (err) {
        console.debug?.('[rival-accounts-service] readPosts cache lookup skipped:', err?.message || err)
      }
    }

    const localizedRows = rows.map((row) => (row && typeof row === 'object' ? { ...row } : row))
    if (shouldLocalizeCover && localizedRows.length > 0) {
      let cursor = 0
      const localizeWorker = async () => {
        while (cursor < localizedRows.length) {
          if (signal?.aborted) return
          const idx = cursor
          cursor += 1
          const row = localizedRows[idx]
          if (!row || !isExternalHttpUrl(row.cover_url)) continue
          let existingMatch = null
          for (const rawKey of [row.id, row.external_id, row.post_id, row.url, row.source_url]) {
            const k = rawKey ? String(rawKey) : ''
            if (k && existingPostsByKey.has(k)) {
              existingMatch = existingPostsByKey.get(k)
              break
            }
          }
          const cachedLocal = existingMatch ? existingLocalMediaUrl(account.id, existingMatch.cover_url) : null
          if (cachedLocal) {
            row.cover_url = cachedLocal
            continue
          }
          row.cover_url = await localizeMediaUrl(account.id, row.cover_url, 'cover_')
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, localizedRows.length) }, () => localizeWorker()))
    }

    assertNotAborted()
    const marked = markPotential(localizedRows, { now: new Date(now()).toISOString() })
    const written = store.writePosts(account.id, marked, {
      platform: account.platform,
      externalId: value,
      fieldProbe: { ...user.field_probe, ...posts.field_probe },
    })
    const analysis = computeAnalysis(written.items, { now: new Date(now()).toISOString() })
    const profile = user.profile || {}
    let nextAvatarUrl = profile.avatar_url || account.avatar_url
    if (shouldLocalizeAvatar && isExternalHttpUrl(nextAvatarUrl)) {
      assertNotAborted()
      const cachedAvatar = existingLocalMediaUrl(account.id, account.avatar_url)
      nextAvatarUrl = cachedAvatar || await localizeMediaUrl(account.id, nextAvatarUrl, 'avatar_')
    }
    assertNotAborted()
    const nextIdentityKind = account.external_id_kind === 'handle-unverified'
      ? (IDENTITY_KINDS.includes('handle-verified') ? 'handle-verified' : account.external_id_kind)
      : account.external_id_kind
    return {
      ok: true,
      calls_used: cycle.calls(),
      accountPatch: {
        nickname: profile.nickname || account.nickname,
        avatar_url: nextAvatarUrl,
        bio: profile.bio || account.bio,
        followers: profile.followers ?? account.followers,
        posts_count: profile.posts_count ?? account.posts_count,
        external_id_kind: nextIdentityKind,
        external_id_canonical: profile.external_id_canonical || account.external_id_canonical,
        analysis,
        metrics: advanceMetrics(account, {
          followers: profile.followers ?? account.followers,
          posts_count: profile.posts_count ?? account.posts_count,
          avg_views_recent: averageRecentViews(written.items, 10),
        }),
      },
    }
  }

  /**
   * Attach the call count to an error on its way to the scheduler.
   * @param {unknown} err
   * @param {number} calls
   */
  function withCalls(err, calls) {
    const error = err instanceof Error ? err : new Error(String(err))
    if (typeof (/** @type {any} */ (error).calls_used) !== 'number') {
      /** @type {any} */ (error).calls_used = calls
    }
    if (error.code === undefined) {
      /** @type {any} */ (error).code = RIVAL_ERROR_CODES.CLOUD_ERROR
    }
    return error
  }

  // The scheduler is injected: it owns queueing, backoff and budget, while this
  // module owns what one refresh actually does (`runCycle` below).
  const scheduler = deps.scheduler

  /**
   * Classify a pasted URL for the import dialog (E3).
   *
   * The refusal is the *error*, not a field on the answer: the dialog shows an
   * `unknown` URL by rendering this error's `body.error`, so nothing about the
   * refusal needs to survive into a successful return value.
   * @param {unknown} url
   */
  function classifyInput(url) {
    const result = detectInputKind(url)
    if (result.kind === 'unknown') {
      throw new RivalServiceError(RIVAL_ERROR_CODES.UNRECOGNIZED_URL, '无法识别的链接，请输入社媒主页或内容链接', 400)
    }
    return {
      kind: result.kind,
      platform: result.platform,
      ...(result.identity ? { external_id: result.identity.external_id } : {}),
      ...(result.identity ? { handle: result.identity.handle } : {}),
    }
  }

  /**
   * Import an account (E2).
   *
   * The row is stored before any cloud call, so a cloud failure never loses the
   * record the user just created. A duplicate answers `existing: true` without
   * touching the cloud at all (requirement 2).
   * @param {{ url?: string, tags?: string[], background?: boolean, force?: boolean }} args
   */
  async function importAccount(args = {}) {
    const identity = parseRivalIdentity(args.url)
    if (!identity) {
      throw new RivalServiceError(
        RIVAL_ERROR_CODES.IDENTITY_UNRESOLVED,
        '未能从该链接解析出账号身份，请使用账号主页链接',
        422,
      )
    }
    const existing = store.findAccount(identity.platform, identity.external_id)
    if (existing) {
      const hasPosts = store.readPosts(existing.id).length > 0
      if (args.force === true && !hasPosts) {
        if (!canCollectPlatform(existing.platform)) {
          return { account: markUnsupported(existing), existing: true, is_duplicate: true, job: null }
        }
        const queued = scheduler.enqueue({ account_id: existing.id, mode: 'first' })
        return { account: existing, existing: true, is_duplicate: true, job: queued.queued ? 'running' : queued.status }
      }
      return { account: existing, existing: true, is_duplicate: true, job: null }
    }
    const account = store.addAccount({
      platform: identity.platform,
      external_id: identity.external_id,
      external_id_kind: identity.external_id_kind,
      handle: identity.handle,
      profile_url: identity.profile_url,
      tags: Array.isArray(args.tags) ? args.tags : [],
      refresh_interval_hours: store.readConfig().refresh_interval_hours,
      refresh_state: 'idle',
      next_auto_refresh_at: new Date(now()).toISOString(),
    })
    if (args.background === false) return { account, existing: false, is_duplicate: false, job: null }
    // A platform the cloud cannot collect never gets a cycle: enqueueing one
    // reserves two cloud calls for a run that throws before its first call, and
    // the day's allowance is a cap on attempts, not on real traffic. The row is
    // parked in the same terminal state the failed cycle would have produced,
    // so the account list reads the same while the budget stays untouched.
    if (!canCollectPlatform(identity.platform)) {
      return { account: markUnsupported(account), existing: false, is_duplicate: false, job: null }
    }
    const queued = scheduler.enqueue({ account_id: account.id, mode: 'first' })
    if (queued.status === 'budget') {
      return { account: store.getAccount(account.id) || account, existing: false, is_duplicate: false, job: 'paused' }
    }
    return { account, existing: false, is_duplicate: false, job: queued.queued ? 'running' : queued.status }
  }

  /**
   * Park an account whose platform has no cloud collector.
   *
   * Writes exactly what `onFailure` writes for `PLATFORM_UNSUPPORTED`: a terminal
   * `error` row with no next attempt, so the tick cannot queue it again. The
   * message names the cloud, because that is the part that is missing — the
   * browser capture is a separate, user-driven channel.
   * @param {Record<string, any>} account
   * @returns {Record<string, any>}
   */
  function markUnsupported(account) {
    store.updateAccount(account.id, {
      refresh_state: 'error',
      consecutive_failures: (account.consecutive_failures || 0) + 1,
      error_code: RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED,
      error_message: '该平台暂不支持自动刷新（云端采集未接入）',
      last_refresh_at: new Date(now()).toISOString(),
      next_auto_refresh_at: null,
    })
    return store.getAccount(account.id) || account
  }

  /**
   * @param {string} id
   * @returns {Record<string, any>}
   */
  function requireAccount(id) {
    const account = store.getAccount(id)
    if (!account) throw new RivalServiceError(RIVAL_ERROR_CODES.ACCOUNT_NOT_FOUND, `对标账号不存在 (account not found): ${id}`, 404)
    return account
  }

  /**
   * @param {string} accountId
   * @param {string} postId
   * @returns {Record<string, any>}
   */

  /**
   * Mark a post as done (Issue #3114).
   *
   * @param {string} accountId
   * @param {string} postId
   * @param {{ now?: string }} [opts]
   * @returns {Record<string, any>}
   */
  function markPostDone(accountId, postId, opts = {}) {
    const post = requirePost(accountId, postId)
    if (post.done_at) {
      return { post_id: post.id, done_at: post.done_at }
    }
    const nowIso = typeof opts.now === 'string' ? opts.now : new Date(now()).toISOString()
    const updated = store.updatePost(accountId, postId, { done_at: nowIso })
    return { post_id: updated.id, done_at: updated.done_at }
  }

  /**
   * Unmark a post as done, reversing `markPostDone`.
   *
   * @param {string} accountId
   * @param {string} postId
   * @returns {Record<string, any>}
   */
  function unmarkPostDone(accountId, postId) {
    const post = requirePost(accountId, postId)
    if (!post.done_at) {
      return { post_id: post.id, done_at: null }
    }
    const updated = store.updatePost(accountId, postId, { done_at: null })
    return { post_id: updated.id, done_at: null }
  }

  function requirePost(accountId, postId) {
    requireAccount(accountId)
    const post = store.findPost(accountId, postId)
    if (!post) throw new RivalServiceError(RIVAL_ERROR_CODES.POST_NOT_FOUND, `对标帖子不存在 (post not found): ${postId}`, 404)
    return post
  }

  /**
   * The post list (E12), with the potential filter (requirement 6).
   * @param {string} accountId
   * @param {{ only_potential?: boolean | string, limit?: number | string, sort?: string }} [filter]
   */
  function listPosts(accountId, filter = {}) {
    const account = requireAccount(accountId)
    const cached = store.readPostsFile(accountId)
    const onlyPotential = filter.only_potential === true || filter.only_potential === '1' || filter.only_potential === 'true'
    let items = cached.items
    if (onlyPotential) items = items.filter((row) => row?.potential?.flagged)
    const sort = filter.sort === 'views' ? 'views' : 'posted_at'
    items = items.slice().sort((a, b) => {
      if (sort === 'views') {
        const left = typeof a?.stats?.views === 'number' ? a.stats.views : -1
        const right = typeof b?.stats?.views === 'number' ? b.stats.views : -1
        if (right !== left) return right - left
      }
      const left = Date.parse(String(a?.posted_at || ''))
      const right = Date.parse(String(b?.posted_at || ''))
      if (Number.isNaN(left) && Number.isNaN(right)) return 0
      if (Number.isNaN(left)) return 1
      if (Number.isNaN(right)) return -1
      return right - left
    })
    const limit = Number(filter.limit)
    const page = Number.isFinite(limit) && limit > 0 ? items.slice(0, limit) : items
    return { account, items: page, total: items.length, carry_over: cached.carry_over, field_probe: cached.field_probe }
  }

  /**
   * @param {string} accountId
   * @returns {{ account: Record<string, any>, analysis: Record<string, any>, monitor: Record<string, any> }}
   */
  function detail(accountId) {
    const account = requireAccount(accountId)
    const rows = store.readPosts(accountId)
    return {
      account,
      analysis: account.analysis?.computed_at ? account.analysis : computeAnalysis(rows, { now: new Date(now()).toISOString() }),
      monitor: computeMonitor(account),
      profile: buildAccountProfile(account, rows),
    }
  }

  /**
   * @param {string} accountId
   * @param {{ tags?: string[], refresh_interval_hours?: number }} patch
   */
  function patchAccount(accountId, patch = {}) {
    const account = requireAccount(accountId)
    const next = {}
    if (patch.tags !== undefined) {
      if (!Array.isArray(patch.tags)) {
        throw new RivalServiceError('invalid-tags', 'tags 必须是字符串数组', 400)
      }
      next.tags = patch.tags.filter((tag) => typeof tag === 'string' && tag)
    }
    if (patch.refresh_interval_hours !== undefined) {
      const hours = Number(patch.refresh_interval_hours)
      if (!REFRESH_INTERVAL_CHOICES.includes(hours)) {
        throw new RivalServiceError(
          RIVAL_ERROR_CODES.INVALID_INTERVAL,
          `刷新间隔必须是 ${REFRESH_INTERVAL_CHOICES.join(' / ')} 之一`,
          400,
        )
      }
      next.refresh_interval_hours = hours
      next.next_auto_refresh_at = nextRefreshAt(now(), hours)
      if (hours > 0 && account.refresh_state === 'paused') next.refresh_state = 'idle'
      if (hours > 0 && account.refresh_state === 'error' && account.error_code === RIVAL_ERROR_CODES.REFRESH_INTERRUPTED) {
        next.refresh_state = 'backoff'
      }
    }
    return store.updateAccount(accountId, next)
  }

  /**
   * @param {string} accountId
   */
  function removeAccount(accountId) {
    requireAccount(accountId)
    store.removeAccount(accountId)
    return { removed: true }
  }

  /**
   * @param {string} accountId
   * @param {{ manual?: boolean, allowBudgetOverrun?: boolean }} [opts]
   */
  function refreshAccount(accountId, opts = {}) {
    const allowBudgetOverrun = readBudgetOverrun(opts, { manual: opts.manual })
    requireAccount(accountId)
    const result = scheduler.refreshAccount(accountId, { manual: opts.manual !== false, allowBudgetOverrun })
    if (result.status === 'cooldown') {
      throw new RivalServiceError(RIVAL_ERROR_CODES.MANUAL_COOLDOWN, '手动刷新过于频繁，请稍后再试', 429, { reason: 'cooldown' })
    }
    if (result.status === 'budget') {
      // The reason names the ledger that refused: `account-daily-cap` for this
      // account's own allowance, `global-daily-cap` for the shared one. The UI
      // shows it verbatim, so a refusal is never silent.
      const snapshot = scheduler.snapshot()
      const perAccount = (snapshot.per_account_paused || []).find((entry) => entry.id === accountId)
      throw new RivalServiceError(RIVAL_ERROR_CODES.BUDGET_EXHAUSTED, '刷新额度已用尽，请稍后再试', 429, {
        reason: perAccount?.reason || snapshot.paused.reason || BUDGET_REASONS.ACCOUNT_DAILY_CAP,
      })
    }
    if (result.status === 'unsupported') {
      // A 4xx, not a 202: nothing was queued, so answering「已排队」would make
      // the row look like it is refreshing and then fail on its own. The message
      // names the channel that *does* work instead of a code.
      throw new RivalServiceError(
        RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED,
        '该平台不走云端自动刷新，请用「浏览器更新」采集',
        409,
        { reason: 'no-cloud-collector' },
      )
    }
    return {
      account_id: accountId,
      job: 'running',
      cloud_calls_planned: isLocalSocial() ? 0 : LIMIT_CALLS_PER_ACCOUNT_CYCLE,
      status: result.status,
    }
  }

  /**
   * @param {{ manual?: boolean }} [opts]
   */
  function refreshAll(opts = {}) {
    readBudgetOverrun(opts, { manual: opts.manual, singleAccount: false })
    const result = scheduler.refreshAll({ manual: opts.manual !== false })
    return { queued: result.queued, skipped: result.skipped }
  }

  /**
   * `GET /rival-accounts` (E1).
   * @param {{ q?: string, platform?: string, refresh_state?: string }} [filter]
   */
  function listAccounts(filter = {}) {
    let items = store.listAccounts()
    const q = typeof filter.q === 'string' ? filter.q.trim().toLowerCase() : ''
    if (q) {
      items = items.filter((account) => [account.nickname, account.handle, account.external_id]
        .some((value) => String(value || '').toLowerCase().includes(q)))
    }
    if (filter.platform) items = items.filter((account) => account.platform === filter.platform)
    if (filter.refresh_state) items = items.filter((account) => account.refresh_state === filter.refresh_state)
    const config = store.readConfig()
    return {
      items: items.map((account) => withSummary(account)),
      total: items.length,
      config_summary: {
        refresh_interval_hours: config.refresh_interval_hours,
        posts_per_refresh: config.posts_per_refresh,
        limits: config.limits,
        poll_interval_ms: CLIENT_POLL_INTERVAL_MS,
        collection_source: collectionSource(),
        supported_platforms: supportedPlatforms(),
      },
    }
  }

  /**
   * One E1 row: the whole account plus derived counts.
   *
   * The spread is the wire contract, not a convenience: `refresh_state`,
   * `error_code`, `consecutive_failures`, `next_auto_refresh_at` and
   * `last_refresh_at` must reach the client unchanged, because the pool
   * status bar and the account health marks judge from exactly these fields
   * (#3111). Host reports facts; the verdict lives in one client function.
   * @param {Record<string, any>} account
   */
  function withSummary(account) {
    const rows = store.readPosts(account.id)
    return {
      ...account,
      latest_post_at: rows[0]?.posted_at ?? null,
      potential_post_count: rows.filter((row) => row?.potential?.flagged).length,
      post_count: rows.length,
    }
  }

  /**
   * The aggregated cross-account feed (E15).
   *
   * The 账号监控 tab shows *works*, not accounts, so the client asks this one
   * question instead of fanning out one request per account. Sorting, paging and
   * the cover address therefore have a single implementation (§J2 of the design).
   * @param {{ accounts?: string | string[], q?: string, platform?: string, sort?: string, page?: number | string, page_size?: number | string }} [filter]
   */
  function listFeed(filter = {}) {
    const requested = normalizeRequestedIds(filter.accounts)
    const accounts = store.listAccounts()
    const byId = new Map(accounts.map((account) => [account.id, account]))
    if (requested.length > 0) {
      const unknown = requested.filter((id) => !byId.has(id))
      if (unknown.length > 0) {
        throw new RivalServiceError(
          RIVAL_ERROR_CODES.ACCOUNT_NOT_FOUND,
          `对标账号不存在 (account not found): ${unknown.join(', ')}`,
          404,
        )
      }
    }
    const selected = requested.length > 0
      ? requested.map((id) => byId.get(id))
      : accounts
    /** @type {Record<string, Array<Record<string, any>>>} */
    const postsByAccount = {}
    for (const account of selected) postsByAccount[account.id] = store.readPosts(account.id)
    const rows = mergeAccountPosts({
      accounts: selected,
      postsByAccount,
      q: filter.q,
      platform: filter.platform,
      // 增速三档降级（#3113）的时钟与刷新态同一条注入链：纯函数不读
      // 墙钟，spec §「服务接线」约定的透传在这里落地。
      now: new Date(now()).toISOString(),
    })
    const sort = filter.sort === 'views' ? 'views'
      : filter.sort === 'velocity' ? 'velocity'
      : 'posted_at'
    const sorted = sortFeedRows(rows, sort)
    const page = paginateFeed(sorted, filter.page, filter.page_size)
    return { ...page, requested_accounts: selected.map((account) => account.id) }
  }

  /**
   * The payload the client mounts into the conversation (E13 sibling).
   *
   * `relativePath` is an `@` file reference, so it must point at a real file: the
   * local video when one was downloaded, the local cover otherwise, and the post
   * URL as a last resort. `previewUrl` is a Host-relative URL built from the
   * media route — never from a filesystem path.
   * @param {string} accountId
   * @param {string} postId
   * @param {{ preferVideo?: boolean }} [opts]
   */
  function buildAttachmentPayload(accountId, postId, opts = {}) {
    const post = requirePost(accountId, postId)
    const account = requireAccount(accountId)
    const localVideo = typeof post.video_local_path === 'string' ? post.video_local_path : ''
    const localCover = typeof post.cover_local_path === 'string' ? post.cover_local_path : ''
    const wantVideo = opts.preferVideo === true
    const relativePath = wantVideo ? (localVideo || localCover) : (localCover || localVideo)
    if (!relativePath) {
      throw new RivalServiceError(
        RIVAL_ERROR_CODES.NO_MEDIA,
        '该帖无可用媒体，请改用「转成灵感」',
        409,
        { reason: 'no-media' },
      )
    }
    const usingVideo = Boolean(localVideo) && relativePath === localVideo
    const previewUrl = typeof post.cover_http_url === 'string' && post.cover_http_url ? post.cover_http_url : ''

    return {
      sourcePlugin: 'omnimux-inspiration',
      kind: 'rival_post',
      entityId: post.id,
      title: post.title || post.text || post.url || post.id,
      extension: usingVideo ? 'MP4' : 'JPG',
      relativePath,
      previewUrl,
      ...(usingVideo && typeof post.duration === 'number' ? { duration: post.duration } : {}),
      metadata: {
        rival_post_id: post.id,
        rival_account_id: account.id,
        platform: account.platform,
        handle: account.handle,
        stats: post.stats,
        source_url: post.url || account.profile_url,
        text: post.text,
        cover_http_url: previewUrl,
        media_mode: usingVideo ? 'video' : 'cover',
      },
    }
  }

  /**
   * Deterministic local media target of a post, so a second click reuses the
   * file already on disk instead of downloading it again.
   * @param {string} postId
   * @param {'cover' | 'video'} kind
   */
  function mediaTarget(postId, kind) {
    return {
      filename: rivalMediaFilename(postId, kind === 'video' ? '.mp4' : '.jpg'),
      url: rivalMediaUrl(kind === 'video' ? 'videos' : 'covers', rivalMediaFilename(postId, kind === 'video' ? '.mp4' : '.jpg')),
    }
  }

  /**
   * Convert a post into the inspiration library (E13) through the existing
   * import pipeline.
   *
   * @param {string} accountId
   * @param {string} postId
   * @param {{ tags?: string[], auto_analyze?: boolean }} [opts]
   */
  async function toInspiration(accountId, postId, opts = {}) {
    const post = requirePost(accountId, postId)
    if (post.in_library && post.inspiration_id) {
      return { post_id: post.id, inspiration_id: post.inspiration_id, already_in_library: true }
    }
    const url = post.url
    if (!url) {
      throw new RivalServiceError('post-url-missing', '该帖子缺少原帖链接，无法导入灵感采集', 422)
    }
    if (!importUrl) {
      throw new RivalServiceError('import-unavailable', '灵感导入链路未就绪', 503)
    }
    const result = await importUrl({
      url,
      tags: Array.isArray(opts.tags) ? opts.tags : [],
      auto_analyze: opts.auto_analyze !== false,
    })
    const inspirationId = result?.body?.data?.id ?? result?.data?.id ?? null
    const updated = store.updatePost(accountId, postId, {
      inspiration_id: inspirationId,
      in_library: true,
    })
    return {
      post_id: post.id,
      inspiration_id: inspirationId,
      import_status: result?.status === 202 ? 'importing' : 'ready',
      job: result?.status === 202 ? 'running' : 'done',
      post: updated,
    }
  }

  /**
   * @param {string} accountId
   */
  function monitor(accountId) {
    return computeMonitor(requireAccount(accountId))
  }

  /**
   * @param {string} accountId
   * @returns {{ analysis: Record<string, any> }}
   */
  function analyze(accountId) {
    const account = requireAccount(accountId)
    const rows = store.readPosts(accountId)
    // Pure local aggregation: no cloud call, no budget consumption.
    return { analysis: computeAnalysis(rows, { now: new Date(now()).toISOString() }), account_id: account.id }
  }

  return {
    scheduler,
    store,
    remote,
    runCycle,
    classifyInput,
    importAccount,
    listAccounts,
    withSummary,
    detail,
    patchAccount,
    removeAccount,
    refreshAccount,
    refreshAll,
    listPosts,
    listFeed,
    buildAttachmentPayload,
    mediaTarget,
    toInspiration,
    monitor,
    analyze,
    requireAccount,
    requirePost,
    markPostDone,
    unmarkPostDone,
    /** Locale key the UI shows when an account identity could not be verified. */
    identityHintKey: RIVAL_LOCALE_KEYS.IDENTITY_HANDLE_UNVERIFIED,
  }
}

export { isPlainObject }
