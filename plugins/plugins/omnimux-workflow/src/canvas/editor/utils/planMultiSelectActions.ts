/**
 * 多选聚合操作纯规划模块（PR 1 #607）：
 * 1. 多选右侧聚合 '+' 类型感知下游列表与造点连线规划
 * 2. 一键「去剪辑」（创建 video_composition 并按序接入兼容媒体/文本节点）
 * 3. 批量「添加到对话」Payload 组装（过滤空占位节点）
 * 4. 快捷键 ⌘L 智能连线规划（扇入 / 串联，复用 validateConnectionDetailed）
 */

import type { Edge } from '@xyflow/react';
import { createMaterialNode } from '../../../shared/graph/nodeFactory.ts';
import { isNodeConnectionValid, getNodeOutputInfo } from '../../../shared/graph/connectionConfig.ts';
import type { MaterialType } from '../../types/materialNode';
import type { CanvasNode } from './canvasInputMutationGateway';
import { calculateGroupBounds, resolveSpawnNodeDimensions } from './nodeVisualMath.ts';
import { validateConnectionDetailed } from './connectionValidator.ts';
import {
  buildConversationPayloadFromMaterialNodeData,
  buildConversationPayloadFromNode,
  formatMediaDuration,
  hasNodeMaterial,
  type NodeConversationPayload,
} from './nodeToolbarLogic.ts';
import { createDefaultVideoCompositionData } from '../../nodes/definitions/videoCompositionStatus.ts';
import { resolveMediaPreviewUrl, type MediaAssetLike } from './mediaUrl.ts';
import { withAbsolutePositions } from './planMultiSelectDragConnect.ts';

export type MultiSelectFanInTargetKind = 'text' | 'image' | 'video' | 'video_composition' | 'audio';

export interface MultiSelectFanInOption {
  key: MultiSelectFanInTargetKind;
  kind: MultiSelectFanInTargetKind;
  labelKey: string;
  descKey: string;
  icon: 'TextGen' | 'ImageGen' | 'VideoGen' | 'AudioLines';
  disabled: boolean;
}

export interface CanvasEdgeDraft {
  source: string;
  sourceHandle: 'out';
  target: string;
  targetHandle: 'in';
}

interface FanInCandidateMeta {
  kind: MultiSelectFanInTargetKind;
  labelKey: string;
  descKey: string;
  icon: MultiSelectFanInOption['icon'];
  targetProbe: { type: string; data: Record<string, unknown> };
}

const FAN_IN_CANDIDATES: readonly FanInCandidateMeta[] = [
  {
    kind: 'text',
    labelKey: 'multiSelect.fanIn.text',
    descKey: 'multiSelect.fanIn.text.desc',
    icon: 'TextGen',
    targetProbe: { type: 'material', data: { materialType: 'text', selectedTool: 'text-to-text' } },
  },
  {
    kind: 'image',
    labelKey: 'multiSelect.fanIn.image',
    descKey: 'multiSelect.fanIn.image.desc',
    icon: 'ImageGen',
    targetProbe: { type: 'material', data: { materialType: 'image', selectedTool: 'image-to-image' } },
  },
  {
    kind: 'video',
    labelKey: 'multiSelect.fanIn.video',
    descKey: 'multiSelect.fanIn.video.desc',
    icon: 'VideoGen',
    targetProbe: { type: 'material', data: { materialType: 'video', selectedTool: 'video-generation' } },
  },
  {
    kind: 'video_composition',
    labelKey: 'multiSelect.fanIn.clip',
    descKey: 'multiSelect.fanIn.clip.desc',
    icon: 'VideoGen',
    targetProbe: { type: 'video_composition', data: {} },
  },
  {
    kind: 'audio',
    labelKey: 'multiSelect.fanIn.audio',
    descKey: 'multiSelect.fanIn.audio.desc',
    icon: 'AudioLines',
    targetProbe: { type: 'material', data: { materialType: 'audio', selectedTool: 'voice-clone' } },
  },
];

function sortNodesDeterministically<T extends Pick<CanvasNode, 'id' | 'position'>>(nodes: readonly T[]): T[] {
  return [...nodes].sort((a, b) => {
    const ay = Number.isFinite(a.position?.y) ? a.position.y : 0;
    const by = Number.isFinite(b.position?.y) ? b.position.y : 0;
    if (Math.abs(ay - by) > 24) return ay - by;
    const ax = Number.isFinite(a.position?.x) ? a.position.x : 0;
    const bx = Number.isFinite(b.position?.x) ? b.position.x : 0;
    if (ax !== bx) return ax - bx;
    return a.id.localeCompare(b.id);
  });
}

function defaultDownstreamPosition(
  selectedNodes: readonly CanvasNode[],
  targetKind: MultiSelectFanInTargetKind,
): { x: number; y: number } {
  const bounds = calculateGroupBounds([...selectedNodes], 0, { includeHeaderOffset: false });
  const targetDims = resolveSpawnNodeDimensions(targetKind);
  return {
    x: Math.round(bounds.x + bounds.width + 96),
    y: Math.round(bounds.y + Math.max(0, (bounds.height - targetDims.height) / 2)),
  };
}

function buildTargetNode(kind: MultiSelectFanInTargetKind, position: { x: number; y: number }): CanvasNode {
  if (kind === 'video_composition') {
    return {
      id: `node_video_composition_${globalThis.crypto.randomUUID().slice(0, 8)}`,
      type: 'video_composition',
      position,
      data: createDefaultVideoCompositionData() as unknown as Record<string, unknown>,
      selected: true,
    };
  }
  const node = createMaterialNode(kind as MaterialType, position);
  return { ...node, selected: true };
}

export function resolveMultiSelectFanInOptions(selectedNodes: readonly CanvasNode[]): MultiSelectFanInOption[] {
  const regular = selectedNodes.filter((node) => node.type !== 'group' && node.type !== 'comfy-page');
  if (regular.length < 2) return [];

  return FAN_IN_CANDIDATES.map((candidate) => {
    const allCompatible = regular.every((node) =>
      isNodeConnectionValid(
        { type: node.type, data: (node.data ?? {}) as Record<string, unknown> },
        candidate.targetProbe,
      ),
    );
    return {
      key: candidate.kind,
      kind: candidate.kind,
      labelKey: candidate.labelKey,
      descKey: candidate.descKey,
      icon: candidate.icon,
      disabled: !allCompatible,
    };
  });
}

export function planMultiSelectFanInMutation(args: {
  selectedNodes: readonly CanvasNode[];
  targetKind: MultiSelectFanInTargetKind;
  targetPosition?: { x: number; y: number };
  allNodes?: readonly CanvasNode[];
}): { addNodes: CanvasNode[]; addEdges: CanvasEdgeDraft[]; newNodeId: string } | null {
  const absSelected = withAbsolutePositions(
    args.selectedNodes.filter((n) => n.type !== 'group' && n.type !== 'comfy-page'),
    args.allNodes ?? args.selectedNodes,
  );
  const regular = sortNodesDeterministically(absSelected);
  if (regular.length < 2) return null;

  const candidate = FAN_IN_CANDIDATES.find((c) => c.kind === args.targetKind);
  if (!candidate) return null;

  const allCompatible = regular.every((node) =>
    isNodeConnectionValid(
      { type: node.type, data: (node.data ?? {}) as Record<string, unknown> },
      candidate.targetProbe,
    ),
  );
  if (!allCompatible) return null;

  const position = args.targetPosition ?? defaultDownstreamPosition(regular, args.targetKind);
  const targetNode = buildTargetNode(args.targetKind, position);
  const addEdges: CanvasEdgeDraft[] = regular.map((src) => ({
    source: src.id,
    sourceHandle: 'out',
    target: targetNode.id,
    targetHandle: 'in',
  }));

  return {
    addNodes: [targetNode],
    addEdges,
    newNodeId: targetNode.id,
  };
}

export type QuickSendToClipPlan =
  | {
      ok: true;
      addNodes: CanvasNode[];
      addEdges: CanvasEdgeDraft[];
      newNodeId: string;
      wiredCount: number;
      skippedCount: number;
    }
  | { ok: false; reason: 'need-selection' | 'need-media' };

export function planQuickSendToClip(
  selectedNodes: readonly CanvasNode[],
  allNodes?: readonly CanvasNode[],
): QuickSendToClipPlan {
  const absSelected = withAbsolutePositions(
    selectedNodes.filter((n) => n.type !== 'group'),
    allNodes ?? selectedNodes,
  );
  const regular = sortNodesDeterministically(absSelected);
  if (regular.length === 0) return { ok: false, reason: 'need-selection' };

  const clipProbe = { type: 'video_composition', data: {} };
  const compatible = regular.filter((node) =>
    isNodeConnectionValid({ type: node.type, data: (node.data ?? {}) as Record<string, unknown> }, clipProbe),
  );
  const hasMedia = compatible.some((node) => {
    const info = getNodeOutputInfo({ type: node.type, data: (node.data ?? {}) as Record<string, unknown> });
    return info.materialType === 'image' || info.materialType === 'video' || info.materialType === 'audio';
  });
  if (!hasMedia) {
    return { ok: false, reason: 'need-media' };
  }

  const position = defaultDownstreamPosition(compatible, 'video_composition');
  const clipNode = buildTargetNode('video_composition', position);
  const addEdges: CanvasEdgeDraft[] = compatible.map((src) => ({
    source: src.id,
    sourceHandle: 'out',
    target: clipNode.id,
    targetHandle: 'in',
  }));

  return {
    ok: true,
    addNodes: [clipNode],
    addEdges,
    newNodeId: clipNode.id,
    wiredCount: compatible.length,
    skippedCount: regular.length - compatible.length,
  };
}

export function planBatchConversationPayloads(selectedNodes: readonly CanvasNode[]): {
  payloads: NodeConversationPayload[];
  skippedCount: number;
} {
  const regular = sortNodesDeterministically(selectedNodes.filter((n) => n.type !== 'group'));
  const payloads: NodeConversationPayload[] = [];
  let skippedCount = 0;

  for (const node of regular) {
    const data = (node.data ?? {}) as Record<string, unknown>;
    const materialType = typeof data.materialType === 'string' ? data.materialType : undefined;
    const mediaAssets = Array.isArray(data.mediaAssets) ? (data.mediaAssets as MediaAssetLike[]) : undefined;
    const mediaUrl = typeof data.mediaUrl === 'string' ? data.mediaUrl : undefined;
    const resolvedPreview = materialType
      ? resolveMediaPreviewUrl(materialType as MaterialType, mediaAssets, mediaUrl)
      : undefined;

    const ready = node.type === 'comfy-page'
      ? true
      : hasNodeMaterial({
          nodeType: node.type || 'material',
          materialType,
          nodeKind: data.nodeKind === 'import' ? 'import' : data.nodeKind === 'generate' ? 'generate' : undefined,
          content: typeof data.content === 'string' ? data.content : undefined,
          generatedContent: typeof data.generatedContent === 'string' ? data.generatedContent : undefined,
          previewUrl: resolvedPreview || (typeof data.previewUrl === 'string' ? data.previewUrl : undefined),
          isOffline: data.status === 'offline' || data.isMissing === true,
          tableRowCount: typeof data.rowCount === 'number' ? data.rowCount : undefined,
          outputVideoUrl: typeof data.outputVideoUrl === 'string' ? data.outputVideoUrl : undefined,
        });

    if (!ready) {
      skippedCount += 1;
      continue;
    }

    const nodeType = node.type || 'material';
    const label = (typeof data.label === 'string' && data.label) || (typeof data.title === 'string' ? data.title : undefined);
    const payload = nodeType === 'material'
      ? buildConversationPayloadFromMaterialNodeData(node.id, data, {
          materialType,
          label,
          previewUrl: resolvedPreview,
        })
      : buildConversationPayloadFromNode({
          nodeType,
          nodeId: node.id,
          materialType,
          label,
          previewUrl: resolvedPreview || (typeof data.previewUrl === 'string' ? data.previewUrl : undefined),
          relativePath:
            (typeof data.relativePath === 'string' && data.relativePath)
            || (typeof data.relPath === 'string' && data.relPath)
            || (typeof data.filePath === 'string' && data.filePath)
            || (typeof data.realPath === 'string' && data.realPath)
            || resolvedPreview,
          outputVideoUrl: typeof data.outputVideoUrl === 'string' ? data.outputVideoUrl : undefined,
          duration: formatMediaDuration(data.duration ?? data.durationText ?? data.durationSeconds ?? data.durationSec),
          tablePath: typeof data.tablePath === 'string' ? data.tablePath : undefined,
        });

    if (payload) {
      payloads.push(payload);
    } else {
      skippedCount += 1;
    }
  }

  return { payloads, skippedCount };
}

export function planQuickConnectEdges(
  selectedNodes: readonly CanvasNode[],
  allNodes: readonly CanvasNode[],
  allEdges: readonly Edge[],
): { addEdges: CanvasEdgeDraft[]; rejectedCount: number } {
  const regular = [
    ...withAbsolutePositions(
      selectedNodes.filter((n) => n.type !== 'group' && n.type !== 'comfy-page'),
      allNodes,
    ),
  ].sort((a, b) => {
    const ax = Number.isFinite(a.position?.x) ? a.position.x : 0;
    const bx = Number.isFinite(b.position?.x) ? b.position.x : 0;
    if (ax !== bx) return ax - bx;
    const ay = Number.isFinite(a.position?.y) ? a.position.y : 0;
    const by = Number.isFinite(b.position?.y) ? b.position.y : 0;
    return ay - by || a.id.localeCompare(b.id);
  });

  if (regular.length < 2) return { addEdges: [], rejectedCount: 0 };

  const candidates: Array<{ source: string; target: string }> = [];
  if (regular.length === 2) {
    candidates.push({ source: regular[0]!.id, target: regular[1]!.id });
  } else {
    const sink = regular[regular.length - 1]!;
    const sources = regular.slice(0, -1);
    const allSourcesLeftOfSink = sources.every((src) => (src.position?.x ?? 0) + 40 < (sink.position?.x ?? 0));
    const canAllFanIn = allSourcesLeftOfSink && sources.every((src) =>
      validateConnectionDetailed(
        { source: src.id, target: sink.id, sourceHandle: 'out', targetHandle: 'in' },
        allNodes as any,
        allEdges as any,
      ).valid,
    );
    if (canAllFanIn) {
      for (const src of sources) {
        candidates.push({ source: src.id, target: sink.id });
      }
    } else {
      for (let i = 0; i < regular.length - 1; i += 1) {
        candidates.push({ source: regular[i]!.id, target: regular[i + 1]!.id });
      }
    }
  }

  const workingEdges: Edge[] = [...allEdges];
  const addEdges: CanvasEdgeDraft[] = [];
  let rejectedCount = 0;

  for (const cand of candidates) {
    const check = validateConnectionDetailed(
      { source: cand.source, target: cand.target, sourceHandle: 'out', targetHandle: 'in' },
      allNodes as any,
      workingEdges,
    );
    if (!check.valid) {
      rejectedCount += 1;
      continue;
    }
    const draft: CanvasEdgeDraft = {
      source: cand.source,
      sourceHandle: 'out',
      target: cand.target,
      targetHandle: 'in',
    };
    addEdges.push(draft);
    workingEdges.push({
      id: `quick_${cand.source}_${cand.target}`,
      source: cand.source,
      target: cand.target,
    } as Edge);
  }

  return { addEdges, rejectedCount };
}
