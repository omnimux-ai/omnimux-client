import { translateAudio } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { toast } from '../../../ui';
import {
  buildAudioTranslateNodeLabel,
  resolveAudioTranslateErrorKey,
  type AudioTranslateFormat,
} from '../../../../shared/audioTools/audioTranslateContract.ts';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../../utils/derivedTaskActivity.ts';
import {
  AUDIO_TRANSLATE_ORIGIN,
  planAudioTranslateProvisioning,
  planAudioTranslateSettlement,
} from '../../utils/planAudioTranslateDownstream.ts';

function readTranslateError(body: unknown, t: (key: string) => string): string {
  const row = body && typeof body === 'object' ? (body as { code?: unknown; error?: unknown; message?: unknown }) : {};
  const mappedKey = resolveAudioTranslateErrorKey(row.code ?? row.error);
  if (mappedKey) return t(mappedKey);
  if (typeof row.message === 'string' && row.message.trim()) return row.message.trim();
  return t('audioTranslate.err.translationFailed');
}

export async function runAudioTranslateTask(input: {
  workspaceId: string;
  audioNodeId: string;
  audioPath: string;
  audioLabel?: string;
  audioPosition: { x: number; y: number };
  audioNodeWidth: number;
  parentGroupId?: string;
  targetLanguage: string;
  sourceLanguage?: string;
  format: AudioTranslateFormat;
  locale: 'zh' | 'en';
  retryTargetNodeId?: string;
  t: (key: string) => string;
  getCurrentWorkspaceId?: () => string | null;
}): Promise<void> {
  const { workspaceId, audioNodeId, audioPath, targetLanguage, sourceLanguage, format, locale, t } = input;
  if (!workspaceId) {
    toast.error(t('audioTool.err.noWorkspace'));
    return;
  }
  if (!audioPath) {
    toast.error(t('stt.noAudio'));
    return;
  }

  const store = useCanvasStore.getState();
  const label = buildAudioTranslateNodeLabel(input.audioLabel, targetLanguage, format, locale);
  const provision = planAudioTranslateProvisioning({
    audioNodeId,
    audioPosition: input.audioPosition,
    audioNodeWidth: input.audioNodeWidth,
    parentGroupId: input.parentGroupId,
    sourceAudioPath: audioPath,
    targetLanguage,
    sourceLanguage,
    format,
    label,
    runningMessage: t('audioTranslate.running'),
    existingNodeId: input.retryTargetNodeId,
    currentNodes: store.nodes as unknown as Parameters<typeof planAudioTranslateProvisioning>[0]['currentNodes'],
    currentEdges: store.edges as unknown as Parameters<typeof planAudioTranslateProvisioning>[0]['currentEdges'],
    isNodeActive: (nodeId) => isDerivedTaskActive(AUDIO_TRANSLATE_ORIGIN, nodeId),
  });

  if (provision.mode === 'noop') return;

  const targetNodeId = provision.targetNodeId;
  registerDerivedTask(AUDIO_TRANSLATE_ORIGIN, targetNodeId);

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

    const response = await translateAudio(workspaceId, {
      nodeId: audioNodeId,
      audioPath,
      targetLanguage,
      ...(sourceLanguage ? { sourceLanguage } : {}),
      format,
      ...(input.audioLabel ? { title: input.audioLabel } : {}),
    });

    if (!isDerivedTargetStillActive({
      workspaceId,
      targetNodeId,
      currentWorkspaceId: input.getCurrentWorkspaceId ? input.getCurrentWorkspaceId() : undefined,
      currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
    })) return;

    const data = response.body?.data;
    if (!response.ok || !data?.text?.trim()) {
      const message = readTranslateError(response.body, t);
      const settlement = planAudioTranslateSettlement({ targetNodeId, error: message });
      useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
      toast.error(message);
      return;
    }

    const settlement = planAudioTranslateSettlement({
      targetNodeId,
      text: data.text,
      detectedLanguage: data.detectedLanguage,
      duration: data.duration,
      model: data.model,
    });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
  } catch (error) {
    if (!isDerivedTargetStillActive({
      workspaceId,
      targetNodeId,
      currentWorkspaceId: input.getCurrentWorkspaceId ? input.getCurrentWorkspaceId() : undefined,
      currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
    })) return;
    const message = error instanceof Error && error.message ? error.message : t('audioTranslate.err.translationFailed');
    const settlement = planAudioTranslateSettlement({ targetNodeId, error: message });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as never });
    toast.error(message);
  } finally {
    releaseDerivedTask(AUDIO_TRANSLATE_ORIGIN, targetNodeId);
  }
}

export function retryAudioTranslateNode(
  nodeId: string,
  t: (key: string) => string,
  locale: 'zh' | 'en',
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
  const targetLanguage = (typeof data.translateTargetLanguage === 'string' && data.translateTargetLanguage.trim())
    ? data.translateTargetLanguage.trim()
    : 'en';
  const sourceLanguage = (typeof data.translateSourceLanguage === 'string' && data.translateSourceLanguage.trim())
    ? data.translateSourceLanguage.trim()
    : undefined;
  const format: AudioTranslateFormat = data.translateFormat === 'srt' ? 'srt' : 'text';
  const sourceNode = store.nodes.find((n) => n.id === sourceAudioNodeId);
  const sourceData = (sourceNode?.data ?? {}) as Record<string, unknown>;

  void runAudioTranslateTask({
    workspaceId,
    audioNodeId: sourceAudioNodeId,
    audioPath: sourceAudioPath,
    audioLabel: typeof sourceData.label === 'string' ? sourceData.label : undefined,
    audioPosition: sourceNode?.position ?? { x: 0, y: 0 },
    audioNodeWidth: typeof sourceData.nodeWidth === 'number' && sourceData.nodeWidth > 0 ? sourceData.nodeWidth : 350,
    parentGroupId: sourceNode?.parentId,
    targetLanguage,
    sourceLanguage,
    format,
    locale,
    retryTargetNodeId: nodeId,
    t,
    getCurrentWorkspaceId,
  });
}
