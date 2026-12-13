import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { PLATFORM_DRAFT_SUPPORTED, PUBLISH_ACTIONS } from '../constants.js'
import { assertAccountAgentUsable } from '../accounts/permission.js'
import { SocialError } from '../errors.js'
import { evaluateAccountConsistency } from '../engine/consistency.js'
import { resolveExitKey } from '../risk/controller.js'
import { createAdapterRegistry } from './adapters/registry.js'
import { createCloudMediaStager } from './cloud-media-stage.js'

/**
 * Guard against blind duplicate retries.
 * Strictly returns `false` for `uncertain` tasks (or any task whose submit click was already dispatched).
 * @param {object | null | undefined} task
 * @returns {boolean}
 */
export function isRetryableTask(task) {
  if (!task || typeof task !== 'object') return false
  if (task.status === 'uncertain' || task.ambiguousAfterSubmit === true) return false
  if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled') return false
  if (task.status === 'awaiting_confirm' || task.status === 'submitting' || task.status === 'queued' || task.status === 'inject') return false
  return task.status === 'failed' || task.status === 'needs_human_auth' || task.status === 'draft'
}

const ACTIVE_PUBLISH_STATUSES = new Set(['queued', 'inject', 'submitting'])

function isAccountLoginConfirmedInvalid(account) {
  if (!account) return false
  if (account.loginState === 'expired' || account.loginState === 'suspended') return true
  if (account.loginState === 'needs_login' && Boolean(account.lastProbedAt)) return true
  return false
}

/**
 * 4-Stage browser-safe publish orchestrator (`draft -> preflight -> inject -> awaiting_confirm -> submitting -> published|needs_human_auth|failed|uncertain`).
 *
 * @param {{
 *   accountsStore: object,
 *   driver: object,
 *   mediaStore: object,
 *   recordsStore: object,
 *   riskController: object,
 *   sessionPool?: object | null,
 *   configStore?: object | null,
 *   adapters?: ReturnType<typeof createAdapterRegistry>,
 *   getAssetLibraryService?: () => object | null,
 *   cloudMediaStager?: { stageCloudMedia: (input: { cloudAssetId: string, kind?: string }) => Promise<object> },
 *   onPublishedAccount?: (info: { accountId: string, platform: string, recordId: string, taskId: string }) => unknown,
 *   logger?: object,
 * }} deps
 */
export function createPublishOrchestrator(deps) {
  const {
    accountsStore,
    driver,
    mediaStore,
    recordsStore,
    riskController,
    sessionPool = null,
    configStore = null,
    progressHub = null,
    getAssetLibraryService,
    onPublishedAccount,
    logger,
  } = deps
  const adapters = deps.adapters || createAdapterRegistry()
  const cloudMediaStager = deps.cloudMediaStager || createCloudMediaStager({
    mediaStore,
    getAssetLibraryService,
  })
  const accountJobTails = new Map()
  const activeJobs = new Set()
  const activeTaskControllers = new Map()
  const cancelledTaskIds = new Set()
  const cancelledDuringSubmitTaskIds = new Set()
  const externalWindowTaskIds = new Set()
  let disposed = false

  async function resolveUploadTimeoutMs() {
    if (typeof configStore?.load !== 'function') return 600_000
    try {
      const cfg = await configStore.load()
      const sec = Number(cfg?.publishUploadTimeoutSeconds)
      return Number.isFinite(sec) ? Math.max(120, Math.min(1800, Math.round(sec))) * 1000 : 600_000
    } catch (err) {
      logger?.warn?.('omnimux-social: load upload timeout warning', { error: err?.message })
      return 600_000
    }
  }

  function withOptionalProfileLock(profileId, fn) {
    if (profileId && typeof sessionPool?.withProfileLock === 'function') {
      return sessionPool.withProfileLock(profileId, fn)
    }
    return fn()
  }

  async function probeExternalWindowReuse({ taskId, profile, headless }) {
    if (!profile?.id) return false
    if (profile.running === true || profile.status === 'running') {
      externalWindowTaskIds.add(taskId)
      return true
    }
    if (typeof driver?.launchProfile === 'function') {
      try {
        const launchRes = await driver.launchProfile({
          id: profile.id,
          cdp: true,
          background: headless !== false,
          reuseIfRunning: true,
        })
        if (launchRes?.reused === true) {
          externalWindowTaskIds.add(taskId)
          return true
        }
      } catch (err) {
        logger?.warn?.('omnimux-social: launchProfile reuse probe warning', {
          profileId: profile.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return false
  }

  function buildTaskLabel(record, task) {
    const platform = record?.platform || task?.platform || ''
    const handle = task?.handle || task?.accountId || ''
    if (record?.title) {
      return `${handle ? `${handle} - ` : ''}${record.title}`
    }
    return `${platform} ${handle}`.trim() || String(task?.id || 'publish')
  }

  function emitProgress({ record, task, status, phase = '', percent = null, detail = '' }) {
    if (!progressHub || !task?.id) return
    const recId = record?.id || task.recordId || ''
    const id = recId ? `publish:${recId}:${task.id}` : `publish:${task.id}`
    progressHub.upsert({
      id,
      kind: 'publish',
      label: buildTaskLabel(record, task),
      status,
      phase,
      percent,
      detail,
      platform: record?.platform || task.platform || null,
      accountId: task.accountId || null,
      recordId: recId || null,
      taskId: task.id,
    })
  }

  function createTaskProgressReporter(recordId, taskId, meta = {}) {
    let lastWriteAt = 0
    let lastPhase = ''
    let pending = Promise.resolve()
    return (progress = {}) => {
      const nowMs = Date.now()
      const phase = String(progress.phase || '')
      if (phase === lastPhase && nowMs - lastWriteAt < 400 && progress.percent !== 100) return
      lastPhase = phase
      lastWriteAt = nowMs
      const payload = {
        phase: phase || 'uploading',
        percent: typeof progress.percent === 'number' ? Math.max(0, Math.min(100, Math.round(progress.percent))) : null,
        detail: typeof progress.detail === 'string' ? progress.detail : '',
        updatedAt: new Date(nowMs).toISOString(),
      }
      if (progressHub) {
        progressHub.upsert({
          id: `publish:${recordId}:${taskId}`,
          kind: 'publish',
          label: meta.label || taskId,
          status: 'running',
          phase: payload.phase,
          percent: payload.percent,
          detail: payload.detail,
          platform: meta.platform || null,
          accountId: meta.accountId || null,
          recordId,
          taskId,
        })
      }
      pending = pending
        .then(() =>
          recordsStore.updateTask(recordId, taskId, (prev) => (
            ACTIVE_PUBLISH_STATUSES.has(prev.status) || prev.status === 'inject'
              ? { progress: payload }
              : {}
          )),
        )
        .catch((err) => {
          logger?.warn?.('omnimux-social: task progress persist warning', { taskId, error: err?.message })
        })
    }
  }

  function enqueueAccountJob(accountId, runner) {
    const key = String(accountId || '__default__')
    const prev = accountJobTails.get(key) || Promise.resolve()
    const jobPromise = prev
      .catch(() => {})
      .then(async () => {
        if (disposed) return null
        return runner()
      })
    const tracked = jobPromise.finally(() => {
      activeJobs.delete(tracked)
      if (accountJobTails.get(key) === tracked) {
        accountJobTails.delete(key)
      }
    })
    activeJobs.add(tracked)
    accountJobTails.set(key, tracked)
    tracked.catch((err) => {
      logger?.warn?.('omnimux-social: background publish job failed', {
        accountId: key,
        error: err instanceof Error ? err.message : String(err),
      })
    })
    return tracked
  }

  async function surfaceBrowserForHumanAuth(profile, cdpSession = null) {
    if (profile?.id && typeof sessionPool?.detachUserInteractive === 'function') {
      await sessionPool.detachUserInteractive(profile.id).catch((err) => {
        logger?.warn?.('omnimux-social: detachUserInteractive warning', { profileId: profile.id, error: err?.message })
      })
    }
    if (cdpSession && typeof cdpSession.bringToFront === 'function') {
      const brought = await cdpSession.bringToFront().catch(() => false)
      if (brought !== false) return
    }
    if (profile?.id && typeof driver?.focusProfile === 'function') {
      await driver.focusProfile({ id: profile.id }).catch((err) => {
        logger?.warn?.('omnimux-social: focusProfile recovery warning', {
          profileId: profile.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }

  function notifyPublishedAccount({ status, account, recordId, taskId }) {
    if (status !== 'published' || typeof onPublishedAccount !== 'function' || !account?.id) return
    Promise.resolve()
      .then(() => onPublishedAccount({ accountId: account.id, platform: account.platform, recordId, taskId }))
      .catch((err) => {
        logger?.warn?.('omnimux-social: post-publish analytics callback warning', {
          accountId: account.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }

  async function loadRuntimeContext() {
    const accounts = await accountsStore.list()
    let profiles = []
    let proxies = []
    try {
      const profRes = await driver.listProfiles({})
      profiles = Array.isArray(profRes?.profiles) ? profRes.profiles : []
    } catch (err) {
      logger?.warn?.('omnimux-social: listProfiles unavailable during publish context', { error: err?.message })
    }
    try {
      const proxyRes = await driver.listProxies()
      proxies = Array.isArray(proxyRes?.proxies) ? proxyRes.proxies : []
    } catch (err) {
      logger?.warn?.('omnimux-social: listProxies unavailable during publish context', { error: err?.message })
    }
    return {
      accounts,
      accountsById: new Map(accounts.map((a) => [a.id, a])),
      profilesById: new Map(profiles.map((p) => [p.id, p])),
      proxiesById: new Map(proxies.map((p) => [p.id, p])),
      profiles,
      proxies,
    }
  }

  function selectTargetTasks(record, taskId) {
    if (taskId) {
      const found = record.tasks.find((t) => t.id === taskId)
      if (!found) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
      return [found]
    }
    return record.tasks
  }

  function resolveProxyForAccount(account, ctxData) {
    const profile = account?.profileId ? ctxData.profilesById.get(account.profileId) || null : null
    const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    const proxy = effectiveProxyId ? ctxData.proxiesById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
    return { profile, proxy, exitKey: resolveExitKey({ account, proxy, profile }) }
  }

  async function stageMedia(input = {}) {
    return mediaStore.stageMedia(input)
  }

  async function stageCloudMedia(input = {}) {
    return cloudMediaStager.stageCloudMedia(input)
  }

  async function stageMediaBytes(input = {}) {
    return mediaStore.stageMediaBytes(input)
  }

  async function openMediaPreview(sha256) {
    return mediaStore.openMediaPreview(sha256)
  }

  async function createDraft(input = {}, { caller = 'agent' } = {}) {
    const platform = normalizePlatformId(input.platform || '')
    const adapter = adapters.get(platform)
    const publishAction = input.publishAction === undefined ? 'publish' : String(input.publishAction).trim().toLowerCase()
    if (!PUBLISH_ACTIONS.includes(publishAction)) {
      throw new SocialError('invalid-input', `Unsupported publishAction "${input.publishAction}". Allowed: ${PUBLISH_ACTIONS.join(', ')}`)
    }
    if (publishAction === 'platform_draft' && !PLATFORM_DRAFT_SUPPORTED.includes(platform)) {
      throw new SocialError('invalid-input', `Platform "${platform}" does not support saving directly to creator drafts`)
    }
    const ids = Array.isArray(input.accountIds) ? input.accountIds.map(String).filter(Boolean) : []
    if (ids.length === 0) {
      throw new SocialError('invalid-input', 'At least one accountId is required')
    }

    const ctxData = await loadRuntimeContext()
    const selectedAccounts = ids.map((id) => {
      const acc = ctxData.accountsById.get(id)
      if (!acc) throw new SocialError('not-found', `Account "${id}" not found`)
      if (acc.platform !== platform) {
        throw new SocialError('invalid-input', `Account "${acc.handle}" (${acc.platform}) does not match publish platform "${platform}"`)
      }
      if (acc.status === 'archived') {
        throw new SocialError('conflict', `Archived account "${acc.handle}" cannot be used for publishing`)
      }
      assertAccountAgentUsable(acc, caller)
      const { exitKey } = resolveProxyForAccount(acc, ctxData)
      return {
        ...acc,
        exitKey,
        studioUrl: adapter.studioUrl,
      }
    })

    const media = await mediaStore.resolveMediaItems({
      mediaHashes: input.mediaHashes,
      mediaPaths: input.mediaPaths,
    })

    const hasCoverInput = Boolean(input.coverHash || input.coverPath)
    let cover = null
    if (hasCoverInput) {
      const resolvedCoverList = await mediaStore.resolveMediaItems({
        mediaHashes: input.coverHash ? [input.coverHash] : [],
        mediaPaths: input.coverPath ? [input.coverPath] : [],
      })
      cover = resolvedCoverList[0] || null
      if (cover && cover.kind !== 'image') {
        throw new SocialError('media-invalid', 'Video cover must be an image file (JPG, PNG, or WebP)')
      }
    }

    return recordsStore.create({
      platform,
      title: input.title,
      caption: input.caption,
      tags: input.tags,
      visibility: input.visibility,
      publishAction,
      headless: input.headless,
      autoClose: input.autoClose,
      mode: input.mode,
      media,
      coverMode: input.coverMode,
      cover,
      accounts: selectedAccounts,
    })
  }

  async function executeTaskPreflight({ recordId, record, task, adapter, ctxData, caller, surfaceOnAuth = true, passStatus = 'preflight', probeExternalWindow = false }) {
    const account = ctxData.accountsById.get(task.accountId)
    if (!account) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'not-found',
        message: 'Account record no longer exists',
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: 'Account record no longer exists' })
      return { passed: false, record: res.record, account: null, profile: null, exitKey: task.exitKey }
    }
    assertAccountAgentUsable(account, caller)
    if (account.status === 'paused') {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'account_paused',
        message: `Account "${account.handle}" is paused and cannot run publish tasks.`,
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, status: 'failed', record: res.record, account, profile: null, exitKey: task.exitKey }
    }
    if (isAccountLoginConfirmedInvalid(account)) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'needs_human_auth',
        reasonCode: 'account_login_invalid',
        message: `Account "${account.handle}" login state is "${account.loginState}"; re-authenticate before publishing.`,
      })
      emitProgress({ record: res.record, task, status: 'needs_human_auth', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, status: 'needs_human_auth', record: res.record, account, profile: null, exitKey: task.exitKey }
    }

    const { profile: resolvedProfile, proxy, exitKey } = resolveProxyForAccount(account, ctxData)
    const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)

    if (!profile) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'profile-required',
        exitKey,
        message: 'Bind an isolated fingerprint browser profile before publishing.',
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile: null, exitKey }
    }

    const consistency = evaluateAccountConsistency({
      account,
      profile,
      proxy,
      allAccounts: ctxData.accounts,
      allProxies: ctxData.proxies,
    })
    if (consistency.level === 'high') {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'consistency-high-risk',
        exitKey,
        message: consistency.warnings.join('; ') || 'High anti-association consistency risk blocked preflight.',
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    const riskGate = await riskController.checkPreflight({ account, exitKey })
    if (!riskGate.allowed) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: riskGate.code,
        exitKey,
        message: riskGate.reason,
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    if (probeExternalWindow) {
      await probeExternalWindowReuse({ taskId: task.id, profile, headless: record.headless })
    }

    let sessionRes
    try {
      sessionRes = await adapter.inspectSession({ driver, account, profile, record })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
      sessionRes = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
    }
    const rawStatus = sessionRes.status || (sessionRes.ok ? 'preflight' : 'failed')
    const status = rawStatus === 'preflight' ? passStatus : rawStatus
    if (surfaceOnAuth && status === 'needs_human_auth') {
      await surfaceBrowserForHumanAuth(profile)
    }
    const res = await recordsStore.updateTask(recordId, task.id, {
      status,
      reasonCode: sessionRes.reasonCode || null,
      exitKey,
      studioUrl: sessionRes.studioUrl || adapter.studioUrl,
      message: sessionRes.message || 'Preflight passed',
      ...(status === 'queued' && rawStatus === 'preflight' ? { historyDetail: 'publish_now_preflight_passed' } : {}),
    })
    if (status === 'failed' || status === 'needs_human_auth' || status === 'queued') {
      emitProgress({
        record: res.record,
        task: { ...task, status },
        status,
        phase: status === 'queued' ? 'queued' : 'preflight',
        detail: sessionRes.message || '',
      })
    }
    return { passed: rawStatus === 'preflight', status, record: res.record, account, profile, exitKey }
  }

  async function finalizeTaskSubmitOutcome({ recordId, task, account, exitKey, adapter, outcome }) {
    if (outcome.status === 'published') {
      await riskController.recordWriteSuccess({ accountId: account.id, exitKey, detail: `published:${recordId}` })
    } else if (
      outcome.status === 'failed' &&
      outcome.reasonCode !== 'platform_draft_unsupported' &&
      outcome.reasonCode !== 'cancelled' &&
      outcome.reasonCode !== 'cancelled_by_user'
    ) {
      await riskController.recordWriteFailure({
        accountId: account.id,
        exitKey,
        reason: outcome.reasonCode || outcome.message || 'submit_failed',
        severe: outcome.severe === true,
      })
    }

    const ambiguous = Boolean(outcome.ambiguousAfterSubmit || outcome.status === 'uncertain')
    const nextStatus = ambiguous ? 'uncertain' : (outcome.status || 'uncertain')
    const updated = await recordsStore.updateTask(recordId, task.id, {
      status: nextStatus,
      ambiguousAfterSubmit: ambiguous,
      reasonCode: outcome.reasonCode || null,
      publishedUrl: outcome.publishedUrl || null,
      studioUrl: outcome.studioUrl || task.studioUrl || adapter.studioUrl,
      progress: null,
      message: outcome.message || null,
    })
    emitProgress({
      record: updated.record,
      task,
      status: nextStatus,
      phase: nextStatus,
      percent: nextStatus === 'published' || nextStatus === 'saved_to_platform_draft' ? 100 : null,
      detail: outcome.message || '',
    })
    return { record: updated.record, nextStatus }
  }

  async function resolveCancelledSubmitOutcome({ recordId, taskId, outcome, adapter }) {
    if (cancelledDuringSubmitTaskIds.has(taskId)) {
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: 'cancelled_during_submit',
        studioUrl: outcome?.studioUrl || adapter.studioUrl,
        ambiguousAfterSubmit: true,
        message: 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
      }
    }
    const persisted = await recordsStore.getById(recordId).catch(() => null)
    const persistedTask = persisted?.tasks?.find((t) => t.id === taskId)
    if (persistedTask?.status === 'uncertain' || persistedTask?.ambiguousAfterSubmit) {
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: persistedTask.reasonCode || 'cancelled_during_submit',
        studioUrl: outcome?.studioUrl || adapter.studioUrl,
        ambiguousAfterSubmit: true,
        message: persistedTask.message || 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
      }
    }
    return {
      ok: false,
      status: 'cancelled',
      reasonCode: 'cancelled_by_user',
      studioUrl: outcome?.studioUrl || adapter.studioUrl,
      ambiguousAfterSubmit: false,
      message: 'Publish task cancelled by user.',
    }
  }

  async function runPreflight({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)
    const explicitSingleTask = Boolean(taskId)

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        if (explicitSingleTask) {
          throw new SocialError(
            'uncertain-locked',
            `Task "${task.id}" is in uncertain state and cannot run preflight until manually verified`,
          )
        }
        continue
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot run preflight`)
        }
        continue
      }
      const step = await executeTaskPreflight({ recordId, record, task, adapter, ctxData, caller })
      latestRecord = step.record
    }
    return latestRecord
  }

  async function injectDraft({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)
    const explicitSingleTask = Boolean(taskId)

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        if (explicitSingleTask) {
          throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic re-injection`)
        }
        continue
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot be re-injected`)
        }
        continue
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      if (account.status === 'paused') {
        const pausedRes = await recordsStore.updateTask(recordId, task.id, {
          status: 'failed',
          reasonCode: 'account_paused',
          message: `Account "${account.handle}" is paused and cannot run publish tasks.`,
        })
        latestRecord = pausedRes.record
        continue
      }
      if (isAccountLoginConfirmedInvalid(account)) {
        const authRes = await recordsStore.updateTask(recordId, task.id, {
          status: 'needs_human_auth',
          reasonCode: 'account_login_invalid',
          message: `Account "${account.handle}" login state is "${account.loginState}"; re-authenticate before publishing.`,
        })
        latestRecord = authRes.record
        continue
      }
      const { profile: resolvedProfile } = resolveProxyForAccount(account, ctxData)
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
      if (!profile) throw new SocialError('invalid-input', `Account "${account.handle}" has no bound browser profile`)

      const controller = new AbortController()
      activeTaskControllers.set(task.id, controller)
      const uploadTimeoutMs = await resolveUploadTimeoutMs()
      const onProgress = createTaskProgressReporter(recordId, task.id, {
        label: buildTaskLabel(record, task),
        platform: record.platform,
        accountId: task.accountId,
      })
      await recordsStore.updateTask(recordId, task.id, { status: 'inject', historyDetail: 'inject_started', progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() } })
      emitProgress({ record, task, status: 'inject', phase: 'inject' })
      let outcome
      try {
        outcome = await withOptionalProfileLock(profile.id, async () => {
          await probeExternalWindowReuse({ taskId: task.id, profile, headless: record.headless })
          return adapter.injectDraft({
            driver,
            account,
            profile,
            record,
            task,
            signal: controller.signal,
            uploadTimeoutMs,
            onProgress,
          })
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
        outcome = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      } finally {
        activeTaskControllers.delete(task.id)
        externalWindowTaskIds.delete(task.id)
      }
      if ((cancelledTaskIds.has(task.id) || controller.signal.aborted) && outcome?.status !== 'uncertain') {
        cancelledTaskIds.delete(task.id)
        outcome = { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user', studioUrl: outcome?.studioUrl || adapter.studioUrl, message: 'Publish task cancelled by user.' }
      }
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: outcome.status || (outcome.ok ? 'awaiting_confirm' : 'failed'),
        reasonCode: outcome.reasonCode || null,
        studioUrl: outcome.studioUrl || adapter.studioUrl,
        progress: null,
        message: outcome.message || 'Draft prepared in Creator Studio; awaiting single-click confirmation.',
      })
      emitProgress({
        record: res.record,
        task,
        status: outcome.ok ? 'completed' : (outcome.status || 'failed'),
        phase: outcome.ok ? 'awaiting_confirm' : (outcome.status || 'failed'),
        percent: outcome.ok ? 100 : null,
        detail: outcome.message || '',
      })
      if (res.task?.status === 'needs_human_auth') {
        await surfaceBrowserForHumanAuth(profile)
      }
      latestRecord = res.record
    }
    return latestRecord
  }

  async function rollbackUnfinishedClaims(recordId, claimed, historyDetail) {
    for (const entry of claimed) {
      if (entry.done) continue
      const tId = entry.taskId || entry.task?.id || entry.item?.task?.id
      if (!tId) continue
      const rolled = await recordsStore.updateTask(recordId, tId, (prev) => (
        prev.status === 'queued' || prev.status === 'submitting'
          ? { status: entry.prevStatus, historyDetail }
          : {}
      )).catch(() => null)
      if (progressHub) {
        emitProgress({
          record: rolled?.record || { id: recordId },
          task: entry.item?.task || entry.task || { id: tId },
          status: 'cancelled',
          phase: historyDetail || 'rollback',
          detail: 'Queued claim reverted before dispatch.',
        })
      }
    }
  }

  async function executeSingleConfirmTask({ recordId, task, account, profile, exitKey, adapter, effectiveRecord, shouldAutoClose, caller = 'agent' }) {
    let outcome = null
    let submitAttempted = false
    const currentRec = await recordsStore.getById(recordId).catch(() => null)
    const freshTask = currentRec?.tasks?.find((t) => t.id === task.id) || task
    if (freshTask.status === 'uncertain' || freshTask.ambiguousAfterSubmit) {
      throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against submission`)
    }
    if (freshTask.status === 'published' || freshTask.status === 'saved_to_platform_draft' || freshTask.status === 'cancelled' || cancelledTaskIds.has(task.id)) {
      cancelledTaskIds.delete(task.id)
      return currentRec || null
    }
    let effectiveAccount = account
    try {
      effectiveAccount = await accountsStore.getById(task.accountId)
    } catch (err) {
      if (!(err instanceof SocialError && err.code === 'not-found')) throw err
      effectiveAccount = null
    }
    if (!effectiveAccount) {
      throw new SocialError('not-found', `Account "${task.accountId}" not found`)
    }
    if (caller === 'agent') {
      assertAccountAgentUsable(effectiveAccount, caller)
    }
    if (effectiveAccount.status === 'paused') {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'account_paused',
        progress: null,
        message: `Account "${effectiveAccount.handle}" is paused and cannot run publish tasks.`,
      })
      emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return res.record
    }
    if (isAccountLoginConfirmedInvalid(effectiveAccount)) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'needs_human_auth',
        reasonCode: 'account_login_invalid',
        progress: null,
        message: `Account "${effectiveAccount.handle}" login state is "${effectiveAccount.loginState}"; re-authenticate before publishing.`,
      })
      emitProgress({ record: res.record, task, status: 'needs_human_auth', phase: 'preflight', detail: res.task?.message || '' })
      return res.record
    }
    const isPlatformDraft = effectiveRecord.publishAction === 'platform_draft'
    const controller = new AbortController()
    activeTaskControllers.set(task.id, controller)
    const uploadTimeoutMs = await resolveUploadTimeoutMs()
    const onProgress = createTaskProgressReporter(recordId, task.id, {
      label: buildTaskLabel(effectiveRecord, task),
      platform: effectiveRecord.platform,
      accountId: task.accountId,
    })
    let finalStatus = freshTask.status
    try {
      const slot = await riskController.acquireWriteSlot({ account: effectiveAccount, taskId: task.id, exitKey })
      try {
        if (cancelledTaskIds.has(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(recordId, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          finalStatus = 'cancelled'
          return canceledRes.record
        }
        let abortedBeforeSubmit = false
        const enterSubmittingRes = await recordsStore.updateTask(recordId, task.id, (prev) => {
          if (prev.status === 'cancelled' || cancelledTaskIds.has(task.id) || controller.signal.aborted) {
            abortedBeforeSubmit = true
            return {
              status: 'cancelled',
              reasonCode: prev.reasonCode || 'cancelled_by_user',
              progress: null,
              message: prev.message || 'Publish task cancelled by user.',
            }
          }
          return {
            status: 'submitting',
            historyDetail: isPlatformDraft ? 'single_click_save_draft' : 'single_click_submit',
            progress: { phase: 'uploading', percent: null, detail: '', updatedAt: new Date().toISOString() },
          }
        })
        if (abortedBeforeSubmit) {
          finalStatus = 'cancelled'
          return enterSubmittingRes.record
        }
        submitAttempted = true
        finalStatus = 'uncertain'
        try {
          outcome = await withOptionalProfileLock(profile?.id, async () => {
            await probeExternalWindowReuse({ taskId: task.id, profile, headless: effectiveRecord.headless })
            const args = {
              driver,
              account: effectiveAccount,
              profile,
              record: effectiveRecord,
              task,
              signal: controller.signal,
              uploadTimeoutMs,
              onProgress,
            }
            return isPlatformDraft ? adapter.savePlatformDraft(args) : adapter.submitDraft(args)
          })
        } catch (err) {
          const clicked = Boolean(
            err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
          )
          const msg = err instanceof Error ? err.message : String(err)
          logger?.warn?.('omnimux-social: adapter submitDraft threw unexpectedly', { error: msg, clicked })
          outcome = clicked
            ? {
                ok: false,
                status: 'uncertain',
                reasonCode: 'post_submit_error',
                studioUrl: adapter.studioUrl,
                ambiguousAfterSubmit: true,
                message: `Publish state became uncertain after single-click submit: ${msg}`,
              }
            : {
                ok: false,
                status: 'failed',
                reasonCode: err instanceof SocialError ? err.code : 'submit-failed',
                studioUrl: adapter.studioUrl,
                ambiguousAfterSubmit: false,
                message: msg,
              }
        }
      } finally {
        slot.release()
      }

      const isTerminalSuccessOrUncertain = (
        outcome?.status === 'published' ||
        outcome?.status === 'saved_to_platform_draft' ||
        outcome?.status === 'uncertain' ||
        outcome?.ambiguousAfterSubmit === true
      )
      if ((cancelledTaskIds.has(task.id) || controller.signal.aborted) && !isTerminalSuccessOrUncertain) {
        outcome = await resolveCancelledSubmitOutcome({ recordId, taskId: task.id, outcome, adapter })
      }

      const finalized = await finalizeTaskSubmitOutcome({
        recordId,
        task,
        account: effectiveAccount,
        exitKey,
        adapter,
        outcome,
      })
      finalStatus = finalized.nextStatus
      if (finalStatus === 'needs_human_auth') {
        await surfaceBrowserForHumanAuth(profile)
      }
      return finalized.record
    } finally {
      activeTaskControllers.delete(task.id)
      const reusedExternalWindow = externalWindowTaskIds.delete(task.id)
      cancelledTaskIds.delete(task.id)
      cancelledDuringSubmitTaskIds.delete(task.id)
      if (submitAttempted) {
        if (
          shouldAutoClose &&
          !reusedExternalWindow &&
          finalStatus !== 'needs_human_auth' &&
          outcome?.reasonCode !== 'manual_studio_confirmation_required' &&
          profile?.id &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profile.id }).catch((err) => {
            logger?.warn?.('omnimux-social: confirmPublish autoClose warning', { profileId: profile.id, error: err?.message })
          })
        }
        notifyPublishedAccount({ status: finalStatus, account: effectiveAccount, recordId, taskId: task.id })
      }
    }
  }

  function runQueuedTaskWithFailureGuard({ recordId, taskId, studioUrl, fallbackCode, runner }) {
    return runner().catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : fallbackCode
      const failedRes = await recordsStore.updateTask(recordId, taskId, {
        status: 'failed',
        reasonCode: code,
        studioUrl,
        progress: null,
        message: msg,
      }).catch((persistErr) => {
        logger?.warn?.('omnimux-social: failed to persist queued task error', {
          recordId,
          taskId,
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
        })
        return null
      })
      if (progressHub) {
        emitProgress({
          record: failedRes?.record || { id: recordId },
          task: failedRes?.task || { id: taskId },
          status: 'failed',
          phase: 'failed',
          detail: msg,
        })
      }
      return null
    })
  }

  async function confirmPublish({ recordId, taskId, confirm, autoClose, headless, async = false, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Final single-click publish requires explicit confirm: true')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const effectiveRecord = headless !== undefined ? { ...record, headless: headless !== false } : record
    const shouldAutoClose = (autoClose ?? record.autoClose) !== false
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)

    const prepared = []
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and must be manually resolved before any action`)
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft') continue
      if (task.status !== 'awaiting_confirm') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage; inject draft before confirm_publish`)
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      const { profile: resolvedProfile, exitKey: resolvedExitKey } = resolveProxyForAccount(account, ctxData)
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
      const exitKey = resolvedExitKey !== 'direct:local' ? resolvedExitKey : (task.exitKey || resolvedExitKey)
      prepared.push({ task, account, profile, exitKey })
    }

    if (prepared.length === 0) return record

    const claimed = []
    let latestRecord = record
    try {
      for (const item of prepared) {
        const res = await recordsStore.updateTask(recordId, item.task.id, (prev) => {
          if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and must be manually resolved before any action`)
          }
          if (prev.status !== 'awaiting_confirm') {
            throw new SocialError('conflict', `Task "${prev.id}" is in "${prev.status}" stage; inject draft before confirm_publish`)
          }
          if (async === true) {
            return {
              status: 'queued',
              reasonCode: null,
              message: 'Queued for background single-click publish',
              historyDetail: 'queued_confirm_publish',
            }
          }
          return {
            status: 'submitting',
            reasonCode: null,
            message: 'Starting single-click publish',
            historyDetail: 'sync_confirm_publish_claim',
          }
        })
        claimed.push({ item, prevStatus: item.task.status, done: false })
        latestRecord = res.record
        emitProgress({
          record: latestRecord,
          task: item.task,
          status: async === true ? 'queued' : 'submitting',
          phase: async === true ? 'queued' : 'uploading',
        })
      }
    } catch (claimErr) {
      await rollbackUnfinishedClaims(recordId, claimed, 'rollback_confirm_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        const item = entry.item
        enqueueAccountJob(item.task.accountId, () =>
          runQueuedTaskWithFailureGuard({
            recordId,
            taskId: item.task.id,
            studioUrl: adapter.studioUrl,
            fallbackCode: 'confirm-publish-failed',
            runner: () =>
              executeSingleConfirmTask({
                recordId,
                task: item.task,
                account: item.account,
                profile: item.profile,
                exitKey: item.exitKey,
                adapter,
                effectiveRecord,
                shouldAutoClose,
                caller,
              }),
          }),
        )
      }
      return latestRecord
    }

    try {
      for (const entry of claimed) {
        const item = entry.item
        latestRecord = await executeSingleConfirmTask({
          recordId,
          task: item.task,
          account: item.account,
          profile: item.profile,
          exitKey: item.exitKey,
          adapter,
          effectiveRecord,
          shouldAutoClose,
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await rollbackUnfinishedClaims(recordId, claimed, 'rollback_sync_confirm_failure')
      throw err
    }
  }

  async function executeSinglePublishNowTask({ baseRecord, task, effectiveRecord, adapter, ctxData, caller }) {
    const currentRec = await recordsStore.getById(baseRecord.id).catch(() => null)
    const freshTask = currentRec?.tasks?.find((t) => t.id === task.id) || task
    if (cancelledTaskIds.has(task.id) || freshTask.status === 'cancelled') {
      cancelledTaskIds.delete(task.id)
      return currentRec || baseRecord
    }

    const runtimeCtx = ctxData || (await loadRuntimeContext())
    const prelimAccount = runtimeCtx.accountsById.get(task.accountId)
    const lockProfileId = prelimAccount?.profileId || task.profileId || null

    return withOptionalProfileLock(lockProfileId, async () => {
      if (cancelledTaskIds.has(task.id)) {
        cancelledTaskIds.delete(task.id)
        return (await recordsStore.getById(baseRecord.id).catch(() => null)) || baseRecord
      }

      let profile = null
      let cdpSession = null
      let lastStatus = task.status
      let handoffMode = null
      let reasonCode = null
      const controller = new AbortController()
      activeTaskControllers.set(task.id, controller)
      const uploadTimeoutMs = await resolveUploadTimeoutMs()
      const onProgress = createTaskProgressReporter(baseRecord.id, task.id, {
        label: buildTaskLabel(effectiveRecord, task),
        platform: effectiveRecord.platform,
        accountId: task.accountId,
      })
      const isPlatformDraft = effectiveRecord.publishAction === 'platform_draft'

      try {
        const pre = await executeTaskPreflight({
          recordId: baseRecord.id,
          record: effectiveRecord,
          task,
          adapter,
          ctxData: runtimeCtx,
          caller,
          surfaceOnAuth: false,
          passStatus: 'queued',
          probeExternalWindow: true,
        })
        let latestRecord = pre.record
        profile = pre.profile
        lastStatus = pre.status || 'failed'
        if (!pre.passed) return latestRecord

        if (cancelledTaskIds.has(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(baseRecord.id, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          lastStatus = 'cancelled'
          return canceledRes.record
        }

        if (typeof driver?.openCdpPage === 'function' && profile?.id) {
          cdpSession = await driver.openCdpPage({
            profileId: profile.id,
            background: effectiveRecord.headless !== false,
            urlHint: adapter.urlHint || adapter.platform,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: publishNow openCdpPage unavailable', { error: err?.message })
            return null
          })
        }

        await recordsStore.updateTask(baseRecord.id, task.id, {
          status: 'inject',
          historyDetail: 'publish_now_inject',
          progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() },
        })
        emitProgress({ record: effectiveRecord, task, status: 'inject', phase: 'inject' })
        let injectOutcome
        try {
          injectOutcome = await adapter.injectDraft({
            driver,
            account: pre.account,
            profile,
            record: effectiveRecord,
            task,
            cdpSession,
            signal: controller.signal,
            uploadTimeoutMs,
            onProgress,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          injectOutcome = { ok: false, status: 'failed', reasonCode: 'inject-failed', studioUrl: adapter.studioUrl, message: msg }
        }
        if ((cancelledTaskIds.has(task.id) || controller.signal.aborted) && injectOutcome?.status !== 'uncertain') {
          injectOutcome = { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user', studioUrl: injectOutcome?.studioUrl || adapter.studioUrl, message: 'Publish task cancelled by user.' }
        }
        handoffMode = injectOutcome?.handoffMode || null
        const injectNextStatus = injectOutcome.status || (injectOutcome.ok ? 'awaiting_confirm' : 'failed')
        const injectedStep = await recordsStore.updateTask(baseRecord.id, task.id, {
          status: injectNextStatus,
          reasonCode: injectOutcome.reasonCode || null,
          studioUrl: injectOutcome.studioUrl || adapter.studioUrl,
          progress: injectNextStatus === 'awaiting_confirm' ? undefined : null,
          message: injectOutcome.message || 'Draft prepared in Creator Studio.',
        })
        latestRecord = injectedStep.record
        lastStatus = injectNextStatus
        reasonCode = injectOutcome.reasonCode || null
        if (injectNextStatus !== 'awaiting_confirm') {
          emitProgress({
            record: latestRecord,
            task,
            status: injectNextStatus,
            phase: injectNextStatus,
            percent: injectNextStatus === 'published' || injectNextStatus === 'saved_to_platform_draft' ? 100 : null,
            detail: injectOutcome.message || '',
          })
          return latestRecord
        }
        if (injectOutcome?.injected === false || handoffMode === 'browser_assisted') {
          emitProgress({
            record: latestRecord,
            task,
            status: 'completed',
            phase: 'awaiting_confirm',
            percent: 100,
            detail: injectOutcome.message || '',
          })
          return latestRecord
        }

        if (cancelledTaskIds.has(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(baseRecord.id, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          lastStatus = 'cancelled'
          return canceledRes.record
        }

        const exitKey = pre.exitKey !== 'direct:local' ? pre.exitKey : (task.exitKey || pre.exitKey)
        const slot = await riskController.acquireWriteSlot({ account: pre.account, taskId: task.id, exitKey })
        let submitOutcome
        let abortedBeforeSubmit = false
        try {
          if (cancelledTaskIds.has(task.id) || controller.signal.aborted) {
            abortedBeforeSubmit = true
          } else {
            await recordsStore.updateTask(baseRecord.id, task.id, (prev) => {
              if (prev.status === 'cancelled' || cancelledTaskIds.has(task.id) || controller.signal.aborted) {
                abortedBeforeSubmit = true
                return {
                  status: 'cancelled',
                  reasonCode: prev.reasonCode || 'cancelled_by_user',
                  progress: null,
                  message: prev.message || 'Publish task cancelled by user.',
                }
              }
              return {
                status: 'submitting',
                historyDetail: isPlatformDraft ? 'publish_now_save_draft' : 'publish_now_submit',
                progress: { phase: 'uploading', percent: null, detail: '', updatedAt: new Date().toISOString() },
              }
            })
          }
          if (abortedBeforeSubmit) {
            submitOutcome = {
              ok: false,
              status: 'cancelled',
              reasonCode: 'cancelled_by_user',
              studioUrl: adapter.studioUrl,
              ambiguousAfterSubmit: false,
              message: 'Publish task cancelled by user.',
            }
          } else {
            try {
              const actionArgs = {
                driver,
                account: pre.account,
                profile,
                record: effectiveRecord,
                task,
                cdpSession,
                signal: controller.signal,
                uploadTimeoutMs,
                onProgress,
              }
              submitOutcome = isPlatformDraft
                ? await adapter.savePlatformDraft(actionArgs)
                : await adapter.submitDraft(actionArgs)
            } catch (err) {
              const clicked = Boolean(
                err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
              )
              const msg = err instanceof Error ? err.message : String(err)
              submitOutcome = clicked
                ? { ok: false, status: 'uncertain', reasonCode: 'post_submit_error', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: true, message: `Publish state became uncertain after click: ${msg}` }
                : { ok: false, status: 'failed', reasonCode: 'submit-failed', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: false, message: msg }
            }
          }
        } finally {
          slot.release()
        }

        const isTerminalSuccessOrUncertain = (
          submitOutcome?.status === 'published' ||
          submitOutcome?.status === 'saved_to_platform_draft' ||
          submitOutcome?.status === 'uncertain' ||
          submitOutcome?.ambiguousAfterSubmit === true
        )
        if ((cancelledTaskIds.has(task.id) || controller.signal.aborted) && !isTerminalSuccessOrUncertain) {
          submitOutcome = await resolveCancelledSubmitOutcome({ recordId: baseRecord.id, taskId: task.id, outcome: submitOutcome, adapter })
        }

        reasonCode = submitOutcome.reasonCode || null
        const finalized = await finalizeTaskSubmitOutcome({
          recordId: baseRecord.id,
          task,
          account: pre.account,
          exitKey,
          adapter,
          outcome: submitOutcome,
        })
        latestRecord = finalized.record
        lastStatus = finalized.nextStatus
        return latestRecord
      } finally {
        activeTaskControllers.delete(task.id)
        const reusedExternalWindow = externalWindowTaskIds.delete(task.id)
        cancelledTaskIds.delete(task.id)
        cancelledDuringSubmitTaskIds.delete(task.id)
        if (lastStatus === 'needs_human_auth') {
          await surfaceBrowserForHumanAuth(profile, cdpSession)
        }
        await cdpSession?.dispose?.().catch(() => {})
        if (
          effectiveRecord.autoClose !== false &&
          !reusedExternalWindow &&
          lastStatus !== 'needs_human_auth' &&
          handoffMode !== 'browser_assisted' &&
          reasonCode !== 'manual_studio_confirmation_required' &&
          profile?.id &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profile.id }).catch((err) => {
            logger?.warn?.('omnimux-social: publishNow autoClose warning', { profileId: profile.id, error: err?.message })
          })
        }
        notifyPublishedAccount({ status: lastStatus, account: { id: task.accountId, platform: baseRecord.platform }, recordId: baseRecord.id, taskId: task.id })
      }
    })
  }

  /**
   * Single-call background/headless workflow (`preflight -> inject -> single-click submit -> verify -> auto-close`).
   */
  async function publishNow({
    recordId,
    taskId,
    confirm,
    headless,
    autoClose,
    async = false,
    caller = 'agent',
    ...draftInput
  } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Direct publishNow requires explicit confirm: true')
    }
    const baseRecord = recordId
      ? await recordsStore.getById(recordId)
      : await createDraft({ ...draftInput, headless: headless !== false, autoClose: autoClose !== false }, { caller })
    if (!baseRecord) throw new SocialError('not-found', `Publish record "${recordId}" not found`)

    const effectiveRecord = {
      ...baseRecord,
      headless: headless !== undefined ? headless !== false : baseRecord.headless !== false,
      autoClose: autoClose !== undefined ? autoClose !== false : baseRecord.autoClose !== false,
    }
    const adapter = adapters.get(baseRecord.platform)
    const targets = selectTargetTasks(baseRecord, taskId)
    const eligibleTargets = []

    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic publishing`)
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft') continue
      if (ACTIVE_PUBLISH_STATUSES.has(task.status) || task.status === 'cancelled') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage and cannot publishNow`)
      }
      eligibleTargets.push(task)
    }

    if (eligibleTargets.length === 0) return baseRecord

    const ctxData = async === true ? null : await loadRuntimeContext()
    const accountsById = ctxData
      ? ctxData.accountsById
      : new Map((await accountsStore.list()).map((a) => [a.id, a]))
    for (const task of eligibleTargets) {
      const account = accountsById.get(task.accountId)
      if (!account) {
        throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      }
      assertAccountAgentUsable(account, caller)
    }

    const claimed = []
    let latestRecord = baseRecord
    try {
      for (const task of eligibleTargets) {
        const claimedRes = await recordsStore.updateTask(baseRecord.id, task.id, (prev) => {
          if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against automatic publishing`)
          }
          if (prev.status === 'published' || prev.status === 'saved_to_platform_draft' || ACTIVE_PUBLISH_STATUSES.has(prev.status) || prev.status === 'cancelled') {
            throw new SocialError('conflict', `Task "${prev.id}" is in "${prev.status}" stage and cannot publishNow`)
          }
          return {
            status: 'queued',
            reasonCode: null,
            message: async === true ? 'Queued for background publishing' : 'Starting publish workflow',
            historyDetail: async === true ? 'queued_publish_now' : 'sync_publish_now_claim',
          }
        })
        claimed.push({ task, prevStatus: task.status, done: false })
        latestRecord = claimedRes.record
      }
    } catch (claimErr) {
      await rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_publish_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        enqueueAccountJob(entry.task.accountId, () =>
          runQueuedTaskWithFailureGuard({
            recordId: baseRecord.id,
            taskId: entry.task.id,
            studioUrl: adapter.studioUrl,
            fallbackCode: 'publish-failed',
            runner: () =>
              executeSinglePublishNowTask({
                baseRecord,
                task: entry.task,
                effectiveRecord,
                adapter,
                ctxData: null,
                caller,
              }),
          }),
        )
      }
      return latestRecord
    }

    try {
      for (const entry of claimed) {
        latestRecord = await executeSinglePublishNowTask({
          baseRecord,
          task: entry.task,
          effectiveRecord,
          adapter,
          ctxData,
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_sync_publish_failure')
      throw err
    }
  }

  async function retryTask({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = record.tasks.find((t) => t.id === taskId)
    if (!task) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    if (!isRetryableTask(task)) {
      throw new SocialError(
        task.status === 'uncertain' || task.ambiguousAfterSubmit ? 'uncertain-locked' : 'conflict',
        task.status === 'uncertain' || task.ambiguousAfterSubmit
          ? `Task "${taskId}" is in uncertain state (isRetryableTask=false); verify in Creator Studio and call resolve_uncertain instead of retrying`
          : `Task "${taskId}" in state "${task.status}" is not retryable`,
      )
    }
    const ctxData = await loadRuntimeContext()
    const account = ctxData.accountsById.get(task.accountId)
    if (account) assertAccountAgentUsable(account, caller)

    await recordsStore.updateTask(recordId, taskId, {
      status: 'draft',
      reasonCode: null,
      message: 'Queued for clean preflight retry',
    })
    return runPreflight({ recordId, taskId, caller })
  }

  async function resolveUncertain({ recordId, taskId, resolution, reason, confirm, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Resolving an uncertain task requires explicit confirm: true')
    }
    if (resolution !== 'confirmed_published' && resolution !== 'confirmed_not_published') {
      throw new SocialError('invalid-input', 'resolution must be "confirmed_published" or "confirmed_not_published"')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = record.tasks.find((t) => t.id === taskId)
    if (!task) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    if (task.status !== 'uncertain') {
      throw new SocialError('conflict', `Task "${taskId}" is "${task.status}", not uncertain`)
    }
    if (caller === 'agent') {
      let account = null
      try {
        account = await accountsStore.getById(task.accountId)
      } catch (err) {
        if (!(err instanceof SocialError && err.code === 'not-found')) throw err
      }
      if (account) assertAccountAgentUsable(account, caller)
    }

    const nextStatus = resolution === 'confirmed_published' ? 'published' : 'failed'
    if (resolution === 'confirmed_published') {
      await riskController.recordWriteSuccess({
        accountId: task.accountId,
        exitKey: task.exitKey,
        detail: `human_resolved_published:${record.id}`,
      })
    }

    const updated = await recordsStore.updateTask(recordId, taskId, {
      status: nextStatus,
      ambiguousAfterSubmit: false,
      humanResolution: {
        resolution,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : resolution,
        at: new Date().toISOString(),
      },
      reasonCode: resolution,
      message: typeof reason === 'string' && reason.trim() ? reason.trim() : `Manually verified as ${resolution}`,
    })
    return updated.record
  }

  async function listRecords(query = {}) {
    return recordsStore.list(query)
  }

  async function getRecord(recordId) {
    const rec = await recordsStore.getById(recordId)
    if (!rec) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    return rec
  }

  async function deleteRecord({ recordId, confirm, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Deleting a publish record requires explicit confirm: true')
    }
    const existing = await recordsStore.getById(recordId)
    if (!existing) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    if ((existing.tasks || []).some((t) => ACTIVE_PUBLISH_STATUSES.has(t.status))) {
      throw new SocialError('conflict', 'Cannot delete publish record while tasks are queued or active')
    }
    if (caller === 'agent') {
      const accountsById = new Map((await accountsStore.list()).map((a) => [a.id, a]))
      for (const task of existing.tasks || []) {
        const account = accountsById.get(task.accountId)
        if (account) assertAccountAgentUsable(account, caller)
      }
    }
    const removed = await recordsStore.remove(recordId)
    return { ok: true, deleted: recordId, record: removed }
  }

  async function cancelTask({ recordId, taskId, accountId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    let targets = Array.isArray(record.tasks) ? record.tasks : []
    if (taskId) {
      targets = targets.filter((t) => t.id === taskId)
    } else if (accountId) {
      targets = targets.filter((t) => t.accountId === accountId)
    }
    if (targets.length === 0) {
      throw new SocialError('not-found', `Publish task "${taskId || accountId || ''}" not found`)
    }
    const explicitSingle = Boolean(taskId || accountId)
    const accountsById = caller === 'agent'
      ? new Map((await accountsStore.list()).map((a) => [a.id, a]))
      : null
    let latestRecord = record
    for (const task of targets) {
      if (caller === 'agent' && accountsById) {
        const acc = accountsById.get(task.accountId)
        if (acc) assertAccountAgentUsable(acc, caller)
      }
      let didCancel = false
      const res = await recordsStore.updateTask(recordId, task.id, (prev) => {
        if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
          if (explicitSingle) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against cancellation`)
          }
          return {}
        }
        if (prev.status === 'published' || prev.status === 'saved_to_platform_draft') {
          if (explicitSingle) {
            throw new SocialError('conflict', `Task "${prev.id}" is already completed (${prev.status}) and cannot be cancelled`)
          }
          return {}
        }
        if (prev.status === 'cancelled') return {}
        didCancel = true
        cancelledTaskIds.add(task.id)
        if (prev.status === 'submitting') {
          cancelledDuringSubmitTaskIds.add(task.id)
          return {
            status: 'uncertain',
            ambiguousAfterSubmit: true,
            reasonCode: 'cancelled_during_submit',
            progress: null,
            message: 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
            historyDetail: 'cancelled_during_submit',
          }
        }
        return {
          status: 'cancelled',
          reasonCode: 'cancelled_by_user',
          progress: null,
          message: 'Publish task cancelled by user.',
          historyDetail: 'cancelled_by_user',
        }
      })
      if (didCancel) {
        const controller = activeTaskControllers.get(task.id)
        if (controller && !controller.signal.aborted) {
          controller.abort()
        }
        emitProgress({
          record: res.record,
          task,
          status: res.task?.status === 'uncertain' ? 'uncertain' : 'cancelled',
          phase: res.task?.status === 'uncertain' ? 'uncertain' : 'cancelled',
          detail: res.task?.message || '',
        })
      }
      latestRecord = res.record
    }
    return latestRecord
  }

  async function reconcileOrphanedTasks() {
    return recordsStore.reconcileOrphanedTasks()
  }

  async function getClearStats() {
    return recordsStore.getClearStats()
  }

  async function clearRecords({ scope } = {}) {
    return recordsStore.clearByScope(scope)
  }

  async function dispose({ waitMs = 0 } = {}) {
    disposed = true
    for (const controller of activeTaskControllers.values()) {
      if (!controller.signal.aborted) {
        controller.abort()
      }
    }
    const pending = Promise.allSettled([...activeJobs])
    if (waitMs > 0 && activeJobs.size > 0) {
      await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, waitMs))])
      return
    }
    await pending
  }

  function getSummaryFromRecords(records = []) {
    let awaitingConfirm = 0
    let uncertain = 0
    let needsHumanAuth = 0
    let published = 0
    let savedToPlatformDraft = 0
    for (const r of records) {
      for (const t of r.tasks || []) {
        if (t.status === 'awaiting_confirm') awaitingConfirm += 1
        else if (t.status === 'uncertain') uncertain += 1
        else if (t.status === 'needs_human_auth') needsHumanAuth += 1
        else if (t.status === 'published') published += 1
        else if (t.status === 'saved_to_platform_draft') savedToPlatformDraft += 1
      }
    }
    return {
      recordsTotal: records.length,
      awaitingConfirm,
      uncertain,
      needsHumanAuth,
      published,
      savedToPlatformDraft,
    }
  }

  return {
    adapters,
    stageMedia,
    stageCloudMedia,
    stageMediaBytes,
    openMediaPreview,
    listRecords,
    getRecord,
    createDraft,
    runPreflight,
    injectDraft,
    confirmPublish,
    publishNow,
    retryTask,
    resolveUncertain,
    cancelTask,
    reconcileOrphanedTasks,
    getClearStats,
    clearRecords,
    deleteRecord,
    getSummaryFromRecords,
    dispose,
  }
}
