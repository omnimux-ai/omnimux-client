import { OmnimuxError, clientVersionTooOldError, unwrapAdapterError } from './errors.js'
import { hasChannelEvidence, hasGroupFailoverEvidence } from '../errors/channel-classifier.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import { createOpenAiMediaRuntime } from './protocols/openai-media.js'
import { assertGuardSubmit } from '../catalog/contract/submit-guard/index.js'
import { MEDIA_EXECUTION_BUDGET_MS } from './task-deadline.js'
import { updateMediaTaskRecord } from './task-store.js'
import { isAmbiguousSubmitError } from './submit-safety.js'
import { appendMediaTaskLog } from './task-log.js'
import { getModelChannelGroups } from '../catalog/serving/channel-groups.js'
import { splitRoutingCandidate } from './collect.js'
import { evaluateMediaCostGuard, assertMediaBudget } from './cost-guard.js'

/**
 * Construct the runtime adapter for a resolved media route protocol.
 * @param {import('./route.js').MediaRoute} route
 * @param {typeof fetch} [fetcher]
 * @param {string} [apiKey]
 * @param {(taskId: string) => void} [onSubmitted]
 * @param {boolean} [promptRequired]
 * @param {string} [idempotencyKey]
 */
export function createProtocolRuntime(route, fetcher, apiKey = route.apiKey, onSubmitted, promptRequired, idempotencyKey) {
  if (route.protocol === 'openai-media') {
    return createOpenAiMediaRuntime({
      fetcher,
      apiKey: apiKey || '',
      baseUrl: route.baseUrl,
      providerId: route.providerId,
      modelId: route.modelId,
      capability: route.capability,
      group: route.group,
      taskPath: route.taskPath,
      gatewayProtocol: route.gatewayProtocol,
      idempotencyKey,
      onSubmitted,
      promptRequired,
    })
  }
  throw new OmnimuxError('unknown-protocol', `unsupported media protocol '${route.protocol}'`)
}

/**
 * Execute candidate failover across routed model/group candidates with
 * per-line constraint checks, protocol-specific field remapping, and ledger logging.
 * @param {{
 *   capability: string,
 *   route: any,
 *   input: Record<string, any>,
 *   auth: { apiKey?: string },
 *   pendingTaskRecord: { taskRef: string },
 *   requestKey: string,
 *   guardPlan: any,
 *   guardRequest: Record<string, any> | null,
 *   finalInput: Record<string, any>,
 *   taskPath: string,
 *   gatewayProtocol: string | undefined,
 *   managedVideo: boolean,
 *   isByok: boolean,
 *   runtimeContractIndex: { index: any },
 *   seam: string,
 *   deferVisualPrompt: boolean,
 *   wait: boolean,
 *   promptRequired: boolean,
 *   enrichFailure: (err: any, overrides?: Record<string, any>) => any,
 * }} params
 */
export async function dispatchMediaCandidates({
  capability,
  route,
  input,
  auth,
  pendingTaskRecord,
  requestKey,
  guardPlan,
  guardRequest,
  finalInput,
  taskPath,
  gatewayProtocol,
  managedVideo,
  isByok,
  runtimeContractIndex,
  seam,
  deferVisualPrompt,
  wait,
  promptRequired,
  enrichFailure,
  maxPoints,
  allowUnknownCost,
  snapshot,
}) {
  let result
  let acceptedRoute = route
  const isChannelRouting = Boolean(route.group || route.candidates?.some((c) => c.includes('@')))
  const candidates = (route.candidates && route.candidates.length > 0 ? route.candidates : [route.modelId])
    .slice(0, isChannelRouting ? 4 : 2)
  for (const [attempt, candidate] of candidates.entries()) {
    let submitted = false
    // A candidate carries routing intent as `model@wireGroup`. The group travels
    // as its own header, so the model id sent upstream must be the bare id — not
    // the candidate string, which the gateway would read as an unknown model.
    const { modelId: candidateModelId, group: candidateGroup } = splitRoutingCandidate(candidate)
    const candidateRoute = { ...route, modelId: candidateModelId || route.modelId, group: candidateGroup ?? route.group, taskPath, gatewayProtocol }
    if (attempt > 0 && maxPoints !== undefined && maxPoints !== null) {
      const candidateQuote = evaluateMediaCostGuard({
        capability,
        route: { ...candidateRoute, modelId: route.modelId, candidates: [candidate] },
        guardPlan,
        input,
        snapshot,
      })
      assertMediaBudget({ quote: candidateQuote, maxPoints, allowUnknownCost: allowUnknownCost === true })
    }
    const onSubmitted = (upstreamTaskId) => {
      submitted = true
      acceptedRoute = candidateRoute
      updateMediaTaskRecord(pendingTaskRecord.taskRef, {
        status: 'submitted', upstreamTaskId,
        wireModel: candidateRoute.modelId, group: candidateRoute.group,
        credentialRef: candidateRoute.apiKeyEnv,
      })
      void appendMediaTaskLog({
        event: 'submit.accepted',
        taskRef: pendingTaskRecord.taskRef,
        requestKey,
        capability,
        model: candidateRoute.modelId,
        channel: candidateRoute.group,
        attempt,
      })
    }
    const runtime = input.runtime ?? createProtocolRuntime(
      candidateRoute,
      input.fetcher,
      auth.apiKey,
      onSubmitted,
      promptRequired,
      pendingTaskRecord?.idempotencyKey,
    )
    try {
      acceptedRoute = candidateRoute
      if (!managedVideo && !isByok && guardRequest) {
        const candidateRow = getModelChannelGroups(route.modelId, snapshot).find((row) =>
          (row.wireModel || route.modelId) === candidateRoute.modelId
          && (row.wireGroup || row.id) === candidateRoute.group)
        const candidateGroupId = candidateRow?.id || candidateRoute.group
        const constraints = candidateRow?.constraints
        if (constraints?.operations?.length && !constraints.operations.includes(guardPlan.operationId)) {
          throw enrichFailure(
            new OmnimuxError('omnimux-invalid-request', '所选备用线路不支持此生成操作'),
            { modelId: route.modelId, group: candidateGroupId, operation: guardPlan.operationId },
          )
        }
        // Gateway Contract v2 defaults are applied by the guard and must not be
        // read as caller intent when the caller supplied the field. But when the
        // caller omitted it, the resolved final value (guard default) is what the
        // line would actually submit — a fixed/only line must still reject it
        // instead of silently carrying the head tier default into the fallback.
        const gatewayModel = runtimeContractIndex.index.get(guardPlan.modelId)?.gatewaySource === true
        for (const [key, domain] of Object.entries(constraints?.parameters || {})) {
          const value = gatewayModel && guardRequest[key] !== undefined
            ? guardRequest[key]
            : (finalInput[key] ?? guardRequest[key])
          if (value === undefined) continue
          if ((domain.fixed !== undefined && value !== domain.fixed)
            || (Array.isArray(domain.only) && !domain.only.includes(value))
            || (typeof domain.min === 'number' && value < domain.min)
            || (typeof domain.max === 'number' && value > domain.max)) {
            throw enrichFailure(
              new OmnimuxError('omnimux-invalid-request', `${key} 不满足备用线路限制${domain.fixed !== undefined ? `：${domain.fixed}` : ''}`),
              { modelId: route.modelId, group: candidateGroupId, operation: guardPlan.operationId },
            )
          }
        }
        try {
          assertGuardSubmit({ ...guardRequest, group: candidateGroupId }, {
            index: runtimeContractIndex.index, seam, capability, outputType: capability, requireListed: input.requireListed, deferVisualPrompt, snapshot,
          })
        } catch (guardError) {
          throw enrichFailure(guardError, {
            modelId: route.modelId,
            group: candidateGroupId,
            operation: guardPlan.operationId,
          })
        }
      }
      // Pools may cross image protocols. Re-admit each candidate against the
      // original logical intent; never reuse beta size fields on a pixel line.
      let candidateInput = finalInput
      if (!isByok && route.modelId === 'gpt-image-2.5') {
        let remapped
        try {
          remapped = assertGuardSubmit({ ...guardRequest, group: candidateRoute.group }, {
            index: runtimeContractIndex.index, seam, capability, outputType: capability, requireListed: input.requireListed, deferVisualPrompt, snapshot,
          }).vendorPayload
        } catch (guardError) {
          throw enrichFailure(guardError, {
            modelId: route.modelId,
            group: candidateRoute.group,
            operation: guardPlan?.operationId ?? input.operation,
          })
        }
        // Asset hosting is independent of the line's size protocol. Preserve its
        // public URLs and remap only the line-dependent generation parameters.
        candidateInput = { ...finalInput }
        for (const key of ['size', 'resolution', 'quality', 'n', 'version', 'complexity', 'background', 'output_format', 'seed', 'watermark']) {
          delete candidateInput[key]
          if (remapped[key] !== undefined) candidateInput[key] = remapped[key]
        }
      }
      result = await runtime.execute({
        providerId: route.providerId,
        modelId: `${route.providerId}-${capability}`,
        input: { ...candidateInput, model: candidateModelId || candidate },
        // Covers submit *and* the poll this same call performs when it waits
        // (`metadata.wait`): the outer budget must sit above the poll deadline,
        // otherwise runtime-kit's own abort replaces `omnimux-task-timeout`.
        timeoutMs: MEDIA_EXECUTION_BUDGET_MS,
        metadata: {
          wait,
          onSubmitted,
          ...(pendingTaskRecord?.idempotencyKey ? { idempotencyKey: pendingTaskRecord.idempotencyKey } : {}),
        },
        ...(input.signal ? { signal: input.signal } : {}),
      })
      break
    } catch (error) {
      const unwrapped = unwrapAdapterError(error)
      void appendMediaTaskLog({
        event: 'submit.failed',
        taskRef: pendingTaskRecord.taskRef,
        requestKey,
        capability,
        model: candidateModelId || candidate,
        channel: candidateGroup ?? route.group,
        upstreamCode: typeof unwrapped?.code === 'string' ? unwrapped.code : undefined,
        httpStatus: typeof unwrapped?.status === 'number' ? unwrapped.status : undefined,
        attempt,
        message: unwrapped?.message ?? (error instanceof Error ? error.message : String(error)),
      })
      const failOverrides = {
        modelId: route.modelId,
        group: candidateGroup ?? route.group,
        operation: guardPlan?.operationId ?? input.operation,
        rawError: error,
      }
      const classified = classifyQuotaFailure({ error, cause: error, message: error?.message })
      if (classified.kind === 'client-version-too-old') {
        const existingDetails = unwrapped?.details && typeof unwrapped.details === 'object' && !Array.isArray(unwrapped.details)
          ? unwrapped.details
          : undefined
        throw enrichFailure(
          clientVersionTooOldError(classified, { status: classified.status, details: existingDetails }),
          failOverrides,
        )
      }
      if (classified.kind === 'quota-exceeded') {
        throw enrichFailure(new OmnimuxError('quota-exceeded', classified.message), failOverrides)
      }
      // A group plan may still succeed on its next group when this one is
      // forbidden or does not serve the model. A plain alias fallback must not:
      // "model not found" tells the alias nothing new, so it keeps the narrow
      // channel-evidence rule.
      const channelUnavailable = unwrapped?.code === 'CHANNEL_UNAVAILABLE'
        || classified.kind === 'channel-unavailable'
        || (isChannelRouting ? hasGroupFailoverEvidence(unwrapped) : hasChannelEvidence(unwrapped))
      const ambiguous = !submitted && !channelUnavailable && isAmbiguousSubmitError(unwrapped, { submitted })
      if (ambiguous) {
        const annotated = enrichFailure(unwrapped, failOverrides)
        if (annotated && typeof annotated === 'object') {
          annotated.ambiguous = true
          annotated.taskRef = pendingTaskRecord.taskRef
          if (pendingTaskRecord?.idempotencyKey) annotated.idempotencyKey = pendingTaskRecord.idempotencyKey
        }
        throw annotated
      }
      if (channelUnavailable && classified.kind === 'needs-omnimux') {
        throw enrichFailure(new OmnimuxError(classified.code, classified.message), failOverrides)
      }
      if (channelUnavailable && !submitted && !ambiguous && !input.signal?.aborted && attempt + 1 < candidates.length) continue
      if (classified.kind === 'channel-unavailable' && unwrapped?.code !== 'CHANNEL_UNAVAILABLE') {
        throw enrichFailure(new OmnimuxError(classified.code, classified.message), failOverrides)
      }
      throw enrichFailure(unwrapped, failOverrides)
    }
  }
  return { result, acceptedRoute }
}
