/**
 * Ported (narrowed) from Gxgen `apps/web/src/types/materialNode.ts` +
 * `packages/shared/src/canvas/materialTypes.ts` — validated by the
 * extraction spike (research/canvas-spike/SPIKE-REPORT.md).
 *
 * The `@gxg/shared/canvas` module (376 lines, zero deps) was inlined
 * verbatim below; MaterialNodeData is narrowed to the fields the canvas
 * graph + connection validation actually consume.
 *
 * MATERIAL_TOOLS and MATERIAL_TOOL_INPUT_TYPES are dynamically derived
 * from the unified NodeSpecRegistry SSOT.
 */

import type { MaterialType } from '../canvasTypes.ts';
import type { GenerationErrorDetail } from '../api.ts';
import type { SlotBindings, SlotConflict } from './feedSlot/types.ts';
import {
  type MaterialTool,
  MATERIAL_TOOLS_BY_TYPE,
  DEFAULT_MATERIAL_TOOL_BY_TYPE,
  materialTools,
} from '../specs/nodes/materialNodeSpec.ts';
import { NodeSpecRegistry } from '../specs/registry.ts';

// ============================================================================
// Inlined from @gxg/shared/canvas/materialTypes.ts (verbatim)
// ============================================================================

export type { MaterialType, MaterialTool };

export const MATERIAL_TYPES: MaterialType[] = ['text', 'image', 'video', 'audio', 'document'];

export const MATERIAL_TOOLS: Record<MaterialType, readonly MaterialTool[]> = MATERIAL_TOOLS_BY_TYPE;

export const DEFAULT_MATERIAL_TOOL: Record<MaterialType, MaterialTool> = DEFAULT_MATERIAL_TOOL_BY_TYPE;

/** 生成型工具的可用画幅选项（params.aspectRatio） */
export const ASPECT_RATIO_OPTIONS = ['1:1', '4:3', '16:9', '9:16'] as const;

/** 工具 -> 可接受的上游素材类型矩阵（连接校验的类型合同，由 NodeSpecRegistry 动态派生） */
function deriveMaterialToolInputTypes(): Partial<Record<MaterialTool, MaterialType[]>> {
  const result: Partial<Record<MaterialTool, MaterialType[]>> = {};
  const spec = NodeSpecRegistry.get('material');
  if (spec) {
    for (const [toolId, toolSpec] of Object.entries(spec.tools)) {
      result[toolId as MaterialTool] = [...toolSpec.acceptedInputTypes];
    }
  }
  return result;
}

export const MATERIAL_TOOL_INPUT_TYPES: Partial<Record<MaterialTool, MaterialType[]>> = deriveMaterialToolInputTypes();

// ============================================================================
// Narrowed from Gxgen apps/web/src/types/materialNode.ts
// ============================================================================

export type MaterialStatus = 'empty' | 'ready' | 'generating' | 'completed' | 'failed' | 'offline';
export type NodeFailStrategy = 'abort' | 'skip';
export type NodeKind = 'generate' | 'import';

/**
 * 文本节点历史版本快照
 */
export interface TextVersionSnapshot {
  id: string;
  timestamp: number;
  name: string;
  content: string;
  source?: 'auto' | 'manual' | 'revert' | 'import';
  wordCount?: number;
  charCount?: number;
}

/**
 * MaterialNode 节点数据（窄化版）。
 *
 * 保留了画布图结构 + 连接校验 + 配置面板真正消费的字段，裁掉了预设
 * 服务绑定、输入槽位、角色设计等强业务字段。索引签名保留以兼容
 * React Flow 的 Record<string, unknown> 约束。
 */
export interface MaterialNodeData {
  // 索引签名：兼容 Record<string, unknown>（React Flow 要求）
  [key: string]: unknown;

  // === 基础信息 ===
  label: string;
  materialType: MaterialType;
  /** 不可变身份判别：创建时确定，只读。缺省由 selectedTool 推导（兼容老数据）。 */
  nodeKind?: NodeKind;

  // === 输出内容 ===
  status: MaterialStatus;
  content?: string;
  mediaUrl?: string;
  /** Project-relative POSIX path of the materialized file (SSOT). */
  relativePath?: string;
  /** Durable project-relative POSIX path alias persisted alongside relativePath. */
  relPath?: string;
  /** Content SHA-256 hex digest (64 lowercase hex chars) for self-healing relink. */
  sha256?: string;
  /** Ledger asset id in `<ProjectRoot>/.omnimux/assets.json`. */
  assetId?: string;
  /** Legacy absolute path. New writes must not persist this. */
  realPath?: string;
  originalName?: string;
  /** Canonical MIME; null when unknown (never invent octet-stream). */
  mimeType?: string | null;
  /** Canonical byte size; null when unknown (never invent 0). */
  sizeBytes?: number | null;
  /** Canonical duration seconds; null when unknown. */
  durationSec?: number | null;
  /** Legacy alias of sizeBytes (same null semantics). */
  fileSize?: number | null;
  isMissing?: boolean;
  taskId?: string;
  errorMessage?: string;
  /** Structured generation failure metadata (transient runtime state). */
  executionErrorDetail?: GenerationErrorDetail;
  generatedContent?: string;
  /** Raw UTF-8 text of an imported JSON document (Issue #27). */
  documentText?: string;
  /** File-read / parse error for an imported JSON document. */
  documentError?: string;

  // === 生成配置 ===
  selectedTool: MaterialTool;
  /**
   * 节点主输出能力。未设置时回退 selectedTool / materialType。
   * 例如文本节点可声明 video-extraction，输出端口变为 video。
   */
  outputCapabilityId?: string;
  /** 能力型工具自己的输入值（如视频提取的 url）。 */
  capabilityInputs?: Record<string, unknown>;
  prompt?: string;
  /** Attached visual/style prompt context refs selected from StyleLibraryModal. */
  styleRefs?: import('./styleContext.ts').NodeStyleRef[];
  params: Record<string, unknown>;
  failStrategy?: NodeFailStrategy;
  inputBindingVersion?: 1;
  localTextRole?: 'body' | 'instruction' | 'lyrics' | 'style';
  /** Upstream consumption authority; absent on legacy graphs awaiting migration. */
  slotBindings?: SlotBindings;
  /** Explicit user-ordered edgeId sequence for strip layouts (including cross-modality swaps). */
  slotDisplayOrder?: string[];
  /** Ordered video inputs retained by operation purpose, including inputs outside the current line's limits. */
  videoSlotDrafts?: import('./feedSlot/videoSlotDrafts.ts').VideoSlotDrafts;
  videoAssetFieldDrafts?: Record<string, { fileUrl?: string; linkUrl?: string }>;
  slotConflicts?: SlotConflict[];
  /** Lip-sync selection parked while editing the same model's text-to-video operation. */
  parkedLipSyncInputs?: { model: string; bindings: SlotBindings; conflicts?: SlotConflict[] };
  /** 节点兼容判定结果（由 recomputeCanvasSlots 与执行准入统一刷新）。 */
  compat?: {
    status: 'ok' | 'configuration_error';
    acceptsCurrentInputs: boolean;
    readyToSubmit: boolean;
    operation?: string;
    reasonCodes: string[];
    groupId?: string;
    groupLabel?: string;
    supportedOperations?: Array<{ id: string; label: string; labelEn?: string }>;
    fingerprint: string;
    catalogFingerprint: string;
  };
  /** Incoming edge IDs explicitly kept outside the active input slots. */
  slotStandbyEdgeIds?: string[];
  /**
   * 生成方式的来源标记（不参与提交参数）：
   * string = 系统上次自动写入的模式 id；null = 用户显式拍板过；undefined = 历史节点，来源未知。
   * 系统写入的模式在上游素材到来时可按供给池改写，用户拍板过的模式永不被自动改写。
   */
  autoOperationId?: string | null;

  // === 尺寸配置 ===
  nodeWidth?: number;
  nodeHeight?: number;
  dimensions?: { width: number; height: number };
  aspectRatio?: number;
  /** Legacy alias of durationSec (same null semantics). */
  duration?: number | null;

  // === 文本与版本快照配置 ===
  versions?: TextVersionSnapshot[];
  wordCount?: number;
  charCount?: number;
}

/** 创建默认的 MaterialNodeData（窄化版）。
 *
 * label 默认为空串：NodeHeader 在 label 为空时回退到 i18n 字典的
 * `node.type.<materialType>` 文案，节点类型名可随宿主语言 live 切换；
 * 用户双击改名后 label 落为持久化用户数据，不再跟随语言。
 */
export function createDefaultMaterialNodeData(
  materialType: MaterialType,
  overrides?: Partial<MaterialNodeData>,
): MaterialNodeData {
  return {
    label: '',
    materialType,
    status: 'empty',
    selectedTool: DEFAULT_MATERIAL_TOOL[materialType],
    params: {},
    failStrategy: 'abort',
    inputBindingVersion: 1,
    slotBindings: {},
    ...overrides,
  };
}

/**
 * 全仓唯一节点身份判定真源：
 * 1. 显式 nodeKind === 'generate' | 'import' 优先
 * 2. 老数据 / 未标注节点兜底：selectedTool === 'import' 视为导入节点，其余为生成节点
 *
 * 关键规则：身份证据优先于行为残留 —— 标为 import 的节点即使残留 prompt，
 * 也绝不走模型生成（从根本上杜绝覆盖 realPath 与误烧钱）。
 */
export function resolveNodeKind(data: {
  nodeKind?: unknown;
  selectedTool?: unknown;
  realPath?: unknown;
  materialType?: unknown;
  content?: unknown;
  prompt?: unknown;
  generatedContent?: unknown;
}): NodeKind {
  // 文本节点专属业务逻辑（模型生成与手动编辑互斥）：
  // 若填写了手动编辑内容且无活跃 Prompt，坚决判定为 import（文本文件输入，不再支持模型生成）
  if (
    data.materialType === 'text' &&
    typeof data.content === 'string' &&
    data.content.trim().length > 0 &&
    !data.generatedContent &&
    (!data.prompt || !String(data.prompt).trim())
  ) {
    return 'import';
  }

  if (data.nodeKind === 'generate' || data.nodeKind === 'import') {
    return data.nodeKind;
  }
  if (data.selectedTool === 'import') {
    return 'import';
  }
  return 'generate';
}

/**
 * 节点输出类型真源：优先读取节点显式声明的输出能力，其次读取工具声明，
 * 最后才回退到 materialType（兼容旧数据）。
 */
export function resolveNodeOutputType(data: {
  materialType?: unknown;
  selectedTool?: unknown;
  outputCapabilityId?: unknown;
}): MaterialType {
  const capabilityId = typeof data.outputCapabilityId === 'string'
    ? data.outputCapabilityId.trim()
    : '';
  if (capabilityId && materialTools[capabilityId]) {
    return materialTools[capabilityId]!.outputType;
  }
  const selectedTool = typeof data.selectedTool === 'string' ? data.selectedTool : '';
  const materialType = data.materialType;
  // `import` is the shared static-asset tool; its output type follows the node's
  // own media type rather than the tool-table default (image).
  if (selectedTool === 'import') {
    return materialType === 'text' || materialType === 'image' || materialType === 'video'
      || materialType === 'audio' || materialType === 'document'
      ? materialType
      : 'image';
  }
  if (selectedTool && materialTools[selectedTool]) {
    return materialTools[selectedTool]!.outputType;
  }
  return materialType === 'text' || materialType === 'image' || materialType === 'video'
    || materialType === 'audio' || materialType === 'document'
    ? materialType
    : 'text';
}

/**
 * @deprecated 请改用 `resolveNodeKind(data) === 'generate'`。
 * 保留此函数仅供老代码兼容，内部委托给 resolveNodeKind。
 */
export function isGenerativeTool(tool: MaterialTool): boolean {
  return resolveNodeKind({ selectedTool: tool }) === 'generate';
}
