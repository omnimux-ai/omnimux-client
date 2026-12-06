import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../errors.js'
import { evaluateAccountConsistency } from '../engine/consistency.js'
import { resolveExitKey } from '../risk/controller.js'
import { createAdapterRegistry } from './adapters/registry.js'

/**
 * Guard against blind duplicate retries.
 * Strictly returns `false` for `uncertain` tasks (or any task whose submit click was already dispatched).
 * @param {object | null | undefined} task
 * @returns {boolean}
 */
export function isRetryableTask(task) {
  if (!task || typeof task !== 'object') return false
  if (task.status === 'uncertain' || task.ambiguousAfterSubmit === true) return false
  if (task.status === 'published' || task.status === 'cancelled') return false
  if (task.status === 'awaiting_confirm' || task.status === 'submitting') return false
  return task.status === 'failed' || task.status === 'needs_human_auth' || task.status === 'draft'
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
 *   adapters?: ReturnType<typeof createAdapterRegistry>,
 *   onPublishedAccount?: (info: { accountId: string, platform: string, recordId: string, taskId: string }) => unknown,
 *   logger?: object,
 * }} deps
 */
export function createPublishOrchestrator(deps) {
  const { accountsStore, driver, mediaStore, recordsStore, riskController, onPublishedAccount, logger } = deps
  const adapters = deps.adapters || createAdapterRegistry()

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

  function assertAccountAgentUsable(account, caller) {
    if (caller === 'agent' && account.agent_usable !== true) {
      throw new SocialError(
        'account-not-usable',
        `Account "${account.handle}" (${account.id}) has agent_usable=false; owner must enable AI permission in the UI first`,
      )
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

  async function stageMediaBytes(input = {}) {
    return mediaStore.stageMediaBytes(input)
  }

  async function openMediaPreview(sha256) {
    return mediaStore.openMediaPreview(sha256)
  }

  async function createDraft(input = {}, { caller = 'agent' } = {}) {
    const platform = normalizePlatformId(input.platform || '')
    const adapter = adapters.get(platform)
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

    return recordsStore.create({
      platform,
      title: input.title,
      caption: input.caption,
      tags: input.tags,
      visibility: input.visibility,
      headless: input.headless,
      autoClose: input.autoClose,
      mode: input.mode,
      media,
      accounts: selectedAccounts,
    })
  }

  async function executeTaskPreflight({ recordId, record, task, adapter, ctxData, caller }) {
    const account = ctxData.accountsById.get(task.accountId)
    if (!account) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'not-found',
        message: 'Account record no longer exists',
      })
      return { passed: false, record: res.record, account: null, profile: null, exitKey: task.exitKey }
    }
    assertAccountAgentUsable(account, caller)

    const { profile: resolvedProfile, proxy, exitKey } = resolveProxyForAccount(account, ctxData)
    const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)

    if (!profile) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'profile-required',
        exitKey,
        message: 'Bind an isolated fingerprint browser profile before publishing.',
      })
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
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    let sessionRes
    try {
      sessionRes = await adapter.inspectSession({ driver, account, profile, record })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
      sessionRes = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
    }
    const status = sessionRes.status || (sessionRes.ok ? 'preflight' : 'failed')
    const res = await recordsStore.updateTask(recordId, task.id, {
      status,
      reasonCode: sessionRes.reasonCode || null,
      exitKey,
      studioUrl: sessionRes.studioUrl || adapter.studioUrl,
      message: sessionRes.message || 'Preflight passed',
    })
    return { passed: status === 'preflight', status, record: res.record, account, profile, exitKey }
  }

  async function finalizeTaskSubmitOutcome({ recordId, task, account, exitKey, adapter, outcome }) {
    if (outcome.status === 'published') {
      await riskController.recordWriteSuccess({ accountId: account.id, exitKey, detail: `published:${recordId}` })
    } else if (outcome.status === 'failed') {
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
      message: outcome.message || null,
    })
    return { record: updated.record, nextStatus }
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
      if (task.status === 'published' || task.status === 'cancelled' || task.status === 'submitting') {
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
      if (task.status === 'published' || task.status === 'cancelled' || task.status === 'submitting') {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot be re-injected`)
        }
        continue
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      const { profile: resolvedProfile } = resolveProxyForAccount(account, ctxData)
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
      if (!profile) throw new SocialError('invalid-input', `Account "${account.handle}" has no bound browser profile`)

      await recordsStore.updateTask(recordId, task.id, { status: 'inject', historyDetail: 'inject_started' })
      let outcome
      try {
        outcome = await adapter.injectDraft({ driver, account, profile, record, task })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
        outcome = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      }
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: outcome.status || (outcome.ok ? 'awaiting_confirm' : 'failed'),
        reasonCode: outcome.reasonCode || null,
        studioUrl: outcome.studioUrl || adapter.studioUrl,
        message: outcome.message || 'Draft prepared in Creator Studio; awaiting single-click confirmation.',
      })
      latestRecord = res.record
    }
    return latestRecord
  }

  async function confirmPublish({ recordId, taskId, confirm, autoClose, headless, caller = 'agent' } = {}) {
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

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and must be manually resolved before any action`)
      }
      if (task.status === 'published') continue
      if (task.status !== 'awaiting_confirm') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage; inject draft before confirm_publish`)
      }

      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      const { profile: resolvedProfile, exitKey: resolvedExitKey } = resolveProxyForAccount(account, ctxData)
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
      const exitKey = resolvedExitKey !== 'direct:local' ? resolvedExitKey : (task.exitKey || resolvedExitKey)

      const slot = await riskController.acquireWriteSlot({ account, taskId: task.id, exitKey })
      let outcome
      let finalStatus = 'uncertain'
      try {
        try {
          await recordsStore.updateTask(recordId, task.id, { status: 'submitting', historyDetail: 'single_click_submit' })
          try {
            outcome = await adapter.submitDraft({ driver, account, profile, record: effectiveRecord, task })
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

        const finalized = await finalizeTaskSubmitOutcome({
          recordId,
          task,
          account,
          exitKey,
          adapter,
          outcome,
        })
        latestRecord = finalized.record
        finalStatus = finalized.nextStatus
      } finally {
        if (
          shouldAutoClose &&
          finalStatus !== 'needs_human_auth' &&
          outcome?.reasonCode !== 'manual_studio_confirmation_required' &&
          profile?.id &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profile.id }).catch((err) => {
            logger?.warn?.('omnimux-social: confirmPublish autoClose warning', { profileId: profile.id, error: err?.message })
          })
        }
      }
      notifyPublishedAccount({ status: finalStatus, account, recordId, taskId: task.id })
    }
    return latestRecord
  }

  /**
   * Single-call background/headless workflow (`preflight -> inject -> single-click submit -> verify -> auto-close`).
   */
  async function publishNow({
    recordId,
    taskId,
    confirm,
    headless = true,
    autoClose = true,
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
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(baseRecord, taskId)
    let latestRecord = baseRecord

    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic publishing`)
      }
      if (task.status === 'published') continue
      if (task.status === 'submitting' || task.status === 'cancelled') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage and cannot publishNow`)
      }

      let profile = null
      let cdpSession = null
      let lastStatus = task.status
      let handoffMode = null
      let reasonCode = null

      try {
        const pre = await executeTaskPreflight({
          recordId: baseRecord.id,
          record: effectiveRecord,
          task,
          adapter,
          ctxData,
          caller,
        })
        latestRecord = pre.record
        profile = pre.profile
        lastStatus = pre.status || 'failed'
        if (!pre.passed) continue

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

        await recordsStore.updateTask(baseRecord.id, task.id, { status: 'inject', historyDetail: 'publish_now_inject' })
        let injectOutcome
        try {
          injectOutcome = await adapter.injectDraft({
            driver,
            account: pre.account,
            profile,
            record: effectiveRecord,
            task,
            cdpSession,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          injectOutcome = { ok: false, status: 'failed', reasonCode: 'inject-failed', studioUrl: adapter.studioUrl, message: msg }
        }
        handoffMode = injectOutcome?.handoffMode || null
        const injectNextStatus = injectOutcome.status || (injectOutcome.ok ? 'awaiting_confirm' : 'failed')
        const injectedStep = await recordsStore.updateTask(baseRecord.id, task.id, {
          status: injectNextStatus,
          reasonCode: injectOutcome.reasonCode || null,
          studioUrl: injectOutcome.studioUrl || adapter.studioUrl,
          message: injectOutcome.message || 'Draft prepared in Creator Studio.',
        })
        latestRecord = injectedStep.record
        lastStatus = injectNextStatus
        reasonCode = injectOutcome.reasonCode || null
        if (injectNextStatus !== 'awaiting_confirm') continue
        if (injectOutcome?.injected === false || handoffMode === 'browser_assisted') continue

        const exitKey = pre.exitKey !== 'direct:local' ? pre.exitKey : (task.exitKey || pre.exitKey)
        const slot = await riskController.acquireWriteSlot({ account: pre.account, taskId: task.id, exitKey })
        let submitOutcome
        try {
          await recordsStore.updateTask(baseRecord.id, task.id, { status: 'submitting', historyDetail: 'publish_now_submit' })
          try {
            submitOutcome = await adapter.submitDraft({
              driver,
              account: pre.account,
              profile,
              record: effectiveRecord,
              task,
              cdpSession,
            })
          } catch (err) {
            const clicked = Boolean(
              err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
            )
            const msg = err instanceof Error ? err.message : String(err)
            submitOutcome = clicked
              ? { ok: false, status: 'uncertain', reasonCode: 'post_submit_error', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: true, message: `Publish state became uncertain after click: ${msg}` }
              : { ok: false, status: 'failed', reasonCode: 'submit-failed', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: false, message: msg }
          }
        } finally {
          slot.release()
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
      } finally {
        await cdpSession?.dispose?.().catch(() => {})
        if (
          effectiveRecord.autoClose !== false &&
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
      }
      notifyPublishedAccount({ status: lastStatus, account: { id: task.accountId, platform: baseRecord.platform }, recordId: baseRecord.id, taskId: task.id })
    }
    return latestRecord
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

  async function resolveUncertain({ recordId, taskId, resolution, reason, confirm } = {}) {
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

  async function deleteRecord({ recordId, confirm } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Deleting a publish record requires explicit confirm: true')
    }
    const removed = await recordsStore.remove(recordId)
    return { ok: true, deleted: recordId, record: removed }
  }

  function getSummaryFromRecords(records = []) {
    let awaitingConfirm = 0
    let uncertain = 0
    let needsHumanAuth = 0
    let published = 0
    for (const r of records) {
      for (const t of r.tasks || []) {
        if (t.status === 'awaiting_confirm') awaitingConfirm += 1
        else if (t.status === 'uncertain') uncertain += 1
        else if (t.status === 'needs_human_auth') needsHumanAuth += 1
        else if (t.status === 'published') published += 1
      }
    }
    return {
      recordsTotal: records.length,
      awaitingConfirm,
      uncertain,
      needsHumanAuth,
      published,
    }
  }

  return {
    adapters,
    stageMedia,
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
    deleteRecord,
    getSummaryFromRecords,
  }
}
