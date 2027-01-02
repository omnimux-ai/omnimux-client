/**
 * Gateway Contract v2 → local runtime contract adapter.
 *
 * The gateway's contract is the capability authority for models it sells. This
 * module only translates that data into the local ContractIndex model shape so
 * the existing catalog projection and SubmitGuard can consume it. It never
 * writes a local model contract and never invents a value the gateway did not
 * establish.
 */

import { isValidBrandId, sanitizeBrandIconPath } from './brand-contract.js'
import { mapLegacyOperation } from './contract/legacy-operation-map.js'
import { approvedOperationLabel, approvedVideoModeLabels } from './contract/operation-label.js'
import { executionProfileFromContract, isExecutionProfileComplete, mergeExecutionProfiles } from './execution-profile.js'
import {
  array,
  findLocalAudioInput,
  findLocalInputTemplate,
  inputCapabilityFor,
  localInputSlot,
  object,
  parseGatewayInputGroups,
  stringList,
  text,
  toMime,
} from './gateway-inputs.js'
import {
  localParameterDefinitions,
  modelParameterSchema,
  resolutionFromOutputSizes,
} from './gateway-parameters.js'
import { effectiveVideoOperations } from './gateway-effective-video.js'
import { effectiveImageOperations } from './gateway-effective-image.js'

export { localParameterDefinitions, modelParameterSchema, localInputSlot }

export const GATEWAY_CONTRACT_SCHEMA_VERSION = '2.0'

/** Gateway operation ids that have a local historical name on some models. */
const GATEWAY_OPERATION_ALIASES = Object.freeze({
  image_to_image: ['multi_reference'],
  image_to_video: ['first_frame'],
  reference_to_video: ['video_multi_ref'],
  first_last_frame_to_video: ['first_last_frame'],
})

const GROUP_BY_FAMILY = Object.freeze({
  llm: 'text',
  image: 'image',
  video: 'video',
  audio: 'audio',
})

/** @param {string} id */
function humanizeId(id) {
  const parts = id.split(/[-_]/).filter(Boolean)
  let out = ''
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const previous = parts[index - 1]
    const versionSegment = index > 0 && /^\d+$/.test(part) && /^\d+$/.test(previous)
    const label = part.charAt(0).toUpperCase() + part.slice(1)
    out += versionSegment ? `.${part}` : `${out ? ' ' : ''}${label}`
  }
  return out
}

/** Infer a display family when the gateway model has no local contract. */
function familyFor(id, contract, brandId = '') {
  const prefix = String(id).toLowerCase()
  if (brandId) {
    // Preserve product sub-families only under their owning canonical vendor so
    // an unrelated id prefix (e.g. `gpt-acme-vision` with `brand_id: acme-labs`)
    // never hijacks a gateway-declared brand into another vendor's family.
    if (brandId === 'bytedance') {
      if (prefix.startsWith('seedance')) return 'seedance'
      if (prefix.startsWith('seedream')) return 'seedream'
    }
    if (brandId === 'alibaba') {
      if (prefix.startsWith('wan') || prefix.startsWith('happywan')) return 'wan'
      if (prefix.startsWith('happyhorse')) return 'happyhorse'
    }
    return brandId
  }
  if (prefix.startsWith('gemini') || prefix.startsWith('nano-banana') || prefix.startsWith('imagen')) return 'google'
  if (prefix.startsWith('gpt') || prefix.startsWith('dall-e') || prefix.startsWith('openai')) return 'openai'
  if (prefix.startsWith('claude')) return 'anthropic'
  if (prefix.startsWith('deepseek')) return 'deepseek'
  if (prefix.startsWith('grok')) return 'grok'
  if (prefix.startsWith('kimi')) return 'kimi'
  if (prefix.startsWith('glm')) return 'zhipu'
  if (prefix.startsWith('suno')) return 'suno'
  if (prefix.startsWith('seedance')) return 'seedance'
  if (prefix.startsWith('seedream')) return 'seedream'
  if (prefix.startsWith('wan') || prefix.startsWith('happywan')) return 'wan'
  if (prefix.startsWith('minimax') || prefix.startsWith('hailuo')) return 'minimax'
  if (prefix.startsWith('muse')) return 'muse'
  if (prefix.startsWith('indextts') || prefix.startsWith('index-tts')) return 'indextts'
  return text(contract.family) || 'unknown'
}

/** @param {unknown} family */
function groupForFamily(family) {
  const key = text(family)
  return Object.hasOwn(GROUP_BY_FAMILY, key) ? GROUP_BY_FAMILY[key] : null
}

/**
 * Find a local adapter profile that can execute one gateway operation.
 *
 * @param {object} profiles
 * @param {string} operationId
 * @param {string} outputType
 * @param {string} family
 * @returns {{ id: string, seam: string } | null}
 */
function findAdapterProfile(profiles, operationId, outputType, family) {
  const rows = array(profiles?.profiles).filter((profile) => profile && typeof profile === 'object')
  const candidates = rows.filter((profile) =>
    profile.status === 'live'
    && array(profile.operations).includes(operationId)
    && array(profile.outputTypes).includes(outputType))
  if (candidates.length === 0) return null
  const preferred = candidates.find((profile) =>
    (family === 'llm' && profile.id === 'textComplete')
    || (family === 'image' && profile.id === 'imageGenerate')
    || (family === 'video' && profile.id === 'videoGenerate')
    || (family === 'audio' && (profile.id === 'audioGenerate' || profile.id === 'speechToText')))
  const chosen = preferred ?? candidates[0]
  return { id: text(chosen.id), seam: text(chosen.seam) || text(chosen.id) }
}

/** @param {object} localModel @param {string} operationId */
function findLocalOperation(localModel, operationId) {
  const operations = array(localModel?.operations)
  const exact = operations.find((operation) => operation?.id === operationId)
  if (exact) return exact
  const aliases = GATEWAY_OPERATION_ALIASES[operationId] ?? []
  return operations.find((operation) => aliases.includes(operation?.id)) ?? null
}

/**
 * Convert one gateway operation into the local operation shape.
 *
 * @param {Record<string, unknown>} gatewayOperation
 * @param {object | null} localModel
 * @param {object} profiles
 * @param {string} family
 * @param {{ effective?: boolean, gatewayProtocol?: string }} [options]
 * @returns {{ operation: Record<string, unknown>, adapterSupported: boolean } | null}
 */
function toLocalOperation(gatewayOperation, localModel, profiles, family, options = {}) {
  const gatewayId = text(gatewayOperation.id)
  if (!gatewayId) return null
  const localOp = findLocalOperation(localModel, gatewayId)
  const operationId = text(localOp?.id) || mapLegacyOperation(gatewayId) || gatewayId
  const output = object(gatewayOperation.output)
  const outputType = text(output.type)
  if (!['text', 'image', 'video', 'audio'].includes(outputType)) return null

  const localProfile = localOp?.implementation && typeof localOp.implementation === 'object'
    ? { id: text(localOp.implementation.profileId), seam: text(localOp.implementation.seam) }
    : null
  // A local YAML `profileId` is only a pointer; the profile registry remains
  // the execution authority. Never let a stale/missing profile claim support.
  const declaredProfile = localProfile?.id
    ? array(profiles?.profiles).find((candidate) =>
      candidate && candidate.id === localProfile.id && candidate.status === 'live'
      && array(candidate.operations).includes(operationId)
      && array(candidate.outputTypes).includes(outputType))
    : undefined
  const profile = declaredProfile
    ? { id: text(declaredProfile.id), seam: text(declaredProfile.seam) || text(declaredProfile.id) }
    : findAdapterProfile(profiles, operationId, outputType, family)
  const executable = gatewayOperation.executable === true
  const adapterSupported = Boolean(profile?.id)
  const inputs = array(gatewayOperation.inputs)
    .map((rawInput) => {
      const gatewayInput = object(rawInput)
      const mapped = localInputSlot(gatewayInput, { operationId })
      if (!mapped) return null
      const localInput = family === 'audio' && localOp
        ? findLocalAudioInput(localOp, gatewayInput)
        : findLocalInputTemplate(localOp, gatewayInput, localModel)
      if (localInput) {
        // Audio adapters own their slot contract (slot/role/cardinality): the
        // gateway's generic reference input is not interchangeable with the
        // local voice-clone slot, or the submit guard rejects a real request.
        if (family === 'audio' && localOp) {
          return { ...structuredClone(localInput), type: mapped.type }
        }
        // The local adapter may be stricter than the gateway (for example a
        // conservative 20 MB upload cap). Never use it to widen a gateway limit.
        if ((gatewayInput.max === undefined || gatewayInput.max === null) && localInput.max !== undefined) {
          mapped.max = localInput.max
        }
        if (mapped.maxSizeMb === undefined && localInput.maxSizeMb !== undefined) {
          mapped.maxSizeMb = localInput.maxSizeMb
        }
        // Audio adapters historically have a single prompt slot; do not inherit
        // the gateway's generic local/upstream composition envelope unless the
        // local audio operation declares it.
        if (family === 'audio' && !('valueSources' in localInput)) delete mapped.valueSources
        if (family === 'audio' && !('composition' in localInput)) delete mapped.composition
      }
      return mapped
    })
    .filter(Boolean)
  const parameters = localParameterDefinitions(gatewayOperation.parameters, options.effective === true)
  let resolutionDerivedFromOutputSizes = false
  if (!options.effective && !parameters.resolution) {
    const resolution = resolutionFromOutputSizes(output.sizes, parameters.size?.defaultValue)
    if (resolution) {
      parameters.resolution = resolution
      resolutionDerivedFromOutputSizes = true
    }
  } else if (options.effective && family === 'image' && !parameters.resolution) {
    // Only derive semantic K-tiers (1K/1.5K/2K/4K/8K) on effective image variants;
    // never synthesize a fake 1K parameter from pixel size lists.
    const sizes = stringList(output.sizes).map((value) => value.trim())
    if (sizes.length > 0 && sizes.every((value) => /^\d+(?:\.\d+)?k$/i.test(value))) {
      const resolution = resolutionFromOutputSizes(sizes, parameters.size?.defaultValue)
      if (resolution) {
        parameters.resolution = resolution
        resolutionDerivedFromOutputSizes = true
      }
    }
  }
  const localModelParameters = localModel?.parameters && typeof localModel.parameters === 'object'
    ? structuredClone(localModel.parameters)
    : undefined
  const localOpParameters = localOp?.parameters && typeof localOp.parameters === 'object'
    ? structuredClone(localOp.parameters)
    : undefined
  // Video parameters come solely from remote gateway contracts. Audio retains
  // temporary local merge only for models whose gateway contract still omits parameters.
  const effectiveParameters = family === 'audio' && (localModelParameters || localOpParameters)
    ? { ...parameters, ...(localModelParameters ?? {}), ...(localOpParameters ?? {}) }
    : parameters

  const parsedInputGroups = parseGatewayInputGroups(gatewayOperation.inputGroups, inputs)
  if (options.effective && !parsedInputGroups.ok) return null
  const inputGroups = parsedInputGroups.inputGroups
    ?? (!options.effective && Array.isArray(localOp?.inputGroups) ? structuredClone(localOp.inputGroups) : undefined)

  const modeKind = family === 'video' ? text(gatewayOperation.modeKind) : ''
  const modeLabels = modeKind ? approvedVideoModeLabels(operationId, modeKind) : undefined
  // Older contracts retain the approved operation label and the existing YAML fallback.
  const approvedLabel = modeLabels?.label || (family === 'video' || family === 'audio'
    ? (approvedOperationLabel(operationId) || text(localOp?.label) || '')
    : (text(localOp?.label) || approvedOperationLabel(operationId) || ''))
  /** @type {Record<string, unknown>} */
  const operation = {
    id: operationId,
    ...(options.gatewayProtocol ? { gatewayProtocol: options.gatewayProtocol } : {}),
    ...(modeKind ? { modeKind } : {}),
    ...(approvedLabel ? { label: approvedLabel } : {}),
    ...(modeLabels?.labelEn ? { labelEn: modeLabels.labelEn } : {}),
    output: {
      type: outputType,
      ...(output.formats ? { allowedMimes: stringList(output.formats).map(toMime) } : {}),
      ...(output.sizes ? { sizes: stringList(output.sizes) } : {}),
    },
    inputs,
    ...(Object.keys(effectiveParameters).length > 0 ? { parameters: effectiveParameters } : {}),
    ...(resolutionDerivedFromOutputSizes ? { resolutionDerivedFromOutputSizes: true } : {}),
    // The gateway's executable bit is the admission signal. A missing local
    // adapter profile is a local implementation gap, not a model capability.
    listed: executable && adapterSupported,
    gatewaySource: true,
    research: localOp?.research ?? { status: 'draft', notes: 'Gateway Contract v2; local live evidence not recorded' },
    implementation: profile?.id
      ? { status: 'ready', profileId: profile.id, seam: profile.seam }
      : { status: 'none' },
    execution: localOp?.execution ?? (profile?.id
      ? { status: 'stub', profileId: profile.id, seam: profile.seam, notes: 'Gateway Contract v2' }
      : { status: 'none' }),
    ...(inputGroups ? { inputGroups } : {}),
    ...(localOp?.aliases ? { aliases: [...localOp.aliases] } : {}),
  }
  if (operationId !== gatewayId) operation.aliases = [...(operation.aliases ?? []), gatewayId]
  // The old local text contract split chat/vision_chat/document_analyze; gateway
  // Contract v2 combines media inputs under chat. Derive read-only legacy
  // aliases strictly from the gateway operation's declared input modalities so
  // a model whose media inputs are withdrawn never retains a stale alias.
  if (gatewayId === 'chat') {
    const inputTypes = new Set(inputs.map((slot) => slot?.type).filter(Boolean))
    const nextAliases = [...(operation.aliases ?? [])]
    if (inputTypes.has('image') || inputTypes.has('video')) {
      nextAliases.push('vision_chat')
    }
    if (inputTypes.has('document')) {
      nextAliases.push('document_analyze')
    }
    if (nextAliases.length > 0) operation.aliases = [...new Set(nextAliases)]
  }
  if (Array.isArray(gatewayOperation.aliases)) {
    operation.aliases = [...new Set([...(operation.aliases ?? []), ...stringList(gatewayOperation.aliases)])]
  }
  return { operation, adapterSupported }
}

/**
 * Resolve validated gateway brand presentation fields for a snapshot model.
 *
 * @param {Record<string, unknown>} snapshotModel
 * @param {Record<string, unknown>} contract
 * @param {Record<string, unknown>} snapshotBrands
 * @returns {{ brandId: string, brandName: string, brandIconPath: string }}
 */
function resolveGatewayBrand(snapshotModel, contract, snapshotBrands) {
  const rawRowId = snapshotModel.brandId !== undefined ? snapshotModel.brandId : snapshotModel.brand_id
  const rawContractId = contract.brand_id !== undefined ? contract.brand_id : contract.brandId
  const brandId = isValidBrandId(rawRowId)
    ? rawRowId
    : (isValidBrandId(rawContractId) ? rawContractId : '')
  const brandMeta = brandId && Object.hasOwn(snapshotBrands, brandId)
    ? object(snapshotBrands[brandId])
    : {}
  const contractMatches = !brandId || rawContractId === brandId
  const brandName = text(snapshotModel.brandName ?? snapshotModel.brand_name)
    || (contractMatches ? text(contract.brand_name ?? contract.brandName) : '')
    || text(brandMeta.name)
  const rawIconPath = (typeof snapshotModel.brandIconPath === 'string' && snapshotModel.brandIconPath.length > 0)
    ? snapshotModel.brandIconPath
    : ((typeof snapshotModel.brand_icon_path === 'string' && snapshotModel.brand_icon_path.length > 0)
        ? snapshotModel.brand_icon_path
        : ((typeof brandMeta.iconPath === 'string' && brandMeta.iconPath.length > 0)
            ? brandMeta.iconPath
            : brandMeta.icon_path))
  const brandIconPath = sanitizeBrandIconPath(rawIconPath) || ''
  return { brandId, brandName, brandIconPath }
}

/**
 * Normalize declared gateway endpoint descriptors (`[{ name, method, path }]`).
 * Returns `undefined` when absent or empty so legacy contracts omit the field.
 *
 * @param {unknown} rawEndpoints
 * @returns {Array<{ name?: string, method: string, path: string }> | undefined}
 */
function normalizeContractEndpoints(rawEndpoints) {
  const endpoints = array(rawEndpoints)
    .map((entry) => {
      const item = object(entry)
      const method = text(item.method).toUpperCase()
      const path = text(item.path)
      if (!method || !path) return null
      const name = text(item.name)
      return {
        ...(name ? { name } : {}),
        method,
        path,
      }
    })
    .filter(Boolean)
  return endpoints.length > 0 ? endpoints : undefined
}

/**
 * Build one runtime model from a gateway contract.
 *
 * @param {Record<string, unknown>} snapshotModel
 * @param {object | null} localModel
 * @param {object} profiles
 * @param {Record<string, unknown>} [snapshotBrands]
 * @returns {{ model: Record<string, unknown>, adapterSupported: boolean } | null}
 */
function toRuntimeModel(snapshotModel, localModel, profiles, snapshotBrands = {}) {
  const contract = object(snapshotModel.contract)
  if (text(contract.schemaVersion) !== GATEWAY_CONTRACT_SCHEMA_VERSION) return null
  const gatewayOperations = array(contract.operations)
  if (gatewayOperations.length === 0) return null
  const brand = resolveGatewayBrand(snapshotModel, contract, snapshotBrands)
  const family = text(localModel?.family) || familyFor(text(snapshotModel.id), contract, brand.brandId)
  const gatewayFamily = text(contract.family)
  const managementGroup = text(localModel?.managementGroup) || groupForFamily(gatewayFamily)
  if (!managementGroup) return null
  const gatewayProtocol = gatewayFamily === 'video' ? text(contract.gateway_protocol) : ''
  const effectiveVideo = gatewayFamily === 'video' && Object.hasOwn(snapshotModel, 'effectiveVideo')
    ? object(snapshotModel.effectiveVideo) : undefined
  const effectiveImage = gatewayFamily === 'image' && Object.hasOwn(snapshotModel, 'effectiveImage')
    ? object(snapshotModel.effectiveImage) : undefined

  const operations = []
  let anyAdapterSupported = false
  for (const raw of gatewayOperations) {
    if (!raw || typeof raw !== 'object') continue
    const result = toLocalOperation(/** @type {Record<string, unknown>} */ (raw), localModel, profiles, gatewayFamily, {
      gatewayProtocol,
    })
    if (!result) continue
    operations.push(result.operation)
    anyAdapterSupported ||= result.adapterSupported
  }
  if (operations.length === 0) return null

  const id = text(snapshotModel.id) || text(contract.model_id)
  if (!id) return null
  const rawDisplayName = text(snapshotModel.displayName)
  const explicitDisplayName = rawDisplayName && rawDisplayName !== id ? rawDisplayName : ''
  const listedOperations = operations.filter((operation) => operation.listed).map((operation) => operation.id)
  const parameters = modelParameterSchema(operations, contract)
  const localParameters = localModel?.parameters && typeof localModel.parameters === 'object'
    ? structuredClone(localModel.parameters)
    : undefined
  // Video parameters come solely from remote gateway contracts. Audio retains
  // temporary local merge only for models whose gateway contract still sends empty parameters.
  const effectiveParameters = gatewayFamily === 'audio' && localParameters
    ? { ...(parameters ?? {}), ...localParameters }
    : parameters
  const executionProfile = mergeExecutionProfiles(localModel?.executionProfile, executionProfileFromContract(contract))
  const endpoints = normalizeContractEndpoints(contract.endpoints)
  const model = {
    id,
    label: (effectiveVideo && explicitDisplayName) || text(localModel?.label) || explicitDisplayName || humanizeId(id),
    ...(text(localModel?.family) ? { family: text(localModel.family) } : { family }),
    ...(brand.brandId ? { brandId: brand.brandId } : {}),
    ...(brand.brandName ? { brandName: brand.brandName } : {}),
    ...(brand.brandIconPath ? { brandIconPath: brand.brandIconPath } : {}),
    ...(text(localModel?.badge) ? { badge: text(localModel.badge) } : {}),
    ...(text(localModel?.subtitle) ? { subtitle: text(localModel.subtitle) } : {}),
    ...(array(localModel?.aliases).length > 0 ? { aliases: [...localModel.aliases] } : {}),
    ...(text(localModel?.role) ? { role: text(localModel.role) } : { role: 'flagship' }),
    managementGroup,
    operations,
    ...(endpoints ? { endpoints } : {}),
    inputCapability: inputCapabilityFor(operations),
    ...(executionProfile ? { executionProfile } : {}),
    executionStatus: !anyAdapterSupported
      ? 'unsupported'
      : managementGroup === 'text' && !isExecutionProfileComplete(executionProfile, gatewayFamily)
        ? 'unverified'
        : 'ready',
    ...(localModel?.routing && typeof localModel.routing === 'object'
      ? { routing: structuredClone(localModel.routing) }
      : {}),
    ...(effectiveParameters ? { parameters: effectiveParameters } : {}),
    listed: listedOperations.length > 0,
    listedOperations,
    research: localModel?.research ?? { status: 'draft', notes: 'Gateway Contract v2' },
    implementation: localModel?.implementation ?? { status: 'ready', profileId: '', seam: '' },
    execution: localModel?.execution ?? { status: 'stub', profileId: '', seam: '', notes: 'Gateway Contract v2' },
    gatewaySource: true,
    ...(effectiveVideo ? {
      effectiveVideoVersion: text(effectiveVideo.version) || 'invalid',
      effectiveVideoOperations: effectiveVideoOperations(object(effectiveVideo.groups), profiles, contract, toLocalOperation),
    } : {}),
    ...(effectiveImage ? {
      effectiveImageVersion: text(effectiveImage.version) || 'invalid',
      effectiveImageOperations: effectiveImageOperations(object(effectiveImage.groups), localModel, profiles, contract, toLocalOperation),
    } : {}),
    gatewaySchemaVersion: GATEWAY_CONTRACT_SCHEMA_VERSION,
    gatewayContractVersion: text(contract.contractVersion),
    gatewayStatus: text(contract.status) || 'documented',
    ...(array(contract.unknowns).length > 0 ? { gatewayUnknowns: stringList(contract.unknowns) } : {}),
  }
  if (!localModel?.implementation) {
    const firstProfiled = operations.find((operation) => operation.implementation?.profileId)
    model.implementation = firstProfiled?.implementation ?? { status: 'none' }
    model.execution = firstProfiled?.execution ?? { status: 'stub', profileId: '', seam: '' }
  }
  return { model, adapterSupported: anyAdapterSupported }
}

/**
 * Build gateway-backed runtime models from a snapshot.
 *
 * @param {object | undefined} snapshot
 * @param {object} localIndex
 * @param {object} [profiles]
 * @returns {{ models: Map<string, object>, adapterUnsupported: string[], missingContract: string[] }}
 */
export function gatewayContractModels(snapshot, localIndex, profiles = localIndex?.profiles) {
  const models = new Map()
  const adapterUnsupported = []
  const missingContract = []
  const localModels = localIndex && typeof localIndex.get === 'function'
    ? (id) => localIndex.get(id)
    : () => undefined

  const snapshotBrands = object(snapshot?.brands)
  for (const snapshotModel of array(snapshot?.models)) {
    if (!snapshotModel || typeof snapshotModel !== 'object') continue
    const id = text(snapshotModel.id)
    if (!id) continue
    const contract = object(snapshotModel.contract)
    const localModel = localModels(id) ?? null
    const localHasListed = (localModel?.operations ?? []).some((operation) => operation?.listed === true)
    if (Object.keys(contract).length === 0 || text(contract.schemaVersion) !== GATEWAY_CONTRACT_SCHEMA_VERSION) {
      if (!localHasListed) missingContract.push(id)
      continue
    }
    const result = toRuntimeModel(/** @type {Record<string, unknown>} */ (snapshotModel), localModel, profiles, snapshotBrands)
    if (!result) {
      if (!localHasListed) missingContract.push(id)
      continue
    }
    if (!result.adapterSupported) adapterUnsupported.push(id)
    models.set(id, result.model)
  }
  return { models, adapterUnsupported: [...new Set(adapterUnsupported)].sort(), missingContract: [...new Set(missingContract)].sort() }
}
