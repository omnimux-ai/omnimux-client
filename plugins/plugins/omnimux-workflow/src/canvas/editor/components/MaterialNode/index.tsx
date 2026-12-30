/**
 * MaterialNode — 统一素材节点（Unified Material Node）。
 *
 * 核心交互：
 * 1. 顶部操作胶囊（FloatingTopPill）：仅在节点已有素材时显示；空态引导留在卡片内
 * 2. 空态引导模板（NodeEmptyState）：四类素材各具特色的空态与快捷 Prompt 预设；导入空态整卡可点导入
 * 3. 拖拽即导入：仅导入节点接受本地媒体文件
 * 4. 底部配置底栏（ConfigPanel）：仅生成节点展开 Prompt、模型、参数与生成；导入节点不展开
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSaveRemoteAudio } from '../../hooks/useSaveRemoteAudio.ts';
import { DIRECTOR_RETRY_EVENT, isDirectorTaskActive, isDirectorTaskOrigin } from '../../../components/director-panel/directorTaskActivity';
import { Check, Clapperboard, Copy, Download, FileEdit, FileJson, FileSpreadsheet, Focus, Layers, MessageSquarePlus, Mic, Music, RefreshCw, Scan, Upload } from 'lucide-react';
import { type NodeProps, useReactFlow } from '@xyflow/react';
import type { MaterialNodeData, MaterialType, MaterialTool } from '../../../types/materialNode';
import { resolveNodeKind } from '../../../types/materialNode';
import { readCurrentText } from '../../../../shared/graph/nodeInputSource';
import { isCatalogGeneration, type RunSnapshotProof } from '../../../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { buildCanvasErrorLineSwitchPatch } from './switchLinePlan.ts';
import type { GenerationErrorDetail } from '../../../../shared/api.ts';
import GenerationStateContainer from '../GenerationStateContainer';
import NodeHeader from './NodeHeader';
import StatusBadge from './StatusBadge';
import MediaPreview, { resolveMediaPreviewUrl, type MediaAssetLike } from './MediaPreview';
import NodeEmptyState from './NodeEmptyState';
import FloatingTopPill, { type FloatingPillAction } from '../FloatingTopPill';
import ConfigPanelShell from './ConfigPanel/ConfigPanelShell';
import ConfigPanel from './ConfigPanel';
import ResourcePickerModal from '../ResourcePickerModal';
import StyleLibraryModal from '../StyleLibraryModal';
import { normalizeNodeStyleRefs, type NodeStyleRef } from '../../../../shared/graph/styleContext';
import { useResourcePicker } from '../../hooks/useResourcePicker';
import { useCanvasRuntime } from '../../CanvasRuntimeContext';
import { useUpstreamMedia } from '../../hooks/useUpstreamMedia';
import { useAddToConversation } from '../../../hooks/useAddToConversation';
import {
  getDefaultNodeWidth,
  getNodeSizeCategory,
  calculateNodeHeight,
} from '../../utils/nodeSizeConfig';
import { isConfigPanelVisible, mapNodeToGenerationStatus } from '../../utils/nodeVisualMath';
import {
  buildConversationPayloadFromMaterialNodeData,
  canExtractVideoFromTextNode,
  canRunVideoDeconstruct,
  canRunVideoStoryboard,
  AUDIO_PILL_MAX_WIDTH,
  DEFAULT_PILL_MAX_WIDTH,
  EMPTY_AUDIO_PILL_ACTION_ID,
  EMPTY_IMAGE_PILL_ACTION_ID,
  EMPTY_VIDEO_PILL_ACTION_ID,
  IMAGE_PILL_MAX_WIDTH,
  hasNodeMaterial,
  isEmptyImageGenerateNode,
  isEmptyMediaGenerateNode,
  pillMaxWidthForNode,
  resolveVideoAudioExtractPath,
  resolveVideoFrameCapturePath,
  shouldShowNodeToolbar,
  VIDEO_PILL_MAX_WIDTH,
} from '../../utils/nodeToolbarLogic';
import {
  buildMaterialNodeSaveSpec,
  saveTextToLocal,
  saveUrlToLocal,
} from '../../utils/nodeFileActions.ts';
import { extractSocialVideoUrl } from '../../../../shared/socialMediaVideoUrl.ts';
import { applyPreviewMediaDuration } from '../../utils/directorConfirmedMediaDuration.ts';
import {
  planVideoExtractionProvisioning,
  planVideoExtractionSettlement,
  VIDEO_EXTRACTION_ORIGIN,
} from '../../utils/planVideoExtractionDownstream.ts';
import {
  AUDIO_EXTRACT_ORIGIN,
  planAudioExtractProvisioning,
  planAudioExtractSettlement,
} from '../../utils/planAudioExtractDownstream.ts';
import {
  planVideoDepthProvisioning,
  planVideoDepthSettlement,
  VIDEO_DEPTH_ORIGIN,
} from '../../utils/planVideoDepthDownstream.ts';
import {
  buildCaptureFrameNodeLabel,
  planVideoFrameCaptureProvisioning,
  planVideoFrameCaptureSettlement,
  sanitizeCaptureFrameLabel,
  VIDEO_FRAME_CAPTURE_ORIGIN,
  type VideoFrameCaptureMode,
} from '../../utils/planVideoFrameCaptureDownstream.ts';
import {
  IMAGE_ANNOTATE_ORIGIN,
  IMAGE_REMOVE_WATERMARK_ORIGIN,
  IMAGE_CROP_ORIGIN,
  IMAGE_GRID_SPLIT_ORIGIN,
  IMAGE_ROTATE_ORIGIN,
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from '../../utils/derivedTaskActivity.ts';
import { STT_NODE_ORIGIN } from '../../utils/planSpeechToTextDownstream.ts';
import { readNodeExecutionProgress } from '../intermediateFrame.ts';
import { captureVideoFrame, convertVideoToDepth, extractAudioFromVideo, extractVideoFromUrl } from '../../../bridge/apiClient.ts';
import { planSelectAndPatchNode } from '../../utils/planSelectAndPatchNode';
import { useExecutionStore } from '../../../store/executionStore';
import { useCanvasStore, useIsMultiSelected } from '../../../store/canvasStore';
import { useTextStageStore } from '../../../store/textStageStore';
import { useT } from '../../../i18n';
import { toast } from '../../../ui';
import type { ApiUpstream, CapabilityCatalog, NodeExecutionApiStatus } from '../../../../shared/api';
import { uploadFileToProjectDraft } from '../../utils/ingestProjectDrafts.ts';
import { CANVAS_CLIPBOARD_MIME, MAX_PASTED_TEXT_BYTES, stemOfFilename } from '../../utils/canvasPastePolicy.ts';
import { isExternalFileDrag } from '../../utils/canvasDropPolicy.ts';
import { planImportNodeFill, type ImportFileDraft } from '../../utils/resourcePickerPolicy.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../../../shared/projectAssets.ts';
import { extensionOf, materialTypeFromFilename } from '../../../../shared/localMedia.ts';
import { useDocumentHydration } from '../../hooks/useDocumentHydration.ts';
import { resolveModelInputCapability } from '../../../../shared/validation/modelCompatibilityEvaluator.ts';
import { evaluateGroupOperationCompat } from '../../../../shared/validation/groupOperationCompat.ts';
import { resolveOperationLabel } from '../../../../shared/validation/operationLabels.ts';
import { getCachedCatalog } from '../../hooks/useModelParameterSchema';
import type { NodeSlotEngineState } from '../../../../shared/graph/slotContractTypes.ts';
import type { SlotPickRequest } from './ConfigPanel/SlotWells/types.ts';
import { submitNodeImmediate } from './submitNode.ts';
import { MediaCardBody } from './CardBody/MediaCardBody';
import {
  ImageInlineSlotsProvider,
  ImageInlineToolSession,
  ImageNodeInlineToolHost,
  ImageToolsOverlayHost,
  useImageNodeTools,
} from '../ImageTools';
import { isMigratedInlineImageToolMode } from '../../../../shared/imageTools/inlineCarrier.ts';
import { resolveConfigPanelShellWidth } from './ConfigPanel/originPanelRegistry';
import { retryLocalDerivedImageNode } from '../ImageTools/derivedImageNodeRunner.ts';
import { NodeCornerMarkers } from './StatusMask/NodeCornerMarkers';
import { MaterialNodeHandles } from './NodeHandles/MaterialNodeHandles';
import {
  deriveVideoTable,
  retrySpeechToTextNode,
} from './nodeMediaOperations';
import { VideoToolbarCustomizeModal } from '../VideoTools/VideoToolbarCustomizeModal';
import { VideoBreakdownModal } from '../VideoTools/VideoBreakdownModal';
import { VideoDepthModal, type VideoDepthOptions } from '../VideoTools/VideoDepthModal';
import { VideoElementReplaceModal } from '../VideoTools/VideoElementReplaceModal';
import { VideoReversePromptModal } from '../VideoTools/VideoReversePromptModal';
import { VideoCreativeIntroModal } from '../VideoTools/VideoCreativeIntroModal';
import { VideoUpscaleModal } from '../VideoTools/VideoUpscaleModal';
import { VideoMattingBar } from '../VideoTools/VideoMattingBar';
import { VideoRetimeModal } from '../VideoTools/VideoRetimeModal';
import { VideoSlowmoCompareModal } from '../VideoTools/VideoSlowmoCompareModal';
import { VideoSceneSplitModal } from '../VideoTools/VideoSceneSplitModal';
import { VideoDubbingModal } from '../VideoTools/VideoDubbingModal';
import { VideoLipSyncModal } from '../VideoTools/VideoLipSyncModal';
import { AudioTranslateModal } from '../AudioTools/AudioTranslateModal';
import { useAudioNodeTools } from '../AudioTools/useAudioNodeTools';
import { retryAudioStemNode } from '../AudioTools/audioStemsRunner.ts';
import { retryAudioTranslateNode } from '../AudioTools/audioTranslateRunner.ts';
import { AUDIO_SEPARATE_STEMS_ORIGIN } from '../../utils/planAudioStemsDownstream.ts';
import { AUDIO_TRANSLATE_ORIGIN } from '../../utils/planAudioTranslateDownstream.ts';
import { getLocale } from '../../../i18n';
import { listCanvasLipSyncCandidates, toLipSyncCandidate } from '../../../../shared/videoTools/lipSyncContract.ts';
import { commitLipSyncNode } from '../../utils/commitLipSyncNode.ts';
import { VideoPreviewModal } from '../VideoTools/VideoPreviewModal';
import { VideoTrimBar } from '../VideoTools/VideoTrimBar';
import { VideoReshootBar } from '../VideoTools/VideoReshootBar';
import { VideoSmartExtendBar, VideoSmartExtendCue } from '../VideoTools/VideoSmartExtendBar';
import { VideoCropOverlay } from '../VideoTools/VideoCropOverlay';
import { VideoCropBar } from '../VideoTools/VideoCropBar';
import { VideoSubtitleRemoveOverlay } from '../VideoTools/VideoSubtitleRemoveOverlay';
import { VideoSubtitleRemoveBar } from '../VideoTools/VideoSubtitleRemoveBar';
import { VideoNodeInlineToolHost, type ActiveVideoInlineTool } from '../VideoTools/VideoNodeInlineToolHost';
import { renderVideoToolIcon, useVideoNodeTools } from '../../hooks/useVideoNodeTools';
import { useVideoTrimAction } from '../../hooks/useVideoTrimAction';
import { useVideoCropAction } from '../../hooks/useVideoCropAction';
import { useVideoCleanRegionAction } from '../../hooks/useVideoCleanRegionAction';
import { useVideoSeparateAvAction } from '../../hooks/useVideoSeparateAvAction';
import { useVideoReversePromptAction } from '../../hooks/useVideoReversePromptAction';
import { useVideoTranscribeAction } from '../../hooks/useVideoTranscribeAction';
import { useVideoBreakdownAction } from '../../hooks/useVideoBreakdownAction';
import { useVideoReshootAction } from '../../hooks/useVideoReshootAction';
import { useVideoSmartExtendAction } from '../../hooks/useVideoSmartExtendAction';
import { useVideoElementReplaceAction } from '../../hooks/useVideoElementReplaceAction';
import { useVideoCreativeIntroAction } from '../../hooks/useVideoCreativeIntroAction';
import { useVideoUpscaleAction } from '../../hooks/useVideoUpscaleAction';
import { useVideoMattingAction } from '../../hooks/useVideoMattingAction';
import { VIDEO_MATTING_ORIGIN } from '../../utils/planVideoMattingDownstream.ts';
import type { VideoMattingDraft } from '../../../../shared/videoTools/videoMattingContract.ts';
import { useVideoRetimeAction } from '../../hooks/useVideoRetimeAction';
import { VIDEO_RETIME_ORIGIN } from '../../utils/planVideoRetimeDownstream.ts';
import type { VideoRetimeDraft } from '../../../../shared/videoTools/videoRetimeContract.ts';
import { useVideoMergeAction } from '../../hooks/useVideoMergeAction';
import { VIDEO_MERGE_ORIGIN } from '../../utils/planVideoMergeDownstream.ts';
import type { VideoMergeDraft } from '../../../../shared/videoTools/videoMergeContract.ts';
import { useVideoCompareAction } from '../../hooks/useVideoCompareAction';
import { VIDEO_COMPARE_ORIGIN } from '../../utils/planVideoCompareDownstream.ts';
import type { VideoCompareDraft } from '../../../../shared/videoTools/videoCompareContract.ts';
import { useImageSlideshowAction } from '../../hooks/useImageSlideshowAction';
import { IMAGE_SLIDESHOW_ORIGIN } from '../../utils/planImageSlideshowDownstream.ts';
import type { ImageSlideshowDraft } from '../../../../shared/videoTools/imageSlideshowContract.ts';
import { useVideoSceneSplitAction } from '../../hooks/useVideoSceneSplitAction';
import { pickLocalVideoPath } from '../../../../shared/videoTools/videoSceneSplitContract.ts';
import { VIDEO_SCENE_SPLIT_ORIGIN, type SceneSplitSavedSegment } from '../../utils/planVideoSceneSplitDownstream.ts';
import { useVideoDubbingAction } from '../../hooks/useVideoDubbingAction';
import { VIDEO_DUBBING_ORIGIN, type DubbingSavedParams } from '../../utils/planVideoDubbingDownstream.ts';
import { VIDEO_TRIM_ORIGIN } from '../../utils/planVideoTrimDownstream.ts';
import { VIDEO_CROP_ORIGIN, type CropNormalizedRect } from '../../utils/planVideoCropDownstream.ts';
import { VIDEO_REMOVE_SUBTITLE_ORIGIN } from '../../utils/planVideoCleanRegionDownstream.ts';
import {
  VIDEO_SEPARATE_AUDIO_ORIGIN,
  VIDEO_SEPARATE_VIDEO_ORIGIN,
} from '../../utils/planVideoSeparateAvDownstream.ts';
import { VIDEO_REVERSE_PROMPT_ORIGIN } from '../../utils/planVideoReversePromptDownstream.ts';
import { VIDEO_TRANSCRIBE_ORIGIN } from '../../utils/planVideoTranscribeDownstream.ts';
import type { CleanRegionBox, SubtitleCleanMethod, SubtitleRemoveMode } from '../../../../workflow/videoCleanRegion/schema.ts';
import type { VideoDepthMode } from '../../../../workflow/videoDepth/schema.ts';
import { normalizeVideoReversePromptIdentityMode } from '../../../../shared/videoTools/reversePromptContract.ts';
import type { SeparateAvAudioFormat, SeparateAvMode } from '../../../../workflow/videoSeparateAv/schema.ts';

const DEFAULT_GEN_TOOLS: Record<MaterialType, MaterialTool> = {
  text: 'text-to-text',
  image: 'text-to-image',
  video: 'video-generation',
  audio: 'text-to-audio',
  document: 'import',
};

function selectTargetNode(
  nodeId: string,
  setNodes: (updater: (nodes: any[]) => any[]) => void,
): void {
  setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === nodeId })));
  useCanvasStore.getState().setSelectedElement('node', nodeId);
}

function patchNodeData(nodes: any[], targetId: string, updates: Partial<MaterialNodeData>) {
  return nodes.map((n) => (n.id === targetId ? { ...n, data: { ...n.data, ...updates } } : n));
}

function attachVideoSourceToNodes(items: any[], videoPath: string, workspaceId: string) {
  return items.map((item) => ({
    ...item,
    data: {
      ...item.data,
      sourceVideoPath: videoPath,
      __workspaceId: workspaceId,
    },
  }));
}

// ==================== 主组件 ====================

const MaterialNode: React.FC<NodeProps> = ({ id, data, selected, dragging }) => {
  const nodeData = data as unknown as MaterialNodeData;
  const {
    materialType,
    status,
    label,
    content,
    mediaUrl,
    generatedContent,
    errorMessage,
  } = nodeData;

  const executionStatus = nodeData.executionStatus as NodeExecutionApiStatus | undefined;
  const executionError = nodeData.executionError as string | undefined;
  // 上游归因与 executionError 分开存放：错误文案会经二次翻译层，拼串会被吞掉。
  const executionUpstream = nodeData.executionUpstream as ApiUpstream | undefined;
  const executionErrorDetail = nodeData.executionErrorDetail as GenerationErrorDetail | undefined;
  const simulated = nodeData.simulated === true;
  const mediaAssets = nodeData.mediaAssets as MediaAssetLike[] | undefined;
  const { catalog: runtimeCatalog, workspaceId: runtimeWorkspaceId, getLiveWorkspaceId } = useCanvasRuntime();
  const catalog = runtimeCatalog ?? (data as { __catalog?: CapabilityCatalog }).__catalog ?? null;
  const resolvedWorkspaceId =
    runtimeWorkspaceId ?? (typeof nodeData.__workspaceId === 'string' ? nodeData.__workspaceId : null);
  const resolvedWorkspaceIdRef = useRef(resolvedWorkspaceId);
  resolvedWorkspaceIdRef.current = resolvedWorkspaceId;
  useEffect(() => () => {
    resolvedWorkspaceIdRef.current = null;
  }, []);
  const isTargetActive = useCallback(
    (wsId: string, nodeId: string) =>
      isDerivedTargetStillActive({
        workspaceId: wsId,
        targetNodeId: nodeId,
        currentWorkspaceId: resolvedWorkspaceIdRef.current,
        currentNodes: useCanvasStore.getState().nodes as any,
      }),
    [],
  );
  const resolvedCatalog = catalog ?? getCachedCatalog();

  const [isHovered, setIsHovered] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [textEditing, setTextEditing] = useState(false);
  const [mediaAspectHeight, setMediaAspectHeight] = useState<number | null>(null);
  const [pillMenuOpen, setPillMenuOpen] = useState(false);
  const [isSavingFile, setIsSavingFile] = useState(false);
  const [submitPending, setSubmitPending] = useState(false);
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [videoCustomizeOpen, setVideoCustomizeOpen] = useState(false);
  const [videoBreakdownOpen, setVideoBreakdownOpen] = useState(false);
  const [videoDepthOpen, setVideoDepthOpen] = useState(false);
  const [videoReversePromptOpen, setVideoReversePromptOpen] = useState(false);
  const [videoElementReplaceOpen, setVideoElementReplaceOpen] = useState(false);
  const [videoCreativeIntroOpen, setVideoCreativeIntroOpen] = useState(false);
  const [videoUpscaleOpen, setVideoUpscaleOpen] = useState(false);
  const [videoRetimeOpen, setVideoRetimeOpen] = useState(false);
  const [slowmoCompareOpen, setSlowmoCompareOpen] = useState(false);
  const [videoSceneSplitOpen, setVideoSceneSplitOpen] = useState(false);
  const [videoDubbingOpen, setVideoDubbingOpen] = useState(false);
  const [audioLipSyncOpen, setAudioLipSyncOpen] = useState(false);
  const nodesForAudioLipSync = useCanvasStore((s) => (materialType === 'audio' && audioLipSyncOpen ? s.nodes : null));
  const audioLipSyncImageCandidates = useMemo(
    () => (nodesForAudioLipSync ? listCanvasLipSyncCandidates(nodesForAudioLipSync as never[], 'image') : []),
    [nodesForAudioLipSync],
  );
  const lockedAudioLipSyncCandidate = useMemo(() => {
    if (materialType !== 'audio' || !audioLipSyncOpen) return null;
    return (
      toLipSyncCandidate({ id, type: 'material', data: nodeData as unknown as Record<string, unknown> }, 'audio')
      ?? { nodeId: id, materialType: 'audio' as const, label: label || id }
    );
  }, [audioLipSyncOpen, id, label, materialType, nodeData]);
  const [videoPreviewOpen, setVideoPreviewOpen] = useState(false);
  const [activeVideoInlineTool, setActiveVideoInlineTool] = useState<ActiveVideoInlineTool>(null);
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const nodeCardRef = useRef<HTMLDivElement | null>(null);
  const submitPendingRef = useRef(false);
  const savingFileRef = useRef(false);
  const activeDropUploadsRef = useRef<Set<AbortController>>(new Set());

  useEffect(() => () => {
    for (const controller of activeDropUploadsRef.current) {
      controller.abort();
    }
    activeDropUploadsRef.current.clear();
  }, [resolvedWorkspaceId]);

  const { setNodes } = useReactFlow();

  // #2255: busy is this node's own state, never the canvas's. Reading the
  // canvas-wide status here disabled every node's generate button while any
  // other run was live, which is what made the canvas feel single-task.
  const execBusy = useExecutionStore((state) => {
    const nodeStatus = state.nodeStatuses[id];
    return nodeStatus === 'pending' || nodeStatus === 'running';
  });
  const isMultiSelected = useIsMultiSelected();

  const nodeWidth = nodeData.nodeWidth ?? getDefaultNodeWidth(materialType);
  const sizeCategory = getNodeSizeCategory(materialType);
  const defaultCalculatedHeight = calculateNodeHeight(nodeWidth, sizeCategory);
  const nodeHeight = materialType === 'audio'
    ? Math.max(126, nodeData.nodeHeight ?? defaultCalculatedHeight)
    : mediaAspectHeight ?? nodeData.nodeHeight ?? defaultCalculatedHeight;

  const applyCanvasInputMutation = useCanvasStore((state) => state.applyCanvasInputMutation);
  const handleSwitchErrorGroup = useCallback(
    (groupId: string) => {
      const patch = buildCanvasErrorLineSwitchPatch({
        nodeData,
        catalog: resolvedCatalog,
        targetGroupId: groupId,
        targetModelId: executionErrorDetail?.model,
      });
      if (!patch) return;
      applyCanvasInputMutation(
        { nodePatches: [{ nodeId: id, data: patch }] },
        { undoStep: true },
      );
    },
    [applyCanvasInputMutation, executionErrorDetail?.model, id, nodeData, resolvedCatalog],
  );
  const updateNodeData = useCallback(
    (updates: Partial<MaterialNodeData>) => {
      if (updates.params) {
        const nextRouting = updates.params.routing as Record<string, unknown> | undefined;
        const prevRouting = nodeData.params?.routing as Record<string, unknown> | undefined;
        const groupRoutingKey = (routing: Record<string, unknown> | undefined) => JSON.stringify([
          Array.isArray(routing?.allowedGroups) && routing.allowedGroups.length > 0 ? routing.allowedGroups : null,
          typeof routing?.channelGroupId === 'string' && routing.channelGroupId ? routing.channelGroupId : null,
          typeof routing?.group === 'string' && routing.group ? routing.group : null,
          typeof routing?.sourceType === 'string' && routing.sourceType ? routing.sourceType : null,
        ]);
        if (updates.params.model !== nodeData.params?.model
          || updates.params.operation !== nodeData.params?.operation
          || groupRoutingKey(nextRouting) !== groupRoutingKey(prevRouting)) {
          applyCanvasInputMutation({ nodePatches: [{ nodeId: id, data: updates }] });
          return;
        }
      }
      setNodes((nodes) => patchNodeData(nodes, id, updates));
    },
    [id, setNodes, nodeData.params, applyCanvasInputMutation],
  );

  // Issue #27: JSON documents are imported as file identities first. Load
  // their text once through the same local/project file route the preview
  // uses, then persist it so graph validation and execution see the content.
  useDocumentHydration(
    materialType === 'document' ? mediaUrl : undefined,
    mediaAssets,
    typeof nodeData.documentText === 'string',
    updateNodeData,
  );

  // 媒体素材宽高自适应计算
  const handleMediaSizeChange = useCallback(
    (naturalWidth: number, naturalHeight: number) => {
      if (naturalWidth <= 0 || naturalHeight <= 0) return;
      const aspect = naturalWidth / naturalHeight;
      const targetHeight = Math.max(80, Math.min(800, Math.round(nodeWidth / aspect)));
      setMediaAspectHeight(targetHeight);
      if (nodeData.nodeHeight !== targetHeight) {
        updateNodeData({ nodeHeight: targetHeight });
      }
    },
    [nodeData.nodeHeight, nodeWidth, updateNodeData],
  );

  // 预览补充未知时长；已确认素材沿用检查器元信息。
  const handleDurationChange = useCallback(
    (duration: number) => {
      applyPreviewMediaDuration(nodeData, duration, updateNodeData);
    },
    [nodeData, updateNodeData],
  );

  const t = useT();

  const handleGenerate = useCallback((expectedInput?: RunSnapshotProof) => {
    if (submitPendingRef.current) return;
    const start = useExecutionStore.getState().startNodeExecution;
    if (typeof start !== 'function') {
      toast.error(t('error.createExecutionFailed'));
      return;
    }

    setSubmitPending(true);
    const nodeKind = resolveNodeKind(nodeData);
    const needDefaultTool = nodeKind === 'generate' && (!nodeData.selectedTool || nodeData.selectedTool === 'text-editor');
    if (needDefaultTool) {
      updateNodeData({ selectedTool: DEFAULT_GEN_TOOLS[materialType] });
    }

    const quota = typeof window !== 'undefined' ? window.__omnimuxQuota : undefined;
    // 创建请求由 execution bridge 立即发出；quota 并行检查，不挡在点击入口。
    void submitNodeImmediate({
      nodeId: id,
      isPendingRef: submitPendingRef,
      start: (nodeId) => start(nodeId, expectedInput),
      ensureQuota: quota && typeof quota.ensureQuota === 'function'
        ? (context) => quota.ensureQuota?.(context)
        : undefined,
      onSettled: () => setSubmitPending(false),
      onQuotaFailure: () => toast.error(t('error.quotaCheckFailed')),
    }).then((result) => {
      if (result.ok === false && result.error) toast.error(result.error || t('error.createExecutionFailed'));
    });
  }, [id, materialType, nodeData, t, updateNodeData]);
  const resourcePicker = useResourcePicker(id, resolvedWorkspaceId);
  const kind = resolveNodeKind(nodeData);

  const effectiveTextContent = readCurrentText(data as Record<string, unknown>);
  const isOffline = status === 'offline' || nodeData.isMissing === true;
  const previewUrl = resolveMediaPreviewUrl(materialType, mediaAssets, mediaUrl);
  useEffect(() => {
    setFailedPreviewUrl(null);
  }, [previewUrl]);
  const audioWorkspaceId = resolvedWorkspaceId ?? undefined;
  const handleSaveAudio = useSaveRemoteAudio(id, audioWorkspaceId, previewUrl);
  // SRT 字幕文本节点（Issue 744）：不展开配置底栏，双击仍可进 TextStage 浏览编辑
  const contentFormat = typeof nodeData.contentFormat === 'string' ? nodeData.contentFormat : undefined;
  const isSrtSubtitle = contentFormat === 'srt';
  // 文本节点用正文是否存在判定 hasResult；媒体节点用 previewUrl。
  // 否则文本生成中/完成后 generationStatus 永远落不到 GSC，彩色动效不会出现。
  const hasResult =
    materialType === 'text'
      ? Boolean(effectiveTextContent.trim())
      : Boolean(previewUrl);
  const preliminaryGenerationStatus = isOffline
    ? null
    : mapNodeToGenerationStatus(executionStatus, status, hasResult);
  const preliminaryIsGenerating =
    preliminaryGenerationStatus === 'generating' ||
    preliminaryGenerationStatus === 'pending' ||
    executionStatus === 'running' ||
    executionStatus === 'pending' ||
    status === 'generating';
  const effectiveOffline =
    isOffline || (Boolean(previewUrl) && failedPreviewUrl === previewUrl && !preliminaryIsGenerating);
  const generationStatus = effectiveOffline
    ? null
    : preliminaryGenerationStatus;
  const isGenerating =
    generationStatus === 'generating' ||
    generationStatus === 'pending' ||
    executionStatus === 'running' ||
    executionStatus === 'pending' ||
    status === 'generating';
  useEffect(() => {
    if (audioLipSyncOpen && (effectiveOffline || isGenerating || materialType !== 'audio')) {
      setAudioLipSyncOpen(false);
    }
  }, [audioLipSyncOpen, effectiveOffline, isGenerating, materialType]);
  const isEmptyMediaNode = isEmptyMediaGenerateNode({
    materialType,
    nodeKind: kind,
    previewUrl,
    mediaUrl,
    generationStatus,
  });
  const isEmptyImageNode = isEmptyImageGenerateNode({
    materialType,
    nodeKind: kind,
    previewUrl,
    generationStatus,
  });

  // 预设注入：写 prompt + 单选当前节点（空态按钮 nodrag 拦掉了 RF 选中手势）
  const handleApplyPreset = useCallback(
    (presetKey: string) => {
      if (materialType !== 'text') return;
      let injected = '';
      if (presetKey === 'script') {
        injected = '请创作一个[时长]的[类型]剧本。\n\n主题：[一句话描述]\n\n情绪基调：[温暖/悬疑/搞笑/热血]\n\n特殊要求：[如有]';
      } else if (presetKey === 'planning') {
        injected = '请撰写一份[项目类型]策划案。\n\n项目背景：[简述]\n\n核心目标：[希望达成什么]\n\n目标受众：[人群描述]';
      } else if (presetKey === 'prompt') {
        injected = '根据以下创意需求，生成一组适用于[目标工具]的高质量提示词。\n\n创意需求：[描述你想要的画面/音乐/视频]\n\n风格偏好：[写实/插画/3D/动漫/其他]';
      } else if (presetKey === 'storyboard') {
        injected = '镜头1：全景，城市天际线鸟瞰（缓慢下推 3s）\n镜头2：中景，主角推门走进咖啡馆（特写手部 2s）\n镜头3：特写，桌上的老式黑白照片（静止 2s）';
      }
      const updates: Record<string, unknown> = {
        prompt: injected,
        selectedTool: 'text-to-text',
        nodeKind: 'generate',
        content: undefined,
        generatedContent: undefined,
      };
      setNodes((nodes) => planSelectAndPatchNode(nodes, id, updates));
      useCanvasStore.getState().setSelectedElement('node', id);
    },
    [id, materialType, setNodes],
  );

  // 本地文件导入：所有拖入媒体统一拷贝进当前项目 assets/imported/；.json 作为内联文档文本导入。
  const handleImportFiles = useCallback(
    async (incoming: File[]) => {
      if (incoming.length === 0) return;
      const workspaceId = resolvedWorkspaceIdRef.current ?? '';
      const mediaFiles: Array<{ file: File; kind: 'image' | 'video' | 'audio' }> = [];
      let jsonFile: File | null = null;
      let tooLargeCount = 0;
      let unsupportedCount = 0;
      for (const file of incoming) {
        const mime = (file.type || '').toLowerCase().split(';')[0]?.trim() ?? '';
        const ext = extensionOf(file.name || '');
        if (mime === 'image/svg+xml' || ext === 'svg') {
          unsupportedCount += 1;
          continue;
        }
        if (ext === 'json' || mime === 'application/json') {
          if (file.size > MAX_PASTED_TEXT_BYTES) {
            tooLargeCount += 1;
            continue;
          }
          if (!jsonFile) jsonFile = file;
          continue;
        }
        const detected = materialTypeFromFilename(file.name || '', mime);
        if (detected !== 'image' && detected !== 'video' && detected !== 'audio') {
          unsupportedCount += 1;
          continue;
        }
        if (file.size > MEDIA_BYTES_SAVE_LIMITS.bytes) {
          tooLargeCount += 1;
          continue;
        }
        mediaFiles.push({ file, kind: detected });
      }

      if (mediaFiles.length === 0 && jsonFile) {
        const documentText = await jsonFile.text().catch(() => null);
        if (resolvedWorkspaceIdRef.current !== (resolvedWorkspaceId ?? null)) return;
        if (documentText === null) {
          toast.error(t('picker.commitFailed'));
          return;
        }
        if (documentText.length > MAX_PASTED_TEXT_BYTES) {
          toast.warning(t('drop.textTooLarge'));
          return;
        }
        const state = useCanvasStore.getState();
        const removeEdgeIds = state.edges.filter((edge) => edge.target === id).map((edge) => edge.id);
        const applied = applyCanvasInputMutation({
          nodePatches: [{
            nodeId: id,
            data: {
              realPath: undefined,
              real_path: undefined,
              relativePath: undefined,
              relPath: undefined,
              sha256: undefined,
              assetId: undefined,
              filePath: undefined,
              mediaUrl: undefined,
              previewUrl: undefined,
              mediaAssets: undefined,
              fileMissing: undefined,
              fileCorrupted: undefined,
              isOffline: undefined,
              probeStatus: undefined,
              isMissing: false,
              materialType: 'document',
              nodeKind: 'import',
              selectedTool: 'import',
              status: 'ready',
              originalName: jsonFile.name,
              content: jsonFile.name,
              label: stemOfFilename(jsonFile.name) || jsonFile.name,
              mimeType: 'application/json',
              sizeBytes: jsonFile.size,
              documentText,
            },
          }],
          ...(removeEdgeIds.length > 0 ? { removeEdgeIds } : {}),
        });
        if (applied.status !== 'allowed') {
          toast.error(t('picker.commitFailed'));
        }
        return;
      }

      if (mediaFiles.length === 0) {
        if (tooLargeCount > 0) toast.warning(t('drop.mediaTooLarge'));
        else if (unsupportedCount > 0) toast.warning(t('picker.unsupported'));
        return;
      }
      if (!workspaceId) {
        toast.warning(t('drop.noWorkspace'));
        return;
      }

      const controller = new AbortController();
      activeDropUploadsRef.current.add(controller);
      const drafts: ImportFileDraft[] = [];
      let uploadFailedCount = 0;
      try {
        for (const item of mediaFiles) {
          if (controller.signal.aborted || resolvedWorkspaceIdRef.current !== workspaceId) return;
          try {
            const draft = await uploadFileToProjectDraft(workspaceId, item.file, {
              signal: controller.signal,
              materialType: item.kind,
            });
            drafts.push(draft);
          } catch (error) {
            if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
            const code = (error as { code?: string })?.code ?? '';
            if (code === 'media-save-budget' || code === 'disk-space-insufficient') {
              tooLargeCount += 1;
            } else if (code === 'unsupported-media') {
              unsupportedCount += 1;
            } else {
              uploadFailedCount += 1;
            }
          }
        }
      } finally {
        activeDropUploadsRef.current.delete(controller);
      }
      if (controller.signal.aborted || resolvedWorkspaceIdRef.current !== workspaceId) return;
      if (drafts.length === 0) {
        if (tooLargeCount > 0) toast.warning(t('drop.mediaTooLarge'));
        else if (uploadFailedCount > 0) toast.error(t('drop.uploadFailed'));
        else toast.warning(t('picker.unsupported'));
        return;
      }
      const state = useCanvasStore.getState();
      const plan = planImportNodeFill({
        nodes: state.nodes,
        targetNodeId: id,
        files: drafts,
        edges: state.edges,
      });
      if (!plan.hasWork) {
        toast.warning(t('picker.unsupported'));
        return;
      }
      const applied = applyCanvasInputMutation({
        addNodes: plan.addNodes,
        nodePatches: plan.nodePatches,
        removeEdgeIds: plan.removeEdgeIds,
      });
      if (applied.status !== 'allowed') {
        toast.error(t('picker.commitFailed'));
      } else {
        setFailedPreviewUrl(null);
        if (tooLargeCount > 0) toast.warning(t('drop.mediaTooLarge'));
        else if (unsupportedCount > 0) toast.warning(t('picker.unsupported'));
      }
    },
    [applyCanvasInputMutation, id, resolvedWorkspaceId, t],
  );

  // 拖拽文件进入：导入素材节点与空状态生图节点均接受本地文件（兼容多模态媒体空态）
  const canAcceptDrop = kind === 'import' || isEmptyImageNode || isEmptyMediaNode;

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!canAcceptDrop || !isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  }, [canAcceptDrop]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!canAcceptDrop) return;
    if (!isExternalFileDrag(e.dataTransfer)) {
      setIsDraggingOver(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  }, [canAcceptDrop]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      const hasDroppedFiles = (e.dataTransfer?.files?.length ?? 0) > 0 || isExternalFileDrag(e.dataTransfer);
      if (!canAcceptDrop || !hasDroppedFiles) return;
      e.preventDefault();
      e.stopPropagation();
      setIsDraggingOver(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      void handleImportFiles(files);
    },
    [canAcceptDrop, handleImportFiles],
  );

  // 文本快捷操作与全屏 Stage 打开
  const handleOpenTextStage = useCallback(() => {
    useTextStageStore.getState().openStage(id, {
      title: label || '',
      content: effectiveTextContent || '',
      versions: nodeData.versions || [],
    });
  }, [effectiveTextContent, id, label, nodeData.versions]);

  const [copied, setCopied] = useState(false);

  const handleCopyText = useCallback(() => {
    if (!effectiveTextContent) return;
    navigator.clipboard.writeText(effectiveTextContent).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [effectiveTextContent]);

  const handleSplitText = useCallback(() => {
    if (!effectiveTextContent) return;
    const lines = effectiveTextContent.split('\n\n').filter((l) => l.trim().length > 0);
    if (lines.length > 1) {
      updateNodeData({ content: lines.join('\n---\n') });
    }
  }, [effectiveTextContent, updateNodeData]);

  useEffect(() => {
    if (!selected) {
      setTextEditing(false);
    }
  }, [selected]);

  // 文本节点业务逻辑（模型生成与手动编辑模式互斥）：
  // 用户在空状态下选择了自己编辑，只要填写的内容非空，就不会再显示模型的生成面板。
  // 执行时作为一个文本文件输入（import），不再支持模型生成。
  const isTextManualEdit =
    materialType === 'text' &&
    Boolean(effectiveTextContent.trim()) &&
    !nodeData.generatedContent &&
    (!nodeData.prompt || !String(nodeData.prompt).trim());

  const effectiveKind = isTextManualEdit ? 'import' : kind;

  const panelVisible = isConfigPanelVisible(
    selected,
    executionStatus,
    effectiveKind,
    isMultiSelected,
    contentFormat,
    status,
    typeof nodeData.outputCapabilityId === 'string' ? nodeData.outputCapabilityId : undefined,
  );

  const loadingAspectRatio =
    materialType === 'video'
      ? 'video'
      : materialType === 'audio'
        ? 'audio'
        : materialType === 'text' || (materialType === 'image' && nodeData.origin === VIDEO_FRAME_CAPTURE_ORIGIN)
          ? 'auto'
          : 'square';

  const hasMaterial = hasNodeMaterial({
    nodeType: 'material',
    materialType,
    nodeKind: kind,
    content: content as string | undefined,
    generatedContent: generatedContent as string | undefined,
    previewUrl,
    isOffline: effectiveOffline,
  });
  const canExtractVideo = useMemo(
    () =>
      canExtractVideoFromTextNode({
        materialType,
        content: content as string | undefined,
        generatedContent: generatedContent as string | undefined,
        isOffline: effectiveOffline,
        executionStatus,
      }),
    [content, effectiveOffline, executionStatus, generatedContent, materialType],
  );

  const showFloatingPill = shouldShowNodeToolbar({
    hasMaterial,
    hovered: isHovered || pillMenuOpen,
    selected,
    isMultiSelected,
    allowEmpty: isEmptyImageNode || canExtractVideo || isEmptyMediaNode,
  });

  const { addToConversation } = useAddToConversation();

  // 文本节点提取素材：每次点击立即在右侧新建独立占位视频节点并执行，按钮纯触发、源文本节点零侵入
  const handleExtractVideo = useCallback(async () => {
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('extractVideo.noWorkspace'));
      return;
    }
    const detected = extractSocialVideoUrl(effectiveTextContent);
    if (!detected || !detected.url) {
      toast.error(t('extractVideo.noUrl'));
      return;
    }

    const store = useCanvasStore.getState();
    const textNode = store.nodes.find((n) => n.id === id);
    const provision = planVideoExtractionProvisioning({
      textNodeId: id,
      textPosition: textNode?.position ?? { x: 0, y: 0 },
      textNodeWidth: nodeWidth,
      parentGroupId: textNode?.parentId,
      sourceUrl: detected.url,
      label: t('extractVideo.nodeLabel'),
      runningMessage: t('extractVideo.running'),
      currentNodes: store.nodes,
      currentEdges: store.edges,
    });
    if (provision.mode === 'noop') return;

    const targetNodeId = provision.targetNodeId;
    const placeholderPosition = provision.addNodes[0]?.position;
    registerDerivedTask(VIDEO_EXTRACTION_ORIGIN, targetNodeId);
    try {
      const nodesToAdd = provision.addNodes.map((n) => ({
        ...n,
        data: { ...n.data, __workspaceId: workspaceId },
      }));
      applyCanvasInputMutation(
        {
          addNodes: nodesToAdd as any,
          addEdges: provision.addEdges,
          nodePatches: provision.nodePatches as any,
        },
        { undoStep: true },
      );
      selectTargetNode(targetNodeId, setNodes);

      const result = await extractVideoFromUrl(workspaceId, {
        nodeId: id,
        url: detected.url,
      });
      if (!isTargetActive(workspaceId, targetNodeId)) return;

      const extracted = result.body?.data;
      const hasCarouselImages = Array.isArray(extracted?.images) && extracted.images.length > 0;
      if (!result.ok || !extracted || (!extracted.mediaUrl && !hasCarouselImages)) {
        const message = result.body?.message || result.body?.error || t('extractVideo.toast.failed');
        const settlement = planVideoExtractionSettlement({
          targetNodeId,
          textNodeId: id,
          sourceUrl: detected.url,
          error: message,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const live = useCanvasStore.getState();
      const settlement = planVideoExtractionSettlement({
        targetNodeId,
        textNodeId: id,
        textPosition: textNode?.position ?? { x: 0, y: 0 },
        textNodeWidth: nodeWidth,
        placeholderPosition,
        parentGroupId: textNode?.parentId,
        sourceUrl: detected.url,
        videoResult: {
          mediaKind: extracted.mediaKind,
          videoPath: extracted.videoPath,
          mediaUrl: extracted.mediaUrl,
          previewUrl: extracted.previewUrl,
          relativePath: extracted.relativePath,
          relPath: extracted.relPath,
          sha256: extracted.sha256,
          assetId: extracted.assetId,
          sizeBytes: extracted.sizeBytes,
          mimeType: extracted.mimeType,
          title: extracted.title,
          duration: extracted.duration,
          coverUrl: extracted.coverUrl,
          images: extracted.images,
          audio: extracted.audio,
        },
        label: extracted.title || t('extractVideo.nodeLabel'),
        imageLabelPrefix: t('extractVideo.imageLabel'),
        audioLabel: t('extractVideo.audioLabel'),
        groupLabel: t('extractVideo.groupLabel'),
        currentNodes: live.nodes,
        currentEdges: live.edges,
      });
      const settledAddNodes = settlement.addNodes.map((n) => ({
        ...n,
        data: { ...n.data, __workspaceId: workspaceId },
      }));
      const settled = applyCanvasInputMutation({
        ...(settlement.removeNodeIds?.length ? { removeNodeIds: settlement.removeNodeIds } : {}),
        ...(settlement.removeEdgeIds?.length ? { removeEdgeIds: settlement.removeEdgeIds } : {}),
        ...(settledAddNodes.length ? { addNodes: settledAddNodes as any } : {}),
        ...(settlement.addEdges.length ? { addEdges: settlement.addEdges } : {}),
        ...(settlement.nodePatches.length ? { nodePatches: settlement.nodePatches as any } : {}),
      });
      if (settled.status === 'allowed' && settlement.targetNodeId !== targetNodeId) {
        selectTargetNode(settlement.targetNodeId, setNodes);
      }
    } catch (error) {
      if (!isTargetActive(workspaceId, targetNodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('extractVideo.toast.failed');
      const settlement = planVideoExtractionSettlement({
        targetNodeId,
        textNodeId: id,
        sourceUrl: detected.url,
        error: message,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_EXTRACTION_ORIGIN, targetNodeId);
    }
  }, [applyCanvasInputMutation, effectiveTextContent, id, isTargetActive, nodeWidth, setNodes, t]);

  // 视频内容拆解：点击瞬间新建独立下游表格节点（生成中），源视频节点零侵入。
  const handleDeconstructVideo = useCallback(() => {
    void deriveVideoTable({
      kind: 'deconstruct',
      workspaceId: resolvedWorkspaceId ?? '',
      sourceVideoNodeId: id,
      label,
      mediaUrl,
      previewUrl,
      nodeWidth,
      t,
      setNodes,
      getCurrentWorkspaceId: () => resolvedWorkspaceIdRef.current,
    });
  }, [id, label, mediaUrl, nodeWidth, previewUrl, resolvedWorkspaceId, setNodes, t]);

  // 视频做分镜表：点击瞬间新建独立下游分镜表节点（生成中），源视频节点零侵入。
  const handleStoryboardVideo = useCallback(() => {
    void deriveVideoTable({
      kind: 'storyboard',
      workspaceId: resolvedWorkspaceId ?? '',
      sourceVideoNodeId: id,
      label,
      mediaUrl,
      previewUrl,
      nodeWidth,
      t,
      setNodes,
      getCurrentWorkspaceId: () => resolvedWorkspaceIdRef.current,
    });
  }, [id, label, mediaUrl, nodeWidth, previewUrl, resolvedWorkspaceId, setNodes, t]);

  // 音频节点自身重试提取音频（就地在下游音频节点执行，源视频完全零侵入）
  const handleRetryAudioExtract = useCallback(async () => {
    if (isDerivedTaskActive(AUDIO_EXTRACT_ORIGIN, id)) return;
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('extractAudio.noWorkspace'));
      return;
    }
    let videoPath = '';
    const sourceNodeId = (nodeData as any).sourceVideoNodeId;
    if (sourceNodeId) {
      const store = useCanvasStore.getState();
      const sourceNode = store.nodes.find((n) => n.id === sourceNodeId);
      if (sourceNode?.data) {
        videoPath = resolveVideoAudioExtractPath(
          {
            realPath: (sourceNode.data as any).realPath,
            relativePath: (sourceNode.data as any).relativePath,
            mediaUrl: (sourceNode.data as any).mediaUrl,
            previewUrl: (sourceNode.data as any).previewUrl,
            workspaceId,
          },
          { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
        ) || '';
      }
    }
    if (!videoPath && typeof (nodeData as any).sourceVideoPath === 'string') {
      videoPath = (nodeData as any).sourceVideoPath;
    }
    if (!videoPath) {
      toast.error(t('extractAudio.noVideo'));
      return;
    }
    registerDerivedTask(AUDIO_EXTRACT_ORIGIN, id);
    updateNodeData({
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      executionProgressMessage: t('extractAudio.running'),
      status: 'generating',
      audioExtractActive: true,
    });
    try {
      const result = await extractAudioFromVideo(workspaceId, {
        nodeId: id,
        videoPath,
        title: label || t('extractAudio.nodeLabel'),
      });
      if (!isTargetActive(workspaceId, id)) return;
      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('extractAudio.toast.failed');
        const settlement = planAudioExtractSettlement({ targetNodeId: id, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }
      if (result.body.data.noAudioStream) {
        const message = t('extractAudio.toast.noAudioStream');
        const settlement = planAudioExtractSettlement({ targetNodeId: id, noAudioStream: true, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.warning(message);
        return;
      }
      const settlement = planAudioExtractSettlement({
        targetNodeId: id,
        label: result.body.data.title || label || t('extractAudio.nodeLabel'),
        extractResult: {
          audioPath: result.body.data.audioPath,
          mediaUrl: result.body.data.mediaUrl,
          previewUrl: result.body.data.previewUrl,
          relativePath: result.body.data.relativePath,
          relPath: result.body.data.relPath,
          sha256: result.body.data.sha256,
          assetId: result.body.data.assetId,
          sizeBytes: result.body.data.sizeBytes,
          mimeType: result.body.data.mimeType,
          duration: result.body.data.duration,
          format: result.body.data.format,
          title: result.body.data.title,
        },
      });
      setFailedPreviewUrl(null);
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (err) {
      if (!isTargetActive(workspaceId, id)) return;
      const message = err instanceof Error && err.message ? err.message : t('extractAudio.toast.failed');
      const settlement = planAudioExtractSettlement({ targetNodeId: id, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(AUDIO_EXTRACT_ORIGIN, id);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, nodeData, t, updateNodeData]);

  // 视频提取音频：每次点击立即在右侧新建独立下游音频节点（running），按钮纯触发、源视频节点零侵入
  const handleExtractAudio = useCallback(async () => {
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('extractAudio.noWorkspace'));
      return;
    }
    const videoPath = resolveVideoAudioExtractPath(
      {
        realPath: nodeData.realPath,
        relativePath: nodeData.relativePath,
        mediaUrl,
        previewUrl,
        workspaceId,
      },
      { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
    );
    if (!videoPath) {
      toast.error(t('extractAudio.noVideo'));
      return;
    }

    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === id);
    const audioLabel = label ? `${label} 原声` : t('extractAudio.nodeLabel');
    const provision = planAudioExtractProvisioning({
      videoNodeId: id,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      label: audioLabel,
      runningMessage: t('extractAudio.running'),
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (nodeId) => isDerivedTaskActive(AUDIO_EXTRACT_ORIGIN, nodeId),
    });

    if (provision.mode === 'noop') {
      return;
    }

    const targetNodeId = provision.targetNodeId;
    registerDerivedTask(AUDIO_EXTRACT_ORIGIN, targetNodeId);
    try {
      const nodesToAdd = attachVideoSourceToNodes(provision.addNodes, videoPath, workspaceId);
      applyCanvasInputMutation(
        {
          addNodes: nodesToAdd as any,
          addEdges: provision.addEdges as any,
          nodePatches: provision.nodePatches as any,
        },
        { undoStep: true },
      );

      selectTargetNode(targetNodeId, setNodes);

      const result = await extractAudioFromVideo(workspaceId, {
        nodeId: id,
        videoPath,
        title: audioLabel,
      });
      if (!isTargetActive(workspaceId, targetNodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('extractAudio.toast.failed');
        const settlement = planAudioExtractSettlement({
          targetNodeId,
          error: message,
        });
        applyCanvasInputMutation({
          nodePatches: settlement.nodePatches as any,
        });
        toast.error(message);
        return;
      }

      if (result.body.data.noAudioStream) {
        const message = t('extractAudio.toast.noAudioStream');
        const settlement = planAudioExtractSettlement({
          targetNodeId,
          noAudioStream: true,
          error: message,
        });
        applyCanvasInputMutation({
          nodePatches: settlement.nodePatches as any,
        });
        toast.warning(message);
        return;
      }

      const settlement = planAudioExtractSettlement({
        targetNodeId,
        label: result.body.data.title || audioLabel,
        extractResult: {
          audioPath: result.body.data.audioPath,
          mediaUrl: result.body.data.mediaUrl,
          previewUrl: result.body.data.previewUrl,
          relativePath: result.body.data.relativePath,
          relPath: result.body.data.relPath,
          sha256: result.body.data.sha256,
          assetId: result.body.data.assetId,
          sizeBytes: result.body.data.sizeBytes,
          mimeType: result.body.data.mimeType,
          duration: result.body.data.duration,
          format: result.body.data.format,
          title: result.body.data.title,
        },
      });

      applyCanvasInputMutation({
        nodePatches: settlement.nodePatches as any,
      });
    } catch (error) {
      if (!isTargetActive(workspaceId, targetNodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('extractAudio.toast.failed');
      const settlement = planAudioExtractSettlement({
        targetNodeId,
        error: message,
      });
      applyCanvasInputMutation({
        nodePatches: settlement.nodePatches as any,
      });
      toast.error(message);
    } finally {
      releaseDerivedTask(AUDIO_EXTRACT_ORIGIN, targetNodeId);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, mediaUrl, nodeData.realPath, nodeData.relativePath, nodeWidth, previewUrl, setNodes, t]);

  // 视频深度视频：每次点击新建独立下游深度图视频节点（running），按钮纯触发、源视频节点零侵入
  const handleDepthVideo = useCallback(async (options?: VideoDepthOptions) => {
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('depthVideo.noWorkspace'));
      return;
    }
    const videoPath = resolveVideoAudioExtractPath(
      {
        realPath: nodeData.realPath,
        relativePath: nodeData.relativePath,
        mediaUrl,
        previewUrl,
        workspaceId,
      },
      { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
    );
    if (!videoPath) {
      toast.error(t('depthVideo.noVideo'));
      return;
    }

    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === id);
    const depthLabel = label ? `${label} ${t('depthVideo.nodeLabel')}` : t('depthVideo.nodeLabel');
    const provision = planVideoDepthProvisioning({
      videoNodeId: id,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      label: depthLabel,
      runningMessage: t('depthVideo.running'),
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.invert !== undefined ? { invert: options.invert } : {}),
      ...(options?.sideBySide !== undefined ? { sideBySide: options.sideBySide } : {}),
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (nodeId) => isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, nodeId),
    });

    if (provision.mode === 'noop') {
      return;
    }

    const targetNodeId = provision.targetNodeId;
    registerDerivedTask(VIDEO_DEPTH_ORIGIN, targetNodeId);
    try {
      const nodesToAdd = attachVideoSourceToNodes(provision.addNodes, videoPath, workspaceId);
      applyCanvasInputMutation(
        {
          addNodes: nodesToAdd as any,
          addEdges: provision.addEdges as any,
          nodePatches: provision.nodePatches as any,
        },
        { undoStep: true },
      );

      selectTargetNode(targetNodeId, setNodes);

      const result = await convertVideoToDepth(workspaceId, {
        nodeId: id,
        videoPath,
        title: depthLabel,
        ...(options?.mode ? { mode: options.mode } : {}),
        ...(options?.invert !== undefined ? { invert: options.invert } : {}),
        ...(options?.sideBySide !== undefined ? { sideBySide: options.sideBySide } : {}),
      });
      if (!isTargetActive(workspaceId, targetNodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('depthVideo.toast.failed');
        const settlement = planVideoDepthSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoDepthSettlement({
        targetNodeId,
        label: depthLabel,
        depthResult: {
          depthPath: result.body.data.depthPath,
          mediaUrl: result.body.data.mediaUrl,
          previewUrl: result.body.data.previewUrl,
          relativePath: result.body.data.relativePath,
          relPath: result.body.data.relPath,
          sha256: result.body.data.sha256,
          assetId: result.body.data.assetId,
          sizeBytes: result.body.data.sizeBytes,
          mimeType: result.body.data.mimeType,
          title: result.body.data.title || depthLabel,
        },
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, targetNodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('depthVideo.toast.failed');
      const settlement = planVideoDepthSettlement({ targetNodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_DEPTH_ORIGIN, targetNodeId);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, mediaUrl, nodeData.realPath, nodeData.relativePath, nodeWidth, previewUrl, setNodes, t]);

  // 视频片段截图：每次点击在右侧新建独立导入图片节点（建立非执行溯源连线），源视频节点零侵入
  const handleCaptureFrame = useCallback(async (mode: VideoFrameCaptureMode) => {
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('captureFrame.noWorkspace'));
      return;
    }
    const videoPath = resolveVideoFrameCapturePath(
      {
        realPath: nodeData.realPath,
        relativePath: nodeData.relativePath,
        mediaUrl,
        previewUrl,
        workspaceId,
      },
      { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
    );
    if (!videoPath) {
      toast.error(t('captureFrame.noVideo'));
      return;
    }

    const rawCurrentTime = mode === 'current' ? videoElRef.current?.currentTime : undefined;
    const timeSeconds = typeof rawCurrentTime === 'number' && Number.isFinite(rawCurrentTime) && rawCurrentTime >= 0
      ? rawCurrentTime
      : (mode === 'current' ? 0 : undefined);

    const frameLabel = buildCaptureFrameNodeLabel({
      videoLabel: label,
      mode,
      timeSeconds,
      labels: {
        current: t('captureFrame.nodeLabel.current'),
        first: t('captureFrame.nodeLabel.first'),
        last: t('captureFrame.nodeLabel.last'),
      },
    });

    const aspectWidth =
      (videoElRef.current?.videoWidth && videoElRef.current.videoWidth > 0 ? videoElRef.current.videoWidth : undefined)
      ?? nodeData.dimensions?.width;
    const aspectHeight =
      (videoElRef.current?.videoHeight && videoElRef.current.videoHeight > 0 ? videoElRef.current.videoHeight : undefined)
      ?? nodeData.dimensions?.height;

    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === id);
    const provision = planVideoFrameCaptureProvisioning({
      videoNodeId: id,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      mode,
      timeSeconds,
      label: frameLabel,
      runningMessage: t('captureFrame.running'),
      sourceVideoPath: videoPath,
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
    });

    const targetNodeId = provision.targetNodeId;
    registerDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, targetNodeId);
    try {
      const nodesToAdd = provision.addNodes.map((n) => ({
        ...n,
        data: { ...n.data, __workspaceId: workspaceId },
      }));
      const applied = applyCanvasInputMutation(
        {
          addNodes: nodesToAdd as any,
          addEdges: provision.addEdges as any,
          nodePatches: provision.nodePatches as any,
        },
        { undoStep: true },
      );
      if (applied.status !== 'allowed') {
        toast.error(t('captureFrame.toast.failed'));
        return;
      }
      selectTargetNode(targetNodeId, setNodes);

      const result = await captureVideoFrame(workspaceId, {
        nodeId: id,
        videoPath,
        mode,
        ...(timeSeconds !== undefined ? { timeSeconds } : {}),
        title: frameLabel,
      });
      if (!isTargetActive(workspaceId, targetNodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('captureFrame.toast.failed');
        const settlement = planVideoFrameCaptureSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const d = result.body.data;
      const settlement = planVideoFrameCaptureSettlement({
        targetNodeId,
        label: frameLabel,
        captureResult: {
          imagePath: d.imagePath,
          mediaUrl: d.mediaUrl,
          previewUrl: d.previewUrl,
          relativePath: d.relativePath,
          relPath: d.relPath,
          sha256: d.sha256,
          assetId: d.assetId,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          width: d.width,
          height: d.height,
          mode: d.mode,
          timeSeconds: d.timeSeconds,
          title: d.title || frameLabel,
        },
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, targetNodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('captureFrame.toast.failed');
      const settlement = planVideoFrameCaptureSettlement({ targetNodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, targetNodeId);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, mediaUrl, nodeData.dimensions?.height, nodeData.dimensions?.width, nodeData.realPath, nodeData.relativePath, nodeWidth, previewUrl, setNodes, t]);

  const handleAddToConversation = useCallback(() => {
    const payload = buildConversationPayloadFromMaterialNodeData(
      id,
      data as Record<string, unknown>,
      { materialType, label, previewUrl },
    );
    if (payload) addToConversation(payload);
  }, [addToConversation, data, id, label, materialType, previewUrl]);

  const handleSaveFile = useCallback(async () => {
    if (savingFileRef.current) return;
    const spec = buildMaterialNodeSaveSpec({
      materialType,
      contentFormat,
      label,
      originalName: typeof nodeData.originalName === 'string' ? nodeData.originalName : undefined,
      previewUrl,
      mediaUrl,
      relativePath: nodeData.relativePath,
      realPath: nodeData.realPath,
      textContent: effectiveTextContent,
      documentText: typeof nodeData.documentText === 'string' ? nodeData.documentText : undefined,
      mimeType: nodeData.mimeType,
    });
    if (!spec) {
      toast.warning(t('nodeFile.noContent'));
      return;
    }
    savingFileRef.current = true;
    setIsSavingFile(true);
    try {
      const result = spec.kind === 'text'
        ? await saveTextToLocal(spec.text, {
            rawName: spec.filename,
            fallbackStem: spec.fallbackStem,
            fallbackExt: spec.fallbackExt,
            mimeType: spec.mediaType,
          })
        : await saveUrlToLocal({
            url: spec.url,
            filename: spec.filename,
            fallbackStem: spec.fallbackStem,
            fallbackExt: spec.fallbackExt,
            mediaType: spec.mediaType,
          });
      if (result.status === 'saved') {
        toast.success(t('nodeFile.saved'));
      }
    } catch {
      toast.error(t('nodeFile.saveFailed'));
    } finally {
      savingFileRef.current = false;
      setIsSavingFile(false);
    }
  }, [
    contentFormat,
    effectiveTextContent,
    label,
    materialType,
    mediaUrl,
    nodeData.documentText,
    nodeData.mimeType,
    nodeData.originalName,
    nodeData.realPath,
    nodeData.relativePath,
    previewUrl,
    t,
  ]);

  const saveFilePillAction: FloatingPillAction = useMemo(() => ({
    key: 'save-file',
    icon: Download,
    section: 'secondary',
    disabled: isSavingFile,
    title: isSavingFile ? t('pill.saving') : t('pill.save'),
    onClick: (event) => {
      event.stopPropagation();
      void handleSaveFile();
    },
  }), [handleSaveFile, isSavingFile, t]);

  const chatPillAction: FloatingPillAction = useMemo(() => ({
    key: 'add-to-conversation',
    icon: MessageSquarePlus,
    section: 'secondary',
    title: t('pill.addToConversation'),
    onClick: (event) => {
      event.stopPropagation();
      handleAddToConversation();
    },
  }), [handleAddToConversation, t]);

  const handleReplaceMedia = useCallback(() => {
    void resourcePicker.fillImportNode();
  }, [resourcePicker]);

  const imageTools = useImageNodeTools({
    nodeId: id,
    materialType,
    kind,
    workspaceId: resolvedWorkspaceId,
    previewUrl,
    label,
    isGenerating,
    isOffline: effectiveOffline,
    onReplace: handleReplaceMedia,
    saveFileAction: saveFilePillAction,
    chatAction: chatPillAction,
  });

  const isImageInlineMigrated = materialType === 'image' && isMigratedInlineImageToolMode(imageTools.mode);
  const hasImageInlineSlots =
    materialType === 'image'
    && (
      isImageInlineMigrated
      || Boolean(
        imageTools.inlineHostSlots.topBarContent
        || imageTools.inlineHostSlots.overlayContent
        || imageTools.inlineHostSlots.bottomPanelContent,
      )
    );

  const handleOpenAudioLipSync = useCallback(() => {
    setAudioLipSyncOpen(true);
  }, []);

  const audioTools = useAudioNodeTools({
    nodeId: id,
    materialType,
    nodeData,
    workspaceId: resolvedWorkspaceId,
    getCurrentWorkspaceId: () => resolvedWorkspaceIdRef.current,
    catalog: resolvedCatalog,
    mediaUrl,
    previewUrl,
    label,
    nodeWidth,
    executionStatus,
    status,
    isOffline: effectiveOffline,
    isGenerating,
    saveFileAction: saveFilePillAction,
    chatAction: chatPillAction,
    onOpenLipSync: handleOpenAudioLipSync,
    applyCanvasInputMutation,
    setNodes,
  });

  const allowVideoToolbarTools = useMemo(
    () => materialType === 'video' && canRunVideoDeconstruct({
      materialType,
      executionStatus,
      isOffline: effectiveOffline,
      realPath: nodeData.realPath,
      relativePath: nodeData.relativePath,
      mediaUrl,
      previewUrl,
    }),
    [effectiveOffline, executionStatus, materialType, mediaUrl, nodeData.realPath, nodeData.relativePath, previewUrl],
  );

  const handleOpenVideoPreview = useCallback(() => {
    setVideoPreviewOpen(true);
  }, []);

  const handleOpenVideoCustomize = useCallback(() => {
    setVideoCustomizeOpen(true);
  }, []);

  const handleOpenClipTrim = useCallback(() => {
    setActiveVideoInlineTool((prev) => (prev?.kind === 'trim' ? null : { kind: 'trim' }));
  }, []);

  const handleSeekVideoPreview = useCallback((seconds: number) => {
    const el = videoElRef.current;
    if (!el || !Number.isFinite(seconds)) return;
    try {
      el.currentTime = Math.max(0, Math.min(seconds, Number.isFinite(el.duration) && el.duration > 0 ? el.duration : seconds));
    } catch (error) {
      console.debug?.('[video-trim] preview seek skipped', error instanceof Error ? error.name : 'unknown');
    }
  }, []);

  const videoTrimAction = useVideoTrimAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    trimStartSeconds: (nodeData as Record<string, unknown>).trimStartSeconds as number | undefined,
    trimEndSeconds: (nodeData as Record<string, unknown>).trimEndSeconds as number | undefined,
    trimKeepAudio: (nodeData as Record<string, unknown>).trimKeepAudio as boolean | undefined,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoCropAction = useVideoCropAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    cropRect: (nodeData as Record<string, unknown>).cropRect as CropNormalizedRect | undefined,
    cropKeepAudio: (nodeData as Record<string, unknown>).cropKeepAudio as boolean | undefined,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    videoRef: videoElRef,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const handleOpenVideoCrop = useCallback(() => {
    if (activeVideoInlineTool?.kind === 'crop') {
      setActiveVideoInlineTool(null);
      return;
    }
    videoCropAction.syncLiveDims();
    videoCropAction.resetDraft();
    setActiveVideoInlineTool({ kind: 'crop' });
  }, [activeVideoInlineTool?.kind, videoCropAction]);

  const videoCleanAction = useVideoCleanRegionAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    savedMode: (nodeData as Record<string, unknown>).subtitleRemoveMode as SubtitleRemoveMode | undefined,
    savedMethod: (nodeData as Record<string, unknown>).subtitleRemoveMethod as SubtitleCleanMethod | undefined,
    savedRegions: (nodeData as Record<string, unknown>).subtitleRemoveRegions as CleanRegionBox[] | undefined,
    savedKeepAudio: (nodeData as Record<string, unknown>).subtitleRemoveKeepAudio as boolean | undefined,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    videoRef: videoElRef,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoSeparateAction = useVideoSeparateAvAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    savedMode: (nodeData as Record<string, unknown>).separateAvMode as SeparateAvMode | undefined,
    savedFormat: (nodeData as Record<string, unknown>).separateAvFormat as SeparateAvAudioFormat | undefined,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    origin: nodeData.origin as string | undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoReversePromptAction = useVideoReversePromptAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    savedIdentityMode: normalizeVideoReversePromptIdentityMode((nodeData as Record<string, unknown>).reversePromptIdentityMode) ?? undefined,
    savedProductOrPropSwap: (nodeData as Record<string, unknown>).reversePromptProductSwap as string | undefined,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    getCanvasWorkspaceId: getLiveWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoTranscribeAction = useVideoTranscribeAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceVideoNodeId: (nodeData as Record<string, unknown>).sourceVideoNodeId as string | undefined,
    sourceVideoPath: (nodeData as Record<string, unknown>).sourceVideoPath as string | undefined,
    transcribeFormat: (nodeData as Record<string, unknown>).transcribeFormat,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    getCanvasWorkspaceId: getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoBreakdownAction = useVideoBreakdownAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current,
    getCanvasWorkspaceId: getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoReshootAction = useVideoReshootAction({
    nodeId: id,
    label,
    nodeWidth,
    durationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : 10,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    catalog: resolvedCatalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    onDone: () => setActiveVideoInlineTool(null),
    t,
  });

  const handleOpenClipReshoot = useCallback(() => {
    setActiveVideoInlineTool((prev) => (prev?.kind === 'reshoot' ? null : { kind: 'reshoot' }));
  }, []);

  const videoSmartExtendAction = useVideoSmartExtendAction({
    nodeId: id,
    label,
    nodeWidth,
    durationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : 10,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    catalog: resolvedCatalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    onDone: () => setActiveVideoInlineTool(null),
    t,
  });

  const handleOpenSmartExtend = useCallback(() => {
    setActiveVideoInlineTool((prev) => (prev?.kind === 'smart-extend' ? null : { kind: 'smart-extend' }));
  }, []);

  const videoElementReplaceAction = useVideoElementReplaceAction({
    open: videoElementReplaceOpen,
    nodeId: id,
    label,
    nodeWidth,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    catalog: resolvedCatalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });

  const videoCreativeIntroAction = useVideoCreativeIntroAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    catalog: resolvedCatalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    onSuccessClose: () => setVideoCreativeIntroOpen(false),
    t,
  });
  const videoUpscaleAction = useVideoUpscaleAction({
    nodeId: id,
    label,
    nodeWidth,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    catalog: resolvedCatalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const videoMattingAction = useVideoMattingAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    savedDraft: (nodeData as Record<string, unknown>).mattingDraft as Partial<VideoMattingDraft> | undefined,
    sourceVideoNodeId:
      typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : undefined,
    sourceVideoPath:
      typeof nodeData.sourceVideoPath === 'string' ? nodeData.sourceVideoPath : undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const videoRetimeAction = useVideoRetimeAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    retrySourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).sourceVideoDuration === 'number'
        ? ((nodeData as Record<string, unknown>).sourceVideoDuration as number)
        : undefined,
    savedDraft: (nodeData as Record<string, unknown>).retimeDraft as Partial<VideoRetimeDraft> | undefined,
    sourceVideoNodeId:
      typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : undefined,
    sourceVideoPath:
      typeof nodeData.sourceVideoPath === 'string' ? nodeData.sourceVideoPath : undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const videoMergeAction = useVideoMergeAction({
    nodeId: id,
    label,
    savedDraft: (nodeData as Record<string, unknown>).mergeDraft as Partial<VideoMergeDraft> | undefined,
    sourceVideoNodeIds: Array.isArray((nodeData as Record<string, unknown>).sourceVideoNodeIds)
      ? ((nodeData as Record<string, unknown>).sourceVideoNodeIds as string[])
      : undefined,
    sourceVideoPaths: Array.isArray((nodeData as Record<string, unknown>).sourceVideoPaths)
      ? ((nodeData as Record<string, unknown>).sourceVideoPaths as string[])
      : undefined,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const videoCompareAction = useVideoCompareAction({
    nodeId: id,
    label,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    retrySourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).sourceVideoDuration === 'number'
        ? ((nodeData as Record<string, unknown>).sourceVideoDuration as number)
        : undefined,
    savedDraft: (nodeData as Record<string, unknown>).compareDraft as Partial<VideoCompareDraft> | undefined,
    sourceVideoNodeIds: Array.isArray((nodeData as Record<string, unknown>).sourceVideoNodeIds)
      ? ((nodeData as Record<string, unknown>).sourceVideoNodeIds as string[])
      : undefined,
    sourceVideoPaths: Array.isArray((nodeData as Record<string, unknown>).sourceVideoPaths)
      ? ((nodeData as Record<string, unknown>).sourceVideoPaths as string[])
      : undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const imageSlideshowAction = useImageSlideshowAction({
    nodeId: id,
    label,
    savedDraft: (nodeData as Record<string, unknown>).slideshowDraft as Partial<ImageSlideshowDraft> | undefined,
    sourceImageNodeIds: Array.isArray((nodeData as Record<string, unknown>).sourceImageNodeIds)
      ? ((nodeData as Record<string, unknown>).sourceImageNodeIds as string[])
      : undefined,
    sourceImagePaths: Array.isArray((nodeData as Record<string, unknown>).sourceImagePaths)
      ? ((nodeData as Record<string, unknown>).sourceImagePaths as string[])
      : undefined,
    sourceAudioNodeId:
      typeof (nodeData as Record<string, unknown>).sourceAudioNodeId === 'string'
        ? ((nodeData as Record<string, unknown>).sourceAudioNodeId as string)
        : undefined,
    sourceAudioPath:
      typeof (nodeData as Record<string, unknown>).sourceAudioPath === 'string'
        ? ((nodeData as Record<string, unknown>).sourceAudioPath as string)
        : undefined,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  useEffect(() => {
    setSlowmoCompareOpen(false);
  }, [resolvedWorkspaceId]);
  const videoSceneSplitAction = useVideoSceneSplitAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    sourceVideoNodeId:
      typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : undefined,
    sourceVideoPath:
      typeof nodeData.sourceVideoPath === 'string' ? nodeData.sourceVideoPath : undefined,
    savedSegment: (nodeData as Record<string, unknown>).sceneSplitSegment as Partial<SceneSplitSavedSegment> | undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const videoDubbingAction = useVideoDubbingAction({
    nodeId: id,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath: nodeData.realPath,
    relativePath: nodeData.relativePath,
    sourceDurationSeconds:
      typeof (nodeData as Record<string, unknown>).duration === 'number'
        ? ((nodeData as Record<string, unknown>).duration as number)
        : undefined,
    savedParams: (nodeData as Record<string, unknown>).dubbingParams as Partial<DubbingSavedParams> | undefined,
    sourceVideoNodeId:
      typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : undefined,
    sourceVideoPath:
      typeof nodeData.sourceVideoPath === 'string' ? nodeData.sourceVideoPath : undefined,
    aspectWidth: nodeData.dimensions?.width,
    aspectHeight: nodeData.dimensions?.height,
    catalog: resolvedCatalog,
    getWorkspaceId: () => resolvedWorkspaceIdRef.current ?? null,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => selectTargetNode(targetNodeId, setNodes),
    t,
  });
  const handleOpenRemoveSubtitle = useCallback((mode: SubtitleRemoveMode) => {
    const nextKind = mode === 'auto' ? 'subtitle-auto' : 'subtitle-box';
    if (activeVideoInlineTool?.kind === nextKind) {
      setActiveVideoInlineTool(null);
      return;
    }
    videoCleanAction.syncLiveDims();
    videoCleanAction.resetDraft();
    setActiveVideoInlineTool({ kind: nextKind });
  }, [activeVideoInlineTool?.kind, videoCleanAction]);

  const {
    pinnedTools: pinnedVideoTools,
    savePinned: savePinnedVideoTools,
    videoPillActions,
  } = useVideoNodeTools({
    enabled: allowVideoToolbarTools,
    t,
    onDeconstructVideo: () => { void handleDeconstructVideo(); },
    onStoryboardVideo: () => { void handleStoryboardVideo(); },
    onExtractAudio: () => { void handleExtractAudio(); },
    onDepthVideo: () => setVideoDepthOpen(true),
    onCaptureFrame: (mode) => { void handleCaptureFrame(mode); },
    onClipTrim: handleOpenClipTrim,
    onVideoCrop: handleOpenVideoCrop,
    onRemoveSubtitle: handleOpenRemoveSubtitle,
    onSeparateAv: (mode) => { void videoSeparateAction.runSeparate(mode); },
    onReversePrompt: () => setVideoReversePromptOpen(true),
    onFrameBreakdown: () => setVideoBreakdownOpen(true),
    onClipReshoot: handleOpenClipReshoot,
    onSmartExtend: handleOpenSmartExtend,
    onElementReplace: () => setVideoElementReplaceOpen(true),
    onCreativeIntro: () => setVideoCreativeIntroOpen(true),
    onHdUpscale: () => setVideoUpscaleOpen(true),
    onSmartMatting: () => setActiveVideoInlineTool((prev) => (prev?.kind === 'matting' ? null : { kind: 'matting' })),
    onMultilingualDub: () => setVideoDubbingOpen(true),
    onVideoRetime: () => setVideoRetimeOpen(true),
    onVideoSceneSplit: () => setVideoSceneSplitOpen(true),
    onVideoTranscribe: (format) => { void videoTranscribeAction.runTranscribe(format); },
    onVideoCompareSlowmo: () => {
      if (!videoCompareAction.resolveSelfLocalPath()) {
        toast.warning(t('videoCompare.noLocalVideo'));
        return;
      }
      setSlowmoCompareOpen(true);
    },
    onOpenPreview: handleOpenVideoPreview,
    onOpenCustomize: handleOpenVideoCustomize,
    saveFileAction: saveFilePillAction,
    chatAction: chatPillAction,
  });

  const pillActions: FloatingPillAction[] = useMemo(() => {
    if (isEmptyImageNode) {
      return [
        {
          key: 'import-image',
          label: t('pill.importImage'),
          icon: Upload,
          section: 'primary',
          title: t('pill.importImage'),
          onClick: (event) => {
            event.stopPropagation();
            resourcePicker.fillImportNode();
          },
        },
      ];
    }

    if (isEmptyMediaNode) {
      const actionKey = materialType === 'video'
        ? EMPTY_VIDEO_PILL_ACTION_ID
        : EMPTY_AUDIO_PILL_ACTION_ID;
      const labelText = materialType === 'video'
        ? t('pill.importVideo')
        : t('pill.importAudio');
      return [
        {
          key: actionKey,
          label: labelText,
          icon: Upload,
          section: 'primary',
          title: labelText,
          onClick: (event) => {
            event.stopPropagation();
            void resourcePicker.fillImportNode();
          },
        },
      ];
    }

    const saveFileAction = saveFilePillAction;
    const chat = chatPillAction;

    if (materialType === 'text' && canExtractVideo) {
      return [
        {
          key: 'extract-video',
          label: t('pill.extractVideo'),
          icon: Layers,
          section: 'primary',
          title: t('pill.extractVideo'),
          onClick: (event) => {
            event.stopPropagation();
            void handleExtractVideo();
          },
        },
        saveFileAction,
        chat,
      ];
    }

    if (materialType === 'text') {
      return [
        {
          key: 'edit',
          label: t('pill.edit'),
          icon: FileEdit,
          section: 'primary',
          title: t('pill.edit'),
          onClick: (event) => {
            event.stopPropagation();
            handleOpenTextStage();
          },
        },
        {
          key: 'copy',
          label: copied ? t('pill.copied') : t('pill.copy'),
          icon: copied ? Check : Copy,
          section: 'secondary',
          title: t('pill.copy'),
          onClick: (event) => {
            event.stopPropagation();
            handleCopyText();
          },
        },
        {
          key: 'split',
          label: t('pill.split'),
          icon: Layers,
          section: 'secondary',
          title: t('pill.split'),
          onClick: (event) => {
            event.stopPropagation();
            handleSplitText();
          },
        },
        saveFileAction,
        chat,
      ];
    }

    if (materialType === 'audio') {
      return audioTools.pillActions;
    }

    if (materialType === 'video') {
      return videoPillActions;
    }

    if (materialType === 'image') {
      return imageTools.pillActions;
    }

    return [saveFileAction, chat];
  }, [
    audioTools.pillActions,
    canExtractVideo,
    chatPillAction,
    copied,
    executionStatus,
    handleCopyText,
    handleExtractVideo,
    handleOpenTextStage,
    handleSplitText,
    imageTools.pillActions,
    isEmptyImageNode,
    isEmptyMediaNode,
    isGenerating,
    effectiveOffline,
    isSavingFile,
    kind,
    materialType,
    mediaAssets,
    mediaUrl,
    nodeData.audioPath,
    nodeData.filePath,
    nodeData.realPath,
    nodeData.relativePath,
    previewUrl,
    resourcePicker,
    saveFilePillAction,
    t,
    videoPillActions,
  ]);

  const showReplaceButton =
    !isGenerating &&
    materialType !== 'text' &&
    !effectiveOffline &&
    Boolean(previewUrl) &&
    (isHovered || selected) &&
    !isMultiSelected;

  // 多模态容量与降级判定（生成型节点 + 上游图片超过当前模型 max）
  const upstreams = useUpstreamMedia(id);
  const isDegraded = useMemo(() => {
    if (kind !== 'generate') return false;
    const modelId = (typeof nodeData.params?.model === 'string' && nodeData.params.model.trim())
      ? nodeData.params.model.trim()
      : (catalog?.defaults?.[materialType] ?? '');
    const modelCap = resolveModelInputCapability(modelId, catalog);
    const max = modelCap?.referenceImages?.max;
    if (typeof max !== 'number') return false;
    const imageCount = upstreams.filter(
      (u) => u.materialType === 'image' || (!u.materialType && u.hasMedia),
    ).length;
    return imageCount > max;
  }, [catalog, kind, materialType, nodeData.params?.model, upstreams]);

  const degradedWarning = useMemo(() => {
    if (!isDegraded) return undefined;
    const modelId = (typeof nodeData.params?.model === 'string' && nodeData.params.model.trim())
      ? nodeData.params.model.trim()
      : (catalog?.defaults?.[materialType] ?? '');
    const modelCap = resolveModelInputCapability(modelId, catalog);
    const max = modelCap?.referenceImages?.max;
    return t('model.compatibility.degradedWarning').replace('{max}', String(max ?? ''));
  }, [catalog, isDegraded, materialType, nodeData.params?.model, t]);

  const textBusy =
    generationStatus === 'pending' ||
    generationStatus === 'generating' ||
    generationStatus === 'failed';

  // 检查是否有上游表格或文本连线输入
  const upstreamTableOrText = useMemo(() => {
    return upstreams.find(
      (u) => ((u.materialType as string) === 'table' || u.materialType === 'text') && (u.hasMedia || Boolean(u.textContent)),
    );
  }, [upstreams]);

  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const val = e.target.value;
      const trimmed = val.trim();
      if (trimmed) {
        updateNodeData({
          content: val,
          status: 'ready',
          nodeKind: 'import',
          selectedTool: 'text-editor',
          prompt: undefined,
          generatedContent: undefined,
        });
        return;
      }
      updateNodeData({
        content: '',
        status: 'empty',
        nodeKind: 'generate',
        generatedContent: undefined,
      });
    },
    [updateNodeData],
  );

  const handleTextPaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (textEditing) return;
      if ((e.clipboardData?.files?.length ?? 0) > 0) return;
      if (e.clipboardData?.getData(CANVAS_CLIPBOARD_MIME)) return;
      const pasted = e.clipboardData?.getData('text');
      if (!pasted) return;
      e.preventDefault();
      e.stopPropagation();

      const trimmed = pasted.trim();
      if (trimmed) {
        updateNodeData({
          content: pasted,
          status: 'ready',
          nodeKind: 'import',
          selectedTool: 'text-editor',
          prompt: undefined,
          generatedContent: undefined,
        });
      } else {
        updateNodeData({
          content: '',
          status: 'empty',
          nodeKind: 'generate',
          generatedContent: undefined,
        });
      }
      setTextEditing(true);
    },
    [textEditing, updateNodeData],
  );

  const textBody =
    effectiveTextContent || textEditing ? (
      <textarea
        className={`wf-material-node__text-editor nowheel${textEditing ? ' nodrag' : ''}`}
        readOnly={!textEditing}
        value={effectiveTextContent}
        placeholder={t('node.textPlaceholder')}
        autoFocus={textEditing}
        onMouseDown={(e) => {
          if (!textEditing) e.preventDefault();
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          handleOpenTextStage();
        }}
        onFocus={() => setTextEditing(true)}
        onBlur={() => setTextEditing(false)}
        onChange={handleTextChange}
      />
    ) : upstreamTableOrText ? (
      <div className="wf-node-empty wf-node-empty--text nodrag" style={{ padding: '20px 16px', boxSizing: 'border-box' }}>
        <div className="wf-node-empty__icon-box">
          <FileSpreadsheet size={32} strokeWidth={1.75} className="wf-node-empty__icon" style={{ color: 'var(--dsw-alias-brand-primary, #C8F135)' }} />
        </div>
        <div className="wf-node-empty__try-label" style={{ color: 'var(--dsw-alias-brand-primary, #C8F135)', fontWeight: 600, fontSize: '12px' }}>
          {(upstreamTableOrText.materialType as string) === 'table'
            ? `已关联表格输入: ${upstreamTableOrText.label || '表格'}`
            : `已关联文本输入: ${upstreamTableOrText.label || '文本'}`}
        </div>
        <div style={{ fontSize: '11px', color: 'var(--wb-text-muted)', textAlign: 'center', marginTop: 4, lineHeight: 1.4 }}>
          在下方底栏输入生成要求（可选），或直接点击生成执行
        </div>
        <div
          className="wf-node-empty__actions"
          style={{ marginTop: 12 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="wf-node-empty__pill-btn"
            onClick={() => setTextEditing(true)}
          >
            <span>手动改写内容</span>
          </button>
        </div>
      </div>
    ) : (
      <NodeEmptyState
        materialType="text"
        onStartEdit={() => setTextEditing(true)}
        onApplyPreset={handleApplyPreset}
      />
    );

  // 深度视频节点失败后重试：就地重跑深度转换，绝不落到普通视频生成
  const handleRetryDepthVideo = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, id)) return;
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('depthVideo.noWorkspace'));
      return;
    }
    const sourceNodeId = typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : '';
    // 先按当前源节点实时解析（用户可能已替换/重链源视频），失败再退回建节点时的快照路径。
    let videoPath = '';
    if (sourceNodeId) {
      const source = useCanvasStore.getState().nodes.find((n) => n.id === sourceNodeId);
      if (source?.data) {
        const sourceData = source.data as Record<string, unknown>;
        videoPath = resolveVideoAudioExtractPath(
          {
            realPath: typeof sourceData.realPath === 'string' ? sourceData.realPath : undefined,
            relativePath: typeof sourceData.relativePath === 'string' ? sourceData.relativePath : undefined,
            mediaUrl: typeof sourceData.mediaUrl === 'string' ? sourceData.mediaUrl : undefined,
            previewUrl: typeof sourceData.previewUrl === 'string' ? sourceData.previewUrl : undefined,
            workspaceId,
          },
          { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
        ) || '';
      }
    }
    if (!videoPath && typeof nodeData.sourceVideoPath === 'string') {
      videoPath = nodeData.sourceVideoPath;
    }
    if (!videoPath) {
      toast.error(t('depthVideo.noVideo'));
      return;
    }

    const title = label || t('depthVideo.nodeLabel');
    registerDerivedTask(VIDEO_DEPTH_ORIGIN, id);
    updateNodeData({
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      executionProgressMessage: t('depthVideo.running'),
      status: 'generating',
      realPath: undefined,
      mediaUrl: undefined,
      previewUrl: undefined,
    });
    try {
      const savedModeRaw = (nodeData as Record<string, unknown>).depthMode;
      const savedMode: VideoDepthMode | undefined =
        savedModeRaw === 'fast' || savedModeRaw === 'quality' ? savedModeRaw : undefined;
      const savedInvertRaw = (nodeData as Record<string, unknown>).depthInvert;
      const savedInvert = typeof savedInvertRaw === 'boolean' ? savedInvertRaw : undefined;
      const savedSideBySideRaw = (nodeData as Record<string, unknown>).depthSideBySide;
      const savedSideBySide = typeof savedSideBySideRaw === 'boolean' ? savedSideBySideRaw : undefined;
      const result = await convertVideoToDepth(workspaceId, {
        nodeId: sourceNodeId || id,
        videoPath,
        title,
        ...(savedMode ? { mode: savedMode } : {}),
        ...(savedInvert !== undefined ? { invert: savedInvert } : {}),
        ...(savedSideBySide !== undefined ? { sideBySide: savedSideBySide } : {}),
      });
      if (!isTargetActive(workspaceId, id)) return;
      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('depthVideo.toast.failed');
        const settlement = planVideoDepthSettlement({ targetNodeId: id, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }
      const settlement = planVideoDepthSettlement({
        targetNodeId: id,
        label: result.body.data.title || title,
        depthResult: {
          depthPath: result.body.data.depthPath,
          mediaUrl: result.body.data.mediaUrl,
          previewUrl: result.body.data.previewUrl,
          relativePath: result.body.data.relativePath,
          relPath: result.body.data.relPath,
          sha256: result.body.data.sha256,
          assetId: result.body.data.assetId,
          sizeBytes: result.body.data.sizeBytes,
          mimeType: result.body.data.mimeType,
          title: result.body.data.title || title,
        },
      });
      setFailedPreviewUrl(null);
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, id)) return;
      const message = error instanceof Error && error.message ? error.message : t('depthVideo.toast.failed');
      const settlement = planVideoDepthSettlement({ targetNodeId: id, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_DEPTH_ORIGIN, id);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, nodeData, t, updateNodeData]);

  // 片段截图节点失败重试：就地重新截取原模式/时间点，不落普通生图
  const handleRetryFrameCapture = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_FRAME_CAPTURE_ORIGIN, id)) return;
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('captureFrame.noWorkspace'));
      return;
    }
    const sourceNodeId = typeof nodeData.sourceVideoNodeId === 'string' ? nodeData.sourceVideoNodeId : '';
    let videoPath = '';
    if (sourceNodeId) {
      const source = useCanvasStore.getState().nodes.find((n) => n.id === sourceNodeId);
      if (source?.data) {
        const sourceData = source.data as Record<string, unknown>;
        videoPath = resolveVideoFrameCapturePath(
          {
            realPath: typeof sourceData.realPath === 'string' ? sourceData.realPath : undefined,
            relativePath: typeof sourceData.relativePath === 'string' ? sourceData.relativePath : undefined,
            mediaUrl: typeof sourceData.mediaUrl === 'string' ? sourceData.mediaUrl : undefined,
            previewUrl: typeof sourceData.previewUrl === 'string' ? sourceData.previewUrl : undefined,
            workspaceId,
          },
          { baseUrl: typeof window !== 'undefined' ? window.location.origin : undefined },
        ) || '';
      }
    }
    if (!videoPath && typeof nodeData.sourceVideoPath === 'string') {
      videoPath = nodeData.sourceVideoPath;
    }
    if (!videoPath) {
      toast.error(t('captureFrame.noVideo'));
      return;
    }
    const mode: VideoFrameCaptureMode =
      nodeData.captureMode === 'first' || nodeData.captureMode === 'last' || nodeData.captureMode === 'current'
        ? nodeData.captureMode
        : 'current';
    const timeSeconds =
      mode === 'current' && typeof nodeData.captureTimeSeconds === 'number' && Number.isFinite(nodeData.captureTimeSeconds) && nodeData.captureTimeSeconds >= 0
        ? nodeData.captureTimeSeconds
        : (mode === 'current' ? 0 : undefined);
    const title = sanitizeCaptureFrameLabel(label) || t('pill.captureFrame');
    registerDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, id);
    updateNodeData({
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      executionProgressMessage: t('captureFrame.running'),
      status: 'generating',
      mediaUrl: undefined,
      previewUrl: undefined,
      mediaAssets: undefined,
    });
    try {
      const result = await captureVideoFrame(workspaceId, {
        nodeId: sourceNodeId || id,
        videoPath,
        mode,
        ...(timeSeconds !== undefined ? { timeSeconds } : {}),
        title,
      });
      if (!isTargetActive(workspaceId, id)) return;
      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('captureFrame.toast.failed');
        const settlement = planVideoFrameCaptureSettlement({ targetNodeId: id, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }
      const d = result.body.data;
      const settlement = planVideoFrameCaptureSettlement({
        targetNodeId: id,
        label: title,
        captureResult: {
          imagePath: d.imagePath,
          mediaUrl: d.mediaUrl,
          previewUrl: d.previewUrl,
          relativePath: d.relativePath,
          relPath: d.relPath,
          sha256: d.sha256,
          assetId: d.assetId,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          width: d.width,
          height: d.height,
          mode: d.mode,
          timeSeconds: d.timeSeconds,
          title: d.title || title,
        },
      });
      setFailedPreviewUrl(null);
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, id)) return;
      const message = error instanceof Error && error.message ? error.message : t('captureFrame.toast.failed');
      const settlement = planVideoFrameCaptureSettlement({ targetNodeId: id, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, id);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, nodeData.captureMode, nodeData.captureTimeSeconds, nodeData.sourceVideoNodeId, nodeData.sourceVideoPath, t, updateNodeData]);

  // 页面重载/宿主重启后，统一将失联的派生任务节点收敛为可重试错误态
  useEffect(() => {
    const staleOrigin = shouldSelfHealDerivedTaskNode(nodeData as unknown as Record<string, unknown>, id);
    if (!staleOrigin) return;
    const interruptedKeyMap: Record<string, string> = {
      [VIDEO_EXTRACTION_ORIGIN]: 'extractVideo.toast.interrupted',
      [STT_NODE_ORIGIN]: 'stt.toast.interrupted',
      [AUDIO_EXTRACT_ORIGIN]: 'extractAudio.toast.interrupted',
      [VIDEO_DEPTH_ORIGIN]: 'depthVideo.toast.interrupted',
      [VIDEO_FRAME_CAPTURE_ORIGIN]: 'captureFrame.toast.interrupted',
      [VIDEO_TRIM_ORIGIN]: 'clipTrim.toast.interrupted',
      [VIDEO_CROP_ORIGIN]: 'videoCrop.toast.interrupted',
      [VIDEO_REMOVE_SUBTITLE_ORIGIN]: 'removeSubtitle.toast.interrupted',
      [VIDEO_MATTING_ORIGIN]: 'videoMatting.toast.interrupted',
      [VIDEO_RETIME_ORIGIN]: 'videoRetime.toast.interrupted',
      [VIDEO_MERGE_ORIGIN]: 'videoMerge.toast.interrupted',
      [VIDEO_COMPARE_ORIGIN]: 'videoCompare.toast.interrupted',
      [IMAGE_SLIDESHOW_ORIGIN]: 'imageSlideshow.toast.interrupted',
      [VIDEO_SCENE_SPLIT_ORIGIN]: 'videoSceneSplit.toast.interrupted',
      [VIDEO_DUBBING_ORIGIN]: 'videoDub.toast.interrupted',
      [VIDEO_SEPARATE_VIDEO_ORIGIN]: 'separateAv.toast.interrupted',
      [VIDEO_SEPARATE_AUDIO_ORIGIN]: 'separateAv.toast.interrupted',
      [IMAGE_ROTATE_ORIGIN]: 'imgTool.rotate.interrupted',
      [IMAGE_CROP_ORIGIN]: 'imgTool.crop.interrupted',
      [IMAGE_GRID_SPLIT_ORIGIN]: 'imgTool.gridSplit.interrupted',
      [IMAGE_ANNOTATE_ORIGIN]: 'imgTool.annotate.interrupted',
      [IMAGE_REMOVE_WATERMARK_ORIGIN]: 'imgTool.watermark.interrupted',
      [VIDEO_REVERSE_PROMPT_ORIGIN]: 'reversePromptVideo.toast.interrupted',
      [VIDEO_TRANSCRIBE_ORIGIN]: 'videoTranscribe.toast.interrupted',
      [AUDIO_SEPARATE_STEMS_ORIGIN]: 'audioStems.toast.interrupted',
      [AUDIO_TRANSLATE_ORIGIN]: 'audioTranslate.toast.interrupted',
    };
    const interruptedKey = interruptedKeyMap[staleOrigin];
    if (!interruptedKey) return;
    const isDerivedImageOrigin =
      staleOrigin === IMAGE_ROTATE_ORIGIN
      || staleOrigin === IMAGE_CROP_ORIGIN
      || staleOrigin === IMAGE_GRID_SPLIT_ORIGIN
      || staleOrigin === IMAGE_ANNOTATE_ORIGIN
      || staleOrigin === IMAGE_REMOVE_WATERMARK_ORIGIN;
    updateNodeData({
      executionStatus: 'error',
      executionError: t(interruptedKey),
      executionProgress: undefined,
      executionProgressMessage: undefined,
      status: 'failed',
      ...(staleOrigin === AUDIO_EXTRACT_ORIGIN ? { audioExtractActive: true } : {}),
      ...(staleOrigin === VIDEO_REVERSE_PROMPT_ORIGIN
        ? { content: '', reversePromptModel: undefined }
        : staleOrigin === VIDEO_TRANSCRIBE_ORIGIN
          ? { content: '', transcribeModel: undefined, transcribeLanguage: undefined, transcribeDuration: undefined }
        : staleOrigin === AUDIO_TRANSLATE_ORIGIN
          ? { content: '', translateModel: undefined, translateDetectedLanguage: undefined, translateDuration: undefined }
        : staleOrigin === AUDIO_SEPARATE_STEMS_ORIGIN || staleOrigin === VIDEO_SEPARATE_VIDEO_ORIGIN || staleOrigin === VIDEO_SEPARATE_AUDIO_ORIGIN || staleOrigin === VIDEO_MATTING_ORIGIN || staleOrigin === VIDEO_RETIME_ORIGIN || staleOrigin === VIDEO_MERGE_ORIGIN || staleOrigin === VIDEO_COMPARE_ORIGIN || staleOrigin === IMAGE_SLIDESHOW_ORIGIN || staleOrigin === VIDEO_SCENE_SPLIT_ORIGIN || staleOrigin === VIDEO_DUBBING_ORIGIN
        ? {
            realPath: undefined,
            real_path: undefined,
            mediaUrl: undefined,
            previewUrl: undefined,
            mediaAssets: undefined,
            relativePath: undefined,
            relPath: undefined,
            sha256: undefined,
            assetId: undefined,
            sizeBytes: undefined,
            mimeType: undefined,
            ...(staleOrigin === VIDEO_MATTING_ORIGIN
              ? {
                  mattingFormat: undefined,
                  mattingEngine: undefined,
                  mattingBackground: undefined,
                  mattingAudioPreserved: undefined,
                }
              : staleOrigin === VIDEO_RETIME_ORIGIN
                ? {
                    duration: undefined,
                    dimensions: undefined,
                    retimeAppliedSpeed: undefined,
                    retimeAppliedMode: undefined,
                    retimeKeepAudio: undefined,
                    retimeDegraded: undefined,
                  }
                : staleOrigin === VIDEO_MERGE_ORIGIN
                  ? {
                      duration: undefined,
                      dimensions: undefined,
                      mergeAppliedMode: undefined,
                      mergeNormalized: undefined,
                      mergeClipCount: undefined,
                    }
                  : staleOrigin === VIDEO_COMPARE_ORIGIN
                    ? {
                        duration: undefined,
                        dimensions: undefined,
                        compareLayout: undefined,
                        compareDegraded: undefined,
                      }
                    : staleOrigin === IMAGE_SLIDESHOW_ORIGIN
                      ? {
                          duration: undefined,
                          dimensions: undefined,
                          slideshowImageCount: undefined,
                          slideshowTransition: undefined,
                          slideshowDegraded: undefined,
                        }
                      : staleOrigin === VIDEO_SCENE_SPLIT_ORIGIN
                    ? {
                        duration: undefined,
                        dimensions: undefined,
                        sceneSplitHasAudio: undefined,
                      }
                    : staleOrigin === VIDEO_DUBBING_ORIGIN
                ? {
                    dubbingHasBgm: undefined,
                    dubbingSpeechTempo: undefined,
                  }
                : {}),
          }
        : staleOrigin === VIDEO_DEPTH_ORIGIN || staleOrigin === VIDEO_FRAME_CAPTURE_ORIGIN || staleOrigin === VIDEO_TRIM_ORIGIN || staleOrigin === VIDEO_CROP_ORIGIN || staleOrigin === VIDEO_REMOVE_SUBTITLE_ORIGIN || isDerivedImageOrigin
          ? { realPath: undefined, mediaUrl: undefined, previewUrl: undefined, mediaAssets: undefined }
          : {}),
    });
  }, [id, nodeData, t, updateNodeData]);

  const handleRetryDerivedImage = useCallback(async () => {
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    await retryLocalDerivedImageNode({
      targetNodeId: id,
      workspaceId,
      nodeData: nodeData as unknown as Record<string, unknown>,
      label,
      sourceUnavailableMessage: t('imgTool.error.sourceUnavailable'),
      getCurrentWorkspaceId: () => resolvedWorkspaceIdRef.current,
      onError: (msg) => toast.error(msg),
    });
  }, [id, label, nodeData, t]);

  // 提取素材下游卡片内就地重试 / 离线重新提取（绝不新建重复节点，也不修改源文本节点）
  const handleRetryVideoExtraction = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_EXTRACTION_ORIGIN, id)) return;
    const workspaceId = resolvedWorkspaceIdRef.current ?? '';
    if (!workspaceId) {
      toast.error(t('extractVideo.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const rawSourceId = (nodeData as Record<string, unknown>).sourceTextNodeId;
    const sourceTextNodeId =
      typeof rawSourceId === 'string' && rawSourceId
        ? rawSourceId
        : store.edges.find((edge) => edge.target === id)?.source ?? '';
    const textNode = sourceTextNodeId ? store.nodes.find((n) => n.id === sourceTextNodeId) : undefined;
    const sourceText = textNode?.data ? readCurrentText(textNode.data as Record<string, unknown>) : '';
    const fallbackUrl = typeof (nodeData as Record<string, unknown>).sourceUrl === 'string'
      ? ((nodeData as Record<string, unknown>).sourceUrl as string)
      : '';
    const detected = extractSocialVideoUrl(sourceText) ?? extractSocialVideoUrl(fallbackUrl);
    if (!detected?.url) {
      toast.error(t('extractVideo.noUrl'));
      return;
    }

    const effectiveTextNodeId = textNode?.id ?? sourceTextNodeId;
    const provision = planVideoExtractionProvisioning({
      textNodeId: effectiveTextNodeId,
      textPosition: textNode?.position ?? { x: 0, y: 0 },
      textNodeWidth: Number((textNode?.data as Record<string, unknown> | undefined)?.nodeWidth) || 350,
      sourceUrl: detected.url,
      label: label || t('extractVideo.nodeLabel'),
      runningMessage: t('extractVideo.running'),
      existingNodeId: id,
      currentNodes: store.nodes,
      currentEdges: store.edges,
      isNodeActive: (nodeId) => isDerivedTaskActive(VIDEO_EXTRACTION_ORIGIN, nodeId),
    });
    if (provision.mode === 'noop') return;

    const currentPlaceholder = store.nodes.find((n) => n.id === id);
    registerDerivedTask(VIDEO_EXTRACTION_ORIGIN, id);
    setFailedPreviewUrl(null);
    try {
      applyCanvasInputMutation({
        addNodes: provision.addNodes as any,
        addEdges: provision.addEdges,
        nodePatches: provision.nodePatches as any,
      });

      const result = await extractVideoFromUrl(workspaceId, {
        nodeId: effectiveTextNodeId || id,
        url: detected.url,
      });
      if (!isTargetActive(workspaceId, id)) return;

      const extracted = result.body?.data;
      const hasCarouselImages = Array.isArray(extracted?.images) && extracted.images.length > 0;
      if (!result.ok || !extracted || (!extracted.mediaUrl && !hasCarouselImages)) {
        const message = result.body?.message || result.body?.error || t('extractVideo.toast.failed');
        const settlement = planVideoExtractionSettlement({
          targetNodeId: id,
          textNodeId: effectiveTextNodeId,
          sourceUrl: detected.url,
          error: message,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const live = useCanvasStore.getState();
      const settlement = planVideoExtractionSettlement({
        targetNodeId: id,
        textNodeId: effectiveTextNodeId,
        textPosition: textNode?.position ?? { x: 0, y: 0 },
        textNodeWidth: Number((textNode?.data as Record<string, unknown> | undefined)?.nodeWidth) || 350,
        placeholderPosition: currentPlaceholder?.position,
        parentGroupId: currentPlaceholder?.parentId ?? textNode?.parentId,
        sourceUrl: detected.url,
        videoResult: {
          mediaKind: extracted.mediaKind,
          videoPath: extracted.videoPath,
          mediaUrl: extracted.mediaUrl,
          previewUrl: extracted.previewUrl,
          relativePath: extracted.relativePath,
          relPath: extracted.relPath,
          sha256: extracted.sha256,
          assetId: extracted.assetId,
          sizeBytes: extracted.sizeBytes,
          mimeType: extracted.mimeType,
          title: extracted.title,
          duration: extracted.duration,
          coverUrl: extracted.coverUrl,
          images: extracted.images,
          audio: extracted.audio,
        },
        label: extracted.title || t('extractVideo.nodeLabel'),
        imageLabelPrefix: t('extractVideo.imageLabel'),
        audioLabel: t('extractVideo.audioLabel'),
        groupLabel: t('extractVideo.groupLabel'),
        currentNodes: live.nodes,
        currentEdges: live.edges,
      });
      const settledAddNodes = settlement.addNodes.map((n) => ({
        ...n,
        data: { ...n.data, __workspaceId: workspaceId },
      }));
      const settled = applyCanvasInputMutation({
        ...(settlement.removeNodeIds?.length ? { removeNodeIds: settlement.removeNodeIds } : {}),
        ...(settlement.removeEdgeIds?.length ? { removeEdgeIds: settlement.removeEdgeIds } : {}),
        ...(settledAddNodes.length ? { addNodes: settledAddNodes as any } : {}),
        ...(settlement.addEdges.length ? { addEdges: settlement.addEdges } : {}),
        ...(settlement.nodePatches.length ? { nodePatches: settlement.nodePatches as any } : {}),
      });
      if (settled.status === 'allowed' && settlement.targetNodeId !== id) {
        selectTargetNode(settlement.targetNodeId, setNodes);
      }
    } catch (error) {
      if (!isTargetActive(workspaceId, id)) return;
      const message = error instanceof Error && error.message ? error.message : t('extractVideo.toast.failed');
      const settlement = planVideoExtractionSettlement({
        targetNodeId: id,
        textNodeId: effectiveTextNodeId,
        sourceUrl: detected.url,
        error: message,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_EXTRACTION_ORIGIN, id);
    }
  }, [applyCanvasInputMutation, id, isTargetActive, label, nodeData, setNodes, t]);

  const offlineRecovery = useMemo(() => {
    if (!effectiveOffline) return undefined;
    if (isDirectorTaskOrigin(nodeData.origin)) {
      const origin = nodeData.origin;
      return { hint: t('node.offlineDerivedHint'), action: { label: t('node.regenerate'), onClick: () => { window.dispatchEvent(new CustomEvent(DIRECTOR_RETRY_EVENT, { detail: { nodeId: id, origin } })); }, disabled: isDirectorTaskActive(origin, id) } };
    }
    if (nodeData.origin === VIDEO_EXTRACTION_ORIGIN) {
      return {
        hint: t('node.offlineExtractHint'),
        action: {
          label: t('node.reextract'),
          onClick: () => { void handleRetryVideoExtraction(); },
          disabled: isDerivedTaskActive(VIDEO_EXTRACTION_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_FRAME_CAPTURE_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.recapture'),
          onClick: () => { void handleRetryFrameCapture(); },
          disabled: isDerivedTaskActive(VIDEO_FRAME_CAPTURE_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === AUDIO_EXTRACT_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void handleRetryAudioExtract(); },
          disabled: isDerivedTaskActive(AUDIO_EXTRACT_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_DEPTH_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void handleRetryDepthVideo(); },
          disabled: isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_TRIM_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoTrimAction.retryTrim(); },
          disabled: isDerivedTaskActive(VIDEO_TRIM_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_CROP_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoCropAction.retryCrop(); },
          disabled: isDerivedTaskActive(VIDEO_CROP_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_REMOVE_SUBTITLE_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoCleanAction.retryClean(); },
          disabled: isDerivedTaskActive(VIDEO_REMOVE_SUBTITLE_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_MATTING_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoMattingAction.retryMatting(); },
          disabled: isDerivedTaskActive(VIDEO_MATTING_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_RETIME_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoRetimeAction.retryRetime(); },
          disabled: isDerivedTaskActive(VIDEO_RETIME_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_MERGE_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoMergeAction.retryMergeVideos(); },
          disabled: isDerivedTaskActive(VIDEO_MERGE_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_COMPARE_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoCompareAction.retryCompareVideo(); },
          disabled: isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === IMAGE_SLIDESHOW_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void imageSlideshowAction.retrySlideshow(); },
          disabled: isDerivedTaskActive(IMAGE_SLIDESHOW_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_SCENE_SPLIT_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoSceneSplitAction.retrySceneSplitShot(); },
          disabled: isDerivedTaskActive(VIDEO_SCENE_SPLIT_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_DUBBING_ORIGIN) {
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoDubbingAction.retryDubbing(); },
          disabled: isDerivedTaskActive(VIDEO_DUBBING_ORIGIN, id),
        },
      };
    }
    if (nodeData.origin === VIDEO_SEPARATE_VIDEO_ORIGIN || nodeData.origin === VIDEO_SEPARATE_AUDIO_ORIGIN) {
      const sepOrigin = nodeData.origin;
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void videoSeparateAction.retrySeparate(); },
          disabled: isDerivedTaskActive(sepOrigin, id),
        },
      };
    }
    if (
      nodeData.origin === IMAGE_ROTATE_ORIGIN
      || nodeData.origin === IMAGE_CROP_ORIGIN
      || nodeData.origin === IMAGE_GRID_SPLIT_ORIGIN
      || nodeData.origin === IMAGE_ANNOTATE_ORIGIN
      || nodeData.origin === IMAGE_REMOVE_WATERMARK_ORIGIN
    ) {
      const origin = nodeData.origin;
      return {
        hint: t('node.offlineDerivedHint'),
        action: {
          label: t('node.regenerate'),
          onClick: () => { void handleRetryDerivedImage(); },
          disabled: isDerivedTaskActive(origin, id),
        },
      };
    }
    return undefined;
  }, [
    effectiveOffline,
    handleRetryAudioExtract,
    handleRetryDepthVideo,
    handleRetryDerivedImage,
    handleRetryFrameCapture,
    handleRetryVideoExtraction,
    id,
    nodeData.origin,
    t,
    videoCleanAction,
    videoCropAction,
    videoDubbingAction,
    videoMattingAction,
    videoMergeAction,
    videoCompareAction,
    imageSlideshowAction,
    videoRetimeAction,
    videoSceneSplitAction,
    videoSeparateAction,
    videoTrimAction,
  ]);

  const handleMediaRetry = useCallback(() => {
    if (isDirectorTaskOrigin(nodeData.origin)) {
      window.dispatchEvent(new CustomEvent(DIRECTOR_RETRY_EVENT, { detail: { nodeId: id, origin: nodeData.origin } }));
      return;
    }
    if (nodeData.origin === VIDEO_EXTRACTION_ORIGIN) {
      void handleRetryVideoExtraction();
      return;
    }
    if (materialType === 'image' && nodeData.origin === VIDEO_FRAME_CAPTURE_ORIGIN) {
      void handleRetryFrameCapture();
      return;
    }
    if (
      materialType === 'image'
      && (
        nodeData.origin === IMAGE_ROTATE_ORIGIN
        || nodeData.origin === IMAGE_CROP_ORIGIN
        || nodeData.origin === IMAGE_GRID_SPLIT_ORIGIN
        || nodeData.origin === IMAGE_ANNOTATE_ORIGIN
        || nodeData.origin === IMAGE_REMOVE_WATERMARK_ORIGIN
      )
    ) {
      void handleRetryDerivedImage();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_DEPTH_ORIGIN) {
      void handleRetryDepthVideo();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_TRIM_ORIGIN) {
      void videoTrimAction.retryTrim();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_CROP_ORIGIN) {
      void videoCropAction.retryCrop();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_REMOVE_SUBTITLE_ORIGIN) {
      void videoCleanAction.retryClean();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_MATTING_ORIGIN) {
      void videoMattingAction.retryMatting();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_RETIME_ORIGIN) {
      void videoRetimeAction.retryRetime();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_MERGE_ORIGIN) {
      void videoMergeAction.retryMergeVideos();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_COMPARE_ORIGIN) {
      void videoCompareAction.retryCompareVideo();
      return;
    }
    if (materialType === 'video' && nodeData.origin === IMAGE_SLIDESHOW_ORIGIN) {
      void imageSlideshowAction.retrySlideshow();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_SCENE_SPLIT_ORIGIN) {
      void videoSceneSplitAction.retrySceneSplitShot();
      return;
    }
    if (materialType === 'video' && nodeData.origin === VIDEO_DUBBING_ORIGIN) {
      void videoDubbingAction.retryDubbing();
      return;
    }
    if (
      (materialType === 'video' && nodeData.origin === VIDEO_SEPARATE_VIDEO_ORIGIN)
      || (materialType === 'audio' && nodeData.origin === VIDEO_SEPARATE_AUDIO_ORIGIN)
    ) {
      void videoSeparateAction.retrySeparate();
      return;
    }
    if (materialType === 'audio' && nodeData.origin === AUDIO_SEPARATE_STEMS_ORIGIN) {
      retryAudioStemNode(id, t, resolvedWorkspaceId, () => resolvedWorkspaceIdRef.current);
      return;
    }
    const isAudioExtract = materialType === 'audio' && (nodeData.origin === AUDIO_EXTRACT_ORIGIN || nodeData.audioExtractActive === true);
    if (isAudioExtract) {
      void handleRetryAudioExtract();
      return;
    }
    handleGenerate();
  }, [handleGenerate, handleRetryAudioExtract, handleRetryDepthVideo, handleRetryDerivedImage, handleRetryFrameCapture, handleRetryVideoExtraction, imageSlideshowAction, materialType, nodeData, videoCleanAction, videoCompareAction, videoCropAction, videoDubbingAction, videoMattingAction, videoMergeAction, videoRetimeAction, videoSceneSplitAction, videoSeparateAction, videoTrimAction]);

  const attachedStyleRefs = useMemo(() => normalizeNodeStyleRefs(nodeData.styleRefs), [nodeData.styleRefs]);

  const handleOpenStyleLibrary = useCallback(() => {
    setStyleModalOpen(true);
  }, []);

  const handleSelectStyle = useCallback((styleRef: NodeStyleRef) => {
    useCanvasStore.getState().pushHistory();
    updateNodeData({ styleRefs: [styleRef] });
    setStyleModalOpen(false);
  }, [updateNodeData]);

  const handleOpenResourcePicker = useCallback(
    (requestOrMode?: SlotPickRequest | 'add' | 'replace', targetSlotIndex?: number) => {
      if (kind === 'import') {
        void resourcePicker.fillImportNode();
        return;
      }
      if (typeof requestOrMode === 'object' && requestOrMode !== null) {
        resourcePicker.openPicker('canvas', {
          slot: requestOrMode.targetSlot,
          operationId: requestOrMode.operationId,
          slotRole: requestOrMode.slotRole,
          referenceSlots: requestOrMode.referenceSlots,
          acceptedTypes: requestOrMode.acceptedTypes,
          max: requestOrMode.max,
          replaceEdgeId: requestOrMode.replaceEdgeId,
          openerAnchor: requestOrMode.openerAnchor,
          onReturnFocus: requestOrMode.onReturnFocus,
        });
        return;
      }
      const pickerMode = typeof requestOrMode === 'string' ? requestOrMode : 'add';
      if (pickerMode === 'add' && targetSlotIndex === undefined) {
        resourcePicker.openPicker('canvas');
        return;
      }
      resourcePicker.openPicker('canvas', pickerMode, targetSlotIndex);
    },
    [kind, resourcePicker],
  );


  const isCatalogGen = useMemo(
    () => isCatalogGeneration({ id, type: 'material', data: nodeData as Record<string, unknown> }),
    [id, nodeData],
  );
  const compatOutputType = nodeData.selectedTool === 'audio-transcription' ? 'text' : materialType;
  const liveGroupCompat = useMemo(() => {
    if (!isCatalogGen || !resolvedCatalog?.models?.length) return null;
    return evaluateGroupOperationCompat({
      catalog: resolvedCatalog,
      outputType: compatOutputType,
      params: (nodeData.params ?? {}) as Record<string, unknown>,
    });
  }, [isCatalogGen, resolvedCatalog, compatOutputType, nodeData.params]);
  const persistedCompat = nodeData.compat;
  const isCompatError = Boolean(
    isCatalogGen && !effectiveOffline && (
      liveGroupCompat
        ? liveGroupCompat.unsupportedByGroup || liveGroupCompat.reasonCode === 'line_selection_required'
        : persistedCompat?.status === 'configuration_error'
          && (persistedCompat.reasonCodes?.includes('operation_incompatible')
            || persistedCompat.reasonCodes?.includes('line_selection_required'))
    ),
  );
  const compatWarning = useMemo(() => {
    if (!isCompatError) return undefined;
    const locale: 'zh' | 'en' = t('panel.compat.switchLine') === 'Switch line' ? 'en' : 'zh';
    if (liveGroupCompat?.unsupportedByGroup) {
      if (liveGroupCompat.groupLabel && liveGroupCompat.currentOperationId) {
        return t('panel.compat.lineUnsupportedOp')
          .replace('{group}', liveGroupCompat.groupLabel)
          .replace('{operation}', resolveOperationLabel(liveGroupCompat.currentOperationId, locale));
      }
      if (liveGroupCompat.currentOperationId) {
        return t('panel.compat.currentLineUnsupportedOp')
          .replace('{operation}', resolveOperationLabel(liveGroupCompat.currentOperationId, locale));
      }
      return t('panel.compat.noSupportedOperations');
    }
    if (liveGroupCompat?.message) return liveGroupCompat.message;
    if (typeof persistedCompat?.operation === 'string' && persistedCompat.operation) {
      return t('panel.compat.currentLineUnsupportedOp')
        .replace('{operation}', resolveOperationLabel(persistedCompat.operation, locale));
    }
    return t('panel.reason.operation_incompatible');
  }, [isCompatError, liveGroupCompat, persistedCompat, t]);

  return (
    <ImageInlineSlotsProvider>
    <div
      className={`wf-material-node ${materialType === 'audio' ? 'wf-material-node--audio' : ''} ${selected ? 'wf-material-node--selected' : ''} ${dragging ? 'wf-material-node--dragging' : ''} ${isCompatError ? 'wf-material-node--compat-error' : ''}`}
      data-compat-error={isCompatError ? (liveGroupCompat?.reasonCode ?? 'operation_incompatible') : undefined}
      title={isCompatError && !selected ? compatWarning : undefined}
      style={{ width: nodeWidth }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* 顶部悬浮胶囊栏 */}
      {showFloatingPill && !hasImageInlineSlots && (
        <FloatingTopPill
          actions={pillActions}
          maxWidth={pillMaxWidthForNode(
            nodeWidth,
            materialType === 'video'
              ? VIDEO_PILL_MAX_WIDTH
              : materialType === 'image'
                ? IMAGE_PILL_MAX_WIDTH
                : materialType === 'audio'
                  ? AUDIO_PILL_MAX_WIDTH
                  : DEFAULT_PILL_MAX_WIDTH,
          )}
          onMenuOpenChange={setPillMenuOpen}
        />
      )}

      {/* 左右两端连线桩与连线输出菜单 */}
      <MaterialNodeHandles
        nodeId={id}
        materialType={materialType}
        nodeHovered={isHovered}
      />

      {/* 节点标题：导入节点统一显示「导入素材」（非文本节点，音频优先展示专属音乐图标） */}
      <NodeHeader
        label={label}
        materialType={kind === 'import' && materialType !== 'text' ? 'import_asset' : materialType}
        customIcon={materialType === 'audio' ? Music : materialType === 'document' ? FileJson : undefined}
        onLabelChange={(newLabel) => updateNodeData({ label: newLabel })}
        isDegraded={isDegraded}
        degradedWarning={degradedWarning}
        compatError={isCompatError}
        compatWarning={compatWarning}
        trailing={
          <StatusBadge
            executionStatus={executionStatus}
            status={effectiveOffline ? 'offline' : status}
            isDegraded={isDegraded}
            degradedWarning={degradedWarning}
            compatError={isCompatError}
            compatWarning={compatWarning}
            simulated={simulated}
          />
        }
      />

      {/* 主内容卡片 */}
      <div
        ref={nodeCardRef}
        className={`wf-material-node__card ${
          isDraggingOver ? 'wf-material-node__card--dragover' : ''
        }`}
        style={{
          width: nodeWidth,
          height: nodeHeight,
          position: 'relative',
        }}
        data-accepts-file-drop={canAcceptDrop ? 'true' : undefined}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* 四角缩放定位点 */}
        <NodeCornerMarkers selected={Boolean(selected)} />

        {/* 媒体节点卡片内侧右上角「替换」按钮 */}
        {showReplaceButton && materialType !== 'audio' && (
          <button
            type="button"
            className="wf-material-node__replace-btn nodrag"
            onClick={(e) => {
              e.stopPropagation();
              void resourcePicker.fillImportNode();
            }}
            title={t('node.replace')}
            aria-label={t('node.replace')}
          >
            <RefreshCw size={12} className="wf-material-node__replace-icon" />
            <span>{t('node.replace')}</span>
          </button>
        )}

        {/* 1. 文本节点渲染（生成中走 GSC + OrganicShimmer，与图/视频/音频同款） */}
        {materialType === 'text' && (
          <div
            className={`wf-material-node__text-shell${textBusy ? ' wf-material-node__text-shell--gsc' : ''}`}
            style={textBusy ? { padding: 0 } : { padding: '12px 14px' }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleOpenTextStage();
            }}
            onPaste={handleTextPaste}
          >
            {generationStatus ? (
              (() => {
                const liveTextProgress = readNodeExecutionProgress(nodeData as unknown as Record<string, unknown>);
                return (
                  <GenerationStateContainer
                    status={generationStatus}
                    loadingAspectRatio="auto"
                    errorMessage={executionError ?? errorMessage}
                    errorUpstream={executionUpstream}
                    errorDetail={executionErrorDetail}
                    onSwitchGroup={handleSwitchErrorGroup}
                    taskId={nodeData.taskId}
                    progress={liveTextProgress.progress}
                    progressMessage={liveTextProgress.progressMessage}
                    onRetry={() => {
                      if (nodeData.origin === STT_NODE_ORIGIN) {
                        retrySpeechToTextNode(
                          id,
                          t,
                          resolvedWorkspaceId,
                          () => resolvedWorkspaceIdRef.current,
                          getLocale() === 'en' ? 'en' : 'zh',
                        );
                        return;
                      }
                      if (nodeData.origin === AUDIO_TRANSLATE_ORIGIN) {
                        retryAudioTranslateNode(
                          id,
                          t,
                          getLocale() === 'en' ? 'en' : 'zh',
                          resolvedWorkspaceId,
                          () => resolvedWorkspaceIdRef.current,
                        );
                        return;
                      }
                      if (nodeData.origin === VIDEO_REVERSE_PROMPT_ORIGIN) {
                        void videoReversePromptAction.retryReversePrompt();
                        return;
                      }
                      if (nodeData.origin === VIDEO_TRANSCRIBE_ORIGIN) {
                        void videoTranscribeAction.retryTranscribe();
                        return;
                      }
                      handleGenerate();
                    }}
                  >
                    {textBody}
                  </GenerationStateContainer>
                );
              })()
            ) : (
              textBody
            )}
          </div>
        )}

        {/* 2. 媒体节点渲染 */}
        {materialType !== 'text' && (
          <MediaCardBody
            materialType={materialType}
            nodeData={nodeData}
            isOffline={effectiveOffline}
            generationStatus={generationStatus}
            loadingAspectRatio={loadingAspectRatio}
            executionError={executionError}
            errorMessage={errorMessage}
            errorUpstream={executionUpstream}
            errorDetail={executionErrorDetail}
            onSwitchGroup={handleSwitchErrorGroup}
            previewUrl={previewUrl}
            mediaAssets={mediaAssets}
            mediaUrl={mediaUrl}
            label={label}
            status={effectiveOffline ? 'offline' : status}
            audioWorkspaceId={audioWorkspaceId}
            selected={Boolean(selected)}
            isMultiSelected={isMultiSelected}
            isGenerating={isGenerating}
            kind={kind}
            onMediaSizeChange={handleMediaSizeChange}
            onDurationChange={handleDurationChange}
            onSaveAudio={audioWorkspaceId ? handleSaveAudio : undefined}
            onRetry={handleMediaRetry}
            onApplyPreset={handleApplyPreset}
            onReplaceAudio={!isMultiSelected && !isGenerating ? () => { void resourcePicker.fillImportNode(); } : undefined}
            onImport={kind === 'import' ? () => { void resourcePicker.fillImportNode(); } : undefined}
            onRelink={(mType) => void resourcePicker.relinkLocalFile(mType)}
            onMediaError={() => { if (previewUrl) setFailedPreviewUrl(previewUrl); }}
            offlineHint={offlineRecovery?.hint}
            offlineRecoveryAction={offlineRecovery?.action}
            videoRef={materialType === 'video' ? videoElRef : undefined}
          />
        )}

        {/* 文本节点错误提示：GSC failed 分支已自带错误 UI，仅兜底未进 GSC 的残差 */}
        {materialType === 'text' &&
          !generationStatus &&
          (errorMessage || executionError) && (
          <div className="wf-material-node__error">{executionError ?? errorMessage}</div>
        )}

        {materialType === 'video' && (
          <VideoNodeInlineToolHost
            activeTool={activeVideoInlineTool}
            slot="overlay"
            overlayContent={
              activeVideoInlineTool?.kind === 'crop' ? (
                <VideoCropOverlay
                  crop={videoCropAction.draftCrop}
                  sourceWidth={videoCropAction.resolvedSourceWidth}
                  sourceHeight={videoCropAction.resolvedSourceHeight}
                  onChange={videoCropAction.setDraftCrop}
                  onAspectFree={() => videoCropAction.setPreset('free')}
                />
              ) : activeVideoInlineTool?.kind === 'subtitle-box' ? (
                <VideoSubtitleRemoveOverlay
                  regions={videoCleanAction.regionItems}
                  sourceWidth={videoCleanAction.resolvedSourceWidth}
                  sourceHeight={videoCleanAction.resolvedSourceHeight}
                  onAddRegion={videoCleanAction.addRegion}
                  onMoveRegion={videoCleanAction.moveRegion}
                  onRemoveRegion={videoCleanAction.removeRegion}
                />
              ) : activeVideoInlineTool?.kind === 'smart-extend' ? (
                <VideoSmartExtendCue />
              ) : undefined
            }
          />
        )}
        {materialType === 'image' && (
          <ImageNodeInlineToolHost
            mode={imageTools.mode}
            slot="overlay"
            acceptSlotPortal
            overlayContent={imageTools.inlineHostSlots.overlayContent}
            onDismiss={hasImageInlineSlots ? imageTools.closeMode : undefined}
          />
        )}
      </div>

      {materialType === 'image' && (
        <>
          <ImageNodeInlineToolHost
            mode={imageTools.mode}
            slot="top-bar"
            acceptSlotPortal
            topBarContent={imageTools.inlineHostSlots.topBarContent}
          />
          <ImageNodeInlineToolHost
            mode={imageTools.mode}
            slot="bottom-panel"
            acceptSlotPortal
            bottomPanelContent={imageTools.inlineHostSlots.bottomPanelContent}
            bottomPanelWidth={imageTools.inlineHostSlots.bottomPanelWidth}
          />
        </>
      )}

      {materialType === 'video' && (
        <VideoNodeInlineToolHost
          activeTool={activeVideoInlineTool}
          slot="bar"
          barContent={
            activeVideoInlineTool?.kind === 'trim' ? (
              <VideoTrimBar
                duration={
                  typeof (nodeData as Record<string, unknown>).duration === 'number'
                    ? ((nodeData as Record<string, unknown>).duration as number)
                    : 10
                }
                videoRef={videoElRef}
                onSeekPreview={handleSeekVideoPreview}
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={(params) => {
                  setActiveVideoInlineTool(null);
                  void videoTrimAction.runTrim(params);
                }}
              />
            ) : activeVideoInlineTool?.kind === 'crop' ? (
              <VideoCropBar
                crop={videoCropAction.draftCrop}
                preset={videoCropAction.preset}
                keepAudio={videoCropAction.keepAudio}
                sourceWidth={videoCropAction.resolvedSourceWidth}
                sourceHeight={videoCropAction.resolvedSourceHeight}
                onSelectPreset={videoCropAction.selectPreset}
                onToggleKeepAudio={() => videoCropAction.setKeepAudio((v) => !v)}
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={() => {
                  const snapshotCrop = videoCropAction.draftCrop;
                  const snapshotAudio = videoCropAction.keepAudio;
                  setActiveVideoInlineTool(null);
                  void videoCropAction.runCrop(snapshotCrop, snapshotAudio);
                }}
              />
            ) : activeVideoInlineTool?.kind === 'subtitle-auto' || activeVideoInlineTool?.kind === 'subtitle-box' ? (
              <VideoSubtitleRemoveBar
                mode={activeVideoInlineTool.kind === 'subtitle-auto' ? 'auto' : 'box'}
                method={videoCleanAction.method}
                boxCount={videoCleanAction.regions.length}
                canUndo={videoCleanAction.canUndo}
                canRedo={videoCleanAction.canRedo}
                keepAudio={videoCleanAction.keepAudio}
                onSelectMethod={videoCleanAction.setMethod}
                onUndo={videoCleanAction.undo}
                onRedo={videoCleanAction.redo}
                onClear={videoCleanAction.clearRegions}
                onToggleKeepAudio={() => videoCleanAction.setKeepAudio((v) => !v)}
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={() => {
                  const mode: SubtitleRemoveMode = activeVideoInlineTool.kind === 'subtitle-auto' ? 'auto' : 'box';
                  const snapRegions = [...videoCleanAction.regions];
                  const snapAudio = videoCleanAction.keepAudio;
                  const snapMethod = videoCleanAction.method;
                  setActiveVideoInlineTool(null);
                  void videoCleanAction.runClean(mode, snapRegions, snapAudio, snapMethod);
                }}
              />
            ) : activeVideoInlineTool?.kind === 'reshoot' ? (
              <VideoReshootBar
                duration={
                  typeof (nodeData as Record<string, unknown>).duration === 'number'
                    ? ((nodeData as Record<string, unknown>).duration as number)
                    : 10
                }
                videoRef={videoElRef}
                resolvedModel={videoReshootAction.resolvedModel}
                submitting={videoReshootAction.submitting}
                onSeekPreview={handleSeekVideoPreview}
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={(params) => { void videoReshootAction.runReshoot(params); }}
              />
            ) : activeVideoInlineTool?.kind === 'smart-extend' ? (
              <VideoSmartExtendBar
                duration={
                  typeof (nodeData as Record<string, unknown>).duration === 'number'
                    ? ((nodeData as Record<string, unknown>).duration as number)
                    : 10
                }
                videoRef={videoElRef}
                resolvedModel={videoSmartExtendAction.resolvedModel}
                submitting={videoSmartExtendAction.submitting}
                onSeekPreview={handleSeekVideoPreview}
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={(params) => { void videoSmartExtendAction.runExtend(params); }}
              />
            ) : activeVideoInlineTool?.kind === 'matting' ? (
              <VideoMattingBar
                onCancel={() => setActiveVideoInlineTool(null)}
                onConfirm={(draft) => {
                  setActiveVideoInlineTool(null);
                  void videoMattingAction.runMatting(draft);
                }}
              />
            ) : undefined
          }
        />
      )}

      {/* 配置面板（SRT 字幕节点防御性不渲染，闸门见 isConfigPanelVisible） */}
      {panelVisible && !isSrtSubtitle && !hasImageInlineSlots && (
        <ConfigPanelShell width={resolveConfigPanelShellWidth(nodeData)}>
          <ConfigPanel
            nodeId={id}
            nodeData={nodeData}
            catalog={catalog}
            onUpdateNodeData={updateNodeData}
            onGenerate={handleGenerate}
            execBusy={execBusy}
            isSubmitting={submitPending}
            onOpenResourcePicker={handleOpenResourcePicker}
            onOpenStyleLibrary={handleOpenStyleLibrary}
          />
        </ConfigPanelShell>
      )}

      <ResourcePickerModal
        key={JSON.stringify([resolvedWorkspaceId, id, resourcePicker.sessionId])}
        open={resourcePicker.open}
        nodeId={id}
        workspaceId={resolvedWorkspaceId}
        initialTab={resourcePicker.initialTab}
        slotTarget={resourcePicker.slotTarget}
        mode={resourcePicker.mode}
        targetSlotIndex={resourcePicker.targetSlotIndex}
        slotState={nodeData.slotState as NodeSlotEngineState | undefined}
        onCancel={resourcePicker.closePicker}
        onCommit={resourcePicker.commit}
      />

      <StyleLibraryModal
        open={styleModalOpen}
        activeStyleIds={attachedStyleRefs.map((item) => item.id)}
        onSelect={handleSelectStyle}
        onClose={() => setStyleModalOpen(false)}
      />

      {materialType === 'image' && <ImageToolsOverlayHost {...imageTools.overlayProps} />}
      {isImageInlineMigrated && (
        <ImageInlineToolSession
          overlayProps={imageTools.overlayProps}
          sourceWidth={nodeData.dimensions?.width}
          sourceHeight={nodeData.dimensions?.height}
        />
      )}

      {materialType === 'video' && (
        <>
          <VideoToolbarCustomizeModal
            open={videoCustomizeOpen}
            pinnedTools={pinnedVideoTools}
            onSave={savePinnedVideoTools}
            onClose={() => setVideoCustomizeOpen(false)}
            renderToolIcon={renderVideoToolIcon}
          />
          <VideoPreviewModal
            open={videoPreviewOpen}
            src={previewUrl || mediaUrl}
            title={label}
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            onClose={() => setVideoPreviewOpen(false)}
          />
          <VideoBreakdownModal
            open={videoBreakdownOpen}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            anchorRef={nodeCardRef}
            videoUrl={previewUrl || mediaUrl}
            onConfirm={(dims) => { void videoBreakdownAction.runBreakdown(dims); }}
            onClose={() => setVideoBreakdownOpen(false)}
          />
          <VideoDepthModal
            open={videoDepthOpen}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            anchorRef={nodeCardRef}
            videoUrl={previewUrl || mediaUrl}
            onConfirm={(opts) => { void handleDepthVideo(opts); }}
            onClose={() => setVideoDepthOpen(false)}
          />
          <VideoReversePromptModal
            open={videoReversePromptOpen}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            anchorRef={nodeCardRef}
            videoUrl={previewUrl || mediaUrl}
            onConfirm={(opts) => { void videoReversePromptAction.runReversePrompt(opts); }}
            onClose={() => setVideoReversePromptOpen(false)}
          />
          <VideoElementReplaceModal
            open={videoElementReplaceOpen}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            anchorRef={nodeCardRef}
            videoUrl={previewUrl || mediaUrl}
            candidates={videoElementReplaceAction.candidates}
            models={videoElementReplaceAction.models}
            onConfirm={(payload) => {
              if (videoElementReplaceAction.runElementReplace(payload)) {
                setVideoElementReplaceOpen(false);
              }
            }}
            onClose={() => setVideoElementReplaceOpen(false)}
          />
          <VideoCreativeIntroModal
            open={videoCreativeIntroOpen}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : 10
            }
            videoUrl={previewUrl || mediaUrl}
            imageModel={videoCreativeIntroAction.imageModel}
            videoModel={videoCreativeIntroAction.videoModel}
            onConfirm={videoCreativeIntroAction.runCreativeIntro}
            onClose={() => setVideoCreativeIntroOpen(false)}
          />
          <VideoUpscaleModal
            open={videoUpscaleOpen}
            label={label}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            models={videoUpscaleAction.models}
            onConfirm={(payload) => {
              if (videoUpscaleAction.runUpscale(payload)) {
                setVideoUpscaleOpen(false);
              }
            }}
            onClose={() => setVideoUpscaleOpen(false)}
          />
          <VideoRetimeModal
            open={videoRetimeOpen}
            label={label}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            onConfirm={(draft) => {
              setVideoRetimeOpen(false);
              void videoRetimeAction.runRetime(draft);
            }}
            onClose={() => setVideoRetimeOpen(false)}
          />
          <VideoSlowmoCompareModal
            open={slowmoCompareOpen}
            label={label}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            onConfirm={(draft) => {
              setSlowmoCompareOpen(false);
              void videoCompareAction.runRevealSlowmo(draft);
            }}
            onClose={() => setSlowmoCompareOpen(false)}
          />
          <VideoSceneSplitModal
            open={videoSceneSplitOpen}
            workspaceId={resolvedWorkspaceId}
            nodeId={id}
            videoPath={pickLocalVideoPath({
              realPath: nodeData.realPath,
              relativePath: nodeData.relativePath,
              mediaUrl,
              previewUrl,
            })}
            label={label}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            width={nodeData.dimensions?.width}
            height={nodeData.dimensions?.height}
            onConfirm={(segments, keepAudio) => {
              setVideoSceneSplitOpen(false);
              void videoSceneSplitAction.runSceneSplit(segments, keepAudio);
            }}
            onClose={() => setVideoSceneSplitOpen(false)}
          />
          <VideoDubbingModal
            open={videoDubbingOpen}
            label={label}
            durationSeconds={
              typeof (nodeData as Record<string, unknown>).duration === 'number'
                ? ((nodeData as Record<string, unknown>).duration as number)
                : undefined
            }
            voiceSelection={videoDubbingAction.voiceSelection}
            onPrepare={videoDubbingAction.prepareDubbing}
            onConfirmRender={videoDubbingAction.startDubbingRender}
            onClose={() => setVideoDubbingOpen(false)}
          />
        </>
      )}
      {materialType === 'audio' && audioTools.translateModalOpen && (
        <AudioTranslateModal
          open
          onConfirm={audioTools.confirmTranslate}
          onClose={audioTools.closeTranslateModal}
        />
      )}
      {materialType === 'audio' && audioLipSyncOpen && (
        <VideoLipSyncModal
          open
          workspaceId={resolvedWorkspaceId}
          lockedAudio={lockedAudioLipSyncCandidate}
          imageCandidates={audioLipSyncImageCandidates}
          onSubmit={(payload) => {
            const ok = commitLipSyncNode({
              workspaceId: resolvedWorkspaceId,
              imageNodeId: payload.imageNodeId,
              audioNodeId: payload.audioNodeId ?? id,
              label: label ? `${label} ${t('videoLipSync.nodeLabel')}` : t('videoLipSync.nodeLabel'),
              model: payload.model,
              validatedParams: payload.validatedParams,
              noWorkspaceMessage: t('videoLipSync.noWorkspace'),
              createFailedMessage: t('videoLipSync.createFailed'),
            });
            if (ok) setAudioLipSyncOpen(false);
          }}
          onClose={() => setAudioLipSyncOpen(false)}
        />
      )}
    </div>
    </ImageInlineSlotsProvider>
  );
};

export default memo(MaterialNode);
