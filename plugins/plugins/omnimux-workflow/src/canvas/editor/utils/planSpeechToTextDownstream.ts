/**
 * 语音识别下游 SRT 字幕节点规划（统一工具栏派生规范）。
 *
 * - 阶段一 `planSpeechToTextProvisioning`：
 *   - 工具栏点击（未传 existingNodeId）：始终新建独立字幕文本节点（running + generating + out->in 连线），
 *     在源音频右侧查找无重叠槽位并支持父分组继承/扩张；源音频节点零侵入；
 *   - 卡片内重试（传入 existingNodeId）：就地将该字幕节点置回 running，运行中防抖返回 noop。
 * - 阶段二 `planSpeechToTextSettlement`：
 *   - 成功回填 content + ready/completed 并清空进度字段；
 *   - 失败置为 failed/error + executionError 并清空进度字段。
 * - 保留 `planSpeechToTextDownstream` 兼容直接传入结果的一步式调用。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const STT_NODE_ORIGIN = 'speech_to_text';
export const STT_CONTENT_FORMAT = 'srt';
export const STT_SOURCE_HANDLE = 'out';
export const STT_TARGET_HANDLE = 'in';
export const STT_DOWNSTREAM_GAP = 120;

export interface SpeechToTextGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  data?: Record<string, unknown>;
  position?: { x: number; y: number };
  selected?: boolean;
}

export interface SpeechToTextGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export type SttDerivedFormat = 'srt' | 'text' | 'verbose_json';

export interface PlanSpeechToTextProvisioningInput {
  audioNodeId: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  sourceAudioPath?: string;
  responseFormat?: SttDerivedFormat;
  label?: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: SpeechToTextGraphNode[];
  currentEdges: SpeechToTextGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface SpeechToTextProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: SpeechToTextCreatedNode[];
  addEdges: SpeechToTextGraphEdge[];
  nodePatches: SpeechToTextNodePatch[];
}

export interface PlanSpeechToTextSettlementInput {
  targetNodeId: string;
  srtText?: string;
  responseFormat?: SttDerivedFormat;
  detectedLanguage?: string;
  duration?: number;
  error?: string;
  label?: string;
}

export interface SpeechToTextSettlementPlan {
  targetNodeId: string;
  nodePatches: SpeechToTextNodePatch[];
}

export interface PlanSpeechToTextDownstreamInput {
  audioNodeId: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  srtText: string;
  /** 新节点标题（调用方传 i18n 文案），缺省「字幕」。 */
  label?: string;
  currentNodes: SpeechToTextGraphNode[];
  currentEdges: SpeechToTextGraphEdge[];
  createNodeId?: () => string;
}

export interface SpeechToTextNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

/** create 模式产出的新节点：字段齐备，结构上兼容 CanvasNode（React Flow Node）。 */
export interface SpeechToTextCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface SpeechToTextDownstreamPlan {
  mode: 'create' | 'update';
  targetNodeId: string;
  addNodes: SpeechToTextCreatedNode[];
  addEdges: SpeechToTextGraphEdge[];
  nodePatches: SpeechToTextNodePatch[];
}

function isSpeechToTextSubtitleNode(node: SpeechToTextGraphNode, audioNodeId: string): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== STT_NODE_ORIGIN) return false;
  if (data.materialType !== undefined && data.materialType !== 'text') return false;
  return data.sourceAudioNodeId === audioNodeId;
}

function edgeBetween(source: string, target: string): SpeechToTextGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: STT_SOURCE_HANDLE,
    targetHandle: STT_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: SpeechToTextGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some((edge) => (
    edge.source === source
    && edge.target === target
    && (edge.sourceHandle === undefined || edge.sourceHandle === null || edge.sourceHandle === STT_SOURCE_HANDLE)
    && (edge.targetHandle === undefined || edge.targetHandle === null || edge.targetHandle === STT_TARGET_HANDLE)
  ));
}

export function planSpeechToTextProvisioning(
  input: PlanSpeechToTextProvisioningInput,
): SpeechToTextProvisionPlan {
  const nodeLabel = input.label || '字幕';
  const runningMessage = input.runningMessage || undefined;
  const effectiveFormat: SttDerivedFormat = input.responseFormat ?? 'srt';
  const contentFormat = effectiveFormat === 'srt' ? STT_CONTENT_FORMAT : undefined;

  if (input.existingNodeId) {
    const existing = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existing) {
      const isRunning = existing.data?.executionStatus === 'running' || existing.data?.status === 'generating';
      const stillActive = input.isNodeActive ? input.isNodeActive(existing.id) : true;
      if (isRunning && stillActive) {
        return {
          mode: 'noop',
          targetNodeId: existing.id,
          addNodes: [],
          addEdges: [],
          nodePatches: [],
        };
      }
      return {
        mode: 'update',
        targetNodeId: existing.id,
        addNodes: [],
        addEdges: input.audioNodeId && !hasDrawableEdge(input.currentEdges, input.audioNodeId, existing.id)
          ? [edgeBetween(input.audioNodeId, existing.id)]
          : [],
        nodePatches: [
          {
            nodeId: existing.id,
            data: {
              label: nodeLabel,
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              contentFormat,
              sttResponseFormat: effectiveFormat,
              origin: STT_NODE_ORIGIN,
              sourceAudioNodeId: input.audioNodeId,
              ...(input.sourceAudioPath ? { sourceAudioPath: input.sourceAudioPath } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId = input.createNodeId?.()
    ?? `node_stt_srt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.audioNodeId,
    sourcePosition: input.audioPosition,
    sourceNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: STT_DOWNSTREAM_GAP,
  });

  const newNode: SpeechToTextCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      materialType: 'text',
      selectedTool: 'text-editor',
      nodeKind: 'import',
      ...(contentFormat ? { contentFormat } : {}),
      sttResponseFormat: effectiveFormat,
      origin: STT_NODE_ORIGIN,
      sourceAudioNodeId: input.audioNodeId,
      ...(input.sourceAudioPath ? { sourceAudioPath: input.sourceAudioPath } : {}),
      label: nodeLabel,
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      content: '',
      params: {},
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode as any],
    [],
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.audioNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch as SpeechToTextNodePatch] : [],
  };
}

export function planSpeechToTextSettlement(
  input: PlanSpeechToTextSettlementInput,
): SpeechToTextSettlementPlan {
  const srtText = typeof input.srtText === 'string' ? input.srtText : '';
  if (input.error || !srtText.trim()) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'failed',
            executionStatus: 'error',
            executionError: input.error || '语音识别失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
          },
        },
      ],
    };
  }

  const effectiveFormat: SttDerivedFormat = input.responseFormat ?? 'srt';
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          ...(input.label ? { label: input.label } : {}),
          content: srtText,
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          contentFormat: effectiveFormat === 'srt' ? STT_CONTENT_FORMAT : undefined,
          sttResponseFormat: effectiveFormat,
          ...(input.detectedLanguage ? { sttDetectedLanguage: input.detectedLanguage } : {}),
          ...(typeof input.duration === 'number' ? { sttDuration: input.duration } : {}),
          origin: STT_NODE_ORIGIN,
        },
      },
    ],
  };
}

export function planSpeechToTextDownstream(
  input: PlanSpeechToTextDownstreamInput,
): SpeechToTextDownstreamPlan | null {
  const srtText = typeof input.srtText === 'string' ? input.srtText : '';
  if (!input.audioNodeId || !srtText.trim()) return null;

  // 复用候选：显式标记来源，或当前已从该音频节点连出的 speech_to_text 文本节点。
  const connectedTargetIds = new Set(
    input.currentEdges
      .filter((edge) => edge.source === input.audioNodeId)
      .map((edge) => edge.target),
  );
  const existing = input.currentNodes.find((node) => (
    isSpeechToTextSubtitleNode(node, input.audioNodeId)
    || (
      connectedTargetIds.has(node.id)
      && node.data?.origin === STT_NODE_ORIGIN
      && (node.data?.materialType === undefined || node.data?.materialType === 'text')
    )
  ));

  if (existing) {
    return {
      mode: 'update',
      targetNodeId: existing.id,
      addNodes: [],
      addEdges: hasDrawableEdge(input.currentEdges, input.audioNodeId, existing.id)
        ? []
        : [edgeBetween(input.audioNodeId, existing.id)],
      nodePatches: [
        {
          nodeId: existing.id,
          data: {
            content: srtText,
            status: 'ready',
            executionStatus: 'completed',
            contentFormat: STT_CONTENT_FORMAT,
            origin: STT_NODE_ORIGIN,
            sourceAudioNodeId: input.audioNodeId,
          },
        },
      ],
    };
  }

  const newNodeId = input.createNodeId?.()
    ?? `node_stt_srt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const width = Number.isFinite(input.audioNodeWidth) && input.audioNodeWidth > 0
    ? input.audioNodeWidth
    : 350;
  const newNode: SpeechToTextCreatedNode = {
    id: newNodeId,
    type: 'material',
    position: {
      x: input.audioPosition.x + width + STT_DOWNSTREAM_GAP,
      y: input.audioPosition.y,
    },
    selected: true,
    data: {
      materialType: 'text',
      selectedTool: 'text-editor',
      nodeKind: 'import',
      contentFormat: STT_CONTENT_FORMAT,
      origin: STT_NODE_ORIGIN,
      sourceAudioNodeId: input.audioNodeId,
      label: input.label || '字幕',
      status: 'ready',
      executionStatus: 'completed',
      content: srtText,
      params: {},
    },
  };

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.audioNodeId, newNodeId)],
    nodePatches: [],
  };
}
