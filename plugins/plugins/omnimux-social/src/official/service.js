import { readFile } from 'node:fs/promises'
import { OFFICIAL_ACCOUNT_PREFIX } from '../constants.js'
import { SocialError } from '../errors.js'
import {
  buildGatewayTikTokOptions,
  classifyTikTokApiError,
  normalizeCreatorInfo,
  validateOfficialTikTokPublish,
} from './tiktok-options.js'

const PROVIDER = 'tiktok_direct'

export function isOfficialAccountId(id) {
  return typeof id === 'string' && id.startsWith(OFFICIAL_ACCOUNT_PREFIX)
}

export function formatOfficialAccountId(remoteId) {
  const clean = String(remoteId ?? '').trim()
  if (!clean) throw new SocialError('invalid-input', 'Official remote account id is required')
  return `${OFFICIAL_ACCOUNT_PREFIX}${clean}`
}

export function parseOfficialAccountId(id) {
  if (!isOfficialAccountId(id)) return null
  const remoteId = id.slice(OFFICIAL_ACCOUNT_PREFIX.length).trim()
  return remoteId || null
}

function normalizeHandle(raw) {
  const text = String(raw || '').trim()
  if (!text) return '@tiktok'
  return text.startsWith('@') ? text : `@${text}`
}

function buildCapabilityBadges(caps) {
  const out = ['basic_profile']
  if (caps?.upload_draft !== false) out.push('inbox_draft')
  if (caps?.publish_direct === true) out.push('direct_post')
  return out
}

function sanitizeHttpsUrl(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

function sanitizeAvatarUrl(raw, remoteId) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  const httpsUrl = sanitizeHttpsUrl(text)
  if (httpsUrl) return httpsUrl
  const expectedLocal = `/omnimux/accounts/${encodeURIComponent(String(remoteId ?? ''))}/avatar`
  return text === expectedLocal ? text : null
}

function sleepWithAbort(ms, signal) {
  if (!ms || ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function mapRemoteAccount(row) {
  const remoteAccountId = String(row.id)
  const id = formatOfficialAccountId(remoteAccountId)
  const handle = normalizeHandle(row.username || row.display_name || row.name || remoteAccountId)
  const displayName = String(row.display_name || row.name || handle).trim() || handle
  const tokenStatus = String(row.status || 'active').trim().toLowerCase()
  const loginState = (tokenStatus === 'expired' || tokenStatus === 'error') ? 'expired' : 'logged_in'
  const capabilities = {
    upload_draft: row.capabilities?.upload_draft !== false,
    publish_direct: row.capabilities?.publish_direct === true,
    ...(typeof row.capabilities?.max_media_items === 'number' ? { max_media_items: row.capabilities.max_media_items } : {}),
    ...(typeof row.capabilities?.max_images === 'number' ? { max_images: row.capabilities.max_images } : {}),
  }
  return {
    id,
    remoteAccountId,
    provider: PROVIDER,
    runtimeKind: 'official_api',
    platform: 'tiktok',
    handle,
    displayName,
    avatarUrl: sanitizeAvatarUrl(row.avatar_url, remoteAccountId),
    group: typeof row.group === 'string' && row.group.trim() ? row.group.trim() : 'default',
    status: 'active',
    loginState,
    tokenStatus,
    expiresAt: row.expires_at || null,
    connectedAt: row.connected_at || null,
    capabilities,
    capabilityBadges: buildCapabilityBadges(capabilities),
    agent_usable: row.agent_usable !== false,
    profileId: null,
    proxyId: null,
    deviceId: null,
    profileName: null,
    profilePersona: null,
    profileRunning: false,
    strictExitIpLock: false,
    boundExitIp: null,
    boundExitIpAt: null,
    consistency: {
      accountId: id,
      handle,
      platform: 'tiktok',
      runtimeKind: 'official_api',
      level: 'pass',
      score: 100,
      profileId: null,
      proxyId: null,
      deviceId: null,
      exitIp: null,
      exitCountry: null,
      ipPurity: null,
      alignable: false,
      strictExitIpLock: false,
      boundExitIp: null,
      checks: [],
      remediation: [],
    },
  }
}

function unwrapPost(raw) {
  if (!raw || typeof raw !== 'object') return {}
  if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) return raw.data
  if (raw.post && typeof raw.post === 'object' && !Array.isArray(raw.post)) return raw.post
  return raw
}

function resolveRemotePostStatus(postObj) {
  const status = String(
    postObj?.tiktok_status || postObj?.publish_status || postObj?.status || '',
  ).trim().toUpperCase()
  const shareUrl =
    sanitizeHttpsUrl(postObj?.published_url) ||
    sanitizeHttpsUrl(postObj?.share_url) ||
    sanitizeHttpsUrl(postObj?.post_url) ||
    null
  const errorMessage =
    (typeof postObj?.error_message === 'string' && postObj.error_message.trim()) ||
    (typeof postObj?.fail_reason === 'string' && postObj.fail_reason.trim()) ||
    (typeof postObj?.error === 'string' && postObj.error.trim()) ||
    null
  if (status === 'PUBLISH_COMPLETE' || status === 'PUBLISHED') {
    return { terminal: true, nextStatus: 'published', officialStage: 'published', publishedUrl: shareUrl, errorMessage }
  }
  if (status === 'SEND_TO_USER_INBOX' || status === 'DRAFT_SENT' || status === 'SAVED_TO_DRAFT') {
    return { terminal: true, nextStatus: 'saved_to_platform_draft', officialStage: 'draft_sent', publishedUrl: shareUrl, errorMessage }
  }
  if (status === 'FAILED' || status === 'ERROR' || status === 'CANCELLED') {
    return { terminal: true, nextStatus: 'failed', officialStage: 'failed', publishedUrl: null, errorMessage }
  }
  return { terminal: false, nextStatus: 'submitting', officialStage: 'processing', publishedUrl: shareUrl, errorMessage }
}

function isNeedsSignInError(err) {
  return err?.code === 'needs-omnimux' || err?.status === 401 || err?.status === 403
}

const DEFAULT_ACCOUNTS_CACHE_TTL_MS = 5_000

function isFilterExcludingOfficial(filter = {}) {
  if (filter.platform && filter.platform !== 'all' && filter.platform !== 'tiktok') return true
  if (filter.runtimeKind && filter.runtimeKind !== 'all' && filter.runtimeKind !== 'official_api') return true
  return false
}

function filterOfficialAccounts(rows, filter = {}) {
  let accounts = Array.isArray(rows) ? rows : []
  if (isFilterExcludingOfficial(filter)) return []
  if (filter.group && filter.group !== 'all') {
    accounts = accounts.filter((acc) => acc.group === filter.group)
  }
  if (filter.status && filter.status !== 'all') {
    accounts = accounts.filter((acc) => acc.status === filter.status)
  }
  if (filter.loginState && filter.loginState !== 'all') {
    accounts = accounts.filter((acc) => acc.loginState === filter.loginState)
  }
  if (typeof filter.agentUsable === 'boolean') {
    accounts = accounts.filter((acc) => Boolean(acc.agent_usable) === filter.agentUsable)
  }
  if (filter.search) {
    const q = String(filter.search).trim().toLowerCase()
    accounts = accounts.filter((acc) =>
      `${acc.handle} ${acc.displayName} ${acc.group} tiktok official api`.toLowerCase().includes(q),
    )
  }
  return accounts
}

/**
 * Facade over the Hub-provided `omnimuxOfficialSocial` Cordis seam.
 * Holds zero tokens, zero keys, and performs zero direct gateway HTTP calls.
 */
export function createOfficialSocialService({
  getOfficialSeam,
  logger,
  cacheTtlMs = DEFAULT_ACCOUNTS_CACHE_TTL_MS,
} = {}) {
  const effectiveCacheTtlMs = Number.isFinite(cacheTtlMs) && cacheTtlMs >= 0 ? cacheTtlMs : DEFAULT_ACCOUNTS_CACHE_TTL_MS
  let inFlightList = null
  let cachedList = null
  let cacheSeq = 0
  let lastKnownSignedIn = false

  function invalidateAccountsCache() {
    cachedList = null
    inFlightList = null
    cacheSeq += 1
  }

  function requireSeam() {
    const seam = typeof getOfficialSeam === 'function' ? getOfficialSeam() : null
    if (!seam) {
      throw new SocialError('runtime-unavailable', 'Official TikTok integration service is unavailable. Sign in to OmniMux first.')
    }
    return seam
  }

  function isAvailable() {
    return Boolean(typeof getOfficialSeam === 'function' && getOfficialSeam())
  }

  function getCachedAccounts(filter = {}) {
    const available = isAvailable()
    if (!available) {
      return { available: false, signedIn: false, accounts: [], cached: false }
    }
    const fresh = Boolean(cachedList && Date.now() < cachedList.expiresAt)
    return {
      available: true,
      signedIn: cachedList ? cachedList.signedIn : lastKnownSignedIn,
      accounts: fresh ? filterOfficialAccounts(cachedList.accounts, filter) : [],
      cached: fresh,
    }
  }

  async function listAccounts(filter = {}) {
    const seam = typeof getOfficialSeam === 'function' ? getOfficialSeam() : null
    if (!seam) {
      invalidateAccountsCache()
      lastKnownSignedIn = false
      return { available: false, signedIn: false, accounts: [] }
    }
    if (isFilterExcludingOfficial(filter)) {
      return { available: true, signedIn: lastKnownSignedIn, accounts: [] }
    }
    const forceRefresh = filter.forceRefresh === true
    const allowCache = filter.allowCache === true && !forceRefresh
    if (allowCache && cachedList && Date.now() < cachedList.expiresAt) {
      return {
        available: true,
        signedIn: cachedList.signedIn,
        accounts: filterOfficialAccounts(cachedList.accounts, filter),
      }
    }
    if (!forceRefresh && inFlightList) {
      const shared = await inFlightList
      if (!shared.available) return { available: false, signedIn: false, accounts: [] }
      return {
        available: true,
        signedIn: shared.signedIn,
        accounts: filterOfficialAccounts(shared.accounts, filter),
        ...(shared.error ? { error: shared.error } : {}),
      }
    }
    const seq = ++cacheSeq
    const run = (async () => {
      try {
        const res = await seam.listAccounts({ provider: PROVIDER })
        const rawRows = Array.isArray(res?.accounts) ? res.accounts : []
        const accounts = rawRows
          .filter((row) => row && row.id != null)
          .map(mapRemoteAccount)
        if (seq === cacheSeq) {
          lastKnownSignedIn = true
          if (effectiveCacheTtlMs > 0) {
            cachedList = { signedIn: true, accounts, expiresAt: Date.now() + effectiveCacheTtlMs }
          }
        }
        return { available: true, signedIn: true, accounts }
      } catch (err) {
        if (isNeedsSignInError(err)) {
          logger?.debug?.('omnimux-social: official accounts skipped (not signed in)')
          if (seq === cacheSeq) {
            lastKnownSignedIn = false
            if (effectiveCacheTtlMs > 0) {
              cachedList = { signedIn: false, accounts: [], expiresAt: Date.now() + effectiveCacheTtlMs }
            }
          }
          return { available: true, signedIn: false, accounts: [] }
        }
        logger?.warn?.('omnimux-social: failed loading official accounts', {
          error: err instanceof Error ? err.message : String(err),
        })
        return {
          available: true,
          signedIn: lastKnownSignedIn,
          accounts: [],
          error: err instanceof Error ? err.message : String(err),
        }
      }
    })()
    inFlightList = run
    try {
      const result = await run
      return {
        available: result.available,
        signedIn: result.signedIn,
        accounts: filterOfficialAccounts(result.accounts, filter),
        ...(result.error ? { error: result.error } : {}),
      }
    } finally {
      if (inFlightList === run) inFlightList = null
    }
  }

  async function startConnect({ platform = 'tiktok', redirectUrl } = {}) {
    if (String(platform || 'tiktok').trim().toLowerCase() !== 'tiktok') {
      throw new SocialError('invalid-input', 'Official API channel currently supports TikTok only')
    }
    const seam = requireSeam()
    try {
      const res = await seam.connectAccount({
        provider: PROVIDER,
        platform: 'tiktok',
        ...(typeof redirectUrl === 'string' && redirectUrl.trim() ? { redirect_url: redirectUrl.trim() } : {}),
      })
      const authUrl = String(res?.auth_url || '').trim()
      if (!authUrl || !/^https:\/\//i.test(authUrl)) {
        throw new SocialError('runtime-unavailable', 'Failed to obtain TikTok OAuth URL')
      }
      invalidateAccountsCache()
      return {
        ok: true,
        authUrl,
        provider: PROVIDER,
        platform: 'tiktok',
      }
    } catch (err) {
      if (err instanceof SocialError) throw err
      const classified = classifyTikTokApiError(err)
      throw new SocialError(
        classified.category === 'needs_omnimux' ? 'needs-omnimux' : 'runtime-unavailable',
        classified.message,
        classified,
      )
    }
  }

  async function disconnectAccount({ accountId }) {
    const remoteId = parseOfficialAccountId(accountId)
    if (!remoteId) throw new SocialError('invalid-input', `Invalid official account id "${accountId}"`)
    const seam = requireSeam()
    try {
      await seam.disconnectAccount({ id: remoteId, provider: PROVIDER })
      invalidateAccountsCache()
      return { ok: true, accountId, remoteAccountId: remoteId }
    } catch (err) {
      if (err instanceof SocialError) throw err
      const classified = classifyTikTokApiError(err)
      throw new SocialError('runtime-unavailable', classified.message, classified)
    }
  }

  async function getCreatorInfo({ accountId }) {
    const remoteId = parseOfficialAccountId(accountId)
    if (!remoteId) throw new SocialError('invalid-input', `Invalid official account id "${accountId}"`)
    const seam = requireSeam()
    try {
      const raw = await seam.creatorInfo({ id: remoteId, provider: PROVIDER })
      const info = normalizeCreatorInfo(raw)
      if (!info) {
        throw new SocialError('runtime-unavailable', 'TikTok returned an invalid creator info payload')
      }
      return { ok: true, accountId, remoteAccountId: remoteId, creatorInfo: info }
    } catch (err) {
      if (err instanceof SocialError) throw err
      const classified = classifyTikTokApiError(err)
      throw new SocialError(
        classified.requiresReconnect ? 'needs-human-auth' : 'tiktok-creator-info-error',
        classified.message,
        classified,
      )
    }
  }

  async function setAgentUsable({ accountId, agentUsable, caller = 'agent' }) {
    if (caller !== 'ui') {
      throw new SocialError(
        'account-permission-owner-only',
        'AI authorization toggle (agent_usable) is locked to direct UI owner actions only',
      )
    }
    const remoteId = parseOfficialAccountId(accountId)
    if (!remoteId) throw new SocialError('invalid-input', `Invalid official account id "${accountId}"`)
    const seam = requireSeam()
    seam.setAccountMeta(remoteId, { agent_usable: Boolean(agentUsable) }, { caller: 'ui' })
    invalidateAccountsCache()
    const listed = await listAccounts({ forceRefresh: true })
    const updated = listed.accounts.find((acc) => acc.id === accountId) || null
    return { ok: true, account: updated }
  }

  async function executePublish({
    record,
    task,
    account,
    mediaStore,
    recordsStore,
    progressHub,
    signal,
    caller = 'ui',
    pollIntervalMs = 2500,
    maxPollAttempts = 40,
  }) {
    const seam = requireSeam()
    const remoteId = account.remoteAccountId || parseOfficialAccountId(account.id)
    if (!remoteId) {
      throw new SocialError('invalid-input', `Official account "${account.id}" is missing remoteAccountId`)
    }
    const isDirectPost = account.capabilities?.publish_direct === true && record.publishAction !== 'platform_draft'
    const mode = record.mode === 'image' ? 'image' : 'video'

    const emitStep = (status, officialStage, detail, percent = null) => {
      progressHub?.upsert?.({
        id: `publish:${record.id}:${task.id}`,
        kind: 'publish',
        label: `${account.handle} - ${record.title || record.caption || 'TikTok'}`,
        status,
        phase: officialStage,
        percent,
        detail,
        platform: 'tiktok',
        accountId: account.id,
        recordId: record.id,
        taskId: task.id,
      })
    }

    let creatorInfo = null
    if (isDirectPost) {
      const infoRes = await getCreatorInfo({ accountId: account.id })
      creatorInfo = infoRes.creatorInfo
    }

    const validation = validateOfficialTikTokPublish({
      mode,
      capabilities: { publish_direct: isDirectPost },
      creatorInfo,
      caption: record.caption,
      title: record.title,
      description: record.description || record.caption,
      mediaItems: record.media,
      videoDurationSec: record.videoDurationSec ?? null,
      tiktokOptions: record.tiktokOptions,
      photoCoverIndex: record.photoCoverIndex ?? null,
    })
    if (!validation.valid) {
      const first = validation.issues[0]
      const failed = await recordsStore.updateTask(record.id, task.id, {
        status: 'failed',
        officialStage: 'failed',
        reasonCode: first.code,
        message: first.message,
        progress: null,
      })
      emitStep('failed', 'failed', first.message)
      return { record: failed.record, nextStatus: 'failed', reasonCode: first.code, message: first.message }
    }

    let submittedAfterCreate = false
    let submittedRemotePostId = null
    try {
      await recordsStore.updateTask(record.id, task.id, {
        status: 'submitting',
        officialStage: 'upload',
        reasonCode: null,
        message: 'Uploading media to TikTok staging storage',
        progress: { phase: 'upload', percent: 15, detail: 'Uploading media', updatedAt: new Date().toISOString() },
      })
      emitStep('running', 'upload', 'Uploading media', 15)

      const mediaItems = []
      const sourceMedia = Array.isArray(record.media) ? record.media : []
      for (let i = 0; i < sourceMedia.length; i += 1) {
        if (signal?.aborted) {
          throw new SocialError('cancelled', 'Publish cancelled by user')
        }
        const item = sourceMedia[i]
        const preview = await mediaStore.openMediaPreview(item.sha256)
        const bytes = await readFile(preview.absolutePath)
        const ticketRaw = await seam.presignMedia({
          filename: item.fileName || preview.fileName || `media-${i + 1}`,
          content_type: preview.mimeType,
          size_bytes: bytes.length,
        })
        const ticket = ticketRaw?.data && typeof ticketRaw.data === 'object' ? ticketRaw.data : ticketRaw
        const safePublicUrl = sanitizeHttpsUrl(ticket?.public_url)
        if (!ticket?.upload_url || !safePublicUrl) {
          throw new SocialError('runtime-unavailable', 'Gateway media presign ticket is missing valid upload_url or https public_url')
        }
        await seam.putPresignedMedia({
          uploadUrl: ticket.upload_url,
          bytes,
          contentType: preview.mimeType,
          headers: ticket.headers,
          uploadMethod: ticket.upload_method,
          signal,
        })
        mediaItems.push({
          type: item.kind === 'video' ? 'video' : 'image',
          url: safePublicUrl,
        })
      }

      await recordsStore.updateTask(record.id, task.id, {
        status: 'submitting',
        officialStage: 'submit',
        message: 'Submitting post to TikTok',
        progress: { phase: 'submit', percent: 50, detail: 'Submitting post', updatedAt: new Date().toISOString() },
      })
      emitStep('running', 'submit', 'Submitting post', 50)

      const tiktokOptsWire = buildGatewayTikTokOptions({
        mode,
        tiktokOptions: record.tiktokOptions,
        creatorInfo,
        title: record.title,
        description: record.description || record.caption,
        photoCoverIndex: record.photoCoverIndex ?? null,
        isAigc: Boolean(record.isAigc),
      })
      const postBody = {
        provider: PROVIDER,
        account_ids: [remoteId],
        publish_now: true,
        media_items: mediaItems,
        content: mode === 'image'
          ? String(record.description || record.caption || record.title || '').trim()
          : String(record.caption || '').trim(),
        ...(mode === 'image' && String(record.title || '').trim() ? { title: String(record.title).trim() } : {}),
        ...(mode === 'image' && String(record.description || record.caption || '').trim()
          ? { description: String(record.description || record.caption).trim() }
          : {}),
        ...(mode === 'image' && Number.isInteger(record.photoCoverIndex) ? { photo_cover_index: record.photoCoverIndex } : {}),
        ...(typeof record.isAigc === 'boolean' ? { is_aigc: record.isAigc } : {}),
        tiktok_options: tiktokOptsWire,
      }

      const createdRaw = await seam.createPost(postBody, { caller })
      const created = unwrapPost(createdRaw)
      const remotePostId = created.id != null ? String(created.id) : (created.post_id != null ? String(created.post_id) : null)
      submittedAfterCreate = true
      submittedRemotePostId = remotePostId

      let state = resolveRemotePostStatus(created)
      if (!state.terminal && remotePostId) {
        await recordsStore.updateTask(record.id, task.id, {
          status: 'submitting',
          officialStage: 'processing',
          remotePostId,
          message: 'It may take a few minutes to process and appear on your profile.',
          progress: { phase: 'processing', percent: 75, detail: 'Processing on TikTok', updatedAt: new Date().toISOString() },
        })
        emitStep('running', 'processing', 'It may take a few minutes to process and appear on your profile.', 75)

        for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
          if (signal?.aborted) break
          if (pollIntervalMs > 0) {
            await sleepWithAbort(pollIntervalMs, signal)
          }
          if (signal?.aborted) break
          try {
            const polledRaw = await seam.getPost({ id: remotePostId, provider: PROVIDER })
            const polled = unwrapPost(polledRaw)
            state = resolveRemotePostStatus(polled)
            if (state.terminal) break
          } catch (pollErr) {
            logger?.warn?.('omnimux-social: transient official post poll error', {
              recordId: record.id,
              taskId: task.id,
              remotePostId,
              attempt: attempt + 1,
              error: pollErr instanceof Error ? pollErr.message : String(pollErr),
            })
          }
        }
      }

      if (!state.terminal) {
        const message = 'TikTok is still processing this post. It may take a few minutes to appear on your profile.'
        const updated = await recordsStore.updateTask(record.id, task.id, {
          status: 'uncertain',
          officialStage: 'processing',
          remotePostId,
          ambiguousAfterSubmit: true,
          reasonCode: 'tiktok_processing_timeout',
          message,
          progress: null,
        })
        emitStep('uncertain', 'processing', message)
        return { record: updated.record, nextStatus: 'uncertain', reasonCode: 'tiktok_processing_timeout', message }
      }

      const rawHandle = typeof account.handle === 'string' ? account.handle.trim() : ''
      const bareHandle = rawHandle.startsWith('@') ? rawHandle.slice(1) : rawHandle
      const profileFallback = state.nextStatus === 'published' && bareHandle
        ? sanitizeHttpsUrl(`https://www.tiktok.com/@${encodeURIComponent(bareHandle)}`)
        : null
      const finalUrl = state.publishedUrl || profileFallback
      const finalMessage = state.nextStatus === 'published'
        ? 'Published to TikTok.'
        : state.nextStatus === 'saved_to_platform_draft'
          ? 'Uploaded to TikTok Inbox Drafts.'
          : (state.errorMessage || 'TikTok publish failed.')

      const updated = await recordsStore.updateTask(record.id, task.id, {
        status: state.nextStatus,
        officialStage: state.officialStage,
        remotePostId,
        publishedUrl: finalUrl,
        reasonCode: state.nextStatus === 'failed' ? 'tiktok_publish_failed' : null,
        message: finalMessage,
        progress: null,
      })
      emitStep(
        state.nextStatus === 'saved_to_platform_draft' ? 'completed' : state.nextStatus,
        state.officialStage,
        finalMessage,
        state.nextStatus === 'failed' ? null : 100,
      )
      return {
        record: updated.record,
        nextStatus: state.nextStatus,
        reasonCode: state.nextStatus === 'failed' ? 'tiktok_publish_failed' : null,
        message: finalMessage,
      }
    } catch (err) {
      if (submittedAfterCreate) {
        const message = 'TikTok post was submitted, but polling its status failed. Check TikTok before retrying.'
        const updated = await recordsStore.updateTask(record.id, task.id, {
          status: 'uncertain',
          officialStage: 'processing',
          remotePostId: submittedRemotePostId,
          ambiguousAfterSubmit: true,
          reasonCode: 'tiktok_poll_error_after_submit',
          message,
          progress: null,
        })
        emitStep('uncertain', 'processing', message)
        return { record: updated.record, nextStatus: 'uncertain', reasonCode: 'tiktok_poll_error_after_submit', message }
      }
      if (err instanceof SocialError && err.code === 'cancelled') {
        const updated = await recordsStore.updateTask(record.id, task.id, {
          status: 'cancelled',
          officialStage: 'failed',
          reasonCode: 'cancelled_by_user',
          message: err.message,
          progress: null,
        })
        emitStep('cancelled', 'failed', err.message)
        return { record: updated.record, nextStatus: 'cancelled', reasonCode: 'cancelled_by_user', message: err.message }
      }
      const classified = classifyTikTokApiError(err)
      const nextStatus = classified.requiresReconnect ? 'needs_human_auth' : 'failed'
      const updated = await recordsStore.updateTask(record.id, task.id, {
        status: nextStatus,
        officialStage: 'failed',
        reasonCode: classified.code,
        message: classified.message,
        progress: null,
      })
      emitStep(nextStatus, 'failed', classified.message)
      return {
        record: updated.record,
        nextStatus,
        reasonCode: classified.code,
        message: classified.message,
      }
    }
  }

  return {
    isAvailable,
    isOfficialAccountId,
    formatOfficialAccountId,
    parseOfficialAccountId,
    getCachedAccounts,
    invalidateAccountsCache,
    listAccounts,
    startConnect,
    disconnectAccount,
    getCreatorInfo,
    setAgentUsable,
    executePublish,
  }
}
