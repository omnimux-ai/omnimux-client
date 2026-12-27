/**
 * 视频节点「提取音频」下游音频素材节点规划纯函数。
 *
 * 契约规范（统一工具栏派生规范）：
 * 1. 阶段一：乐观预建（planAudioExtractProvisioning）
 *    - 工具栏点击（未传 existingNodeId）：始终新建独立下游音频节点（running + generating + out->in 连线），
 *      在视频右侧无重叠空槽放置，支持父分组继承与扩张；源视频节点零侵入；
 *    - 卡片内重试（传 existingNodeId）：就地将该节点置回 running；若该节点仍在活跃执行则返回 noop 防抖。
 * 2. 阶段二：结果结算（planAudioExtractSettlement）
 *    - 提取成功：就地将下游音频节点补丁为 completed 态，清空进度文案，回填音频路径、时长与播放器；
 *    - 提取失败/无音轨：就地将下游音频节点置为 error 态，清空进度文案，展示报错卡片与重试按钮；源视频不受影响；
 * 3. 向后兼容（planAudioExtractDownstream）。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const AUDIO_EXTRACT_ORIGIN = 'audio_extract';
export const AUDIO_EXTRACT_SOURCE_HANDLE = 'out';
export const AUDIO_EXTRACT_TARGET_HANDLE = 'in';
export const AUDIO_EXTRACT_DOWNSTREAM_GAP = 120;

export interface AudioExtractGraphNode {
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

export interface AudioExtractGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface AudioExtractOutputData {
  audioPath?: string;
  mediaUrl?: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  duration?: number;
  format?: 'mp3' | 'm4a';
  title?: string;
}

export interface AudioExtractNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface AudioExtractCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface AudioExtractProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: AudioExtractCreatedNode[];
  addEdges: AudioExtractGraphEdge[];
  nodePatches: AudioExtractNodePatch[];
}

export interface PlanAudioExtractProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: AudioExtractGraphNode[];
  currentEdges: AudioExtractGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface PlanAudioExtractSettlementInput {
  targetNodeId: string;
  label?: string;
  extractResult?: AudioExtractOutputData;
  error?: string;
  noAudioStream?: boolean;
}

export interface AudioExtractSettlementPlan {
  targetNodeId: string;
  nodePatches: AudioExtractNodePatch[];
}

export interface PlanAudioExtractDownstreamInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  extractResult: AudioExtractOutputData;
  /** 新节点标题（调用方传 i18n 文案），缺省「视频原声」。 */
  label?: string;
  currentNodes: AudioExtractGraphNode[];
  currentEdges: AudioExtractGraphEdge[];
  createNodeId?: () => string;
}

export interface AudioExtractDownstreamPlan {
  mode: 'create' | 'update';
  targetNodeId: string;
  addNodes: AudioExtractCreatedNode[];
  addEdges: AudioExtractGraphEdge[];
  nodePatches: AudioExtractNodePatch[];
}

export function isAudioExtractDownstreamNode(
  node: AudioExtractGraphNode,
  videoNodeId: string,
): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== AUDIO_EXTRACT_ORIGIN) return false;
  if (data.materialType !== undefined && data.materialType !== 'audio') return false;
  return data.sourceVideoNodeId === videoNodeId;
}

function edgeBetween(source: string, target: string): AudioExtractGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: AUDIO_EXTRACT_SOURCE_HANDLE,
    targetHandle: AUDIO_EXTRACT_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: AudioExtractGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      (edge.sourceHandle === undefined ||
        edge.sourceHandle === null ||
        edge.sourceHandle === AUDIO_EXTRACT_SOURCE_HANDLE) &&
      (edge.targetHandle === undefined ||
        edge.targetHandle === null ||
        edge.targetHandle === AUDIO_EXTRACT_TARGET_HANDLE),
  );
}

/**
 * 阶段一：乐观预建占位规划。
 * 未传 existingNodeId 时始终新建独立音频节点；传入 existingNodeId 时就地重试。
 */
export function planAudioExtractProvisioning(
  input: PlanAudioExtractProvisioningInput,
): AudioExtractProvisionPlan {
  const nodeLabel = input.label || '视频原声';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return {
          mode: 'noop',
          targetNodeId: existingNode.id,
          addNodes: [],
          addEdges: [],
          nodePatches: [],
        };
      }

      return {
        mode: 'update',
        targetNodeId: existingNode.id,
        addNodes: [],
        addEdges: input.videoNodeId && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
          ? [edgeBetween(input.videoNodeId, existingNode.id)]
          : [],
        nodePatches: [
          {
            nodeId: existingNode.id,
            data: {
              label: nodeLabel,
              materialType: 'audio',
              nodeKind: 'import',
              tool: 'import',
              selectedTool: 'import',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              audioExtractActive: true,
              origin: AUDIO_EXTRACT_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ??
    `node_audio_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    estimatedHeight: 160,
    rowStep: 220,
    overlapY: 160,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: AUDIO_EXTRACT_DOWNSTREAM_GAP,
  });

  const newNode: AudioExtractCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'audio',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      audioExtractActive: true,
      origin: AUDIO_EXTRACT_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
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
    addEdges: [edgeBetween(input.videoNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch as AudioExtractNodePatch] : [],
  };
}

/**
 * 阶段二：结果结算规划（后端返回成功、无音轨或失败时调用）
 * 仅 patch 下游音频节点自身，源视频不受影响。
 */
export function planAudioExtractSettlement(
  input: PlanAudioExtractSettlementInput,
): AudioExtractSettlementPlan {
  if (input.noAudioStream) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '视频未检测到有效音频轨',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            audioExtractActive: true,
            status: 'failed',
          },
        },
      ],
    };
  }

  if (input.error || !input.extractResult?.audioPath) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '音频提取失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            audioExtractActive: true,
            status: 'failed',
          },
        },
      ],
    };
  }

  const res = input.extractResult;
  const rel = res.relativePath || res.relPath;
  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          label: res.title || input.label || '视频原声',
          materialType: 'audio',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          audioExtractActive: undefined,
          isMissing: false,
          fileMissing: undefined,
          isOffline: undefined,
          probeStatus: undefined,
          ...(rel
            ? {
                realPath: undefined,
                real_path: undefined,
                relativePath: rel,
                relPath: rel,
                ...(res.sha256 ? { sha256: res.sha256 } : { sha256: undefined }),
                ...(res.assetId ? { assetId: res.assetId } : { assetId: undefined }),
                ...(res.sizeBytes !== undefined ? { sizeBytes: res.sizeBytes } : {}),
                ...(res.mimeType ? { mimeType: res.mimeType } : {}),
              }
            : { realPath: res.audioPath }),
          mediaUrl: res.mediaUrl,
          previewUrl: res.previewUrl || res.mediaUrl,
          ...(res.mediaUrl
            ? {
                mediaAssets: [
                  {
                    type: 'audio',
                    url: res.mediaUrl,
                    ...(rel ? { relativePath: rel, relPath: rel } : { path: res.audioPath }),
                    ...(res.sha256 ? { sha256: res.sha256 } : {}),
                    ...(res.assetId ? { assetId: res.assetId } : {}),
                    ...(res.mimeType ? { mimeType: res.mimeType } : {}),
                    ...(res.sizeBytes !== undefined ? { sizeBytes: res.sizeBytes } : {}),
                    ...(typeof res.duration === 'number' ? { durationSec: res.duration } : {}),
                  },
                ],
              }
            : {}),
          duration: res.duration,
          format: res.format,
        },
      },
    ],
  };
}

/**
 * 一次性全量规划（兼容旧有调用模式）
 */
export function planAudioExtractDownstream(
  input: PlanAudioExtractDownstreamInput,
): AudioExtractDownstreamPlan | null {
  const extractResult = input.extractResult;
  if (!input.videoNodeId || !extractResult || !extractResult.audioPath) {
    return null;
  }

  const provision = planAudioExtractProvisioning({
    videoNodeId: input.videoNodeId,
    videoPosition: input.videoPosition,
    videoNodeWidth: input.videoNodeWidth,
    label: extractResult.title || input.label,
    currentNodes: input.currentNodes,
    currentEdges: input.currentEdges,
    createNodeId: input.createNodeId,
  });

  const settlement = planAudioExtractSettlement({
    targetNodeId: provision.targetNodeId,
    label: extractResult.title || input.label,
    extractResult,
  });

  if (provision.mode === 'create' && provision.addNodes[0]) {
    const createdNode = provision.addNodes[0];
    const settlementData = settlement.nodePatches[0]?.data || {};
    const mergedNode: AudioExtractCreatedNode = {
      id: createdNode.id,
      type: 'material',
      position: createdNode.position,
      selected: createdNode.selected,
      data: {
        ...createdNode.data,
        ...settlementData,
      },
    };
    return {
      mode: 'create',
      targetNodeId: provision.targetNodeId,
      addNodes: [mergedNode],
      addEdges: provision.addEdges,
      nodePatches: [],
    };
  }

  return {
    mode: 'update',
    targetNodeId: provision.targetNodeId,
    addNodes: [],
    addEdges: provision.addEdges,
    nodePatches: settlement.nodePatches,
  };
}
