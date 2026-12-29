import { createElement, useCallback, useMemo, useState } from 'react';
import {
  AudioLines,
  Captions,
  FileText,
  Languages,
  Layers,
  Mic,
  Music,
} from 'lucide-react';
import type { CapabilityCatalog } from '../../../../shared/api.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { getLocale, useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { toast } from '../../../ui';
import type { FloatingPillAction } from '../FloatingTopPill';
import {
  canRunSpeechToText,
  resolveSpeechToTextAudioPath,
} from '../../utils/nodeToolbarLogic';
import { resolveDefaultVoiceCloneModel } from '../../../../shared/audioTools/voiceCloneContract.ts';
import { planVoiceCloneDownstreamNode } from '../../utils/planVoiceCloneDownstream.ts';
import type { SttDerivedFormat } from '../../utils/planSpeechToTextDownstream.ts';
import type { AudioStemsMode } from '../../../../shared/audioTools/audioStemsContract.ts';
import type { AudioTranslateFormat } from '../../../../shared/audioTools/audioTranslateContract.ts';
import { executeSpeechToText } from '../MaterialNode/nodeMediaOperations';
import { runAudioStemsTask } from './audioStemsRunner.ts';
import { runAudioTranslateTask } from './audioTranslateRunner.ts';

export interface UseAudioNodeToolsInput {
  nodeId: string;
  materialType: string;
  nodeData: MaterialNodeData;
  workspaceId: string | null;
  getCurrentWorkspaceId: () => string | null;
  catalog: CapabilityCatalog | null;
  mediaUrl?: string;
  previewUrl?: string;
  label?: string;
  nodeWidth: number;
  executionStatus?: string | null;
  status?: string;
  isOffline: boolean;
  isGenerating: boolean;
  saveFileAction: FloatingPillAction;
  chatAction: FloatingPillAction;
  onOpenLipSync: () => void;
  applyCanvasInputMutation: (mutation: any, options?: { undoStep?: boolean }) => any;
  setNodes: (updater: (nodes: any[]) => any[]) => void;
}

export function useAudioNodeTools(input: UseAudioNodeToolsInput): {
  pillActions: FloatingPillAction[];
  translateModalOpen: boolean;
  closeTranslateModal: () => void;
  confirmTranslate: (payload: { sourceLanguage?: string; targetLanguage: string; format: AudioTranslateFormat }) => void;
} {
  const {
    nodeId,
    materialType,
    nodeData,
    workspaceId,
    getCurrentWorkspaceId,
    catalog,
    mediaUrl,
    previewUrl,
    label,
    nodeWidth,
    executionStatus,
    status,
    isOffline,
    isGenerating,
    saveFileAction,
    chatAction,
    onOpenLipSync,
    applyCanvasInputMutation,
    setNodes,
  } = input;

  const t = useT();
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const [translateModalOpen, setTranslateModalOpen] = useState(false);

  const mediaAssets = nodeData.mediaAssets as Array<{ url?: string }> | undefined;
  const mediaAssetsUrl = mediaAssets?.[0]?.url;

  const resolvedAudioPath = useMemo(() => {
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
    return resolveSpeechToTextAudioPath(
      {
        realPath: nodeData.realPath,
        relativePath: nodeData.relativePath,
        mediaUrl,
        previewUrl,
        workspaceId: workspaceId ?? undefined,
        audioPath: typeof nodeData.audioPath === 'string' ? nodeData.audioPath : undefined,
        filePath: typeof nodeData.filePath === 'string' ? nodeData.filePath : undefined,
        url: typeof (nodeData as { url?: unknown }).url === 'string'
          ? (nodeData as { url?: string }).url
          : undefined,
        mediaAssetsUrl,
      },
      { baseUrl },
    );
  }, [mediaAssetsUrl, mediaUrl, nodeData, previewUrl, workspaceId]);

  const resolveActiveWorkspaceId = useCallback((): string => (
    (typeof workspaceId === 'string' && workspaceId.trim())
    || (typeof nodeData.workspaceId === 'string' && nodeData.workspaceId.trim())
    || ((useCanvasStore.getState().nodes.find((n) => n.id === nodeId)?.data as { __workspaceId?: string } | undefined)?.__workspaceId)
    || ''
  ).trim(), [nodeData.workspaceId, nodeId, workspaceId]);

  const handleTranscribe = useCallback(
    (responseFormat: SttDerivedFormat) => {
      const wsId = resolveActiveWorkspaceId();
      void executeSpeechToText({
        workspaceId: wsId,
        id: nodeId,
        nodeData,
        mediaUrl,
        previewUrl,
        nodeWidth,
        responseFormat,
        locale,
        t,
        applyCanvasInputMutation,
        setNodes,
        getCurrentWorkspaceId,
      });
    },
    [applyCanvasInputMutation, getCurrentWorkspaceId, locale, mediaUrl, nodeData, nodeId, nodeWidth, previewUrl, resolveActiveWorkspaceId, setNodes, t],
  );

  const handleSeparateStems = useCallback(
    (mode: AudioStemsMode) => {
      const wsId = resolveActiveWorkspaceId();
      if (!wsId) {
        toast.error(t('audioTool.err.noWorkspace'));
        return;
      }
      if (!resolvedAudioPath) {
        toast.error(t('stt.noAudio'));
        return;
      }
      const store = useCanvasStore.getState();
      const sourceNode = store.nodes.find((n) => n.id === nodeId);
      const rawDuration = (nodeData as { duration?: unknown }).duration;
      void runAudioStemsTask({
        workspaceId: wsId,
        audioNodeId: nodeId,
        audioPath: resolvedAudioPath,
        audioLabel: label,
        audioPosition: sourceNode?.position ?? { x: 0, y: 0 },
        audioNodeWidth: nodeWidth,
        parentGroupId: sourceNode?.parentId,
        durationSeconds: typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : undefined,
        mode,
        t,
        getCurrentWorkspaceId,
      });
    },
    [getCurrentWorkspaceId, label, nodeData, nodeId, nodeWidth, resolveActiveWorkspaceId, resolvedAudioPath, t],
  );

  const handleVoiceCloneShortcut = useCallback(() => {
    const model = resolveDefaultVoiceCloneModel(catalog);
    if (!model) {
      toast.error(t('audioTool.voiceClone.unavailable'));
      return;
    }
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    const plan = planVoiceCloneDownstreamNode({
      audioNodeId: nodeId,
      audioPosition: sourceNode?.position ?? { x: 0, y: 0 },
      audioNodeWidth: nodeWidth,
      parentGroupId: sourceNode?.parentId,
      label: label ? `${label} ${t('audioTool.voiceClone.nodeSuffix')}` : t('audioTool.voiceClone.title'),
      model,
      currentNodes: store.nodes as Parameters<typeof planVoiceCloneDownstreamNode>[0]['currentNodes'],
    });
    if (!plan) return;
    const withWs = workspaceId
      ? plan.addNodes.map((n) => ({ ...n, data: { ...n.data, __workspaceId: workspaceId } }))
      : plan.addNodes;
    applyCanvasInputMutation(
      {
        addNodes: withWs,
        addEdges: plan.addEdges,
        nodePatches: plan.nodePatches,
      },
      { undoStep: true },
    );
    setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === plan.targetNodeId })));
    store.setSelectedElement('node', plan.targetNodeId);
  }, [applyCanvasInputMutation, catalog, label, nodeId, nodeWidth, setNodes, t, workspaceId]);

  const confirmTranslate = useCallback(
    (payload: { sourceLanguage?: string; targetLanguage: string; format: AudioTranslateFormat }) => {
      const wsId = resolveActiveWorkspaceId();
      if (!wsId) {
        toast.error(t('audioTool.err.noWorkspace'));
        return;
      }
      if (!resolvedAudioPath) {
        toast.error(t('stt.noAudio'));
        return;
      }
      setTranslateModalOpen(false);
      const store = useCanvasStore.getState();
      const sourceNode = store.nodes.find((n) => n.id === nodeId);
      void runAudioTranslateTask({
        workspaceId: wsId,
        audioNodeId: nodeId,
        audioPath: resolvedAudioPath,
        audioLabel: label,
        audioPosition: sourceNode?.position ?? { x: 0, y: 0 },
        audioNodeWidth: nodeWidth,
        parentGroupId: sourceNode?.parentId,
        targetLanguage: payload.targetLanguage,
        sourceLanguage: payload.sourceLanguage,
        format: payload.format,
        locale,
        t,
        getCurrentWorkspaceId,
      });
    },
    [getCurrentWorkspaceId, label, locale, nodeId, nodeWidth, resolveActiveWorkspaceId, resolvedAudioPath, t],
  );

  const pillActions = useMemo<FloatingPillAction[]>(() => {
    if (materialType !== 'audio') return [];
    const actions: FloatingPillAction[] = [];

    const allowSpeechToText = canRunSpeechToText({
      materialType,
      executionStatus,
      isOffline,
      realPath: nodeData.realPath,
      relativePath: nodeData.relativePath,
      mediaUrl,
      previewUrl,
      audioPath: typeof nodeData.audioPath === 'string' ? nodeData.audioPath : undefined,
      filePath: typeof nodeData.filePath === 'string' ? nodeData.filePath : undefined,
      url: typeof (nodeData as { url?: unknown }).url === 'string'
        ? (nodeData as { url?: string }).url
        : undefined,
      mediaAssetsUrl,
    });

    if (allowSpeechToText) {
      actions.push({
        key: 'audio-transcribe',
        label: t('pill.videoTranscribe'),
        icon: Captions,
        section: 'primary',
        title: t('pill.videoTranscribe'),
        menuItems: [
          {
            key: 'audio-transcribe-srt',
            label: t('audioTool.stt.srt'),
            icon: createElement(Captions, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleTranscribe('srt');
            },
          },
          {
            key: 'audio-transcribe-text',
            label: t('audioTool.stt.text'),
            icon: createElement(FileText, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleTranscribe('text');
            },
          },
          {
            key: 'audio-transcribe-lang',
            label: t('audioTool.stt.detectLang'),
            icon: createElement(AudioLines, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleTranscribe('verbose_json');
            },
          },
        ],
      });
    }

    const hasAudioSource = Boolean(resolvedAudioPath || previewUrl || mediaUrl || nodeData.realPath || nodeData.relativePath || mediaAssetsUrl);
    const canOperate = hasAudioSource && !isOffline && !isGenerating && status !== 'failed' && executionStatus !== 'error';

    if (canOperate) {
      actions.push({
        key: 'audio-stems',
        label: t('audioTool.stems.title'),
        icon: Layers,
        section: 'primary',
        title: t('audioTool.stems.title'),
        menuItems: [
          {
            key: 'audio-stems-both',
            label: t('audioTool.stems.both'),
            icon: createElement(Layers, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleSeparateStems('both');
            },
          },
          {
            key: 'audio-stems-vocals',
            label: t('audioTool.stems.vocals'),
            icon: createElement(Mic, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleSeparateStems('vocals');
            },
          },
          {
            key: 'audio-stems-music',
            label: t('audioTool.stems.music'),
            icon: createElement(Music, { size: 14 }),
            onClick: (event) => {
              event.stopPropagation();
              handleSeparateStems('music');
            },
          },
        ],
      });

      const voiceCloneModel = resolveDefaultVoiceCloneModel(catalog);
      actions.push({
        key: 'audio-voice-clone',
        label: t('audioTool.voiceClone.title'),
        icon: AudioLines,
        section: 'primary',
        disabled: !voiceCloneModel,
        title: voiceCloneModel ? t('audioTool.voiceClone.title') : t('audioTool.voiceClone.unavailable'),
        onClick: (event) => {
          event.stopPropagation();
          handleVoiceCloneShortcut();
        },
      });

      actions.push({
        key: 'audio-lip-sync',
        label: t('pill.lipSync'),
        icon: Mic,
        section: 'primary',
        title: t('pill.lipSync'),
        onClick: (event) => {
          event.stopPropagation();
          onOpenLipSync();
        },
      });

      actions.push({
        key: 'audio-translate',
        label: t('audioTranslate.menuTitle'),
        icon: Languages,
        section: 'secondary',
        title: t('audioTranslate.menuTitle'),
        onClick: (event) => {
          event.stopPropagation();
          setTranslateModalOpen(true);
        },
      });
    }

    actions.push(saveFileAction, chatAction);
    return actions;
  }, [
    catalog,
    chatAction,
    executionStatus,
    handleSeparateStems,
    handleTranscribe,
    handleVoiceCloneShortcut,
    isGenerating,
    isOffline,
    materialType,
    mediaAssetsUrl,
    mediaUrl,
    nodeData,
    onOpenLipSync,
    previewUrl,
    resolvedAudioPath,
    saveFileAction,
    status,
    t,
  ]);

  return {
    pillActions,
    translateModalOpen,
    closeTranslateModal: useCallback(() => setTranslateModalOpen(false), []),
    confirmTranslate,
  };
}
