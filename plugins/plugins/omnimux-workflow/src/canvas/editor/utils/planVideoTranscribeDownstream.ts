/**
 * Pure downstream text-node planner for the video node one-click transcribe tool.
 *
 * - `srt` output writes `contentFormat: 'srt'` so existing `.srt` export and
 *   collapsed generate panel behavior apply automatically.
 * - `text` output leaves `contentFormat` undefined for editable plain text.
 * - Source video node is never mutated; retries run in place without spawning
 *   duplicate cards or dangling edges.
 */

import type { VideoTranscribeFormat } from '../../../shared/videoTools/videoTranscribeContract.ts';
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

export const VIDEO_TRANSCRIBE_ORIGIN = 'video_transcribe';
const TRANSCRIBE_SLOT_HEIGHT = 220;

export interface PlanVideoTranscribeProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  format: VideoTranscribeFormat;
  label?: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  existingNodeId?: string;
  currentNodes: readonly DownstreamGraphNode[];
  currentEdges: readonly DownstreamEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoTranscribeProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: DownstreamCreatedNode[];
  addEdges: DownstreamEdge[];
  nodePatches: DownstreamNodePatch[];
}

export interface PlanVideoTranscribeSettlementInput {
  targetNodeId: string;
  format: VideoTranscribeFormat;
  label?: string;
  text?: string;
  model?: string;
  language?: string;
  duration?: number;
  error?: string;
}

export interface VideoTranscribeSettlementPlan {
  targetNodeId: string;
  nodePatches: DownstreamNodePatch[];
}

function hasDrawableEdge(edges: readonly DownstreamEdge[], source: string, target: string): boolean {
  return edges.some((edge) => edge.source === source && edge.target === target);
}

export function planVideoTranscribeProvisioning(
  input: PlanVideoTranscribeProvisioningInput,
): VideoTranscribeProvisionPlan {
  const defaultLabel = input.format === 'srt' ? '字幕' : '转写文本';
  const nodeLabel = sanitizeVideoToolLabel(input.label) || defaultLabel;
  const runningMessage = input.runningMessage || undefined;
  const contentFormat = input.format === 'srt' ? 'srt' : undefined;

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
              contentFormat,
              transcribeFormat: input.format,
              transcribeModel: undefined,
              transcribeLanguage: undefined,
              transcribeDuration: undefined,
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              content: '',
              origin: VIDEO_TRANSCRIBE_ORIGIN,
              sourceVideoNodeId: input.videoNodeId,
              ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.() ?? `node_vtx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.videoNodeId,
    sourcePosition: input.videoPosition,
    sourceNodeWidth: input.videoNodeWidth,
    parentGroupId: input.parentGroupId,
    slotHeight: TRANSCRIBE_SLOT_HEIGHT,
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
      ...(contentFormat ? { contentFormat } : {}),
      transcribeFormat: input.format,
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      content: '',
      origin: VIDEO_TRANSCRIBE_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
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

export function planVideoTranscribeSettlement(
  input: PlanVideoTranscribeSettlementInput,
): VideoTranscribeSettlementPlan {
  if (input.error || !input.text?.trim()) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'failed',
            executionStatus: 'error',
            executionError: input.error || '视频转文字失败，请重试',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            content: '',
            transcribeModel: undefined,
            transcribeLanguage: undefined,
            transcribeDuration: undefined,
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
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          content: input.text,
          contentFormat: input.format === 'srt' ? 'srt' : undefined,
          transcribeFormat: input.format,
          ...(input.model ? { transcribeModel: input.model } : {}),
          ...(input.language ? { transcribeLanguage: input.language } : {}),
          ...(input.duration !== undefined ? { transcribeDuration: input.duration } : {}),
        },
      },
    ],
  };
}
