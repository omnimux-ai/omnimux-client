/**
 * Pure downstream node planner for audio vocal/instrumental stem separation.
 *
 * - `both`: creates 2 vertically stacked non-overlapping `audio` import nodes
 *   (vocals + music) in a single operation.
 * - `vocals` / `music`: creates 1 `audio` import node.
 * - Retry (`existingNodeId`): resets that single node in-place without cloning.
 */

import type {
  AudioStemKind,
  AudioStemsMode,
  SeparatedStemAsset,
} from '../../../shared/audioTools/audioStemsContract.ts';
import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const AUDIO_SEPARATE_STEMS_ORIGIN = 'audio_separate_stems';
const STEM_DOWNSTREAM_GAP = 120;
const STEM_ROW_STEP = 200;

export interface AudioStemsGraphNode {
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

export interface AudioStemsGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface AudioStemsCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface AudioStemsNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface PlanAudioStemsProvisioningInput {
  audioNodeId: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  sourceAudioPath: string;
  mode: AudioStemsMode;
  vocalsLabel: string;
  musicLabel: string;
  runningMessage?: string;
  existingNodeId?: string;
  existingStemKind?: AudioStemKind;
  currentNodes: AudioStemsGraphNode[];
  currentEdges: AudioStemsGraphEdge[];
  createNodeId?: (kind: AudioStemKind) => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface AudioStemsProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targets: Array<{ kind: AudioStemKind; nodeId: string }>;
  addNodes: AudioStemsCreatedNode[];
  addEdges: AudioStemsGraphEdge[];
  nodePatches: AudioStemsNodePatch[];
}

function edgeBetween(source: string, target: string): AudioStemsGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: 'out',
    targetHandle: 'in',
  };
}

function hasDrawableEdge(edges: AudioStemsGraphEdge[], source: string, target: string): boolean {
  return edges.some((e) => e.source === source && e.target === target);
}

export function planAudioStemsProvisioning(
  input: PlanAudioStemsProvisioningInput,
): AudioStemsProvisionPlan {
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existing = input.currentNodes.find((n) => n.id === input.existingNodeId);
    if (existing) {
      const isRunning = existing.data?.executionStatus === 'running' || existing.data?.status === 'generating';
      const stillActive = input.isNodeActive ? input.isNodeActive(existing.id) : true;
      if (isRunning && stillActive) {
        return { mode: 'noop', targets: [], addNodes: [], addEdges: [], nodePatches: [] };
      }
      const kind: AudioStemKind = input.existingStemKind === 'music' ? 'music' : 'vocals';
      const label = kind === 'music' ? input.musicLabel : input.vocalsLabel;
      return {
        mode: 'update',
        targets: [{ kind, nodeId: existing.id }],
        addNodes: [],
        addEdges: input.audioNodeId && !hasDrawableEdge(input.currentEdges, input.audioNodeId, existing.id)
          ? [edgeBetween(input.audioNodeId, existing.id)]
          : [],
        nodePatches: [
          {
            nodeId: existing.id,
            data: {
              label,
              stemKind: kind,
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              origin: AUDIO_SEPARATE_STEMS_ORIGIN,
              sourceAudioNodeId: input.audioNodeId,
              sourceAudioPath: input.sourceAudioPath,
            },
          },
        ],
      };
    }
  }

  const kinds: AudioStemKind[] = input.mode === 'both' ? ['vocals', 'music'] : [input.mode];
  const virtualNodes: AudioStemsGraphNode[] = [...input.currentNodes];
  const addNodes: AudioStemsCreatedNode[] = [];
  const addEdges: AudioStemsGraphEdge[] = [];
  const targets: Array<{ kind: AudioStemKind; nodeId: string }> = [];

  const basePosition = findDerivedDownstreamPosition({
    sourceNodeId: input.audioNodeId,
    sourcePosition: input.audioPosition,
    sourceNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: virtualNodes,
    horizontalGap: STEM_DOWNSTREAM_GAP,
    preferredYOffset: 0,
    estimatedHeight: 280,
    rowStep: STEM_ROW_STEP,
  });

  for (let i = 0; i < kinds.length; i += 1) {
    const kind = kinds[i]!;
    const newNodeId =
      input.createNodeId?.(kind)
      ?? `node_stem_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const position = i === 0
      ? basePosition
      : findDerivedDownstreamPosition({
          sourceNodeId: input.audioNodeId,
          sourcePosition: input.audioPosition,
          sourceNodeWidth: input.audioNodeWidth,
          parentGroupId: input.parentGroupId,
          currentNodes: virtualNodes,
          horizontalGap: STEM_DOWNSTREAM_GAP,
          preferredYOffset: basePosition.y - input.audioPosition.y + i * STEM_ROW_STEP,
          estimatedHeight: 170,
          rowStep: STEM_ROW_STEP,
        });
    const node: AudioStemsCreatedNode = {
      id: newNodeId,
      type: 'material',
      position,
      selected: i === 0,
      ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
      data: {
        materialType: 'audio',
        selectedTool: 'import',
        nodeKind: 'import',
        origin: AUDIO_SEPARATE_STEMS_ORIGIN,
        stemKind: kind,
        sourceAudioNodeId: input.audioNodeId,
        sourceAudioPath: input.sourceAudioPath,
        label: kind === 'music' ? input.musicLabel : input.vocalsLabel,
        status: 'generating',
        executionStatus: 'running',
        executionError: undefined,
        executionProgress: undefined,
        ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
        params: {},
      },
    };
    addNodes.push(node);
    addEdges.push(edgeBetween(input.audioNodeId, newNodeId));
    targets.push({ kind, nodeId: newNodeId });
    virtualNodes.push(node);
  }

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    addNodes as unknown as Parameters<typeof buildParentGroupExpansionPatch>[2],
    [],
  );

  return {
    mode: 'create',
    targets,
    addNodes,
    addEdges,
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
  };
}

export function planAudioStemSettlement(input: {
  targetNodeId: string;
  asset?: SeparatedStemAsset;
  error?: string;
}): { nodePatches: AudioStemsNodePatch[] } {
  if (input.asset) {
    const a = input.asset;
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
            realPath: a.path,
            audioPath: a.path,
            mediaUrl: a.mediaUrl,
            previewUrl: a.previewUrl,
            ...(a.relativePath ? { relativePath: a.relativePath } : {}),
            ...(a.relPath ? { relPath: a.relPath } : {}),
            ...(a.sha256 ? { sha256: a.sha256 } : {}),
            ...(a.assetId ? { assetId: a.assetId } : {}),
            ...(typeof a.duration === 'number' ? { duration: a.duration } : {}),
            mediaAssets: [
              {
                type: 'audio',
                url: a.previewUrl || a.mediaUrl,
                mimeType: a.mimeType,
                ...(typeof a.duration === 'number' ? { durationSec: a.duration } : {}),
                ...(a.sizeBytes ? { sizeBytes: a.sizeBytes } : {}),
              },
            ],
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
          executionError: input.error || '人声分离失败',
          executionProgress: undefined,
          executionProgressMessage: undefined,
        },
      },
    ],
  };
}
