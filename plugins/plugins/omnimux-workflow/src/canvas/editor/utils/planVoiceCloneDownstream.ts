/**
 * Pure downstream node planner for the audio node `声音克隆` (`voice_clone`)
 * shortcut.
 *
 * Creates an unsubmitted `voice-clone` audio generation draft node (`status: 'empty'`,
 * `executionStatus: 'idle'`, `prompt: ''`, `autoOperationId: null`) with explicit
 * pinned `slotBindings` matching the model's declared audio slot. Never auto-submits
 * or bills on creation.
 */

import type { SlotBindings } from '../../../shared/graph/feedSlot/types.ts';
import {
  resolveVoiceCloneInputSlot,
  type ResolvedVoiceCloneModel,
} from '../../../shared/audioTools/voiceCloneContract.ts';
import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const VOICE_CLONE_SHORTCUT_ORIGIN = 'audio_voice_clone_shortcut';
const VOICE_CLONE_GAP = 120;

export interface PlanVoiceCloneDownstreamInput {
  audioNodeId: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  label: string;
  model: ResolvedVoiceCloneModel;
  currentNodes: Array<{
    id: string;
    type?: string;
    parentId?: string;
    width?: number;
    height?: number;
    style?: object;
    position?: { x: number; y: number };
    data?: Record<string, unknown>;
  }>;
  createNodeId?: () => string;
  createEdgeId?: () => string;
}

export function planVoiceCloneDownstreamNode(input: PlanVoiceCloneDownstreamInput): {
  targetNodeId: string;
  addNodes: Array<{
    id: string;
    type: 'material';
    position: { x: number; y: number };
    selected: boolean;
    parentId?: string;
    extent?: 'parent';
    data: Record<string, unknown>;
  }>;
  addEdges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle: 'out';
    targetHandle: 'in';
  }>;
  nodePatches: Array<{ nodeId: string; data: Record<string, unknown>; node?: Record<string, unknown> }>;
} | null {
  if (!input.audioNodeId || !input.model?.modelId) return null;

  const targetNodeId =
    input.createNodeId?.()
    ?? `node_vclone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const edgeId =
    input.createEdgeId?.()
    ?? `edge_${input.audioNodeId}_${targetNodeId}`;

  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.audioNodeId,
    sourcePosition: input.audioPosition,
    sourceNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VOICE_CLONE_GAP,
  });

  const slotSpec = resolveVoiceCloneInputSlot(input.model);
  const slotBindings: SlotBindings = {
    [slotSpec.slot]: [
      {
        edgeId,
        sourceNodeId: input.audioNodeId,
        use: 'active',
        role: slotSpec.role,
        pinned: true,
        ordinal: 0,
      },
    ],
  };

  const routing = input.model.routing?.groupId
    ? {
        strategy: 'auto',
        channelGroupId: input.model.routing.groupId,
        allowedGroups: [input.model.routing.groupId],
        sourceType: 'official',
      }
    : undefined;

  const newNode = {
    id: targetNodeId,
    type: 'material' as const,
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      materialType: 'audio',
      selectedTool: 'voice-clone',
      nodeKind: 'generate',
      origin: VOICE_CLONE_SHORTCUT_ORIGIN,
      label: input.label || '声音克隆',
      status: 'empty',
      executionStatus: 'idle',
      prompt: '',
      autoOperationId: null,
      slotBindings,
      params: {
        model: input.model.modelId,
        operation: 'voice_clone',
        ...(routing ? { routing } : {}),
      },
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode as unknown as Parameters<typeof buildParentGroupExpansionPatch>[2][number]],
    [],
  );

  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges: [
      {
        id: edgeId,
        source: input.audioNodeId,
        target: targetNodeId,
        sourceHandle: 'out',
        targetHandle: 'in',
      },
    ],
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
  };
}
