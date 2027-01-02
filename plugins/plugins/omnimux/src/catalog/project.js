/**
 * Catalog v1.1 projection (H2): ContractIndex → Catalog DTO.
 *
 * Authority: flat `models[]` (operations/inputs/output/research/execution/
 * aliases/parameters + disposition governance). The legacy four lists
 * (text/image/video/audio) are derived ONLY from visible (listed) operations'
 * `output.type` — never from managementGroup / file ownership / input modality.
 * `speech_to_text` outputs text → its model would land in the text bucket.
 *
 * Facade rows (media SPECS directory / CHAT_MODELS chat directory) project the
 * FULL contract directory (all contracted models of a group, listed or not);
 * the catalog DTO buckets are listed-only. Both are pure projections — no
 * hardcoded row data remains.
 */

import { getCanonicalBrandName, isValidBrandId, sanitizeBrandIconPath } from './brand-contract.js';
import { loadAll, DEFAULT_SPECS_DIR } from './contract/load.js';
import { checkAdmission } from './contract/admission.js';
import { CANONICAL_SCHEMA_VERSION } from './contract/schema.js';
import { resolveDisposition } from './contract/dispositions.js';
import { resolveModelId } from './contract/index.js';
import { getModelChannelGroups } from './serving/channel-groups.js';
import { findSnapshotModel, hasUsableGatewayGroups } from './cloud/view.js';
import { sortCatalogRows } from './sort.js';
import { familyLabelFor } from './display-labels.js';

export { resolveModelId };

export const CATALOG_BUCKET_KINDS = Object.freeze(['text', 'image', 'video', 'audio']);

/**
 * Derive the one public availability pair every consumer must share.
 *
 * Gateway membership owns `visible`; the local contract index owns
 * `executionStatus`. `selectable` is the only state the generation picker,
 * default resolver and auto-adaptation may act on. `models[]` remains the full
 * contract registry, so a non-public row can be executable but not selectable.
 *
 * @param {object} model
 * @param {object} [snapshot]
 * @returns {{ visible: boolean, selectable: boolean, executionStatus: string, availabilityReason?: string }}
 */
export function resolveCatalogAvailability(model, snapshot) {
  const source = model?.source === 'custom' ? 'custom' : 'gateway';
  const executionStatus = model?.executionStatus ?? (model?.listed === true ? 'ready' : 'unsupported');
  const hasSnapshot = Boolean(snapshot && Array.isArray(snapshot.models) && snapshot.models.length > 0);
  // Injected contract-only fixtures have no snapshot; keep their historical
  // listed-operation semantics so offline verification tools still work.
  const gatewayAvailable = hasSnapshot
    ? hasUsableGatewayGroups(findSnapshotModel(snapshot, model?.id))
    : model?.listed === true;
  const visible = source === 'custom' || gatewayAvailable;
  const hasExecutableOperation = effectiveVideoVersion(model, snapshot) !== undefined
    ? projectChannelGroups(model.id, snapshot, model).length > 0
    : effectiveImageVersion(model, snapshot) !== undefined
      ? (projectChannelGroups(model.id, snapshot, model).length > 0
        && (model?.operations ?? []).some((operation) => operation?.listed === true))
      : (model?.operations ?? []).some((operation) => operation?.listed === true);
  const selectable = visible && executionStatus === 'ready' && hasExecutableOperation;
  /** @type {string|undefined} */
  let availabilityReason;
  if (!visible) availabilityReason = 'gateway_delisted';
  else if (executionStatus === 'unsupported') availabilityReason = 'adapter_missing';
  else if (executionStatus === 'unverified') availabilityReason = 'profile_incomplete';
  else if (!hasExecutableOperation) availabilityReason = 'contract_missing';
  return { visible, selectable, executionStatus, ...(availabilityReason ? { availabilityReason } : {}) };
}

const healthyContractIndexes = new WeakSet();

/**
 * Fail-closed health gate. Parse errors or any admission-strict issue throw;
 * there is no legacy table to fall back to (it was physically deleted).
 * @param {import('./contract/index.js').ContractIndex} index
 * @returns {import('./contract/index.js').ContractIndex}
 */
export function assertContractHealthy(index) {
  if (index && typeof index === 'object' && healthyContractIndexes.has(index)) {
    return index;
  }
  const parseErrors = Array.isArray(index?.parseErrors) ? index.parseErrors : [];
  if (parseErrors.length > 0) {
    const err = new Error(`model contract parse failure in ${index.specsDir ?? '(unknown specsDir)'}: ${parseErrors[0]}`);
    /** @type {any} */ (err).code = 'yaml_parse_error';
    throw err;
  }
  const admission = checkAdmission(index);
  if (!admission.ok) {
    const first = admission.issues.find((i) => i.level === 'error') ?? {};
    const err = new Error(
      `model contract admission failed in ${index.specsDir ?? '(unknown specsDir)'}: ` +
        `${first.code ?? 'unknown'}${first.file ? ` file=${first.file}` : ''}${first.modelId ? ` model=${first.modelId}` : ''}: ${first.message ?? ''}`,
    );
    /** @type {any} */ (err).code = first.code ?? 'admission_failed';
    throw err;
  }
  if (index && typeof index === 'object') healthyContractIndexes.add(index);
  return index;
}

/**
 * Load the on-disk contract index (content-hash cached) and assert health.
 * Throws on any contract failure (fail-closed; hub boot surfaces it).
 * @param {string} [specsDir]
 * @returns {import('./contract/index.js').ContractIndex}
 */
export function getHealthyContractIndex(specsDir = DEFAULT_SPECS_DIR) {
  return assertContractHealthy(loadAll(specsDir));
}

/**
 * Operations visible in the catalog: op-level listed only (H1 five-predicate).
 * @param {object} model
 * @returns {object[]}
 */
export function visibleOps(model) {
  return (model?.operations ?? []).filter((op) => op.listed === true);
}

/**
 * Merge op input slots into the legacy inputCapability row shape.
 * roles 并集、min 取最小、max 取最大、allowedMimes 并集（有损但兼容旧行形状；
 * 精确槽位消费走权威 models[].operations[]）。
 * @param {object[]} ops
 * @returns {object|undefined}
 */
export function mergeInputCapability(ops) {
  /** @type {string[]} */
  const modalities = [];
  /** @type {object|undefined} */
  let referenceImages;
  /** @type {object|undefined} */
  let referenceAudios;
  /** @type {object|undefined} */
  let referenceVideos;

  const addModality = (m) => {
    if (m && !modalities.includes(m)) modalities.push(m);
  };

  for (const op of ops ?? []) {
    for (const slot of op?.inputs ?? []) {
      const type = slot?.type;
      if (slot?.role === 'prompt' || type === 'text') addModality('text');
      else if (type === 'image') addModality('image');
      else if (type === 'audio') addModality('audio');
      else if (type === 'video') addModality('video');
      else if (type === 'document' || type === 'pdf') addModality('document');

      const mergeRef = (acc) => {
        const slotMax = slot.max === null
          ? null
          : Number.isFinite(slot.max) ? slot.max : 0;
        if (!acc) {
          return {
            min: Number.isFinite(slot.min) ? slot.min : 0,
            max: slotMax,
            allowedMimeTypes: Array.isArray(slot.allowedMimes) ? [...slot.allowedMimes] : [],
            supportedRoles: slot.role ? [slot.role] : [],
          };
        }
        acc.min = Math.min(acc.min, Number.isFinite(slot.min) ? slot.min : 0);
        acc.max = acc.max === null || slotMax === null
          ? null
          : Math.max(acc.max, slotMax);
        for (const mime of slot.allowedMimes ?? []) {
          if (!acc.allowedMimeTypes.includes(mime)) acc.allowedMimeTypes.push(mime);
        }
        if (slot.role && !acc.supportedRoles.includes(slot.role)) acc.supportedRoles.push(slot.role);
        return acc;
      };

      if (type === 'image') referenceImages = mergeRef(referenceImages);
      else if (type === 'audio') referenceAudios = mergeRef(referenceAudios);
      else if (type === 'video') referenceVideos = mergeRef(referenceVideos);
    }
  }

  if (modalities.length === 0 && !referenceImages && !referenceAudios && !referenceVideos) {
    return undefined;
  }
  /** @type {Record<string, unknown>} */
  const out = { modalities };
  if (referenceImages) out.referenceImages = referenceImages;
  if (referenceAudios) out.referenceAudios = referenceAudios;
  if (referenceVideos) out.referenceVideos = referenceVideos;
  return out;
}

/**
 * Resolve validated brand presentation fields for a projected model row.
 * Prefers fields attached on the runtime model and falls back to the gateway
 * snapshot row/dictionary so local-YAML models also inherit gateway brand truth.
 *
 * @param {object} model
 * @param {object} [snapshot]
 * @returns {{ brandId?: string, brandName?: string, brandIconPath?: string }}
 */
export function resolveProjectedBrand(model, snapshot) {
  const snapshotModel = findSnapshotModel(snapshot, model?.id);
  const snapshotBrands = snapshot?.brands && typeof snapshot.brands === 'object' && !Array.isArray(snapshot.brands)
    ? snapshot.brands
    : {};
  const snapshotContract = snapshotModel?.contract && typeof snapshotModel.contract === 'object'
    ? snapshotModel.contract
    : {};
  const rawBrandId = model?.brandId
    ?? snapshotModel?.brandId
    ?? snapshotModel?.brand_id
    ?? snapshotContract?.brand_id
    ?? snapshotContract?.brandId;
  const brandId = isValidBrandId(rawBrandId) ? rawBrandId : undefined;
  const brandMeta = brandId
    && Object.hasOwn(snapshotBrands, brandId)
    && snapshotBrands[brandId]
    && typeof snapshotBrands[brandId] === 'object'
    ? snapshotBrands[brandId]
    : undefined;
  const rawName = (typeof model?.brandName === 'string' && model.brandName.trim())
    || (typeof snapshotModel?.brandName === 'string' && snapshotModel.brandName.trim())
    || (typeof snapshotModel?.brand_name === 'string' && snapshotModel.brand_name.trim())
    || (typeof snapshotContract?.brand_name === 'string' && snapshotContract.brand_name.trim())
    || (typeof brandMeta?.name === 'string' && brandMeta.name.trim())
    || (brandId ? getCanonicalBrandName(brandId) : null)
    || undefined;
  const rawIconPath = (typeof model?.brandIconPath === 'string' && model.brandIconPath.length > 0)
    ? model.brandIconPath
    : ((typeof brandMeta?.iconPath === 'string' && brandMeta.iconPath.length > 0)
        ? brandMeta.iconPath
        : brandMeta?.icon_path);
  const iconPath = sanitizeBrandIconPath(rawIconPath) ?? undefined;
  return {
    ...(brandId ? { brandId } : {}),
    ...(rawName ? { brandName: rawName } : {}),
    ...(iconPath ? { brandIconPath: iconPath } : {}),
  };
}

/**
 * Build a scoped top-level `brands` dictionary containing only brands
 * referenced by the supplied projected rows/models.
 *
 * @param {Array<object>} rows
 * @param {object} [snapshot]
 * @returns {Record<string, { id: string, name: string, iconPath?: string }>}
 */
export function collectProjectedBrands(rows, snapshot) {
  const snapshotBrands = snapshot?.brands && typeof snapshot.brands === 'object' && !Array.isArray(snapshot.brands)
    ? snapshot.brands
    : {};
  /** @type {Record<string, { id: string, name: string, iconPath?: string }>} */
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const brandId = isValidBrandId(row.brandId) ? row.brandId : '';
    if (!brandId || Object.hasOwn(out, brandId)) continue;
    const meta = Object.hasOwn(snapshotBrands, brandId)
      && snapshotBrands[brandId]
      && typeof snapshotBrands[brandId] === 'object'
      ? snapshotBrands[brandId]
      : {};
    const name = (typeof row.brandName === 'string' && row.brandName.trim())
      || (typeof meta.name === 'string' && meta.name.trim())
      || getCanonicalBrandName(brandId)
      || brandId;
    const rawIconPath = (typeof row.brandIconPath === 'string' && row.brandIconPath.length > 0)
      ? row.brandIconPath
      : ((typeof meta.iconPath === 'string' && meta.iconPath.length > 0)
          ? meta.iconPath
          : meta.icon_path);
    const iconPath = sanitizeBrandIconPath(rawIconPath);
    out[brandId] = {
      id: brandId,
      name,
      ...(iconPath ? { iconPath } : {}),
    };
  }
  /** @type {Record<string, { id: string, name: string, iconPath?: string }>} */
  const sorted = {};
  for (const key of Object.keys(out).sort()) sorted[key] = out[key];
  return sorted;
}

/**
 * Project one legacy-shaped catalog row from a model + the ops that justify it.
 * @param {object} model
 * @param {object[]} ops
 * @param {object} [snapshot] gateway snapshot that owns membership, lines and prices
 * @returns {object}
 */
export function projectRow(model, ops, snapshot) {
  const availability = resolveCatalogAvailability(model, snapshot);
  const effectiveVersion = effectiveVideoVersion(model, snapshot);
  const effImageVersion = effectiveImageVersion(model, snapshot);
  const brand = resolveProjectedBrand(model, snapshot);
  /** @type {Record<string, unknown>} */
  const row = {
    id: model.id,
    label: model.label,
    source: model.source === 'custom' ? 'custom' : 'gateway',
    executionStatus: availability.executionStatus,
    visible: availability.visible,
    selectable: availability.selectable,
    ...(availability.availabilityReason ? { availabilityReason: availability.availabilityReason } : {}),
    ...(model.providerId ? { providerId: model.providerId } : {}),
    ...(model.sourceLabel ? { sourceLabel: model.sourceLabel } : {}),
    ...(effectiveVersion !== undefined ? { effectiveVideoVersion: effectiveVersion } : {}),
    ...(effImageVersion !== undefined ? { effectiveImageVersion: effImageVersion } : {}),
    ...(brand.brandId ? { brandId: brand.brandId } : {}),
    ...(brand.brandName ? { brandName: brand.brandName } : {}),
    ...(brand.brandIconPath ? { brandIconPath: brand.brandIconPath } : {}),
  };
  if (typeof model.badge === 'string') row.badge = model.badge;
  if (typeof model.subtitle === 'string') row.subtitle = model.subtitle;
  if (typeof model.family === 'string') {
    row.family = model.family;
    const familyLabel = familyLabelFor(model.family, brand.brandName);
    if (familyLabel) row.familyLabel = familyLabel;
  }
  if (model.executionProfile && typeof model.executionProfile === 'object') {
    row.executionProfile = structuredClone(model.executionProfile);
  }
  const inputCapability = mergeInputCapability(ops);
  if (inputCapability) row.inputCapability = inputCapability;
  // Per-kind slot planning consumes op ids + inputs; carry the same slim
  // operation shape projectModelDto uses so client rows expose the real
  // contract instead of forcing callers to guess from inputCapability.
  row.operations = (ops ?? []).map((op) => ({
    id: op.id,
    label: op.label,
    ...(op.modeKind ? { modeKind: op.modeKind } : {}),
    ...(op.gatewayProtocol ? { gatewayProtocol: op.gatewayProtocol } : {}),
    ...(op.labelEn ? { labelEn: op.labelEn } : {}),
    output: structuredClone(op.output ?? {}),
    inputs: structuredClone(op.inputs ?? []),
    ...(op.parameters ? { parameters: structuredClone(op.parameters) } : {}),
    ...(Array.isArray(op.inputGroups) ? { inputGroups: structuredClone(op.inputGroups) } : {}),
    ...(Array.isArray(op.aliases) && op.aliases.length > 0 ? { aliases: [...op.aliases] } : {}),
    listed: op.listed === true,
  }));
  if (model.parameters && typeof model.parameters === 'object') {
    row.parameters = structuredClone(model.parameters);
  }
  if (model.gatewaySource === true) {
    row.gateway = {
      schemaVersion: model.gatewaySchemaVersion,
      contractVersion: model.gatewayContractVersion,
      status: model.gatewayStatus,
      ...(model.gatewayUnknowns ? { unknowns: [...model.gatewayUnknowns] } : {}),
    };
  }
  // The composer's model picker reads these rows, so pricing has to travel
  // with them — not only on the flat `models[]` DTO.
  row.channelGroups = projectChannelGroups(model.id, snapshot, model);
  return row;
}

/**
 * Catalog v1.1 bucket rows for one kind: models having at least one LISTED op
 * whose output.type === kind. One row per canonical model per kind (aliases
 * are normalized away upstream — a model.id appears at most once).
 * @param {import('./contract/index.js').ContractIndex} index
 * @param {'text'|'image'|'video'|'audio'} kind
 * @param {object} [snapshot]
 * @returns {object[]}
 */
export function projectKindRows(index, kind, snapshot) {
  const rows = [];
  for (const model of index.all()) {
    const ops = visibleOps(model).filter((op) => op.output?.type === kind);
    if (ops.length === 0) continue;
    rows.push(projectRow(model, ops, snapshot));
  }
  return sortCatalogRows(rows);
}

/**
 * Full-directory rows for a media managementGroup (facade tables). Includes
 * contracted-but-unlisted models; inputCapability merges ALL ops.
 * @param {import('./contract/index.js').ContractIndex} index
 * @param {'image'|'video'|'audio'} managementGroup
 * @param {object} [snapshot]
 * @returns {object[]}
 */
export function projectDirectoryRows(index, managementGroup, snapshot) {
  const rows = index
    .all()
    .filter((m) => m.managementGroup === managementGroup)
    .map((m) => projectRow(m, m.operations ?? [], snapshot));
  return sortCatalogRows(rows);
}

/**
 * Chat-directory rows (facade CHAT_MODELS): text models with a listed text
 * output. Contracted-but-unlisted rows stay in the registry/dispositions, but
 * must not enter the chat or expert whitelist — the route declaration in
 * `cordis.patch.yml` only advertises callable models (#3527).
 * brand ← family, role ← YAML role (default flagship), input ← modalities.
 * @param {import('./contract/index.js').ContractIndex} index
 * @returns {object[]}
 */
export function projectChatRows(index) {
  return index
    .all()
    .filter((m) => m.managementGroup === 'text')
    .filter((m) => (m.operations ?? []).some((op) => op.listed === true && op.output?.type === 'text'))
    .map((m) => {
      const inputCapability = mergeInputCapability(m.operations ?? []) ?? { modalities: ['text'] };
      const input = Array.isArray(inputCapability.modalities) ? [...inputCapability.modalities] : ['text'];
      return Object.freeze({
        id: m.id,
        brand: typeof m.family === 'string' ? m.family : 'unknown',
        role: typeof m.role === 'string' && m.role ? m.role : 'flagship',
        input: Object.freeze(input),
        inputCapability: Object.freeze(inputCapability),
      });
    });
}

/**
 * The channel groups a model can be served on, with their pricing.
 *
 * The same ordered lines, default and prices serve the picker and routing.
 * For grouped video, only lines with supported operations enter the picker.
 *
 * Only the fields a caller can act on are projected: the internal record may
 * grow fields that are not part of this contract. The result is always an
 * array — a model the gateway does not sell reports `[]` rather than a
 * missing key, so callers never need both an optional-chain and a default.
 *
 * @param {string} modelId
 * @param {object} [snapshot] gateway snapshot; defaults to the read-only current one
 * @param {object} [model] runtime contract containing the recognized grouped variants
 * @returns {object[]}
 */
export function projectChannelGroups(modelId, snapshot, model) {
  const effectiveVideoVer = effectiveVideoVersion(model ?? { id: modelId }, snapshot);
  const effectiveImageVer = effectiveVideoVer === undefined
    ? effectiveImageVersion(model ?? { id: modelId }, snapshot)
    : undefined;
  const effectiveVersion = effectiveVideoVer ?? effectiveImageVer;
  const operationsByGroup = effectiveVideoVer !== undefined
    ? (model?.effectiveVideoOperations ?? {})
    : (effectiveImageVer !== undefined ? (model?.effectiveImageOperations ?? {}) : {});
  const supportedGroups = effectiveVideoVer !== undefined
    ? new Set(Object.keys(operationsByGroup).filter((group) => operationsByGroup[group].length > 0))
    : effectiveImageVer === 'invalid'
      ? new Set()
      : effectiveImageVer !== undefined
        ? new Set(
          (findSnapshotModel(snapshot, model?.id ?? modelId)?.enableGroups ?? []).filter((group) =>
            !(Object.hasOwn(operationsByGroup, group) && operationsByGroup[group].length === 0)),
        )
        : undefined;
  const groups = getModelChannelGroups(modelId, snapshot, supportedGroups);
  return groups.map((group) => {
    const wireGroup = group.wireGroup || group.id;
    const hasGroupEntry = effectiveVersion !== undefined && Object.hasOwn(operationsByGroup, wireGroup);
    const pricing = group.pricing && typeof group.pricing === 'object' ? group.pricing : null;
    return {
      id: group.id,
      label: group.label,
      ...(typeof group.fullLabel === 'string' && group.fullLabel ? { fullLabel: group.fullLabel } : {}),
      ...(typeof group.badge === 'string' ? { badge: group.badge } : {}),
      wireGroup,
      ...(pricing ? { pricing } : {}),
      ...(group.constraints && typeof group.constraints === 'object'
        ? { constraints: group.constraints }
        : {}),
      ...(group.sla && typeof group.sla === 'object' ? { sla: group.sla } : {}),
      enabled: group.enabled !== false,
      ...(group.default === true ? { default: true } : {}),
      ...(effectiveVideoVer !== undefined ? {
        effectiveVersion: effectiveVideoVer,
        effectiveOperations: structuredClone(operationsByGroup[wireGroup]),
      } : effectiveImageVer !== undefined && hasGroupEntry ? {
        effectiveVersion: effectiveImageVer,
        effectiveOperations: structuredClone(operationsByGroup[wireGroup]),
      } : {}),
    };
  });
}

function effectiveVideoVersion(model, snapshot) {
  return model?.source === 'custom' ? undefined
    : model?.effectiveVideoVersion ?? findSnapshotModel(snapshot, model?.id)?.effectiveVideo?.version;
}

function effectiveImageVersion(model, snapshot) {
  return model?.source === 'custom' ? undefined
    : model?.effectiveImageVersion ?? findSnapshotModel(snapshot, model?.id)?.effectiveImage?.version;
}

/**
 * Authoritative model DTO: contract passthrough + disposition governance.
 * @param {object} model
 * @param {object} dispositionsDoc
 * @param {object} [snapshot]
 * @returns {object}
 */
export function projectModelDto(model, dispositionsDoc, snapshot) {
  const row = resolveDisposition(dispositionsDoc, model.id);
  const availability = resolveCatalogAvailability(model, snapshot);
  const effectiveVersion = effectiveVideoVersion(model, snapshot);
  const effImageVersion = effectiveImageVersion(model, snapshot);
  const brand = resolveProjectedBrand(model, snapshot);
  return {
    id: model.id,
    label: model.label,
    source: model.source === 'custom' ? 'custom' : 'gateway',
    executionStatus: availability.executionStatus,
    visible: availability.visible,
    selectable: availability.selectable,
    ...(availability.availabilityReason ? { availabilityReason: availability.availabilityReason } : {}),
    ...(model.providerId ? { providerId: model.providerId } : {}),
    ...(model.sourceLabel ? { sourceLabel: model.sourceLabel } : {}),
    ...(effectiveVersion !== undefined ? { effectiveVideoVersion: effectiveVersion } : {}),
    ...(effImageVersion !== undefined ? { effectiveImageVersion: effImageVersion } : {}),
    ...(brand.brandId ? { brandId: brand.brandId } : {}),
    ...(brand.brandName ? { brandName: brand.brandName } : {}),
    ...(brand.brandIconPath ? { brandIconPath: brand.brandIconPath } : {}),
    ...(typeof model.family === 'string' ? { family: model.family, familyLabel: familyLabelFor(model.family, brand.brandName) } : {}),
    ...(typeof model.badge === 'string' ? { badge: model.badge } : {}),
    ...(typeof model.subtitle === 'string' ? { subtitle: model.subtitle } : {}),
    ...(Array.isArray(model.aliases) ? { aliases: [...model.aliases] } : {}),
    ...(model.executionProfile && typeof model.executionProfile === 'object'
      ? { executionProfile: structuredClone(model.executionProfile) }
      : {}),
    operations: (model.operations ?? []).map((op) => ({
      id: op.id,
      label: op.label,
      ...(op.modeKind ? { modeKind: op.modeKind } : {}),
      ...(op.gatewayProtocol ? { gatewayProtocol: op.gatewayProtocol } : {}),
      ...(op.labelEn ? { labelEn: op.labelEn } : {}),
      output: structuredClone(op.output ?? {}),
      inputs: structuredClone(op.inputs ?? []),
      ...(op.parameters ? { parameters: structuredClone(op.parameters) } : {}),
      ...(Array.isArray(op.inputGroups) ? { inputGroups: structuredClone(op.inputGroups) } : {}),
      ...(op.implementation ? { implementation: structuredClone(op.implementation) } : {}),
      ...(Array.isArray(op.aliases) ? { aliases: [...op.aliases] } : {}),
      research: { ...(op.research ?? {}) },
      execution: { ...(op.execution ?? {}) },
      listed: op.listed === true,
    })),
    ...(model.parameters && typeof model.parameters === 'object'
      ? { parameters: structuredClone(model.parameters) }
      : {}),
    listed: model.listed === true,
    listedOperations: [...(model.listedOperations ?? [])],
    ...(model.routing ? { routing: structuredClone(model.routing) } : {}),
    ...(model.gatewaySource === true
      ? {
          gateway: {
            schemaVersion: model.gatewaySchemaVersion,
            contractVersion: model.gatewayContractVersion,
            status: model.gatewayStatus,
            ...(model.gatewayUnknowns ? { unknowns: [...model.gatewayUnknowns] } : {}),
          },
        }
      : {}),
    channelGroups: projectChannelGroups(model.id, snapshot, model),
    // P1b: whether the hub can offer this model right now - the gateway sells it on a
    // usable line AND the local contract exposes a callable operation. The contract's
    // own `listed` is left untouched (it describes the contract alone).
    gatewayListed: hasUsableGatewayGroups(findSnapshotModel(snapshot, model.id)) && model.listed === true,
    disposition: typeof row?.disposition === 'string' ? row.disposition : (model.gatewaySource === true ? 'canonical' : 'draft'),
  };
}

/**
 * Project the Catalog v1.1 DTO (without env/settings-dependent defaults —
 * buildModelCatalog layers those on top).
 * @param {import('./contract/index.js').ContractIndex} index
 * @param {object} dispositionsDoc
 * @param {object} [defaultsCfg]
 * @param {object} [snapshot] gateway snapshot that owns membership, lines and prices
 * @returns {object}
 */
export function projectCatalog(index, dispositionsDoc, defaultsCfg = {}, snapshot) {
  const models = index.all().map((m) => projectModelDto(m, dispositionsDoc, snapshot));
  /** @type {Record<string, object[]>} */
  const lists = { text: [], image: [], video: [], audio: [] };
  for (const model of index.all()) {
    const ops = visibleOps(model);
    const kinds = [...new Set(ops.map((op) => op.output?.type))].filter((k) =>
      CATALOG_BUCKET_KINDS.includes(/** @type {any} */ (k)),
    );
    for (const kind of kinds) {
      lists[kind].push(projectRow(model, ops.filter((op) => op.output?.type === kind), snapshot));
    }
  }
  for (const kind of CATALOG_BUCKET_KINDS) {
    lists[kind] = sortCatalogRows(lists[kind]);
  }
  const byOperation =
    defaultsCfg && typeof defaultsCfg === 'object' && defaultsCfg.byOperation && typeof defaultsCfg.byOperation === 'object'
      ? { ...defaultsCfg.byOperation }
      : {};
  const brands = collectProjectedBrands(
    [...models.filter((m) => m.visible !== false), ...lists.text, ...lists.image, ...lists.video, ...lists.audio],
    snapshot,
  );
  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    source: 'omnimux',
    models,
    ...(Object.keys(brands).length > 0 ? { brands } : {}),
    text: lists.text,
    image: lists.image,
    video: lists.video,
    audio: lists.audio,
    defaultsByOperation: byOperation,
  };
}
