import { contentFingerprint } from './contract/load.js'
import { isMediaEnabled } from '../gate/guard.js'
import { DEFAULT_MEDIA } from '../media/route.js'
import { DEFAULT_TEXT, enabledTextModels } from '../text/catalog.js'
import { textModelLabel } from './labels.js'
import { sortCatalogRows } from './sort.js'
import {
  assertContractHealthy,
  collectProjectedBrands,
  getHealthyContractIndex,
  projectCatalog,
  resolveCatalogAvailability,
  resolveModelId,
} from './project.js'
import { executionProfileFromContract, isExecutionProfileComplete, mergeExecutionProfiles } from './execution-profile.js'
import { getGatewayTextRows, getRuntimeContractIndex } from './runtime-index.js'
import { CATALOG_PRIMARY_OPS, resolveCatalogDefaultModel } from './default-model.js'
import {
  loadDispositions,
  loadCatalogDefaults,
  validateDispositionsShape,
} from './contract/dispositions.js'
import { CANONICAL_SCHEMA_VERSION } from './contract/schema.js'
import { DEFAULT_OPERATION_AUTO } from '../settings/schema.js'
import { resolveCurrentSnapshot } from './cloud/current.js'
import { snapshotContentDigest } from './cloud/snapshot.js'
import { usableSnapshotModels } from './cloud/view.js'

export const CATALOG_KINDS = Object.freeze(['text', 'image', 'video', 'audio'])

/** Primary operation per catalog kind, used to read catalog-defaults.byOperation. */
const KIND_PRIMARY_OP = CATALOG_PRIMARY_OPS

export const ENV_DEFAULT_KEYS = Object.freeze({
  text: 'OMNIMUX_TEXT_DEFAULT_MODEL',
  image: 'OMNIMUX_IMAGE_MODEL',
  video: 'OMNIMUX_VIDEO_MODEL',
  audio: 'OMNIMUX_AUDIO_MODEL',
})

export const SETTINGS_DEFAULT_KEYS = Object.freeze({
  text: 'defaultTextModel',
  image: 'defaultImageModel',
  video: 'defaultVideoModel',
  audio: 'defaultAudioModel',
})

/** Kinds whose default generation mode is configurable through settings. */
export const SETTINGS_DEFAULT_OPERATION_KEYS = Object.freeze({
  image: 'defaultImageOperation',
  video: 'defaultVideoOperation',
})

/** The mode a kind starts in: it consumes upstream media, so a new node shows its slots. */
const PREFERRED_OPERATION = Object.freeze({
  image: 'multi_reference',
  video: 'video_multi_ref',
})

/** Listed operation ids of one model for one output type, in contract order. */
function listedOperationIds(models, modelId, kind) {
  const model = (models ?? []).find((row) => row && row.id === modelId)
  return (model?.operations ?? [])
    .filter((op) => op && op.listed === true && op.output?.type === kind)
    .map((op) => op.id)
}

/**
 * Resolve the generation mode a new node of `kind` starts in.
 *
 * An explicit setting wins while some listed model publishes it; otherwise the
 * configured default model keeps the preferred media-consuming mode, then the
 * preferred-model chain is walked, then the model's own first listed mode.
 *
 * @param {{ kind: string, configured: unknown, modelId: string, ids: Set<string>, models: Array<object> }} input
 * @returns {{ modelId: string, operationId: string, rule: string }}
 */
export function resolveDefaultOperation(input) {
  const kind = input.kind
  const preferred = PREFERRED_OPERATION[kind]
  const chain = [...input.ids].filter((id) => id !== input.modelId)
  const configured = typeof input.configured === 'string' ? input.configured.trim() : ''
  if (configured && configured !== DEFAULT_OPERATION_AUTO) {
    if (listedOperationIds(input.models, input.modelId, kind).includes(configured)) {
      return { modelId: input.modelId, operationId: configured, rule: 'configured' }
    }
    for (const candidate of chain) {
      if (listedOperationIds(input.models, candidate, kind).includes(configured)) {
        return { modelId: candidate, operationId: configured, rule: 'configured_chain' }
      }
    }
  }
  if (preferred && listedOperationIds(input.models, input.modelId, kind).includes(preferred)) {
    return { modelId: input.modelId, operationId: preferred, rule: 'auto' }
  }
  for (const candidate of chain) {
    if (preferred && listedOperationIds(input.models, candidate, kind).includes(preferred)) {
      return { modelId: candidate, operationId: preferred, rule: 'auto_chain' }
    }
  }
  const first = listedOperationIds(input.models, input.modelId, kind)[0]
  return { modelId: input.modelId, operationId: first ?? '', rule: first ? 'first_operation' : 'none' }
}

/**
 * Catalog v1.1: the contract projection is the authority (models[] + four
 * lists derived from visible ops' output.type). Fail-closed: any contract
 * parse/admission/dispositions failure throws; there is no legacy table to
 * fall back to.
 *
 * @param {object} [opts]
 * @param {ReturnType<typeof import('../text/catalog.js').parseTextConfig>} [opts.text]
 * @param {ReturnType<typeof import('../media/route.js').parseMediaConfig>} [opts.media]
 * @param {object} [opts.gate]
 * @param {Record<string, string | undefined>} [opts.env]
 * @param {Record<string, unknown>} [opts.settingsDefaults]
 * @param {object} [opts.contractIndex] internal test seam: inject a preloaded index
 * @param {object} [opts.snapshot] resolved gateway snapshot; defaults to the
 *   read-only current snapshot (bundled floor to disk cache, never the network)
 */
export function buildModelCatalog(opts = {}) {
  const text = opts.text ?? DEFAULT_TEXT
  const media = opts.media ?? DEFAULT_MEDIA
  const gate = opts.gate
  const env = opts.env ?? process.env
  const settingsDefaults = opts.settingsDefaults && typeof opts.settingsDefaults === 'object'
    ? opts.settingsDefaults
    : {}

  const index = opts.contractIndex
    ? assertContractHealthy(opts.contractIndex)
    : getHealthyContractIndex()
  const dispositionsDoc = loadDispositions()
  const dispositionShapeIssues = validateDispositionsShape(dispositionsDoc)
  if (dispositionShapeIssues.length > 0) {
    const first = dispositionShapeIssues[0]
    throw new Error(`model dispositions invalid: ${first.code} ${first.path ?? ''}: ${first.message}`)
  }
  const defaultsCfg = loadCatalogDefaults()

  // P1b: the gateway snapshot decides membership. An explicit snapshot wins
  // (the runtime shares P1a's refreshed copy); otherwise the read-only current
  // snapshot serves, so an offline machine still gets the bundled floor and a
  // damaged snapshot can never produce an empty catalog.
  const resolved = typeof opts.snapshot === 'object' && opts.snapshot !== null
    ? {
        snapshot: opts.snapshot,
        source: opts.snapshotSource ?? 'injected',
        digest: typeof opts.snapshotDigest === 'string' && opts.snapshotDigest
          ? opts.snapshotDigest
          : snapshotContentDigest(opts.snapshot),
      }
    : resolveCurrentSnapshot()
  const snapshot = resolved.snapshot
  const gatewayIds = new Set(usableSnapshotModels(snapshot).keys())

  // Gateway Contract v2 is the capability source for models the gateway sells.
  // The local ContractIndex remains the adapter/fallback layer. An injected
  // contract index is the test/local-fixture entrypoint and keeps the old
  // local-only projection unless the caller explicitly opts in.
  const gatewayContracts = opts.gatewayContracts !== undefined
    ? opts.gatewayContracts !== false
    : opts.contractIndex === undefined
  const runtime = getRuntimeContractIndex({ localIndex: index, snapshot, gatewayContracts })
  const dto = projectCatalog(runtime.index, dispositionsDoc, defaultsCfg, snapshot)

  // "Missing call contract": the gateway sells the model but no callable
  // contract operation exists. Models with a v2 contract but no local adapter
  // profile are reported separately as adapterUnsupported.
  const gateway = {
    source: resolved.source ?? 'none',
    digest: resolved.digest ?? null,
    models: usableSnapshotModels(snapshot).size,
    missingContract: runtime.missingContract,
    adapterUnsupported: runtime.adapterUnsupported,
  }

  const customModels = projectCustomModels(settingsDefaults.byokProviders)
  for (const model of customModels) {
    if (!dto.models.some((row) => row.id === model.id)) dto.models.push(model)
  }

  // Text bucket: projected listed rows ∩ gateway membership ∩ config/gate-enabled rows.
  // Gateway-only text models are added by the runtime index; local text.models
  // remains the local fallback/override list.
  const enabledTextIds = new Set(
    enabledTextModels(text, gate, getGatewayTextRows({ localIndex: index, snapshot, gatewayContracts }))
      .map((row) => row.id),
  )
  const textRows = dto.text
    .filter((row) => gatewayIds.has(row.id) && enabledTextIds.has(row.id))
    .map((row) => ({ ...row, label: row.label || textModelLabel(row.id) }))

  /** Only models the gateway sells, with a usable line, may enter a list. */
  const listed = (rows) => rows.filter((row) => gatewayIds.has(row.id))

  const lists = {
    text: textRows,
    image: isMediaEnabled(gate, 'image') ? listed(dto.image) : [],
    video: isMediaEnabled(gate, 'video') ? listed(dto.video) : [],
    audio: isMediaEnabled(gate, 'audio') ? listed(dto.audio) : [],
  }
  // User-defined BYOK models join the same public projection as gateway rows.
  const kindEnabled = (kind) => kind === 'text' || isMediaEnabled(gate, kind)
  for (const model of customModels) appendCatalogRowByKinds(lists, model, kindEnabled)
  for (const kind of CATALOG_KINDS) lists[kind] = sortCatalogRows(lists[kind])

  const gatewayDefaults = resolved.snapshot && resolved.snapshot.defaults && typeof resolved.snapshot.defaults === 'object'
    ? resolved.snapshot.defaults
    : {}
  const configDefaults = {
    text: text.defaultModel || DEFAULT_TEXT.defaultModel,
    image: media.providers?.omnimux?.models?.image || DEFAULT_MEDIA.providers.omnimux.models.image,
    video: media.providers?.omnimux?.models?.video || DEFAULT_MEDIA.providers.omnimux.models.video,
    audio: media.providers?.omnimux?.models?.audio || DEFAULT_MEDIA.providers.omnimux.models.audio,
  }

  /** @type {{ text: string, image: string, video: string, audio: string, analysis?: string }} */
  const defaults = {
    text: '',
    image: '',
    video: '',
    audio: '',
  }
  /** @type {Record<string, { modelId: string, source: string, autoModelId?: string, needsConfirmation?: boolean, savedUnavailable?: boolean, savedModelId?: string, fallbackModelId?: string }>} */
  const defaultsMeta = {}
  for (const kind of CATALOG_KINDS) {
    const selectableRows = lists[kind].filter((row) => row.selectable !== false && row.executionStatus === 'ready')
    const settingsKey = SETTINGS_DEFAULT_KEYS[kind]
    const rawSaved = trimId(settingsDefaults[settingsKey])
    const saved = rawSaved && rawSaved !== DEFAULT_OPERATION_AUTO
      ? (resolveModelId(runtime.index, rawSaved) ?? rawSaved)
      : ''
    const byOpDefault = dto.defaultsByOperation[KIND_PRIMARY_OP[kind]]
    const offlineDefault = typeof byOpDefault === 'string' && selectableRows.some((row) => row.id === byOpDefault) ? byOpDefault : ''
    const rawGatewayDefault = trimId(gatewayDefaults[kind] ?? gatewayDefaults[KIND_PRIMARY_OP[kind]])
    const gatewayDefault = rawGatewayDefault ? (resolveModelId(runtime.index, rawGatewayDefault) ?? rawGatewayDefault) : ''
    const rawEnvModel = trimId(env[ENV_DEFAULT_KEYS[kind]])
    const envModel = rawEnvModel ? (resolveModelId(runtime.index, rawEnvModel) ?? rawEnvModel) : ''
    const rawConfigDefault = trimId(configDefaults[kind])
    const configDefault = rawConfigDefault ? (resolveModelId(runtime.index, rawConfigDefault) ?? rawConfigDefault) : ''
    const resolvedDefault = resolveCatalogDefaultModel({
      kind,
      selectableRows,
      snapshot,
      envModel,
      savedModel: saved,
      gatewayDefault,
      configDefault,
      offlineDefault,
    })
    defaults[kind] = resolvedDefault.modelId
    defaultsMeta[kind] = {
      modelId: resolvedDefault.modelId,
      source: resolvedDefault.source,
      ...(resolvedDefault.autoModelId ? { autoModelId: resolvedDefault.autoModelId } : {}),
      ...(resolvedDefault.needsConfirmation ? { needsConfirmation: true } : {}),
      ...(resolvedDefault.savedUnavailable ? {
        savedUnavailable: true,
        savedModelId: resolvedDefault.savedModelId,
        ...(resolvedDefault.fallbackModelId ? { fallbackModelId: resolvedDefault.fallbackModelId } : {}),
      } : {}),
    }
  }

  /** Per-kind generation mode a new node starts in (see resolveDefaultOperation). */
  const defaultOperations = {}
  for (const kind of Object.keys(SETTINGS_DEFAULT_OPERATION_KEYS)) {
    defaultOperations[kind] = resolveDefaultOperation({
      kind,
      configured: settingsDefaults[SETTINGS_DEFAULT_OPERATION_KEYS[kind]],
      modelId: defaults[kind],
      ids: new Set(lists[kind].filter((row) => row.selectable !== false).map((row) => row.id)),
      models: dto.models.filter((model) => model.selectable !== false),
    })
  }

  // Multimodal-understanding default: the analysis scenario rides catalog.text
  // rows but only accepts a model that can take non-text input, so the picker
  // offers it separately from the plain-text default rather than letting the
  // text default silently drive video/audio/document calls.
  const savedAnalysis = trimId(settingsDefaults.defaultAnalysisModel)
  const modalitiesOf = (row) => row?.inputCapability?.modalities
    ?? row?.input
    ?? []
  const analysisRows = lists.text.filter((row) => row.selectable !== false && row.executionStatus === 'ready'
    && (modalitiesOf(row) ?? []).some((modality) => modality !== 'text'))
  const gatewayAnalysisId = resolveModelId(runtime.index, trimId(gatewayDefaults.vision_chat))
  const gatewayAnalysis = gatewayAnalysisId
    ? analysisRows.find((row) => row.id === gatewayAnalysisId)
    : undefined
  const analysisFallback = (row) => row?.id || ''
  const autoAnalysisRow = analysisRows.find((row) => row.id === (defaultsMeta.text?.autoModelId || defaults.text)) ?? analysisRows[0]
  const autoAnalysisId = analysisFallback(gatewayAnalysis) || analysisFallback(autoAnalysisRow)
  const autoAnalysisMeta = autoAnalysisId ? { autoModelId: autoAnalysisId } : {}
  const firstAnalysis = analysisRows.find((row) => row.id === defaults.text) ?? analysisRows[0]
  if (savedAnalysis && savedAnalysis !== DEFAULT_OPERATION_AUTO) {
    const resolvedAnalysis = resolveModelId(runtime.index, savedAnalysis) ?? savedAnalysis
    const compatible = resolvedAnalysis && analysisRows.find((row) => row.id === resolvedAnalysis)
    const fallbackAnalysis = analysisFallback(gatewayAnalysis) || analysisFallback(firstAnalysis)
    defaults.analysis = compatible ? resolvedAnalysis : fallbackAnalysis
    defaultsMeta.analysis = {
      modelId: defaults.analysis,
      source: compatible ? 'user' : gatewayAnalysis ? 'gateway-recommended' : (fallbackAnalysis ? 'capability-fallback' : 'none'),
      ...autoAnalysisMeta,
      ...(!compatible ? {
        needsConfirmation: true,
        savedUnavailable: true,
        savedModelId: resolvedAnalysis,
        ...(fallbackAnalysis ? { fallbackModelId: fallbackAnalysis } : {}),
      } : {}),
    }
  } else if (gatewayAnalysis) {
    defaults.analysis = gatewayAnalysis.id
    defaultsMeta.analysis = { modelId: gatewayAnalysis.id, source: 'gateway-recommended', ...autoAnalysisMeta }
  } else {
    defaults.analysis = analysisFallback(firstAnalysis)
    defaultsMeta.analysis = { modelId: defaults.analysis, source: defaults.analysis ? 'capability-fallback' : 'none', ...autoAnalysisMeta }
  }

  // Keep primary-operation defaults synchronized with the dynamically resolved defaults.
  const defaultsByOperation = { ...(dto.defaultsByOperation ?? {}) }
  for (const kind of CATALOG_KINDS) {
    const primaryOp = KIND_PRIMARY_OP[kind]
    const resolvedModelId = defaults[kind]
    if (!primaryOp || !resolvedModelId) continue
    const row = lists[kind].find((item) => item.id === resolvedModelId)
    if ((row?.operations ?? []).some((op) => op.listed === true && op.id === primaryOp)) {
      defaultsByOperation[primaryOp] = resolvedModelId
    }
  }
  if (defaults.analysis) {
    const analysisRow = lists.text.find((item) => item.id === defaults.analysis)
    if ((analysisRow?.operations ?? []).some((op) => op.listed === true && (op.id === 'vision_chat' || (Array.isArray(op.aliases) && op.aliases.includes('vision_chat'))))) {
      defaultsByOperation.vision_chat = defaults.analysis
    }
  }

  // Cache keys cover the projected names as well as the input snapshot.
  const videoModeLabels = dto.models.flatMap((model) => model.operations
    .filter((operation) => operation.modeKind)
    .map((operation) => [model.id, operation.id, operation.modeKind, operation.label, operation.labelEn]))

  const fingerprint = fingerprintOf(lists, defaults, {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    contractFingerprint: index.contentFingerprint,
    listedOperations: runtime.index.listedOperations ?? [],
    defaultsByOperation,
    defaultsMeta,
    defaultOperations,
    channelGroups: dto.models.map((model) => ({ modelId: model.id, groups: model.channelGroups })),
    videoModeLabels,
    dispositions: (dispositionsDoc.dispositions ?? []).map((row) => [
      row?.id,
      row?.disposition,
      row?.target ?? null,
    ]),
    gateway: { source: gateway.source, digest: gateway.digest, missingContract: gateway.missingContract, adapterUnsupported: gateway.adapterUnsupported },
  })
  const brands = collectProjectedBrands(
    [...lists.text, ...lists.image, ...lists.video, ...lists.audio, ...dto.models.filter((model) => model.visible !== false)],
    snapshot,
  )
  const presentationFingerprint = contentFingerprint({
    fingerprint,
    brands,
    modelBrands: dto.models
      .filter((model) => model.brandId || model.brandName || model.brandIconPath)
      .map((model) => [model.id, model.brandId ?? '', model.brandName ?? '', model.brandIconPath ?? ''])
      .sort((left, right) => left[0].localeCompare(right[0])),
  })

  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    source: 'omnimux',
    fingerprint,
    presentationFingerprint,
    contractFingerprint: index.contentFingerprint,
    /** Raw sha256 of the official voice preview mapping from the same loaded snapshot. */
    preview_fingerprint: index.previewFingerprint,
    ...(Object.keys(brands).length > 0 ? { brands } : {}),
    models: dto.models,
    defaults,
    defaultsMeta,
    defaultsByOperation,
    defaultOperations,
    text: lists.text,
    image: lists.image,
    video: lists.video,
    audio: lists.audio,
    /** Gateway truth this catalog was built against (P1b). */
    gateway,
  }
}

const GATEWAY_KINDS = new Set(CATALOG_KINDS)
const CUSTOM_OPERATION_BY_KIND = Object.freeze({
  text: { id: 'chat', label: '文本对话', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', required: true, min: 1, max: 1 }], output: { type: 'text' } },
  image: { id: 'text_to_image', label: '文生图', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', required: true, min: 1, max: 1 }], output: { type: 'image' } },
  video: { id: 'text_to_video', label: '文生视频', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', required: true, min: 1, max: 1 }], output: { type: 'video' } },
  audio: { id: 'text_to_speech', label: '文本转语音', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', required: true, min: 1, max: 1 }], output: { type: 'audio' } },
})

/** Build visible rows from legacy BYOK model maps and the new optional profile list. */
function projectCustomModels(byokProviders) {
  const providers = Array.isArray(byokProviders) ? byokProviders : []
  const rows = []
  const seen = new Set()
  for (const provider of providers) {
    if (!provider || typeof provider !== 'object' || typeof provider.provider !== 'string') continue
    const providerId = provider.provider.trim().toLowerCase()
    if (!providerId) continue
    const profiles = Array.isArray(provider.modelProfiles) ? provider.modelProfiles : []
    const entries = profiles.length
      ? profiles.map((profile) => ({
        model: typeof profile?.model === 'string' ? profile.model.trim() : '',
        capability: typeof profile?.capability === 'string' ? profile.capability : '',
        parameters: profile?.parameters,
      }))
      : Object.entries(provider.models && typeof provider.models === 'object' ? provider.models : {}).map(([capability, model]) => ({
        model: typeof model === 'string' ? model.trim() : '',
        capability: capability === 'analysis' ? 'text' : capability,
      }))
    for (const entry of entries) {
      if (!entry.model || !CUSTOM_OPERATION_BY_KIND[entry.capability]) continue
      const id = `${providerId}:${entry.model}`
      if (seen.has(id)) continue
      seen.add(id)
      const operation = CUSTOM_OPERATION_BY_KIND[entry.capability]
      rows.push({
        id,
        label: entry.model,
        source: 'custom',
        executionStatus: 'ready',
        visible: true,
        selectable: true,
        providerId,
        sourceLabel: providerId,
        family: providerId,
        operations: [{ ...structuredClone(operation), listed: true, implementation: { status: 'ready' }, execution: { status: 'ready' } }],
        channelGroups: [{ id: `byok-${providerId}`, label: providerId, enabled: true }],
      })
    }
  }
  return rows
}

/** Append one visible model row into each catalog bucket represented by its operations. */
function appendCatalogRowByKinds(lists, model, kindEnabled = () => true) {
  const kinds = [...new Set((model.operations ?? [])
    .filter((operation) => operation?.listed === true)
    .map((operation) => operation?.output?.type)
    .filter((kind) => GATEWAY_KINDS.has(kind) && kindEnabled(kind)))]
  for (const kind of kinds) {
    const operations = (model.operations ?? []).filter((operation) => operation.output?.type === kind)
    const existing = lists[kind].find((row) => row.id === model.id)
    if (existing) {
      Object.assign(existing, {
        source: model.source,
        executionStatus: model.executionStatus ?? existing.executionStatus,
        ...(typeof model.visible === 'boolean' ? { visible: model.visible } : {}),
        ...(typeof model.selectable === 'boolean' ? { selectable: model.selectable } : {}),
        ...(model.availabilityReason ? { availabilityReason: model.availabilityReason } : {}),
        ...(model.brandId ? { brandId: model.brandId } : {}),
        ...(model.brandName ? { brandName: model.brandName } : {}),
        ...(model.brandIconPath ? { brandIconPath: model.brandIconPath } : {}),
        operations,
        ...(model.executionProfile ? { executionProfile: model.executionProfile } : {}),
        ...(model.inputCapability ? { inputCapability: model.inputCapability } : {}),
        ...(model.gateway ? { gateway: model.gateway } : {}),
        ...(model.channelGroups ? { channelGroups: model.channelGroups } : {}),
      })
      continue
    }
    lists[kind].push({
      id: model.id,
      label: model.label,
      ...(model.badge ? { badge: model.badge } : {}),
      ...(model.subtitle ? { subtitle: model.subtitle } : {}),
      ...(model.family ? { family: model.family } : {}),
      ...(model.brandId ? { brandId: model.brandId } : {}),
      ...(model.brandName ? { brandName: model.brandName } : {}),
      ...(model.brandIconPath ? { brandIconPath: model.brandIconPath } : {}),
      source: model.source,
      executionStatus: model.executionStatus,
      ...(typeof model.visible === 'boolean' ? { visible: model.visible } : {}),
      ...(typeof model.selectable === 'boolean' ? { selectable: model.selectable } : {}),
      ...(model.availabilityReason ? { availabilityReason: model.availabilityReason } : {}),
      ...(model.providerId ? { providerId: model.providerId } : {}),
      ...(model.sourceLabel ? { sourceLabel: model.sourceLabel } : {}),
      ...(model.channelGroups ? { channelGroups: model.channelGroups } : {}),
      ...(model.gateway ? { gateway: model.gateway } : {}),
      ...(model.inputCapability ? { inputCapability: model.inputCapability } : {}),
      ...(model.executionProfile ? { executionProfile: model.executionProfile } : {}),
      operations,
      ...(model.parameters ? { parameters: model.parameters } : {}),
    })
  }
}

const CANVAS_HIDDEN_KINDS = ['text', 'image', 'video', 'audio']


/**
 * @param {{
 *   kind: 'text' | 'image' | 'video' | 'audio',
 *   ids: Set<string>,
 *   env: Record<string, string | undefined>,
 *   settingsDefaults: Record<string, unknown>,
 *   gatewayDefault?: string,
 *   configDefault: string,
 *   fallback: string,
 * }} input
 */
export function resolveDefault(input) {
  const envId = trimId(input.env[ENV_DEFAULT_KEYS[input.kind]])
  if (envId && input.ids.has(envId)) return envId
  const settingsId = trimId(input.settingsDefaults[SETTINGS_DEFAULT_KEYS[input.kind]])
  if (settingsId && input.ids.has(settingsId)) return settingsId
  const gatewayId = trimId(input.gatewayDefault)
  if (gatewayId && input.ids.has(gatewayId)) return gatewayId
  if (input.configDefault && input.ids.has(input.configDefault)) return input.configDefault
  return input.fallback
}

/** @param {unknown} value */
function trimId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}

/**
 * Contract-sensitive fingerprint: canonical contract content, projected public
 * channel groups, resolved defaults and disposition governance. Object keys
 * have no ordering semantics; operation and channel candidate arrays retain
 * their order. Two-arg calls remain supported for legacy callers.
 *
 * @param {{ text: Array<{ id: string }>, image: Array<{ id: string }>, video: Array<{ id: string }>, audio: Array<{ id: string }> }} lists
 * @param {{ text: string, image: string, video: string, audio: string }} defaults
 * @param {{
 *   schemaVersion: string,
 *   contractFingerprint: string,
 *   listedOperations: string[],
 *   defaultsByOperation: Record<string, string>,
 *   defaultsMeta?: Record<string, { modelId: string, source: string, needsConfirmation?: boolean }>,
 *   defaultOperations?: Record<string, { modelId: string, operationId: string, rule: string }>,
 *   channelGroups?: Array<{ modelId: string, groups: object[] }>,
 *   videoModeLabels?: Array<Array<string | undefined>>,
 *   dispositions: unknown[],
 *   gateway?: { source: string, digest: string|null, missingContract: string[] },
 * }} [contract]
 */
export function fingerprintOf(lists, defaults, contract) {
  const listIds = {
    text: lists.text.map((row) => row.id),
    image: lists.image.map((row) => row.id),
    video: lists.video.map((row) => row.id),
    audio: lists.audio.map((row) => row.id),
  }
  return contentFingerprint(
    contract && typeof contract === 'object'
      ? {
          schemaVersion: contract.schemaVersion,
          contractFingerprint: contract.contractFingerprint,
          listedOperations: [...(contract.listedOperations ?? [])].sort(),
          defaultsByOperation: contract.defaultsByOperation ?? {},
          defaultsMeta: contract.defaultsMeta ?? {},
          defaultOperations: contract.defaultOperations ?? {},
          channelGroups: contract.channelGroups ?? [],
          ...(contract.videoModeLabels?.length ? { videoModeLabels: contract.videoModeLabels } : {}),
          dispositions: contract.dispositions ?? [],
          gateway: contract.gateway ?? null,
          lists: listIds,
          defaults,
        }
      : { ...listIds, defaults },
  )
}
