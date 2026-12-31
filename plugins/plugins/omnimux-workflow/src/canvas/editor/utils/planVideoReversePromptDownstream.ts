/**
 * Pure downstream text-node planner for the video node `提示词反推` tool.
 */

import {
  buildDerivedGroupPatch,
  buildLineageEdge,
  findNextDownstreamSlot,
  sanitizeVideoToolLabel,
  type DownstreamCreatedNode,
  type DownstreamEdge,
  type DownstreamGraphNode,
  type DownstreamNodePatch,
} from './videoToolDownstreamPlanner.ts';
import type { VideoReversePromptIdentityMode } from '../../../shared/videoTools/reversePromptContract.ts';

export const VIDEO_REVERSE_PROMPT_ORIGIN = 'video_reverse_prompt';
const REVERSE_PROMPT_SLOT_HEIGHT = 220;

export interface PlanVideoReversePromptProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  identityMode?: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoReversePromptProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoReversePromptSettlementInput {
  targetNodeId: string;
  label?: string;
  content?: string;
  model?: string;
  error?: string;
}

export interface VideoReversePromptSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

export function buildReversePromptNodeLabel(
  videoLabel: string | undefined,
  suffix: string,
): string {
  const base = sanitizeVideoToolLabel(videoLabel, 80);
  return base ? `${base} ${suffix}` : suffix;
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export interface PlanVideoReversePromptDraftInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  label?: string;
  sourceVideoPath?: string;
  identityMode?: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
  currentNodes: readonly DownstreamGraphNode[];
  createNodeId?: () => string;
}

/**
 * 新建下游「提示词反推」待反推文本草稿节点（Paradigm A）。
 * 节点创建时为 empty + idle，由挂载在 ConfigPanelShell 的 VideoReversePromptConfigPanel 调整参数并触发执行。
 */
export function planVideoReversePromptDraft(
  input: PlanVideoReversePromptDraftInput,
): VideoReversePromptProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '反推提示词';
  const newNodeId =
    input.createNodeId?.() ?? `node_vrev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: REVERSE_PROMPT_SLOT_HEIGHT,
    currentNodes: input.currentNodes,
  });

  const newNode: DownstreamCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'text',
      nodeKind: 'import',
      tool: 'text-editor',
      selectedTool: 'text-editor',
      status: 'empty',
      executionStatus: 'idle',
      content: '',
      origin: VIDEO_REVERSE_PROMPT_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      reversePromptIdentityMode: input.identityMode ?? 'character_lock',
      ...(input.productOrPropSwap ? { reversePromptProductSwap: input.productOrPropSwap } : {}),
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoReversePromptProvisioning(
  input: PlanVideoReversePromptProvisioningInput,
): VideoReversePromptProvisionPlan {
  const nodeLabel = sanitizeVideoToolLabel(input.label) || '反推提示词';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existingNode = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existingNode) {
      const stillActive = input.isNodeActive ? input.isNodeActive(existingNode.id) : true;
      if (
        (existingNode.data?.executionStatus === 'running' || existingNode.data?.status === 'generating')
        && stillActive
      ) {
        return { mode: 'noop', targetNodeId: existingNode.id, addNodes: [], addEdges: [], nodePatches: [] };
      }
      const sourceExists = Boolean(input.videoNodeId)
        && input.currentNodes.some((node) => node.id === input.videoNodeId);
      return {
        mode: 'update',
        targetNodeId: existingNode.id,
        addNodes: [],
        addEdges:
          sourceExists && !hasDrawableEdge(input.currentEdges, input.videoNodeId, existingNode.id)
            ? [buildLineageEdge(input.videoNodeId, existingNode.id)]
            : [],
        nodePatches: [
          {
            nodeId: existingNode.id,
            data: {
              label: nodeLabel,
              materialType: 'text',
              nodeKind: 'import',
              tool: 'text-editor',
              selectedTool: 'text-editor',
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              content: '',
              reversePromptModel: undefined,
              origin: VIDEO_REVERSE_PROMPT_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
              ...(input.identityMode ? { reversePromptIdentityMode: input.identityMode } : {}),
              ...(input.productOrPropSwap ? { reversePromptProductSwap: input.productOrPropSwap } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_vrev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: REVERSE_PROMPT_SLOT_HEIGHT,
    currentNodes: input.currentNodes,
  });

  const newNode: DownstreamCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: nodeLabel,
      materialType: 'text',
      nodeKind: 'import',
      tool: 'text-editor',
      selectedTool: 'text-editor',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      content: '',
      origin: VIDEO_REVERSE_PROMPT_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      ...(input.identityMode ? { reversePromptIdentityMode: input.identityMode } : {}),
      ...(input.productOrPropSwap ? { reversePromptProductSwap: input.productOrPropSwap } : {}),
      params: {},
    },
  };

  const parentPatch = buildDerivedGroupPatch(input.currentNodes, input.parentGroupId, [newNode]);
  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [buildLineageEdge(input.videoNodeId, newNodeId)],
    nodePatches: parentPatch ? [parentPatch] : [],
  };
}

export function planVideoReversePromptSettlement(
  input: PlanVideoReversePromptSettlementInput,
): VideoReversePromptSettlementPlan {
  if (input.error || !input.content?.trim()) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '视频提示词反推失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            content: '',
            reversePromptModel: undefined,
            status: 'failed',
          },
        },
      ],
    };
  }

  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          ...(input.label ? { label: sanitizeVideoToolLabel(input.label) } : {}),
          materialType: 'text',
          nodeKind: 'import',
          tool: 'text-editor',
          selectedTool: 'text-editor',
          content: input.content,
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          ...(input.model ? { reversePromptModel: input.model } : {}),
        },
      },
    ],
  };
}
