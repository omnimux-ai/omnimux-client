import { separateAudioStems } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { toast } from '../../../ui';
import {
  buildAudioStemNodeLabel,
  resolveAudioStemsErrorKey,
  type AudioStemKind,
  type AudioStemsMode,
} from '../../../../shared/audioTools/audioStemsContract.ts';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../../utils/derivedTaskActivity.ts';
import {
  AUDIO_SEPARATE_STEMS_ORIGIN,
  planAudioStemSettlement,
  planAudioStemsProvisioning,
} from '../../utils/planAudioStemsDownstream.ts';

function readStemError(body: unknown, t: (key: string) => string): string {
  const row = body && typeof body === 'object' ? (body as { code?: unknown; error?: unknown; message?: unknown }) : {};
  const mappedKey = resolveAudioStemsErrorKey(row.code ?? row.error);
  if (mappedKey) return t(mappedKey);
  if (typeof row.message === 'string' && row.message.trim()) return row.message.trim();
  return t('audioStems.err.failed');
}

export async function runAudioStemsTask(input: {
  workspaceId: string;
  audioNodeId: string;
  audioPath: string;
  audioLabel?: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  durationSeconds?: number;
  mode: AudioStemsMode;
  retryTargetNodeId?: string;
  retryStemKind?: AudioStemKind;
  t: (key: string) => string;
  getCurrentWorkspaceId?: () => string | null;
}): Promise<void> {
  const { workspaceId, audioNodeId, audioPath, mode, t } = input;
  if (!workspaceId) {
    toast.error(t('audioTool.err.noWorkspace'));
    return;
  }
  if (!audioPath) {
    toast.error(t('stt.noAudio'));
    return;
  }

  const store = useCanvasStore.getState();
  const provision = planAudioStemsProvisioning({
    audioNodeId,
    audioPosition: input.audioPosition,
    audioNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    sourceAudioPath: audioPath,
    mode,
    vocalsLabel: buildAudioStemNodeLabel(input.audioLabel, 'vocals', t('audioStems.vocalsLabel'), t('audioStems.musicLabel')),
    musicLabel: buildAudioStemNodeLabel(input.audioLabel, 'music', t('audioStems.vocalsLabel'), t('audioStems.musicLabel')),
    runningMessage: t('audioStems.running'),
    existingNodeId: input.retryTargetNodeId,
    existingStemKind: input.retryStemKind,
    currentNodes: store.nodes as unknown as Parameters<typeof planAudioStemsProvisioning>[0]['currentNodes'],
    currentEdges: store.edges as unknown as Parameters<typeof planAudioStemsProvisioning>[0]['currentEdges'],
    isNodeActive: (nodeId) => isDerivedTaskActive(AUDIO_SEPARATE_STEMS_ORIGIN, nodeId),
  });

  if (provision.mode === 'noop' || provision.targets.length === 0) return;

  for (const target of provision.targets) {
    registerDerivedTask(AUDIO_SEPARATE_STEMS_ORIGIN, target.nodeId);
  }

  try {
    const withWs = provision.addNodes.map((n) => ({
      ...n,
      data: { ...n.data, __workspaceId: workspaceId },
    }));
    store.applyCanvasInputMutation(
      {
        addNodes: withWs as never,
        addEdges: provision.addEdges as never,
        nodePatches: provision.nodePatches as never,
      },
      { undoStep: provision.mode === 'create' },
    );

    const effectiveMode: AudioStemsMode = input.retryStemKind ?? mode;
    const response = await separateAudioStems(workspaceId, {
      nodeId: audioNodeId,
      audioPath,
      mode: effectiveMode,
      ...(typeof input.durationSeconds === 'number' && Number.isFinite(input.durationSeconds)
        ? { durationSeconds: input.durationSeconds }
        : {}),
      ...(input.audioLabel ? { title: input.audioLabel } : {}),
    });

    const data = response.body?.data;
    if (!response.ok || !data) {
      const message = readStemError(response.body, t);
      for (const target of provision.targets) {
        if (!isDerivedTargetStillActive({
          workspaceId,
          targetNodeId: target.nodeId,
          currentWorkspaceId: input.getCurrentWorkspaceId ? input.getCurrentWorkspaceId() : undefined,
          currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
        })) continue;
        const settlement = planAudioStemSettlement({ targetNodeId: target.nodeId, error: message });
        useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
      }
      toast.error(message);
      return;
    }

    for (const target of provision.targets) {
      if (!isDerivedTargetStillActive({
        workspaceId,
        targetNodeId: target.nodeId,
        currentWorkspaceId: input.getCurrentWorkspaceId ? input.getCurrentWorkspaceId() : undefined,
        currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
      })) continue;
      const asset = target.kind === 'music' ? data.music : data.vocals;
      const settlement = planAudioStemSettlement({
        targetNodeId: target.nodeId,
        asset,
        error: asset ? undefined : t('audioStems.err.failed'),
      });
      useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
    }
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : t('audioStems.err.failed');
    for (const target of provision.targets) {
      if (!isDerivedTargetStillActive({
        workspaceId,
        targetNodeId: target.nodeId,
        currentWorkspaceId: input.getCurrentWorkspaceId ? input.getCurrentWorkspaceId() : undefined,
        currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
      })) continue;
      const settlement = planAudioStemSettlement({ targetNodeId: target.nodeId, error: message });
      useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
    }
    toast.error(message);
  } finally {
    for (const target of provision.targets) {
      releaseDerivedTask(AUDIO_SEPARATE_STEMS_ORIGIN, target.nodeId);
    }
  }
}

export function retryAudioStemNode(
  nodeId: string,
  t: (key: string) => string,
  fallbackWorkspaceId?: string | null,
  getCurrentWorkspaceId?: () => string | null,
): void {
  const store = useCanvasStore.getState();
  const node = store.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const workspaceId = (fallbackWorkspaceId || (typeof data.__workspaceId === 'string' ? data.__workspaceId : '')).trim();
  const sourceAudioNodeId = (typeof data.sourceAudioNodeId === 'string' ? data.sourceAudioNodeId : '').trim() || nodeId;
  const sourceAudioPath = (typeof data.sourceAudioPath === 'string' ? data.sourceAudioPath : '').trim();
  const stemKind: AudioStemKind = data.stemKind === 'music' ? 'music' : 'vocals';
  const sourceNode = store.nodes.find((n) => n.id === sourceAudioNodeId);
  const sourceData = (sourceNode?.data ?? {}) as Record<string, unknown>;
  const audioLabel = typeof sourceData.label === 'string' ? sourceData.label : undefined;

  void runAudioStemsTask({
    workspaceId,
    audioNodeId: sourceAudioNodeId,
    audioPath: sourceAudioPath,
    audioLabel,
    audioPosition: sourceNode?.position ?? { x: 0, y: 0 },
    audioNodeWidth: typeof sourceData.nodeWidth === 'number' && sourceData.nodeWidth > 0 ? sourceData.nodeWidth : 350,
    parentGroupId: sourceNode?.parentId,
    mode: stemKind,
    retryTargetNodeId: nodeId,
    retryStemKind: stemKind,
    t,
    getCurrentWorkspaceId,
  });
}
