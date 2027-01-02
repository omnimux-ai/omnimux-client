/** Canvas picker presentation derived from the shared compatibility kernel. */
import type { InputAssignment } from './inputAssignment.ts';

import { resolveGenerationPrompt, selectGenerationTextSources } from '../graph/generationPrompt.ts';
import {
  CANVAS_CAPABILITY_TOOLS,
  isCanvasCapabilityModel,
  modelBindsSeam,
} from '../generationPolicy.ts';
import type {
  CapabilityCatalog,
  CapabilityModelItem,
  CatalogChannelGroupDto,
  CatalogModelDto,
  ModelExecutionStatus,
  OperationContractDto,
} from '../api.ts';
import { resolveOperationLabel } from './operationLabels.ts';
import { modelHasUsableOperation } from './inputCapability.ts';
import {
  buildContractView,
  buildUpstreamFingerprint,
  evaluateCatalogCompat,
  evaluateModelCompat,
  isMediaInputType,
  matchOperationInputs,
  resolveModelView,
  type CompatReasonCode,
  type CompatRejection,
  type ModelCompatVerdict,
  type OperationMatch,
  type UpstreamAssetFingerprint,
  type UpstreamFingerprint,
} from './compatKernel.ts';

// ============================================================================
// Operation option (Catalog DTO projection — open string id)
// ============================================================================

export interface OperationUiOption {
  /** Canonical operation id (open string; future ids must not crash). */
  id: string;
  /** Resolved display name: catalog label, else approved directory, else id. */
  label: string;
  /** English catalog label, when supplied for a gateway video mode. */
  labelEn?: string;
  /** Slot metadata from the contract (may be empty). */
  slots: OperationContractDto['inputs'];
  /** Output type when known. */
  outputType?: string;
  /** Operation-level parameter overrides from the model contract. */
  parameters?: Record<string, unknown>;
  /** Deterministic edge-to-slot bindings produced by the compatibility kernel. */
  bindings: OperationMatch['bindings'];
  /** True when this operation absorbs the current fingerprint. */
  effective: boolean;
  /** R4: this mode cannot consume the connected inputs and must render grey. */
  disabled?: boolean;
  /** Ready-to-submit for this operation under the current fingerprint. */
  ready: boolean;
  /** Blocking readiness reasons for this operation. */
  pending: OperationMatch['pending'];
}

export type ModeUiVisibility = 'hidden' | 'selector';

/** UI-only state: no model has been selected yet, distinct from catalog availability. */
export type EffectiveOpsReasonCode = CompatReasonCode | 'model_unselected';

export interface EffectiveOpsUiState {
  /** Effective (absorbing) operations for the current model + fingerprint. */
  effectiveOps: OperationUiOption[];
  /** Count of effective operations. */
  count: number;
  /** Text is automatic; other outputs show a selector for multiple operations. */
  visibility: ModeUiVisibility;
  /** Implicit sole operation when count === 1; undefined when 0 or ≥2. */
  implicitOperationId?: string;
  /** Currently selected / preferred operation (canonical). */
  selectedOperationId?: string;
  /** True when the selected operation cannot be submitted. */
  blockGenerate: boolean;
  /** Primary typed reason when blocked / configuration error. */
  reasonCode?: EffectiveOpsReasonCode;
  /** Human-readable explanation (typed, stable). */
  reasonMessage?: string;
  /** Structured details for localized UI copy. */
  reason?: CompatRejection;
}

export interface FilteredModelOption {
  id: string;
  effectiveVideoVersion?: string;
  effectiveImageVersion?: string;
  label: string;
  badge?: string;
  subtitle?: string;
  family?: string;
  familyLabel?: string;
  brandId?: string;
  brandName?: string;
  brandIconPath?: string;
  aliases?: string[];
  /** R10: the model cannot consume the currently connected media; render grey, no copy. */
  inputIncompatible?: boolean;
  /**
   * Gateway lines of this model, taken verbatim from the hub catalog row.
   *
   * The channel menu renders straight from these; it must never re-declare a
   * line, a price or a constraint of its own.
   */
  channelGroups?: CatalogChannelGroupDto[];
  /** Model contract operations; the channel row uses their media inputs when a line has no variants. */
  operations?: OperationContractDto[];
  /** Catalog row (bucket or models[] projection) when available. */
  item?: CapabilityModelItem | CatalogModelDto;
  /** Gateway/custom row execution capability; never used as a visibility filter. */
  executionStatus?: ModelExecutionStatus;
  /** Hub-derived selection state; the only field auto-selection may act on. */
  selectable?: boolean;
  executable?: boolean;
  disabledReason?: 'adapter_unsupported' | 'provider_unverified';
  /** Kernel verdict for this model under the current fingerprint. */
  verdict: ModelCompatVerdict;
}

export interface FilteredModelListResult {
  /** Compatible models only — these are the only ones that may enter the DOM. */
  options: FilteredModelOption[];
  /** True when catalog is missing / unavailable. */
  catalogAvailable: boolean;
  /** True when zero compatible models remain. */
  zeroCandidates: boolean;
  /** Primary rejection when zeroCandidates. */
  reasonCode?: CompatReasonCode;
  reasonMessage?: string;
  /** Structured details for localized UI copy. */
  reason?: CompatRejection;
}

// ============================================================================
// Fingerprint helpers (UI-side assembly from upstream node snapshots)
// ============================================================================

export interface UpstreamMediaSnapshot {
  label?: string;
  availability?: 'ready' | 'waiting' | 'unavailable';
  availabilityMessage?: string;
  outputId?: string;
  url?: string;
  nodeId: string;
  materialType: string;
  textContent?: string;
  /** Raw JSON document text (Issue #27); only for document inputs. */
  documentText?: string;
  mimeType?: string | null;
  declaredExtension?: string;
  ordinal?: number;
  /** Prefer sizeBytes; fileSize is a legacy alias. Unknown → omit (never invent 0). */
  sizeBytes?: number | null;
  fileSize?: number | null;
  /** Prefer durationSec; duration is a legacy alias. Unknown → omit. */
  durationSec?: number | null;
  duration?: number | null;
  role?: string | null;
  targetSlot?: string | null;
  edgeId?: string | null;
}

/**
 * Normalize a possibly-unknown numeric media field.
 * Returns undefined when the value is null/undefined/NaN/non-finite —
 * callers MUST NOT coerce unknown to 0.
 */
export function readOptionalMediaNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'number') return undefined;
  if (!Number.isFinite(value)) return undefined;
  return value;
}

/**
 * Normalize a MIME string. Empty / "unknown" / non-string → undefined
 * (never invent a catch-all MIME).
 */
export function readOptionalMime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === 'unknown') return undefined;
  if (trimmed === 'application/octet-stream') return undefined;
  return trimmed;
}

/** Build an UpstreamAssetFingerprint from a UI upstream snapshot. */
export function assetFromUpstreamSnapshot(snap: UpstreamMediaSnapshot): UpstreamAssetFingerprint {
  const sizeBytes =
    readOptionalMediaNumber(snap.sizeBytes) ?? readOptionalMediaNumber(snap.fileSize);
  const durationSec =
    readOptionalMediaNumber(snap.durationSec) ?? readOptionalMediaNumber(snap.duration);
  const mimeType = readOptionalMime(snap.mimeType);
  const role = typeof snap.role === 'string' && snap.role.trim() ? snap.role.trim() : undefined;
  const targetSlot =
    typeof snap.targetSlot === 'string' && snap.targetSlot.trim()
      ? snap.targetSlot.trim()
      : undefined;
  const edgeId =
    typeof snap.edgeId === 'string' && snap.edgeId.trim() ? snap.edgeId.trim() : undefined;

  return {
    sourceNodeId: snap.nodeId,
    sourceLabel: snap.label,
    availability: snap.availability,
    availabilityMessage: snap.availabilityMessage,
    outputId: snap.outputId,
    url: snap.url,
    textContent: snap.textContent,
    ...(snap.documentText !== undefined ? { documentText: snap.documentText } : {}),
    type: snap.materialType || 'text',
    ...(edgeId ? { edgeId } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(snap.declaredExtension ? { declaredExtension: snap.declaredExtension } : {}),
    ...(snap.ordinal !== undefined ? { ordinal: snap.ordinal } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(role ? { role } : {}),
    ...(targetSlot ? { targetSlot } : {}),
  };
}

export function buildUiUpstreamFingerprint(input: {
  materialType?: string;
  prompt?: string;
  content?: string;
  styleRefs?: unknown;
  nodeFields?: Record<string, unknown>;
  upstreams?: UpstreamMediaSnapshot[];
}): UpstreamFingerprint {
  const assets = (input.upstreams ?? []).map(assetFromUpstreamSnapshot);
  return buildUpstreamFingerprint({
    prompt: resolveGenerationPrompt(
      input,
      selectGenerationTextSources(assets).map((item) => item.textContent),
    ),
    nodeFields: input.nodeFields,
    localText: resolveGenerationPrompt(input),
    assets,
  });
}

// ============================================================================
// Operation label / option projection
// ============================================================================

function matchToOption(
  match: OperationMatch,
  model: ReturnType<typeof resolveModelView>,
): OperationUiOption {
  const opView = model?.operations.find((entry) => entry.id === match.operationId);
  return {
    id: match.operationId,
    // Issue #4103：label 非空且 ≠ id 才用，否则走已审校目录，再否则回落 id。
    label: resolveOperationLabel({ id: match.operationId, label: opView?.label }),
    ...(opView?.labelEn ? { labelEn: opView.labelEn } : {}),
    slots: opView?.inputs ?? [],
    ...(opView?.output?.type ? { outputType: opView.output.type } : {}),
    ...(opView?.parameters ? { parameters: opView.parameters } : {}),
    bindings: match.bindings,
    effective: match.accepts,
    ready: match.ready,
    pending: match.pending,
  };
}

/**
 * Read the canonical operation id from node params.
 * Empty means no preferred operation; no fallback is inferred.
 */
export function readPreferredOperationId(
  params: Record<string, unknown> | null | undefined,
  autoOperationId?: string | null,
): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  const operation = typeof params.operation === 'string' && params.operation.trim()
    ? params.operation.trim()
    : undefined;
  if (!operation) return undefined;
  // A system-written operation (recorded by node data) is not a user choice.
  if (typeof autoOperationId === 'string' && autoOperationId.trim() && operation === autoOperationId.trim()) return undefined;
  return operation;
}

/**
 * Build the effective-ops UI state for one selected model + fingerprint.
 *
 * 0 → hide mode UI + block generate
 * 1 → hide mode UI, implicit sole op
 * Text operations adapt automatically; other outputs expose multiple effective ops.
 */
export function buildEffectiveOpsUiState(args: {
  catalog: CapabilityCatalog | null | undefined;
  modelId: string | undefined;
  fingerprint: UpstreamFingerprint;
  preferredOperationId?: string;
  outputType?: string;
  deferVisualPrompt?: boolean;
  assignment?: InputAssignment;
}): EffectiveOpsUiState {
  if (args.assignment) {
    const assignment = args.assignment;
    const model = resolveModelView(buildContractView(args.catalog), assignment.modelId);
    const effectiveOps = [...assignment.operationMatches.values()].map(match => matchToOption(match, model));
    const selected = effectiveOps.find(op => op.id === assignment.operationId);
    const reason = assignment.blocked[0];
    return {
      effectiveOps, count: effectiveOps.length,
      visibility: effectiveOps.length > 1 && args.outputType !== 'text' ? 'selector' : 'hidden',
      ...(effectiveOps.length === 1 && selected ? { implicitOperationId: selected.id } : {}),
      selectedOperationId: selected?.id,
      blockGenerate: !assignment.ready,
      reasonCode: !args.modelId ? 'model_unselected' : assignment.reasonCode,
      ...(reason ? { reasonMessage: reason.message, reason } : {}),
    };
  }
  const catalog = args.catalog;
  const modelId = typeof args.modelId === 'string' ? args.modelId.trim() : '';
  if (!catalog) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'catalog_unavailable',
      reasonMessage: '模型目录不可用，请稍后重试',
    };
  }
  if (!modelId) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'model_unselected',
      reasonMessage: '请先选择模型',
    };
  }

  const view = buildContractView(catalog);
  if (!view.available) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'catalog_unavailable',
      reasonMessage: '模型目录不可用，请稍后重试',
    };
  }

  const model = resolveModelView(view, modelId);
  if (!model) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'unknown_model',
      reasonMessage: `模型 ${modelId} 不在目录中（未知或已下架）`,
    };
  }

  const preferred =
    typeof args.preferredOperationId === 'string' && args.preferredOperationId.trim()
      ? args.preferredOperationId.trim()
      : undefined;

  const listedOps = model.operations.filter((op) => op.listed);
  const candidateOps = args.outputType
    ? listedOps.filter((op) => op.output.type === args.outputType)
    : listedOps;

  if (listedOps.length === 0) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'not_listed',
      reasonMessage: `模型 ${modelId} 没有已上架 operation`,
    };
  }

  if (candidateOps.length === 0) {
    return {
      effectiveOps: [],
      count: 0,
      visibility: 'hidden',
      blockGenerate: true,
      reasonCode: 'operation_incompatible',
      reasonMessage: `模型 ${modelId} 没有产出类型为 ${args.outputType ?? '?'} 的已上架 operation`,
    };
  }

  // 1. 文本任务使用既有的自动推断自适应逻辑
  if (args.outputType === 'text') {
    const verdict = evaluateModelCompat(model, args.fingerprint, {
      ...(preferred ? { operationId: preferred } : {}),
      outputType: 'text',
    });
    const effectiveOps = verdict.effectiveOperations.map((match) => matchToOption(match, model));
    const count = effectiveOps.length;
    if (count === 0) {
      const primary = verdict.rejections[0] as CompatRejection | undefined;
      return {
        effectiveOps: [],
        count: 0,
        visibility: 'hidden',
        blockGenerate: true,
        reasonCode: primary?.code ?? 'operation_incompatible',
        reasonMessage: primary?.message ?? `当前模型 ${modelId} 无法处理这些输入素材`,
        ...(primary ? { reason: primary } : {}),
        ...(preferred ? { selectedOperationId: preferred } : {}),
      };
    }
    const preferredOp = effectiveOps.find((op) => op.id === preferred);
    const selected = (preferredOp?.ready ? preferredOp : undefined)
      ?? effectiveOps.find((op) => op.ready)
      ?? preferredOp
      ?? effectiveOps[0]!;
    const pending = selected.pending[0];
    return {
      effectiveOps,
      count,
      visibility: 'hidden',
      implicitOperationId: selected.id,
      selectedOperationId: selected.id,
      blockGenerate: !selected.ready,
      ...(pending ? { reasonCode: pending.code, reasonMessage: pending.message, reason: pending } : {}),
    };
  }

  // 2. 单模式模型（candidateOps.length === 1）：走严格匹配，无法吸收素材时归零（如纯文生图模型连入参考图）
  if (candidateOps.length === 1) {
    const verdict = evaluateModelCompat(model, args.fingerprint, {
      ...(preferred ? { operationId: preferred } : {}),
      ...(args.outputType ? { outputType: args.outputType } : {}),
      deferVisualPrompt: args.deferVisualPrompt,
    });
    const effectiveOps = verdict.effectiveOperations.map((match) => matchToOption(match, model));
    const count = effectiveOps.length;
    if (count === 0) {
      const primary = verdict.rejections[0] as CompatRejection | undefined;
      return {
        effectiveOps: [],
        count: 0,
        visibility: 'hidden',
        blockGenerate: true,
        reasonCode: primary?.code ?? 'operation_incompatible',
        reasonMessage: primary?.message ?? `当前模型 ${modelId} 无法处理这些输入素材`,
        ...(primary ? { reason: primary } : {}),
        ...(preferred ? { selectedOperationId: preferred } : {}),
      };
    }
    const sole = effectiveOps[0]!;
    const pending = sole.pending[0];
    const preferredIsEffective = !preferred || preferred === sole.id;
    if (!preferredIsEffective) {
      return {
        effectiveOps,
        count: 1,
        visibility: 'hidden',
        implicitOperationId: sole.id,
        selectedOperationId: preferred,
        blockGenerate: true,
        reasonCode: 'operation_incompatible',
        reasonMessage: '当前模型不支持已保存的生成方式，请重新选择',
      };
    }
    return {
      effectiveOps,
      count: 1,
      visibility: 'hidden',
      implicitOperationId: sole.id,
      selectedOperationId: sole.id,
      blockGenerate: !sole.ready,
      ...(pending ? { reasonCode: pending.code, reasonMessage: pending.message, reason: pending } : {}),
    };
  }

  // 3. 多模式模型（candidateOps.length >= 2，如视频/多模态图像模型）：
  // 解耦原则（Issue #1104 / contract-node-input-submission §3）：
  // 每个模型的生成模式由模型能力固定决定，上游连线仅作为供给池（Feed）。
  // 禁止因异构连线素材收缩 candidateOps 并隐藏生成模式选择器；各模式按自身支持槽位独立装填与评估。
  const effectiveOps: OperationUiOption[] = candidateOps.map((op) => {
    const allowedMediaTypes = new Set(op.inputs.map((slot) => slot.type));
    const opFingerprint = buildUpstreamFingerprint({
      ...args.fingerprint,
      assets: args.fingerprint.assets.filter((asset) => {
        if (!isMediaInputType(asset.type)) return true;
        return allowedMediaTypes.has(asset.type);
      }),
    });
    const match = matchOperationInputs(op, opFingerprint, { deferVisualPrompt: args.deferVisualPrompt });
    return matchToOption(match, model);
  });

  const count = effectiveOps.length;
  const preferredOp = effectiveOps.find((op) => op.id === preferred);
  const preferredIsEffective = !preferred || Boolean(preferredOp);

  // ≥2: a stale requested operation remains blocked until the user chooses
  // one of the effective operations; never auto-select a replacement.
  if (!preferredIsEffective) {
    return {
      effectiveOps,
      count,
      visibility: 'selector',
      selectedOperationId: preferred,
      blockGenerate: true,
      reasonCode: 'operation_incompatible',
      reasonMessage: '当前模型不支持已保存的生成方式，请重新选择',
    };
  }

  // 视频空节点初态：若未指定 preferred，且有多个模式，提示请选择生成方式
  if (!preferred && args.outputType === 'video') {
    return {
      effectiveOps,
      count,
      visibility: 'selector',
      blockGenerate: true,
      reasonCode: 'operation_incompatible',
      reasonMessage: '请选择生成方式',
    };
  }

  const mediaTypesInFeed = new Set(args.fingerprint.mediaAssets.map((a) => a.type));
  const absorbingOp = effectiveOps.find((op) =>
    op.slots.some((slot) => mediaTypesInFeed.has(slot.type)),
  );
  const selected = preferredOp
    ?? (mediaTypesInFeed.size > 0 ? absorbingOp : undefined)
    ?? effectiveOps.find((op) => op.ready)
    ?? effectiveOps[0]!;
  const pending = selected.pending[0];
  return {
    effectiveOps,
    count,
    visibility: 'selector',
    selectedOperationId: selected.id,
    blockGenerate: !selected.ready,
    ...(pending ? { reasonCode: pending.code, reasonMessage: pending.message, reason: pending } : {}),
  };
}

/**
 * Whether the mode UI (ConfigPanel segment / TriggerBar mode text) should
 * render. Equivalent to `state.visibility === 'selector'`.
 */
export function shouldRenderModeUi(state: EffectiveOpsUiState): boolean {
  return state.visibility === 'selector' && state.count >= 2;
}

// ============================================================================
// Filtered model list (Hide, Don't Grey)
// ============================================================================

function findBucketItem(
  catalog: CapabilityCatalog,
  materialType: string,
  modelId: string,
): CapabilityModelItem | undefined {
  const bucket =
    materialType === 'text' ? catalog.text
    : materialType === 'image' ? catalog.image
    : materialType === 'video' ? catalog.video
    : materialType === 'audio' ? catalog.audio
    : undefined;
  if (!Array.isArray(bucket)) return undefined;
  return bucket.find((row) => row.id === modelId);
}

function findAuthoritativeItem(
  catalog: CapabilityCatalog,
  modelId: string,
): CatalogModelDto | undefined {
  if (!Array.isArray(catalog.models)) return undefined;
  return catalog.models.find(
    (row) =>
      row.id === modelId
      || (Array.isArray(row.aliases) && row.aliases.includes(modelId)),
  );
}

/**
 * Build the model picker options for a generate node.
 *
 * Only models with `acceptsCurrentInputs === true` are returned — incompatible
 * / unlisted / not-in-catalog models NEVER enter the DOM (no disabled greys).
 *
 * The kernel applies the canvas model policy and authoritative capability contracts.
 *
 * Whisper / speech_to_text models only appear when their operation is listed
 * (kernel already enforces listed-only); if the catalog has zero listed ASR
 * ops, the list is empty and callers show the empty state.
 */
export function buildFilteredModelOptions(args: {
  catalog: CapabilityCatalog | null | undefined;
  fingerprint?: UpstreamFingerprint;
  /** Output material type of the generate node (filters by operation.output.type). */
  outputType?: string;
  /**
   * Canvas tool the picker serves. Capability-seam models (e.g. the ASR models behind
   * `speechToText`) are offered only to the tool declared for that seam, so a chat node never
   * lists them and the transcription node never loses them.
   */
  tool?: string;
  /**
   * R10: keep catalog models that cannot consume the connected media in the list,
   * marked `inputIncompatible` so the picker can render a grey (copy-free) row.
   * Default false preserves the historical Hide-Don't-Grey behaviour elsewhere.
   */
  includeInputIncompatible?: boolean;
  /** Canvas model changes reassign registered supply under the new contract. */
  allowUnassignedInputs?: boolean;
}): FilteredModelListResult {
  const catalog = args.catalog;
  if (!catalog) {
    return {
      options: [],
      catalogAvailable: false,
      zeroCandidates: true,
      reasonCode: 'catalog_unavailable',
      reasonMessage: '模型目录不可用',
    };
  }

  const seamForTool = args.tool ? CANVAS_CAPABILITY_TOOLS[args.tool] : undefined;
  const admitsModel = (modelId: string): boolean => {
    if (seamForTool) {
      return modelBindsSeam(catalog.models?.find((row) => row.id === modelId), seamForTool);
    }
    return !isCanvasCapabilityModel(catalog, modelId);
  };

  const fingerprint = !args.allowUnassignedInputs && args.fingerprint ? args.fingerprint : buildUpstreamFingerprint({});
  const evaluation = evaluateCatalogCompat(catalog, fingerprint, {
      ...(args.outputType ? { outputType: args.outputType } : {}),
    });
  if (!evaluation.catalogAvailable) {
    return {
      options: [],
      catalogAvailable: false,
      zeroCandidates: true,
      reasonCode: 'catalog_unavailable',
      reasonMessage: '模型目录不可用',
    };
  }

  const options: FilteredModelOption[] = [];
  const listAll = args.allowUnassignedInputs || args.includeInputIncompatible;
  const checked = listAll ? evaluation.models : evaluation.compatible;
  for (const verdict of checked) {
    if (!verdict.known) continue;
    if (listAll && verdict.listedOperationIds.length === 0) continue;
    if (!admitsModel(verdict.modelId)) continue;
    const auth = findAuthoritativeItem(catalog, verdict.modelId);
    const bucket = args.outputType
      ? findBucketItem(catalog, args.outputType, verdict.modelId)
      : undefined;
    if (args.outputType && !bucket && !isCanvasCapabilityModel(catalog, verdict.modelId)) continue;
    const inputIncompatible = !args.allowUnassignedInputs && args.includeInputIncompatible
      ? !modelHasUsableOperation({
          catalog,
          modelId: verdict.modelId,
          outputType: args.outputType,
          fingerprint,
        })
      : false;
    const label = auth?.label || bucket?.label || verdict.modelId;
    options.push({
      id: verdict.modelId,
      ...(auth?.effectiveVideoVersion !== undefined ? { effectiveVideoVersion: auth.effectiveVideoVersion } : {}),
      ...(auth?.effectiveImageVersion !== undefined ? { effectiveImageVersion: auth.effectiveImageVersion } : {}),
      label,
      ...(inputIncompatible ? { inputIncompatible: true } : {}),
      ...(auth?.badge || bucket?.badge ? { badge: (auth?.badge ?? bucket?.badge) as string } : {}),
      ...(auth?.subtitle || bucket?.subtitle
        ? { subtitle: (auth?.subtitle ?? bucket?.subtitle) as string }
        : {}),
      ...(verdict.family ? { family: verdict.family } : {}),
      ...(auth?.familyLabel || bucket?.familyLabel
        ? { familyLabel: (auth?.familyLabel ?? bucket?.familyLabel) as string }
        : {}),
      ...(auth?.brandId || bucket?.brandId
        ? { brandId: (auth?.brandId ?? bucket?.brandId) as string }
        : {}),
      ...(auth?.brandName || bucket?.brandName
        ? { brandName: (auth?.brandName ?? bucket?.brandName) as string }
        : {}),
      ...(auth?.brandIconPath || bucket?.brandIconPath
        ? { brandIconPath: (auth?.brandIconPath ?? bucket?.brandIconPath) as string }
        : {}),
      ...(auth?.aliases ? { aliases: auth.aliases } : {}),
      ...(auth?.channelGroups ?? bucket?.channelGroups
        ? { channelGroups: (auth?.channelGroups ?? bucket?.channelGroups) as CatalogChannelGroupDto[] }
        : {}),
      ...(Array.isArray(auth?.operations) ? { operations: auth.operations } : {}),
      ...(auth || bucket ? { item: (auth ?? bucket) as CapabilityModelItem | CatalogModelDto } : {}),
      executionStatus: (auth?.executionStatus ?? bucket?.executionStatus ?? 'ready') as ModelExecutionStatus,
      selectable: auth?.selectable ?? bucket?.selectable,
      executable: (auth?.selectable ?? bucket?.selectable) !== false
        && (auth?.executionStatus ?? bucket?.executionStatus ?? 'ready') === 'ready',
      ...((auth?.executionStatus ?? bucket?.executionStatus) === 'unsupported'
        ? { disabledReason: 'adapter_unsupported' as const }
        : (auth?.executionStatus ?? bucket?.executionStatus) === 'unverified'
          ? { disabledReason: 'provider_unverified' as const }
          : {}),
      verdict,
    });
  }

  const compatibleOptions = options.filter((option) => option.inputIncompatible !== true);
  if (compatibleOptions.length === 0) {
    // Prefer a specific rejection from the evaluation; fall back to generic.
    let reasonCode: CompatReasonCode = 'no_compatible_model';
    let reasonMessage = '当前输入没有可兼容的已上架模型';
    let reason: CompatRejection | undefined;
    for (const verdict of evaluation.models) {
      const primary = verdict.rejections[0];
      if (primary) {
        reason = primary;
        reasonCode = primary.code;
        reasonMessage = primary.message;
        break;
      }
    }
    return {
      options,
      catalogAvailable: true,
      zeroCandidates: true,
      reasonCode,
      reasonMessage,
      ...(reason ? { reason } : {}),
    };
  }

  return {
    options,
    catalogAvailable: true,
    zeroCandidates: false,
  };
}

/**
 * True when the model picker / config panel should show the "no executor"
 * empty state (e.g. audio-transcription with zero listed ASR models).
 */
export function isZeroCandidateEmptyState(result: FilteredModelListResult): boolean {
  return result.zeroCandidates === true;
}

/**
 * Write a canonical operation id into a params bag without mutating the input.
 */
export function setParamsOperation(
  params: Record<string, unknown> | null | undefined,
  nextOperationId?: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(params ?? {}) };
  const operation = typeof nextOperationId === 'string' && nextOperationId.trim()
    ? nextOperationId.trim()
    : readPreferredOperationId(next);
  if (operation) next.operation = operation;
  return next;
}

/**
 * Build TriggerBar mode text: only when mode UI is visible (≥2 effective ops).
 * Returns '' when the mode segment must be omitted (0/1).
 */
export function resolveTriggerModeText(
  state: EffectiveOpsUiState,
  selectedOperationId?: string,
): string {
  if (!shouldRenderModeUi(state)) return '';
  const id = selectedOperationId || state.selectedOperationId;
  if (!id) return '';
  const hit = state.effectiveOps.find((op) => op.id === id);
  return resolveOperationLabel(hit ?? id);
}
