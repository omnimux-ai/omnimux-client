/**
 * Pure downstream node planner for audio translation (`speechToText` + `textComplete`).
 *
 * Always creates an independent downstream `text` import node on trigger;
 * retries update the same node in-place without cloning.
 */

import type { AudioTranslateFormat } from '../../../shared/audioTools/audioTranslateContract.ts';
import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const AUDIO_TRANSLATE_ORIGIN = 'audio_translate';
const TRANSLATE_DOWNSTREAM_GAP = 120;

export interface AudioTranslateGraphNode {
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

export interface AudioTranslateGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface AudioTranslateCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface AudioTranslateNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export function planAudioTranslateProvisioning(input: {
  audioNodeId: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  sourceAudioPath: string;
  targetLanguage: string;
  sourceLanguage?: string;
  format: AudioTranslateFormat;
  label: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: AudioTranslateGraphNode[];
  currentEdges: AudioTranslateGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}): {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: AudioTranslateCreatedNode[];
  addEdges: AudioTranslateGraphEdge[];
  nodePatches: AudioTranslateNodePatch[];
} {
  const runningMessage = input.runningMessage || undefined;
  const contentFormat = input.format === 'srt' ? 'srt' : undefined;

  if (input.existingNodeId) {
    const existing = input.currentNodes.find((n) => n.id === input.existingNodeId);
    if (existing) {
      const isRunning = existing.data?.executionStatus === 'running' || existing.data?.status === 'generating';
      const stillActive = input.isNodeActive ? input.isNodeActive(existing.id) : true;
      if (isRunning && stillActive) {
        return { mode: 'noop', targetNodeId: existing.id, addNodes: [], addEdges: [], nodePatches: [] };
      }
      return {
        mode: 'update',
        targetNodeId: existing.id,
        addNodes: [],
        addEdges: input.audioNodeId && !input.currentEdges.some((e) => e.source === input.audioNodeId && e.target === existing.id)
          ? [{
              id: `edge_${input.audioNodeId}_${existing.id}`,
              source: input.audioNodeId,
              target: existing.id,
              sourceHandle: 'out',
              targetHandle: 'in',
            }]
          : [],
        nodePatches: [
          {
            nodeId: existing.id,
            data: {
              label: input.label,
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              contentFormat,
              translateTargetLanguage: input.targetLanguage,
              translateSourceLanguage: input.sourceLanguage,
              translateFormat: input.format,
              origin: AUDIO_TRANSLATE_ORIGIN,
              sourceAudioNodeId: input.audioNodeId,
              sourceAudioPath: input.sourceAudioPath,
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.()
    ?? `node_atrans_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.audioNodeId,
    sourcePosition: input.audioPosition,
    sourceNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: TRANSLATE_DOWNSTREAM_GAP,
  });

  const newNode: AudioTranslateCreatedNode = {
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
      origin: AUDIO_TRANSLATE_ORIGIN,
      translateTargetLanguage: input.targetLanguage,
      ...(input.sourceLanguage ? { translateSourceLanguage: input.sourceLanguage } : {}),
      translateFormat: input.format,
      sourceAudioNodeId: input.audioNodeId,
      sourceAudioPath: input.sourceAudioPath,
      label: input.label,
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
    [newNode as unknown as Parameters<typeof buildParentGroupExpansionPatch>[2][number]],
    [],
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [
      {
        id: `edge_${input.audioNodeId}_${newNodeId}`,
        source: input.audioNodeId,
        target: newNodeId,
        sourceHandle: 'out',
        targetHandle: 'in',
      },
    ],
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
  };
}

export function planAudioTranslateSettlement(input: {
  targetNodeId: string;
  text?: string;
  detectedLanguage?: string;
  duration?: number;
  model?: string;
  error?: string;
}): { nodePatches: AudioTranslateNodePatch[] } {
  if (typeof input.text === 'string' && input.text.trim()) {
    return {
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'ready',
            executionStatus: 'completed',
            executionError: undefined,
            executionProgress: undefined,
            executionProgressMessage: undefined,
            content: input.text,
            ...(input.detectedLanguage ? { translateDetectedLanguage: input.detectedLanguage } : {}),
            ...(typeof input.duration === 'number' ? { translateDuration: input.duration } : {}),
            ...(input.model ? { translateModel: input.model } : {}),
          },
        },
      ],
    };
  }
  return {
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          status: 'failed',
          executionStatus: 'error',
          executionError: input.error || '音频翻译失败',
          executionProgress: undefined,
          executionProgressMessage: undefined,
        },
      },
    ],
  };
}
