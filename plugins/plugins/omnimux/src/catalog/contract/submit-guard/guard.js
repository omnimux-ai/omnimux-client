/**
 * SubmitGuard — deep module at the Hub execution boundary (#468 / H3).
 *
 * Input:  canonical/alias model + logical request + contract index/profile
 * Output: validated normalized plan OR typed rejection
 *
 * All first-time media/text/stt submits must pass through before vendor/runtime.
 * taskId poll/finish skips initial asset guard (caller responsibility).
 */

import { evaluateDeclaredParameters } from '../../../../lib/generation-core.js'
import { getContractIndex } from '../load.js'
import { loadAdapterProfiles } from '../schema.js'
import { loadDispositions } from '../dispositions.js'
import { mapLegacyOperation } from '../legacy-operation-map.js'
import { OmnimuxError } from '../../../errors/omnimux-error.js'
import { isH3AutoDlLipSync, resolveH3LipSyncSlotAliases } from '../../../media/vendors/autodl-h3.js'
import { GUARD_CODES } from './codes.js'
import { normalizeLogicalRequest } from './normalize.js'
import { assignAndValidateSlots } from './slots.js'
import {
  admitDisposition,
  admitModel,
  admitOperation,
  findReadySameFamilyModels,
  inferUniqueOperation,
} from './admission.js'
import { mapValidatedPlanToVendor, resolveProfilePayloadContract } from './map.js'
import { validateVendorResult } from './output.js'
import { resolveCurrentSnapshot } from '../../cloud/current.js'
import { findSnapshotModel, hasUsableGatewayGroups } from '../../cloud/view.js'
import { effectiveVideoRequestedGroup, getModelChannelGroups, parseModelAndGroup } from '../../serving/channel-groups.js'

/**
 * @typedef {object} GuardRejection
 * @property {false} ok
 * @property {string} code
 * @property {string} message
 * @property {object[]} [diagnostics]
 * @property {Record<string, unknown>} [details]
 */

/**
 * @typedef {object} GuardPlan
 * @property {true} ok
 * @property {string} modelId
 * @property {string} [requestedModelId]
 * @property {string} operationId
 * @property {boolean} operationInferred
 * @property {object} operation
 * @property {object} model
 * @property {object} profile
 * @property {string} profileId
 * @property {string} seam
 * @property {string} prompt
 * @property {import('./normalize.js').LogicalAsset[]} assets
 * @property {Array<object>} bindings
 * @property {Map<string, object[]>} bySlot
 * @property {Record<string, unknown>} vendorPayload
 * @property {Record<string, unknown>} logicalPayload
 * @property {Record<string, unknown>} extras
 * @property {object[]} diagnostics
 * @property {object} [disposition]
 * @property {object} payloadContract
 */

/**
 * Map guard code → OmnimuxError.code (stable hub wire codes).
 * @param {string} code
 */
export function toOmnimuxErrorCode(code) {
  switch (code) {
    case GUARD_CODES.INVALID_RESPONSE:
    case GUARD_CODES.OUTPUT_TYPE_MISMATCH:
    case GUARD_CODES.OUTPUT_MIME_MISMATCH:
      return 'omnimux-invalid-response'
    case GUARD_CODES.CATALOG_UNAVAILABLE:
    case GUARD_CODES.CATALOG_MALFORMED:
      return 'omnimux-invalid-request'
    default:
      return 'omnimux-invalid-request'
  }
}

/**
 * @param {GuardRejection} rejection
 * @returns {OmnimuxError}
 */
export function rejectionToError(rejection) {
  return new OmnimuxError(toOmnimuxErrorCode(rejection.code), rejection.message, {
    details: {
      guardCode: rejection.code,
      ...(rejection.details ?? {}),
      ...(rejection.diagnostics ? { diagnostics: rejection.diagnostics } : {}),
    },
  })
}

/**
 * @param {object} partial
 * @returns {GuardRejection}
 */
function reject(partial) {
  return {
    ok: false,
    code: partial.code ?? GUARD_CODES.OPERATION_INCOMPATIBLE,
    message: partial.message ?? 'submit rejected',
    ...(partial.diagnostics ? { diagnostics: partial.diagnostics } : {}),
    details: {
      ...(partial.modelId ? { modelId: partial.modelId } : {}),
      ...(partial.operationId ? { operationId: partial.operationId } : {}),
      ...(partial.slot ? { slot: partial.slot } : {}),
      ...(partial.candidates ? { candidates: partial.candidates } : {}),
      ...(partial.field ? { field: partial.field } : {}),
      ...(partial.disposition ? { disposition: partial.disposition } : {}),
      ...(partial.profileId ? { profileId: partial.profileId } : {}),
      ...(partial.declaredOperations ? { declaredOperations: partial.declaredOperations } : {}),
      ...(partial.extra ?? {}),
    },
  }
}

/**
 * P1b membership gate: the gateway snapshot is the authority for what is on
 * sale, so a model the gateway no longer sells is refused outright instead of
 * silently succeeding (or being swapped for a different model).
 *
 * A caller that passes `requireListed: false` is explicitly asking for
 * contract-only validation (payload mapping of an unlisted model), so the
 * listing check is skipped there — the runtime submit paths all keep the
 * default. `gatewayMembership: false` is the narrower opt-out for a capability
 * whose models the anonymous gateway view does not publish (transcription); it
 * relaxes only this gate, never the operation's own listed requirement. Since
 * #3763 that opt-out is itself declared per model in
 * `auto-serving-manifest.json` (`gatewayMembershipExempt`, reason + review
 * date) and read at the call site — never hardcoded in a caller.
 *
 * @param {string} modelId canonical contract id
 * @param {{ snapshot?: object }} [opts]
 * @returns {{ code: string, message: string, extra: Record<string, unknown> } | null}
 */
function gatewayMembershipRejection(modelId, opts = {}) {
  const snapshot = Object.hasOwn(opts, 'snapshot')
    ? opts.snapshot
    : resolveCurrentSnapshot().snapshot
  // No snapshot at all (bundled floor and disk cache both unreadable) means the
  // catalog itself is empty; the guard must not add a second failure mode.
  if (!snapshot) return null
  const model = findSnapshotModel(snapshot, modelId)
  if (model && hasUsableGatewayGroups(model)) return null
  return {
    code: GUARD_CODES.NOT_LISTED,
    message: `该模型已下架：模型「${modelId}」不在网关当前在售目录中，请重新选择在售模型。`,
    extra: {
      reason: 'gateway-delisted',
      gatewaySource: typeof snapshot.source === 'string' ? snapshot.source : null,
    },
  }
}

function withSameFamilySuggestions(rejection, suggestionCtx) {
  const requireExactOperation = Boolean(
    suggestionCtx.operationId
    && rejection.code === GUARD_CODES.OPERATION_NOT_ON_MODEL,
  )
  const suggestedModels = findReadySameFamilyModels(suggestionCtx.index, suggestionCtx.model, {
    operationId: suggestionCtx.operationId,
    rawOperationId: suggestionCtx.rawOperationId,
    requireExactOperation,
    outputType: suggestionCtx.outputType,
    profiles: suggestionCtx.profiles,
    dispositions: suggestionCtx.dispositions,
    snapshot: suggestionCtx.snapshot,
    gatewayMembership: suggestionCtx.gatewayMembership,
    seam: suggestionCtx.seam,
    gateAllows: suggestionCtx.gateAllows,
    assets: suggestionCtx.assets,
    prompt: suggestionCtx.prompt,
  })
  if (suggestedModels.length === 0) return rejection
  return {
    ...rejection,
    message: `${rejection.message}; available same-family model(s): ${suggestedModels.join(', ')} (call omnimux_models_list to inspect)`,
    details: {
      ...(rejection.details ?? {}),
      suggestedModels,
    },
  }
}

const OP_SUGGESTION_CODES = new Set([
  GUARD_CODES.IMPLEMENTATION_UNAVAILABLE,
  GUARD_CODES.NOT_LISTED,
  GUARD_CODES.RESEARCH_NOT_VERIFIED,
  GUARD_CODES.OPERATION_NOT_ON_MODEL,
])

/**
 * Core admit + validate + map.
 *
 * @param {object} request  logical hub request (media/text/stt fields)
 * @param {{
 *   index?: import('../index.js').ContractIndex,
 *   profiles?: object,
 *   dispositions?: object,
 *   specsDir?: string,
 *   requireListed?: boolean,
 *   gateAllows?: Function,
 *   seam?: string,
 *   capability?: string,
 *   outputType?: string,
 *   skipVendorMap?: boolean,
 *   deferVisualPrompt?: boolean,
 *   snapshot?: object,
 *   gatewayMembership?: boolean,
 * }} [opts]
 * @returns {GuardPlan | GuardRejection}
 */
export function guardSubmit(request, opts = {}) {
  /** @type {object[]} */
  const diagnostics = []

  let index = opts.index
  try {
    if (!index) index = getContractIndex(opts.specsDir)
  } catch (err) {
    return reject({
      code: GUARD_CODES.CATALOG_UNAVAILABLE,
      message: `failed to load contract catalog: ${err instanceof Error ? err.message : String(err)}`,
    })
  }
  if (!index) {
    return reject({ code: GUARD_CODES.CATALOG_UNAVAILABLE, message: 'contract index is null' })
  }

  const profiles = opts.profiles ?? index.profiles ?? loadAdapterProfiles()
  const dispositions = opts.dispositions ?? loadDispositions()

  const normalized = normalizeLogicalRequest({
    ...request,
    ...(opts.seam ? { seam: opts.seam } : {}),
    ...(opts.capability ? { capability: opts.capability } : {}),
  })

  const modelAdmit = admitModel(index, normalized.model || request?.model)
  if (!modelAdmit.ok) {
    return reject(modelAdmit)
  }

  const rawRequestedOperation = typeof normalized.operation === 'string' && normalized.operation.trim()
    ? normalized.operation.trim()
    : undefined
  const requestedOperationId = rawRequestedOperation ? mapLegacyOperation(rawRequestedOperation) : undefined
  const snapshot = opts.snapshot ?? resolveCurrentSnapshot().snapshot
  const suggestionCtx = {
    index,
    model: modelAdmit.model,
    operationId: requestedOperationId,
    rawOperationId: rawRequestedOperation,
    outputType: opts.outputType,
    profiles,
    dispositions,
    snapshot,
    gatewayMembership: opts.gatewayMembership,
    seam: opts.seam || normalized.seam || normalized.capability,
    gateAllows: opts.gateAllows,
    assets: normalized.assets,
    prompt: normalized.prompt,
  }

  const disp = admitDisposition(modelAdmit.modelId, dispositions)
  if (!disp.ok) {
    return withSameFamilySuggestions(reject(disp), suggestionCtx)
  }

  const snapshotModel = findSnapshotModel(snapshot, modelAdmit.modelId)
  const effective = snapshotModel?.effectiveVideo
  if (request.effectiveVideoVersion !== undefined && request.effectiveVideoVersion !== effective?.version) {
    return reject({
      code: GUARD_CODES.OPERATION_INCOMPATIBLE,
      message: '视频线路规则已更新，请核对当前选择',
      modelId: modelAdmit.modelId,
      extra: { reason: 'effective_video_version_changed' },
    })
  }
  if (effective || modelAdmit.model.effectiveVideoVersion !== undefined) {
    const requestedGroup = effectiveVideoRequestedGroup(request)
    const wireGroup = getModelChannelGroups(modelAdmit.modelId, snapshot).find((line) => line.enabled
      && line.wireGroup.toLowerCase() === requestedGroup?.toLowerCase())?.wireGroup
    const variants = Object.hasOwn(modelAdmit.model.effectiveVideoOperations ?? {}, wireGroup)
      ? modelAdmit.model.effectiveVideoOperations[wireGroup] : []
    if (!wireGroup || variants.length === 0
      || modelAdmit.model.effectiveVideoVersion !== effective?.version) {
      return reject({
        code: GUARD_CODES.OPERATION_INCOMPATIBLE,
        message: '所选视频线路已不可用，请重新选择',
        modelId: modelAdmit.modelId,
        extra: { reason: 'effective_video_group_unavailable' },
      })
    }
    if (!normalized.operation) return reject({
      code: GUARD_CODES.OPERATION_REQUIRED, message: '请先选择视频生成方式', modelId: modelAdmit.modelId,
    })
    const operationId = mapLegacyOperation(normalized.operation)
    const candidates = variants.filter((variant) => variant.id === operationId)
    let failed
    for (const operation of candidates) {
      const admitted = admitOperation({ ...modelAdmit.model, operations: [operation] }, operationId, profiles, {
        gateAllows: opts.gateAllows, seam: opts.seam || normalized.seam || normalized.capability,
      })
      const result = admitted.ok
        ? validateAndMapSubmission({ request, opts, normalized, modelAdmit, opAdmit: admitted, disp,
          operationInferred: false, diagnostics, managed: true, suggestionCtx })
        : reject({ ...admitted, modelId: modelAdmit.modelId })
      if (result.ok) return result
      failed ??= result
    }
    return failed ?? reject({
      code: GUARD_CODES.OPERATION_NOT_ON_MODEL,
      message: '所选线路不支持此视频生成方式，请重新选择',
      modelId: modelAdmit.modelId,
      operationId,
    })
  }

  const effectiveImage = snapshotModel?.effectiveImage
  if (request.effectiveImageVersion !== undefined && request.effectiveImageVersion !== effectiveImage?.version) {
    return reject({
      code: GUARD_CODES.OPERATION_INCOMPATIBLE,
      message: '图像线路规则已更新，请核对当前选择',
      modelId: modelAdmit.modelId,
      extra: { reason: 'effective_image_version_changed' },
    })
  }
  if (effectiveImage || modelAdmit.model.effectiveImageVersion !== undefined) {
    if (
      effectiveImage?.version === 'invalid'
      || modelAdmit.model.effectiveImageVersion === 'invalid'
      || modelAdmit.model.effectiveImageVersion !== effectiveImage?.version
    ) {
      return reject({
        code: GUARD_CODES.OPERATION_INCOMPATIBLE,
        message: '图像线路规则已更新，请核对当前选择',
        modelId: modelAdmit.modelId,
        extra: { reason: 'effective_image_group_unavailable' },
      })
    }
    const effectiveMap = modelAdmit.model.effectiveImageOperations ?? {}
    const allEnabled = getModelChannelGroups(modelAdmit.modelId, snapshot).filter((line) => line.enabled)
    const projectedEnabled = allEnabled.filter((line) =>
      !(Object.hasOwn(effectiveMap, line.wireGroup) && Array.isArray(effectiveMap[line.wireGroup]) && effectiveMap[line.wireGroup].length === 0))

    const inlineGroup = parseModelAndGroup(request?.model).group
    const fieldGroup = typeof request?.group === 'string' ? request.group.trim() : ''
    const hasAllowed = request?.allowedGroups !== undefined && request?.allowedGroups !== null
    const allowedHasInvalidEntry = hasAllowed && (!Array.isArray(request.allowedGroups)
      || request.allowedGroups.length === 0
      || request.allowedGroups.some((g) => typeof g !== 'string' || !g.trim()))
    const allowedList = hasAllowed && !allowedHasInvalidEntry
      ? request.allowedGroups.map((g) => g.trim())
      : null
    if (
      (inlineGroup && fieldGroup && inlineGroup.toLowerCase() !== fieldGroup.toLowerCase())
      || allowedHasInvalidEntry
    ) {
      return reject({
        code: GUARD_CODES.OPERATION_INCOMPATIBLE,
        message: '所选图像线路参数冲突，请重新选择',
        modelId: modelAdmit.modelId,
        extra: { reason: 'effective_image_group_unavailable' },
      })
    }
    const explicitGroup = inlineGroup || fieldGroup
    if (explicitGroup && allowedList && !allowedList.some((g) => g.toLowerCase() === explicitGroup.toLowerCase())) {
      return reject({
        code: GUARD_CODES.OPERATION_INCOMPATIBLE,
        message: '所选图像线路参数冲突，请重新选择',
        modelId: modelAdmit.modelId,
        extra: { reason: 'effective_image_group_unavailable' },
      })
    }

    /** @type {string[]} */
    let candidateGroups = []
    if (explicitGroup) {
      if (explicitGroup.toLowerCase() === 'auto') {
        return reject({
          code: GUARD_CODES.OPERATION_INCOMPATIBLE,
          message: '所选图像线路已不可用，请重新选择',
          modelId: modelAdmit.modelId,
          extra: { reason: 'effective_image_group_unavailable' },
        })
      }
      candidateGroups = [explicitGroup]
    } else if (allowedList) {
      candidateGroups = allowedList.filter((g) => g.toLowerCase() !== 'auto')
      if (candidateGroups.length === 0) {
        return reject({
          code: GUARD_CODES.OPERATION_INCOMPATIBLE,
          message: '所选图像线路已不可用，请重新选择',
          modelId: modelAdmit.modelId,
          extra: { reason: 'effective_image_group_unavailable' },
        })
      }
    } else {
      const explicitDefault = projectedEnabled.find((line) => line.default === true)
      if (explicitDefault) {
        candidateGroups = [explicitDefault.wireGroup]
      } else if (Object.hasOwn(snapshotModel ?? {}, 'defaultGroup')) {
        return reject({
          code: GUARD_CODES.OPERATION_INCOMPATIBLE,
          message: '所选图像线路已不可用，请重新选择',
          modelId: modelAdmit.modelId,
          extra: { reason: 'effective_image_group_unavailable' },
        })
      } else if (projectedEnabled.length > 0) {
        candidateGroups = [projectedEnabled[0].wireGroup]
      }
    }

    const matchedDeclared = []
    const seenWires = new Set()
    for (const rawGroup of candidateGroups) {
      const matched = allEnabled.find((line) => line.wireGroup.toLowerCase() === rawGroup.toLowerCase())
      if (!matched) {
        return reject({
          code: GUARD_CODES.OPERATION_INCOMPATIBLE,
          message: '所选图像线路已不可用，请重新选择',
          modelId: modelAdmit.modelId,
          extra: { reason: 'effective_image_group_unavailable' },
        })
      }
      if (seenWires.has(matched.wireGroup)) continue
      seenWires.add(matched.wireGroup)
      if (Object.hasOwn(effectiveMap, matched.wireGroup)) {
        const variants = Array.isArray(effectiveMap[matched.wireGroup]) ? effectiveMap[matched.wireGroup] : []
        if (variants.length === 0) {
          return reject({
            code: GUARD_CODES.OPERATION_INCOMPATIBLE,
            message: '所选图像线路已不可用，请重新选择',
            modelId: modelAdmit.modelId,
            extra: { reason: 'effective_image_group_unavailable' },
          })
        }
        matchedDeclared.push({ wireGroup: matched.wireGroup, variants })
      }
    }

    if (matchedDeclared.length > 0) {
      let acceptedResult = null
      for (const { variants } of matchedDeclared) {
        // Clear flat model-level parameters so narrowed per-group rules (e.g.
        // dropped "auto" aspect_ratio) are never widened by the top-level schema.
        const narrowedModel = { ...modelAdmit.model, operations: variants, parameters: undefined }
        const narrowedModelAdmit = { ...modelAdmit, model: narrowedModel }
        const narrowedSuggestionCtx = { ...suggestionCtx, model: narrowedModel }
        let operationId = normalized.operation
        let operationInferred = false
        if (!operationId) {
          const inferred = inferUniqueOperation(narrowedModel, normalized.assets, {
            prompt: normalized.prompt,
            seam: opts.seam || normalized.seam || normalized.capability,
            profiles,
            outputType: opts.outputType,
          })
          if (!inferred.ok) {
            const rejection = reject({ ...inferred, modelId: modelAdmit.modelId })
            return (!inferred.candidates || inferred.candidates.length === 0)
              ? withSameFamilySuggestions(rejection, narrowedSuggestionCtx)
              : rejection
          }
          operationId = inferred.operationId
          operationInferred = true
          if (!acceptedResult) {
            diagnostics.push({
              code: 'legacy_operation_inferred',
              level: 'warning',
              message: `legacy request missing operation; inferred "${operationId}" (deprecated — pass operation explicitly)`,
              operationId,
              modelId: modelAdmit.modelId,
            })
          }
        }
        const rawOpForAdmit = operationInferred ? operationId : (rawRequestedOperation ?? operationId)
        const opAdmit = admitOperation(narrowedModel, rawOpForAdmit, profiles, {
          requireListed: opts.requireListed !== false,
          gateAllows: opts.gateAllows,
          seam: opts.seam || normalized.seam || normalized.capability,
        })
        if (!opAdmit.ok) {
          const rejectedOpId = opAdmit.operationId ?? mapLegacyOperation(rawOpForAdmit)
          const rejection = reject({ ...opAdmit, modelId: modelAdmit.modelId })
          return OP_SUGGESTION_CODES.has(opAdmit.code)
            ? withSameFamilySuggestions(rejection, { ...narrowedSuggestionCtx, operationId: rejectedOpId })
            : rejection
        }
        const result = validateAndMapSubmission({
          request,
          opts,
          normalized,
          modelAdmit: narrowedModelAdmit,
          opAdmit,
          disp,
          operationInferred,
          diagnostics,
          managed: false,
          suggestionCtx: { ...narrowedSuggestionCtx, operationId: opAdmit.operationId },
        })
        if (!result.ok) return result
        acceptedResult ??= result
      }
      return acceptedResult
    }
  }

  let operationId = normalized.operation
  let operationInferred = false
  if (!operationId) {
    const inferred = inferUniqueOperation(modelAdmit.model, normalized.assets, {
      prompt: normalized.prompt,
      seam: opts.seam || normalized.seam || normalized.capability,
      profiles,
      outputType: opts.outputType,
    })
    if (!inferred.ok) {
      const rejection = reject({ ...inferred, modelId: modelAdmit.modelId })
      return (!inferred.candidates || inferred.candidates.length === 0)
        ? withSameFamilySuggestions(rejection, suggestionCtx)
        : rejection
    }
    operationId = inferred.operationId
    operationInferred = true
    diagnostics.push({
      code: 'legacy_operation_inferred',
      level: 'warning',
      message: `legacy request missing operation; inferred "${operationId}" (deprecated — pass operation explicitly)`,
      operationId,
      modelId: modelAdmit.modelId,
    })
  }
  const rawStandardOpForAdmit = operationInferred ? operationId : (rawRequestedOperation ?? operationId)
  const opAdmit = admitOperation(modelAdmit.model, rawStandardOpForAdmit, profiles, {
    requireListed: opts.requireListed !== false,
    gateAllows: opts.gateAllows,
    seam: opts.seam || normalized.seam || normalized.capability,
  })
  if (!opAdmit.ok) {
    const rejectedOpId = opAdmit.operationId ?? mapLegacyOperation(rawStandardOpForAdmit)
    const rejection = reject({ ...opAdmit, modelId: modelAdmit.modelId })
    return OP_SUGGESTION_CODES.has(opAdmit.code)
      ? withSameFamilySuggestions(rejection, { ...suggestionCtx, operationId: rejectedOpId })
      : rejection
  }
  return validateAndMapSubmission({ request, opts, normalized, modelAdmit, opAdmit, disp,
    operationInferred, diagnostics, managed: false, suggestionCtx: { ...suggestionCtx, operationId: opAdmit.operationId } })
}

function validateAndMapSubmission({ request, opts, normalized, modelAdmit, opAdmit, disp,
  operationInferred, diagnostics, managed, suggestionCtx }) {
  const h3LipSync = isH3AutoDlLipSync(modelAdmit.modelId, opAdmit.operationId)
    && (!opAdmit.operation?.gatewayProtocol || opAdmit.operation.gatewayProtocol === 'openai_video')
  const isUpscaleNoPrompt = opAdmit.operationId === 'video_upscale' || opAdmit.operationId === 'image_upscale'
  const prompt = h3LipSync || isUpscaleNoPrompt ? '' : normalized.prompt
  const deferPrompt = opts.deferVisualPrompt === true
    && ['image', 'video'].includes(opAdmit.operation.output?.type) && !prompt.trim()
  const isDeferredPrompt = failure => deferPrompt && failure.code === GUARD_CODES.PROMPT_REQUIRED
    && opAdmit.operation.inputs.some(slot => slot.slot === failure.slot && slot.type === 'text'
      && (slot.role === 'prompt' || slot.slot === 'prompt')
      && (!slot.valueSources || slot.valueSources.includes('local_field')))
  const assets = h3LipSync
    ? resolveH3LipSyncSlotAliases(normalized.assets, opAdmit.operation.inputs)
    : normalized.assets

  // P1b membership gate, deliberately after model+operation admission so the most
  // specific contract reason wins: a delisted model whose operation is also
  // unverified reports the operation problem, and only an otherwise-admissible
  // request is refused with "该模型已下架".
  if (!managed && opts.requireListed !== false && opts.gatewayMembership !== false) {
    const delisted = gatewayMembershipRejection(modelAdmit.modelId, { snapshot: suggestionCtx.snapshot })
    if (delisted) {
      return withSameFamilySuggestions(reject({
        code: delisted.code,
        message: delisted.message,
        modelId: modelAdmit.modelId,
        operationId: opAdmit.operationId,
        extra: delisted.extra,
        diagnostics,
      }), suggestionCtx)
    }
  }

  if (!managed && modelAdmit.modelId.startsWith('minimax-h3')
    && /^720p?$/i.test(String(normalized.extras?.resolution ?? request?.resolution ?? ''))) {
    return reject({
      code: GUARD_CODES.OPERATION_INCOMPATIBLE,
      message: 'MiniMax H3 的旧 720p 配置已停用，请在分辨率中重新选择 768p；不会自动改写已保存的选择。',
      modelId: modelAdmit.modelId,
      field: 'resolution',
    })
  }

  const logicalParameters = managed ? normalized.extras : { ...request, ...normalized.extras, prompt }
  if (!managed && deferPrompt) delete logicalParameters.prompt
  const parameterResult = validateDeclaredParameters(
    logicalParameters,
    opAdmit.operation.parameters,
    managed ? undefined : modelAdmit.model.parameters,
    managed,
  )
  if (!parameterResult.ok) {
    return reject({
      code: parameterResult.code,
      message: parameterResult.message,
      modelId: modelAdmit.modelId,
      operationId: opAdmit.operationId,
      field: parameterResult.field,
      diagnostics,
    })
  }
  const suppliedFields = collectSuppliedFields(request)
  if (opAdmit.operationId === 'video_upscale') {
    const hasResolution = suppliedFields.has('resolution')
    const hasResolutionLimit = suppliedFields.has('resolutionLimit')
    if (hasResolution && hasResolutionLimit) {
      return reject({
        code: GUARD_CODES.PARAMETER_UNSUPPORTED,
        message: 'resolution 与 resolutionLimit 互斥，请仅设置其中一项',
        modelId: modelAdmit.modelId,
        operationId: opAdmit.operationId,
        field: 'resolutionLimit',
        diagnostics,
      })
    }
    if (hasResolutionLimit && !hasResolution) {
      delete parameterResult.values.resolution
    }
  }

  const standardGptImage = modelAdmit.modelId === 'gpt-image-2.5'
    && (request?.group === 'default' || request?.group === 'standard')
  if (standardGptImage) {
    const field = parameterResult.values.resolution !== '1K' ? 'resolution'
      : parameterResult.values.n !== 1 ? 'n'
      : request?.quality ? 'quality' : null
    if (field) return reject({
      code: GUARD_CODES.PARAMETER_UNSUPPORTED,
      message: 'GPT Image 2.5 标准版仅支持 1K、单张生成，不提供质量档；请重新选择参数或渠道。',
      modelId: modelAdmit.modelId, field, diagnostics,
    })
  }

  const isDeferredAudioMetadata = (failure) => opAdmit.operationId === 'speech_to_text'
    && failure.code === GUARD_CODES.METADATA_UNKNOWN
    && (failure.field === 'sizeBytes' || failure.field === 'durationSec')
  const slotResult = assignAndValidateSlots(opAdmit.operation, assets, {
    prompt,
    duration: parameterResult.values.duration,
  })
  const slotFailures = slotResult.rejections.filter(failure => !isDeferredPrompt(failure) && !isDeferredAudioMetadata(failure))
  if (!slotResult.ok && (slotFailures.length || !slotResult.rejections.length)) {
    const top = slotFailures[0] ?? {
      code: GUARD_CODES.OPERATION_INCOMPATIBLE,
      message: 'slot validation failed',
    }
    const topSlot = (opAdmit.operation.inputs ?? []).find((s) => s && s.slot === top.slot)
    const needsVideoTrimHint = top.code === GUARD_CODES.DURATION_EXCEEDED
      && topSlot?.type === 'video'
      && top.diagnostic !== 'duration_bounds_conflict'
      && !/below .*minimum/i.test(String(top.message || ''))
    const topMessage = needsVideoTrimHint
      ? `${top.message}; trim the reference video first with video_process(capability="video_trim") before submitting`
      : top.message
    return reject({
      code: top.code,
      message: topMessage,
      modelId: modelAdmit.modelId,
      operationId: opAdmit.operationId,
      slot: top.slot,
      extra: {
        rejections: slotFailures,
        ...(needsVideoTrimHint ? { suggestedAction: 'video_trim' } : {}),
      },
      diagnostics,
    })
  }

  if (opts.skipVendorMap) {
    return {
      ok: true,
      modelId: modelAdmit.modelId,
      requestedModelId: modelAdmit.requestedModelId,
      operationId: opAdmit.operationId,
      operationInferred,
      operation: opAdmit.operation,
      model: modelAdmit.model,
      profile: opAdmit.profile,
      profileId: opAdmit.profileId,
      seam: opAdmit.profile.seam,
      prompt,
      assets,
      bindings: slotResult.bindings,
      bySlot: slotResult.bySlot,
      vendorPayload: {},
      logicalPayload: { prompt },
      extras: parameterResult.values,
      diagnostics,
      disposition: disp.disposition ?? undefined,
      payloadContract: resolveProfilePayloadContract(opAdmit.profile),
    }
  }

  const mapped = mapValidatedPlanToVendor({
    operation: opAdmit.operation,
    profile: opAdmit.profile,
    modelId: modelAdmit.modelId,
    model: modelAdmit.model,
    group: request?.group,
    family: modelAdmit.model?.family,
    prompt,
    bindings: slotResult.bindings,
    bySlot: slotResult.bySlot,
    extras: parameterResult.values,
    managed,
    suppliedFields,
    userSpecifiedQuality: suppliedFields.has('quality'),
  })
  if (!mapped.ok) {
    return reject({
      ...mapped,
      modelId: modelAdmit.modelId,
      operationId: opAdmit.operationId,
      diagnostics,
    })
  }

  return {
    ok: true,
    modelId: modelAdmit.modelId,
    requestedModelId: modelAdmit.requestedModelId,
    operationId: opAdmit.operationId,
    operationInferred,
    operation: opAdmit.operation,
    model: modelAdmit.model,
    profile: opAdmit.profile,
    profileId: opAdmit.profileId,
    seam: opAdmit.profile.seam,
    prompt,
    assets,
    bindings: slotResult.bindings,
    bySlot: slotResult.bySlot,
    vendorPayload: mapped.vendorPayload,
    logicalPayload: mapped.logicalPayload,
    extras: parameterResult.values,
    diagnostics,
    disposition: disp.disposition ?? undefined,
    payloadContract: resolveProfilePayloadContract(opAdmit.profile),
  }
}

/**
 * Throw OmnimuxError on rejection; return plan on success.
 * @param {object} request
 * @param {Parameters<typeof guardSubmit>[1]} [opts]
 * @returns {GuardPlan}
 */
export function assertGuardSubmit(request, opts = {}) {
  const result = guardSubmit(request, opts)
  if (!result.ok) throw rejectionToError(result)
  return result
}

/**
 * Validate a runtime/vendor result against the plan's operation contract.
 * @param {GuardPlan} plan
 * @param {unknown} result
 * @param {{ capability?: string }} [opts]
 */
export function assertGuardOutput(plan, result, opts = {}) {
  const check = validateVendorResult(result, plan.operation, opts)
  if (!check.ok) throw rejectionToError(check)
  return check.result
}

const REQUIRED_PARAMETER_LABELS = Object.freeze({
  duration: '时长',
  aspectRatio: '比例',
  resolution: '清晰度',
  resolutionLimit: '短边分辨率限制',
  fps: '输出帧率',
  bitrateLevel: '码率档位',
  bitrate: '目标码率',
  scene: '场景预设',
  enhanceStyle: '增强风格',
  size: '尺寸',
  version: '版本',
  complexity: '复杂度',
  background: '背景',
  sound: '声音',
  seed: '随机种子',
  watermark: '水印',
  outputFormat: '输出格式',
  referenceTaskType: '参考任务类型',
  generationType: '生成类型',
  returnLastFrame: '返回尾帧',
  webSearch: '联网搜索',
  nsfwCheck: '内容审核',
  quality: '质量',
  voice: '音色',
  instrumental: '纯音乐',
})

const SUPPLIED_FIELD_CANDIDATES = Object.freeze({
  aspectRatio: ['aspectRatio', 'aspect_ratio', 'ratio'],
  size: ['size'],
  resolution: ['resolution'],
  resolutionLimit: ['resolutionLimit', 'resolution_limit'],
  fps: ['fps'],
  bitrateLevel: ['bitrateLevel', 'bitrate_level'],
  bitrate: ['bitrate'],
  scene: ['scene'],
  enhanceStyle: ['enhanceStyle', 'enhance_style'],
  quality: ['quality'],
  version: ['version'],
  complexity: ['complexity'],
  background: ['background'],
  outputFormat: ['outputFormat', 'output_format'],
  seed: ['seed'],
  watermark: ['watermark', 'aigc_watermark'],
  n: ['n'],
})

/**
 * Record which declared logical parameters were explicitly supplied by the caller
 * (including scalar metadata fallbacks), distinguishing explicit inputs from contract defaults.
 *
 * @param {Record<string, unknown> | undefined} request
 * @returns {Set<string>}
 */
function collectSuppliedFields(request) {
  const supplied = new Set()
  if (!request || typeof request !== 'object') return supplied
  const metadata = request.metadata && typeof request.metadata === 'object' && !Array.isArray(request.metadata)
    ? /** @type {Record<string, unknown>} */ (request.metadata)
    : undefined
  const isSet = (value) => value !== undefined && value !== null && value !== ''
  for (const [logicalKey, candidates] of Object.entries(SUPPLIED_FIELD_CANDIDATES)) {
    if (candidates.some((key) => isSet(request[key]))
      || (metadata && isSet(metadata[logicalKey]) && typeof metadata[logicalKey] !== 'object')) {
      supplied.add(logicalKey)
    }
  }
  if (!supplied.has('aspectRatio') && typeof request.size === 'string') {
    const trimmedSize = request.size.trim()
    if (trimmedSize && !/^\d+(?:\.\d+)?k$/i.test(trimmedSize)) {
      supplied.add('aspectRatio')
    }
  }
  return supplied
}

/**
 * Validate only values the caller actually supplied. Operation declarations
 * override model declarations; absent declarations intentionally impose no
 * inferred constraint.
 * @param {Record<string, unknown>} request
 * @param {object | undefined} operationParameters
 * @param {object | undefined} modelParameters
 */
function validateDeclaredParameters(request, operationParameters, modelParameters, managed = false) {
  const result = evaluateDeclaredParameters(request, operationParameters, modelParameters, { mode: managed ? 'canonical' : 'legacyGuard' })
  if (result.ok) {
    const mergedDefinitions = { ...(managed ? undefined : modelParameters), ...operationParameters }
    for (const [field, definition] of Object.entries(mergedDefinitions)) {
      const value = result.values[field]
      // UI and callers may supply case-insensitive resolution/size aliases; the
      // request to the gateway must carry the canonical literal declared by the contract.
      if (definition?.caseInsensitive === true && typeof value === 'string' && Array.isArray(definition.options)) {
        result.values[field] = definition.options.find((option) => typeof option.value === 'string'
          && option.value.toLowerCase() === value.toLowerCase())?.value ?? value
      }
    }
    return result
  }
  const { field, source } = result
  const definition = operationParameters?.[field] ?? modelParameters?.[field]
  const value = request[field]
  if (source !== 'request' || result.result.status === 'indeterminate') return {
    ok: false, code: GUARD_CODES.CATALOG_MALFORMED, field,
    message: `parameter "${field}" has an invalid or unresolved ${source === 'default' ? 'defaultValue' : 'definition'}`,
  }
  if (result.result.reason === 'required') return {
    ok: false, code: GUARD_CODES.PARAMETER_UNSUPPORTED, field, message: `请设置参数「${REQUIRED_PARAMETER_LABELS[field] ?? field}」`,
  }
  const suffix = {
    boolean: 'must be boolean', unsupported: 'is not supported', integer: 'must be an integer',
    number: 'must be numeric', string: 'must be a string', type: 'has an unsupported type',
    length_type: 'must be a string', range: 'is outside its documented range',
    minLength: `is shorter than ${definition?.minLength} characters`,
    maxLength: `exceeds ${definition?.maxLength} characters`,
  }[result.result.reason] ?? `does not accept ${JSON.stringify(value)}`
  return { ok: false, code: GUARD_CODES.PARAMETER_UNSUPPORTED, field, message: `parameter "${field}" ${suffix}` }
}

export { GUARD_CODES, validateVendorResult, normalizeLogicalRequest, mapValidatedPlanToVendor }
