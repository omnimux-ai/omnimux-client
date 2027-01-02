import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { OmnimuxError } from './errors.js'
import {
  artifactUnavailableError,
  downloadMediaFile,
  getJson,
  isOfficialOmniMuxOrigin,
} from './job.js'
import { pollOpenAiMediaTask, withRoutingGroup } from './protocols/openai-media.js'
import { resolveMediaAuth, resolveMediaRoute } from './route.js'
import { pickMediaUrls, pickTaskStatus, taskDetailUrl, taskPathFor } from './vendors/omnimux.js'
import { assertGuardOutput } from '../catalog/contract/submit-guard/index.js'
import { recordMediaCollectionFailure, updateMediaTaskRecord } from './task-store.js'
import { appendMediaTaskLog } from './task-log.js'
import { isUnknownTaskError } from './task-deadline.js'
import { getModelChannelGroups } from '../catalog/serving/channel-groups.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { findSnapshotModel, snapshotGroupRatio } from '../catalog/cloud/view.js'

const STALE_SKIP_SENTINEL = Symbol('omnimux.stale-skip-only')

/**
 * Split a routing candidate `model@wireGroup` into its two halves.
 *
 * Routing candidates are *gateway* ids, not product ids: `gatewayCandidates`
 * deliberately keeps every upstream-accepted spelling (e.g. `seedance-2-0-fast`
 * and `seedance-2.0-fast`) so the alias retry can walk them in order. Resolving
 * the candidate through the product-id normalizer would collapse those spellings
 * into one and silently drop the retry, so this split stays literal.
 *
 * @param {unknown} candidate
 * @returns {{ modelId: string, group: string | null }}
 */
export function splitRoutingCandidate(candidate) {
  const raw = typeof candidate === 'string' ? candidate.trim() : ''
  if (!raw) return { modelId: '', group: null }
  const atIndex = raw.indexOf('@')
  if (atIndex <= 0) return { modelId: raw, group: null }
  const modelId = raw.slice(0, atIndex).trim()
  const group = raw.slice(atIndex + 1).trim()
  if (!modelId) return { modelId: raw, group: null }
  return { modelId, group: group || null }
}

/**
 * Ensure managed video account identity, line capabilities, ratio, and billing
 * have not drifted since the request snapshot was planned.
 */
export function assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure) {
  const view = resolveCurrentSnapshot()
  if (view.accountViewKey !== plannedCatalog.accountViewKey) {
    const err = new OmnimuxError('unknown-group', '账号已切换，请重新选择视频线路')
    throw enrichFailure ? enrichFailure(err, { code: 'line_capability_changed', snapshot: view.snapshot }) : err
  }
  if (view.accountViewKey && typeof view.resolveGenerationKey !== 'function') {
    throw new OmnimuxError('needs-omnimux', '无法验证所选账号的生成服务密钥')
  }
  const current = view.snapshot
  const plannedSnapshot = plannedCatalog.snapshot
  if (current === plannedSnapshot) return view
  const wireGroup = splitRoutingCandidate(route.candidates[0]).group
  const planned = findSnapshotModel(plannedSnapshot, route.modelId)
  const latest = findSnapshotModel(current, route.modelId)
  if (!latest?.effectiveVideo || latest.effectiveVideo.version !== planned?.effectiveVideo?.version
    || !getModelChannelGroups(route.modelId, current).some((line) => line.wireGroup === wireGroup)
    || snapshotGroupRatio(current, wireGroup) !== snapshotGroupRatio(plannedSnapshot, wireGroup)
    || JSON.stringify(latest.billing) !== JSON.stringify(planned.billing)
    || JSON.stringify(latest.billingQuote ?? null) !== JSON.stringify(planned.billingQuote ?? null)) {
    const err = new OmnimuxError('unknown-group', '视频线路的能力、权限或价格已变更，请重新选择后生成')
    throw enrichFailure ? enrichFailure(err, { code: 'line_capability_changed', snapshot: current }) : err
  }
  return view
}

/**
 * Verify that the currently signed-in account matches the account that submitted
 * the persisted media task record.
 * @param {string} accountViewKey
 */
export function requireTaskAccountView(accountViewKey) {
  const view = resolveCurrentSnapshot()
  if (view.accountViewKey !== accountViewKey || typeof view.resolveGenerationKey !== 'function') {
    throw new OmnimuxError('needs-omnimux', '请切回提交任务的账号，再查询原生成任务')
  }
  return view
}

/**
 * Resolve execution credentials for a media task route, including per-account
 * generation key resolution when active.
 */
export async function resolveTaskAuth(route, input, accountView) {
  const resolveGenerationKey = accountView?.resolveGenerationKey
  const auth = await resolveMediaAuth(route, {
    env: input.env,
    store: input.store,
    credentials: input.credentials,
    ...(input.resolveOfficialApiKey ? { resolveOfficialApiKey: input.resolveOfficialApiKey } : {}),
    allowMissingOfficialKey: typeof resolveGenerationKey === 'function',
  })
  if (typeof resolveGenerationKey !== 'function') return auth
  const apiKey = await resolveGenerationKey({ apiKey: auth.apiKey || undefined, baseUrl: route.baseUrl })
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new OmnimuxError('needs-omnimux', '所选账号没有可用的生成服务密钥')
  }
  return { apiKey, authType: 'api-key' }
}

/**
 * Poll a task by id and download its artifact — the hub's reconcile entry.
 *
 * Issue #1382: this path reads no process-local state (the hub keeps no task
 * ledger), which is exactly why it can finish a task submitted by a *previous*
 * process. What it gained here is a bound and an anchor: `submittedAt` (the
 * persisted first-submit time) fixes the deadline so a restart cannot restart
 * the clock, and past that deadline the call fails immediately without issuing
 * a single request.
 *
 * @param {string} capability
 * @param {ReturnType<typeof resolveMediaRoute>} route
 * @param {{
 *   dest: string,
 *   taskId: string,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 *   authKey?: string,
 *   env?: Record<string, string | undefined>,
 *   store?: { resolve: () => Promise<string | undefined> },
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   submittedAt?: number,
 *   deadlineMs?: number,
 *   pollIntervalMs?: number,
 *   requestTimeoutMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 * }} input
 */
export async function finishMediaTask(capability, route, input) {
  let apiKey = input.authKey
  if (apiKey === undefined) {
    const auth = await resolveMediaAuth(route, {
      env: input.env,
      store: input.store,
      credentials: input.credentials,
      ...(input.resolveOfficialApiKey ? { resolveOfficialApiKey: input.resolveOfficialApiKey } : {}),
    })
    apiKey = auth.apiKey
  }
  const routingFetcher = withRoutingGroup(input.fetcher ?? fetch, route.group).fetcher
  const done = await pollOpenAiMediaTask({
    fetcher: routingFetcher,
    baseUrl: route.baseUrl,
    apiKey,
    taskId: input.taskId,
    capability,
    // The protocol derives the poll path and artifact handling from the submit
    // lane, including when the caller only has a task ID and no ledger record.
    taskPath: input.taskPath ?? taskPathFor(capability, route.modelId),
    signal: input.signal,
    // This is the reconcile entry a canvas node reports through, so it opts into
    // the detail read that names a terminal failure's cause (Issue #2092).
    resolveFailureReason: true,
    ...(input.submittedAt !== undefined ? { submittedAt: input.submittedAt } : {}),
    ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
    ...(input.pollIntervalMs !== undefined ? { pollIntervalMs: input.pollIntervalMs } : {}),
    ...(input.requestTimeoutMs !== undefined ? { requestTimeoutMs: input.requestTimeoutMs } : {}),
    ...(input.sleep !== undefined ? { sleep: input.sleep } : {}),
  })
  const urls = pickMediaUrls(done)
  const url = urls[0]
  if (!url) {
    throw new OmnimuxError('omnimux-invalid-response', `task ${input.taskId} completed without a ${capability} url`)
  }
  // A poll has no original submit operation to recover, but it still crosses
  // the output boundary. Validate the completed result shape here; the
  // download layer below validates the response MIME before it writes bytes.
  assertGuardOutput(
    { operation: { output: { type: capability } } },
    { mode: 'live', outputs: urls.map((item) => ({ type: capability, url: item })) },
    { capability },
  )
  const attemptedUrls = new Set(input.skipUrls instanceof Set ? input.skipUrls : [])
  let primaryError = null
  if (!attemptedUrls.has(url)) {
    attemptedUrls.add(url)
    try {
      await downloadMediaFile({
        dest: input.dest,
        url,
        capability,
        apiKey,
        providerId: route.providerId,
        taskRef: input.taskRef,
        fetcher: input.fetcher,
        signal: input.signal,
      })
      return { mode: 'live', taskId: input.taskId, url, ...(urls.length > 1 ? { urls } : {}) }
    } catch (err) {
      if (err?.code !== 'omnimux-artifact-unavailable' || err?.status !== 410) throw err
      primaryError = err
    }
  }
  // Official image /content proxies can expire with 410 while GET /v1/tasks/:id
  // still holds the provider's output URLs; perform one read-only lookup before
  // declaring the artifact permanently unavailable.
  let fallback = null
  if (capability === 'image' && isOfficialOmniMuxOrigin(route.baseUrl)) {
    const detailUrl = taskDetailUrl(done, { capability, baseUrl: route.baseUrl, taskId: input.taskId })
    if (detailUrl && isOfficialOmniMuxOrigin(detailUrl)) {
      try {
        const detail = await getJson(routingFetcher, detailUrl, apiKey, input.signal, {
          requestTimeoutMs: input.requestTimeoutMs,
        })
        const detailStatus = pickTaskStatus(detail)
        const fallbackUrls = ['failed', 'error', 'failure'].includes(detailStatus) ? [] : pickMediaUrls(detail)
        // Only inspect index 0: pickMediaUrls preserves multi-layer ordering, so
        // promoting index 1 would mislabel a secondary layer as the primary output.
        if (fallbackUrls[0] && !attemptedUrls.has(fallbackUrls[0])) {
          fallback = { url: fallbackUrls[0], urls: fallbackUrls }
        }
      } catch (lookupError) {
        const isDefinitiveAbsence = isUnknownTaskError(lookupError)
        void appendMediaTaskLog({
          event: 'retrieve.detail-fallback-failed',
          taskRef: input.taskRef,
          capability,
          httpStatus: typeof lookupError?.status === 'number' ? lookupError.status : undefined,
          upstreamCode: typeof lookupError?.code === 'string' ? lookupError.code : undefined,
          message: lookupError instanceof Error ? lookupError.message : String(lookupError),
        })
        if (!isDefinitiveAbsence) throw lookupError
      }
    }
  }
  if (!fallback) {
    if (primaryError) throw primaryError
    const staleErr = artifactUnavailableError('Artifact content is no longer available')
    staleErr[STALE_SKIP_SENTINEL] = true
    throw staleErr
  }
  assertGuardOutput(
    { operation: { output: { type: capability } } },
    { mode: 'live', outputs: fallback.urls.map((item) => ({ type: capability, url: item })) },
    { capability },
  )
  await downloadMediaFile({
    dest: input.dest,
    url: fallback.url,
    capability,
    apiKey,
    providerId: route.providerId,
    taskRef: input.taskRef,
    fetcher: input.fetcher,
    signal: input.signal,
  })
  return { mode: 'live', taskId: input.taskId, url: fallback.url, ...(fallback.urls.length > 1 ? { urls: fallback.urls } : {}) }
}

/**
 * Reconcile/collect an already-submitted media task against its persisted
 * ledger provider identity (or explicit upstream taskId fallback).
 * @param {{
 *   capability: string,
 *   input: Record<string, any>,
 *   taskRef: string,
 *   taskId: string,
 *   taskRecord: any,
 *   media: any,
 *   enrichFailure: (err: any, overrides?: Record<string, any>) => any,
 *   setActiveRoute?: (route: any) => void,
 * }} params
 */
export async function collectMediaTask({
  capability,
  input,
  taskRef,
  taskId,
  taskRecord,
  media,
  enrichFailure,
  setActiveRoute,
}) {
  let effectiveInput = input
  if (taskRef && !taskRecord && !taskId) {
    throw new OmnimuxError('omnimux-task-not-found', '未找到对应的媒体任务记录，请重新提交生成')
  }
  if (taskRecord && taskRecord.capability !== capability) {
    throw new OmnimuxError('omnimux-invalid-request', '任务媒体类型与取回请求不一致')
  }
  const accountView = taskRecord?.accountViewKey
    ? requireTaskAccountView(taskRecord.accountViewKey) : undefined
  if (taskRecord?.status === 'ready' && taskRecord.artifact?.cachePath && existsSync(taskRecord.artifact.cachePath)) {
    if (effectiveInput.dest !== taskRecord.artifact.cachePath) {
      mkdirSync(dirname(effectiveInput.dest), { recursive: true })
      copyFileSync(taskRecord.artifact.cachePath, effectiveInput.dest)
    }
    return { mode: 'live', taskRef: taskRecord.taskRef, taskId: taskRecord.upstreamTaskId ?? null, dest: effectiveInput.dest, url: effectiveInput.dest }
  }
  const effectiveTaskId = taskRecord?.upstreamTaskId || taskId
  if (!effectiveTaskId && !taskRecord?.artifact?.sourceUrl) throw new OmnimuxError('omnimux-invalid-request', '缺少有效的任务标识，无法轮询取回产物')
  let route
  if (taskRecord) {
    const providerId = taskRecord.providerId
    const row = media.providers[providerId]
    const credentialRef = taskRecord.credentialRef || row?.apiKeyEnv
      || (providerId === 'omnimux' ? 'OMNIMUX_API_KEY' : `OMNIMUX_MEDIA_KEY_${String(providerId).toUpperCase()}`)
    route = {
      capability,
      providerId,
      protocol: taskRecord.protocol,
      baseUrl: taskRecord.baseUrl,
      modelId: taskRecord.model,
      group: taskRecord.group,
      apiKeyEnv: credentialRef,
      // Inline credentials are read only from the same configured provider/origin.
      apiKey: row?.baseUrl === taskRecord.baseUrl && row?.protocol === taskRecord.protocol ? row?.apiKey : undefined,
    }
    if (providerId !== 'omnimux' && (effectiveInput.runtimeSettings || effectiveInput.credentials?.resolve)) {
      const matches = effectiveInput.runtimeSettings?.byokProviders?.filter((item) => item && typeof item.provider === 'string'
        && item.provider.trim().toLowerCase() === providerId) || []
      if (effectiveInput.runtimeSettings && matches.length !== 1) throw new OmnimuxError('omnimux-unconfigured', '原任务来源的供应商身份尚未确认；保留任务，不会沿用其它来源')
      const saved = matches[0]
      const currentOrigin = effectiveInput.runtimeSettings ? saved?.endpoint?.trim() : row?.baseUrl
      if (!currentOrigin || currentOrigin.replace(/\/+$/, '') !== taskRecord.baseUrl.replace(/\/+$/, '') || saved?.saveState === 'pending') {
        throw new OmnimuxError('omnimux-unconfigured', '原任务来源的凭据尚未确认；保留任务记录，不会重新生成')
      }
      if (!effectiveInput.credentials?.resolve) throw new OmnimuxError('omnimux-unconfigured', '原任务来源的当前凭据服务不可用；不会沿用调用方密钥')
      const hit = await effectiveInput.credentials.resolve(credentialRef)
      if (hit?.value?.trim()) {
        route.apiKey = hit.value.trim()
        effectiveInput = { ...effectiveInput, env: { [credentialRef]: route.apiKey } }
      } else {
        route.apiKey = undefined
        throw new OmnimuxError('omnimux-unconfigured', '原任务来源的当前专属凭据未配置；不会沿用旧配置密钥')
      }
    }
  } else {
    try {
      route = resolveMediaRoute(capability, effectiveInput, media, effectiveInput.env)
    } catch (err) {
      throw enrichFailure(err, { recomputeFromCatalog: true })
    }
  }
  setActiveRoute?.(route)
  const auth = await resolveTaskAuth(route, effectiveInput, accountView)
  if (taskRecord?.accountViewKey) requireTaskAccountView(taskRecord.accountViewKey)
  let staleUrlError = null
  const cachedSourceUrl = taskRecord?.artifact?.sourceUrl
  if (cachedSourceUrl) {
    try {
      await downloadMediaFile({
        dest: effectiveInput.dest,
        url: cachedSourceUrl,
        capability,
        apiKey: auth.apiKey,
        providerId: route.providerId,
        taskRef: taskRecord.taskRef,
        fetcher: effectiveInput.fetcher,
        signal: effectiveInput.signal,
      })
      updateMediaTaskRecord(taskRecord.taskRef, {
        status: 'ready', collectionError: undefined, collectionErrorCode: undefined,
        artifact: { ...taskRecord.artifact, cachePath: effectiveInput.dest },
      })
      return { mode: 'live', taskId: effectiveTaskId || null, taskRef: taskRecord.taskRef, url: cachedSourceUrl }
    } catch (error) {
      const enriched = enrichFailure(error, {
        operation: taskRecord.operation ?? (typeof effectiveInput.operation === 'string' ? effectiveInput.operation : undefined),
      })
      if (effectiveTaskId && error?.code === 'omnimux-artifact-unavailable' && error?.status === 410) {
        staleUrlError = enriched
        void appendMediaTaskLog({
          event: 'retrieve.source-url-expired',
          taskRef: taskRecord.taskRef,
          capability,
          httpStatus: 410,
          message: 'cached artifact sourceUrl returned 410; re-polling upstream task for replacement URL',
        })
      } else {
        recordMediaCollectionFailure(taskRecord.taskRef, enriched)
        void appendMediaTaskLog({
          event: 'retrieve.failed',
          taskRef: taskRecord.taskRef,
          capability,
          message: enriched instanceof Error ? enriched.message : String(enriched),
        })
        throw enriched
      }
    }
  }
  let result
  try {
    result = await finishMediaTask(capability, route, {
      ...effectiveInput,
      taskId: effectiveTaskId,
      taskRef: taskRecord?.taskRef,
      taskPath: taskRecord?.taskPath || effectiveInput.taskPath,
      submittedAt: taskRecord?.submittedAt ?? effectiveInput.submittedAt,
      deadlineMs: taskRecord?.deadlineMs ?? effectiveInput.deadlineMs,
      authKey: auth.apiKey,
      ...(staleUrlError ? { skipUrls: new Set([cachedSourceUrl]) } : {}),
    })
  } catch (error) {
    const useStaleError = Boolean(staleUrlError) && (
      (error?.code === 'omnimux-invalid-request' && (error?.status === 404 || error?.status === 410))
      || Boolean(error?.[STALE_SKIP_SENTINEL])
    )
    const enriched = useStaleError
      ? staleUrlError
      : enrichFailure(error, {
        operation: taskRecord?.operation ?? (typeof effectiveInput.operation === 'string' ? effectiveInput.operation : undefined),
      })
    if (taskRecord) recordMediaCollectionFailure(taskRecord.taskRef, enriched)
    void appendMediaTaskLog({
      event: 'retrieve.failed',
      taskRef: taskRecord?.taskRef,
      capability,
      message: enriched instanceof Error ? enriched.message : String(enriched),
    })
    throw enriched
  }
  if (taskRecord && result.mode === 'live') {
    updateMediaTaskRecord(taskRecord.taskRef, {
      status: 'ready', error: undefined, errorCode: undefined,
      collectionError: undefined, collectionErrorCode: undefined,
      artifact: {
        ...(taskRecord.artifact ?? {}),
        ...(result.url ? { sourceUrl: result.url } : {}),
        cachePath: effectiveInput.dest,
        mimeType: `${capability}/${effectiveInput.dest.split('.').pop() || 'octet-stream'}`,
        sizeBytes: 0,
      },
    })
    result.taskRef = taskRecord.taskRef
  }
  return result
}
