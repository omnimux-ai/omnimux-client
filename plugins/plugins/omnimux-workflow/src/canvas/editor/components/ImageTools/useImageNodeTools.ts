import type React from 'react';
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Crop,
  Eraser,
  Expand,
  Grid3x3,
  Layers,
  LayoutGrid,
  Maximize2,
  Mic,
  MousePointerClick,
  Orbit,
  Paintbrush,
  PenLine,
  RefreshCw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Sun,
} from 'lucide-react';
import { getLocale, useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { toast } from '../../../ui';
import type { FloatingPillAction, FloatingPillMenuItem } from '../FloatingTopPill';
import {
  getImageToolMeta,
  listMoreMenuImageTools,
} from '../../../../shared/imageTools/registry.ts';
import {
  loadPinnedToolIds,
  savePinnedToolIds,
} from '../../../../shared/imageTools/toolbarPreferences.ts';
import {
  IMAGE_TOOLBAR_PREFS_EVENT,
  type ImageToolId,
  type ImageToolMode,
  type ResolvedImageEditModel,
} from '../../../../shared/imageTools/types.ts';
import {
  GRID_SPLIT_PRESETS,
} from '../../../../shared/imageTools/gridSplitPlanner.ts';
import { normalizedCropToPixels, type CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { AnnotationItem } from '../../../../shared/imageTools/annotateModel.ts';
import { resolveImageEditModel } from '../../../../shared/imageTools/catalogResolver.ts';
import {
  listPresetWorkflowsByGroup,
  resolvePresetLaunchConfig,
  type PresetWorkflowSpec,
} from '../../../../shared/imageTools/presetWorkflows.ts';
import { compositeAnnotationsToBlob, cropImageToBlob, rotateImage90Blob } from './imageCanvasProcessor.ts';
import { runLocalDerivedImageTool, runLocalGridSplitTool, runLocalWatermarkRemoveTool, spawnCloudImageEditNode } from './derivedImageNodeRunner.ts';
import { runGuidedCloudImageEdit } from './guideImageEditRunner.ts';
import {
  createInitialImageUpscaleDraft,
  listImageUpscaleModels,
  validateImageUpscaleSelection,
} from '../../../../shared/imageTools/imageUpscaleContract.ts';
import {
  createInitialImageCutoutDraft,
  listImageCutoutModels,
  validateImageCutoutSelection,
} from '../../../../shared/imageTools/imageCutoutContract.ts';
import {
  createInitialLipSyncDraft,
  listLipSyncModels,
  validateLipSyncSelection,
} from '../../../../shared/videoTools/lipSyncContract.ts';
import { planImageUpscaleNode } from '../../../../shared/imageTools/planImageUpscaleDownstream.ts';
import { planImageCutoutNode } from '../../../../shared/imageTools/planImageCutoutDownstream.ts';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import type { ImageWatermarkSubmitPayload } from './ImageWatermarkRemoveOverlay';
import type { LayerSeparationSubmitPayload } from './ImageLayerSeparationOverlay';
import { runLayerSeparationTool } from './layerSeparationNodeRunner.ts';
import { commitLipSyncNode } from '../../utils/commitLipSyncNode.ts';
import type { MaskEditorSubmitPayload } from './ImageMaskEditorOverlay';
import type { ElementEditSubmitPayload } from './ElementEditOverlay';
import type { OutpaintSubmitPayload } from './OutpaintOverlay';
import {
  IMAGE_ANNOTATE_ORIGIN,
  IMAGE_CROP_ORIGIN,
  IMAGE_ROTATE_ORIGIN,
} from '../../utils/derivedTaskActivity.ts';
import { runImageReversePromptTool } from './reversePromptNodeRunner.ts';
import { GridSplitPicker } from './GridSplitMenu.tsx';
import type { GridSplitConfirmPayload } from './ImageGridSplitOverlay';
import type { ImageToolsOverlayHostProps } from './ImageToolsOverlayHost';
import { isInlineImageToolMode } from '../../../../shared/imageTools/inlineCarrier.ts';
import { DEFAULT_ORIGIN_PANEL_SHELL_WIDTH } from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { findCanvasNodeElement, type RevealToolTarget } from '../../utils/runToolViewportPan.ts';

export interface UseImageNodeToolsInput {
  nodeId: string;
  materialType: string;
  kind: 'generate' | 'import';
  workspaceId: string | null;
  previewUrl?: string;
  label?: string;
  isGenerating: boolean;
  isOffline: boolean;
  onReplace: () => void;
  saveFileAction: FloatingPillAction;
  chatAction: FloatingPillAction;
  onRevealNodeForTool?: (target: RevealToolTarget) => void;
}

export interface ImageInlineHostSlots {
  topBarContent?: React.ReactNode;
  overlayContent?: React.ReactNode;
  bottomPanelContent?: React.ReactNode;
  bottomPanelWidth?: number;
}

export interface UseImageNodeToolsResult {
  mode: ImageToolMode;
  pinnedIds: ImageToolId[];
  pillActions: FloatingPillAction[];
  savePins: (nextIds: ImageToolId[]) => void;
  closeMode: () => void;
  overlayProps: ImageToolsOverlayHostProps;
  inlineHostSlots: ImageInlineHostSlots;
}

export function useImageNodeTools(input: UseImageNodeToolsInput): UseImageNodeToolsResult {
  const {
    nodeId,
    materialType,
    kind,
    workspaceId,
    previewUrl,
    label,
    isGenerating,
    isOffline,
    onReplace,
    saveFileAction,
    chatAction,
    onRevealNodeForTool,
  } = input;

  const t = useT();
  const [mode, setMode] = useState<ImageToolMode>('idle');
  const [gridSplitSpec, setGridSplitSpec] = useState<{ rows: number; cols: number } | null>(null);
  const [pinnedIds, setPinnedIds] = useState<ImageToolId[]>(() => loadPinnedToolIds());
  const workspaceIdRef = useRef<string | null>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const onRevealNodeForToolRef = useRef(onRevealNodeForTool);
  onRevealNodeForToolRef.current = onRevealNodeForTool;
  const pendingRevealRaf1Ref = useRef<number | null>(null);
  const pendingRevealRaf2Ref = useRef<number | null>(null);

  const cancelPendingReveal = useCallback(() => {
    if (typeof cancelAnimationFrame !== 'function') return;
    if (pendingRevealRaf1Ref.current !== null) {
      cancelAnimationFrame(pendingRevealRaf1Ref.current);
      pendingRevealRaf1Ref.current = null;
    }
    if (pendingRevealRaf2Ref.current !== null) {
      cancelAnimationFrame(pendingRevealRaf2Ref.current);
      pendingRevealRaf2Ref.current = null;
    }
  }, []);

  const scheduleReveal = useCallback((target: RevealToolTarget) => {
    if (!onRevealNodeForToolRef.current || typeof requestAnimationFrame !== 'function') return;
    cancelPendingReveal();
    pendingRevealRaf1Ref.current = requestAnimationFrame(() => {
      pendingRevealRaf1Ref.current = null;
      pendingRevealRaf2Ref.current = requestAnimationFrame(() => {
        pendingRevealRaf2Ref.current = null;
        onRevealNodeForToolRef.current?.(target);
      });
    });
  }, [cancelPendingReveal]);

  const getCurrentWorkspaceId = useCallback(() => workspaceIdRef.current, []);

  useEffect(() => {
    return () => {
      workspaceIdRef.current = null;
      cancelPendingReveal();
    };
  }, [cancelPendingReveal]);

  useEffect(() => {
    if (!isInlineImageToolMode(mode)) return undefined;
    if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return undefined;
    let cancelled = false;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let observer: ResizeObserver | null = null;
    let panelEl: HTMLElement | null = null;
    let primaryPointerDown = false;
    let lastHeight = 0;

    const onPanelPointerDown = (event: PointerEvent) => {
      if (event.button === 0) primaryPointerDown = true;
    };
    const onWindowPointerEnd = () => {
      if (primaryPointerDown) {
        primaryPointerDown = false;
        if (panelEl) {
          lastHeight = panelEl.getBoundingClientRect().height;
        }
      }
    };

    raf1 = requestAnimationFrame(() => {
      raf1 = null;
      if (cancelled) return;
      raf2 = requestAnimationFrame(() => {
        raf2 = null;
        if (cancelled) return;
        onRevealNodeForToolRef.current?.({ nodeId, carrier: 'inline', imageMode: mode });
        if (typeof ResizeObserver === 'undefined') return;
        panelEl = findCanvasNodeElement(nodeId)?.querySelector<HTMLElement>('[data-image-inline-bottom-panel]') ?? null;
        if (!panelEl) return;
        lastHeight = panelEl.getBoundingClientRect().height;
        panelEl.addEventListener('pointerdown', onPanelPointerDown);
        window.addEventListener('pointerup', onWindowPointerEnd, { capture: true });
        window.addEventListener('pointercancel', onWindowPointerEnd, { capture: true });
        window.addEventListener('blur', onWindowPointerEnd);
        observer = new ResizeObserver(() => {
          if (cancelled || !panelEl) return;
          const nextHeight = panelEl.getBoundingClientRect().height;
          if (nextHeight < lastHeight) {
            lastHeight = nextHeight;
            return;
          }
          if (nextHeight - lastHeight > 24 && !primaryPointerDown) {
            lastHeight = nextHeight;
            onRevealNodeForToolRef.current?.({ nodeId, carrier: 'inline', imageMode: mode });
          }
        });
        observer.observe(panelEl);
      });
    });

    return () => {
      cancelled = true;
      if (typeof cancelAnimationFrame === 'function') {
        if (raf1 !== null) cancelAnimationFrame(raf1);
        if (raf2 !== null) cancelAnimationFrame(raf2);
      }
      if (observer) observer.disconnect();
      if (panelEl) panelEl.removeEventListener('pointerdown', onPanelPointerDown);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerup', onWindowPointerEnd, { capture: true });
        window.removeEventListener('pointercancel', onWindowPointerEnd, { capture: true });
        window.removeEventListener('blur', onWindowPointerEnd);
      }
    };
  }, [mode, nodeId]);
  const reversingRef = useRef(false);
  const relightingRef = useRef(false);
  const emotioningRef = useRef(false);
  const maskSubmittingRef = useRef(false);
  const elementSubmittingRef = useRef(false);
  const outpaintingRef = useRef(false);
  const layerSeparatingRef = useRef(false);

  useEffect(() => {
    if (mode !== 'relight') relightingRef.current = false;
    if (mode !== 'emotion') emotioningRef.current = false;
  }, [mode]);

  useEffect(() => {
    if (mode === 'lightbox' && !previewUrl) {
      setMode('idle');
    } else if (mode === 'crop' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'grid_split' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
      setGridSplitSpec(null);
    } else if (mode === 'annotate' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'multi_angle' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'relight' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'emotion' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if ((mode === 'erase' || mode === 'inpaint') && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'element_edit' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'outpaint' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'remove_watermark' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    } else if (mode === 'layer_separation' && (!previewUrl || isOffline || isGenerating)) {
      setMode('idle');
    }
  }, [isGenerating, isOffline, mode, previewUrl]);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ pinnedIds?: ImageToolId[] }>).detail;
      if (detail?.pinnedIds) setPinnedIds(detail.pinnedIds);
      else setPinnedIds(loadPinnedToolIds());
    };
    window.addEventListener(IMAGE_TOOLBAR_PREFS_EVENT, sync);
    return () => window.removeEventListener(IMAGE_TOOLBAR_PREFS_EVENT, sync);
  }, []);

  const savePins = useCallback((nextIds: ImageToolId[]) => {
    const saved = savePinnedToolIds(nextIds);
    setPinnedIds(saved);
  }, []);

  const closeMode = useCallback(() => {
    setMode('idle');
    setGridSplitSpec(null);
  }, []);

  const canOperateImage = materialType === 'image' && Boolean(previewUrl) && !isOffline && !isGenerating;

  const handleRotate = useCallback(() => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    const nextLabel = label ? `${label} ${t('imgTool.rotate.suffix')}` : t('imgTool.rotate.title');
    void runLocalDerivedImageTool({
      sourceNodeId: nodeId,
      workspaceId,
      origin: IMAGE_ROTATE_ORIGIN,
      label: nextLabel,
      filename: `rotated_${Date.now()}.png`,
      extraData: { sourceImageUrl: previewUrl },
      getCurrentWorkspaceId,
      produce: (signal) => rotateImage90Blob(previewUrl, signal),
      onError: (msg) => toast.error(msg || t('imgTool.rotate.failed')),
    });
  }, [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId]);

  const handleGridSplit = useCallback((rows: number, cols: number) => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    setGridSplitSpec({ rows, cols });
    setMode('grid_split');
  }, [canOperateImage, previewUrl, t, workspaceId]);

  const handleConfirmGridSplit = useCallback((payload: GridSplitConfirmPayload) => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    if (payload.selectedIndices.length === 0) return;
    setMode('idle');
    setGridSplitSpec(null);
    const baseLabel = label || t('imgTool.gridSplit.tileBase');
    void runLocalGridSplitTool({
      sourceNodeId: nodeId,
      workspaceId,
      imageUrl: previewUrl,
      baseLabel,
      rows: payload.rows,
      cols: payload.cols,
      selectedIndices: payload.selectedIndices,
      createGroup: payload.createGroup,
      groupTitle: label ? `${label} ${t('imgTool.gridSplit.groupTitle')}` : t('imgTool.gridSplit.groupTitle'),
      ...(payload.upscale
        ? {
          upscale: {
            model: payload.upscale.model,
            validatedParams: payload.upscale.validatedParams,
            labelSuffix: t('imgTool.hdUpscale.suffix'),
          },
        }
        : {}),
      getCurrentWorkspaceId,
      onError: (msg) => toast.error(msg || t('imgTool.gridSplit.failed')),
    });
  }, [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId]);

  const handleSaveAnnotate = useCallback((items: AnnotationItem[]) => {
    if (!canOperateImage || !previewUrl || items.length === 0) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    setMode('idle');
    const nextLabel = label ? `${label} ${t('imgTool.annotate.suffix')}` : t('imgTool.annotate.title');
    void runLocalDerivedImageTool({
      sourceNodeId: nodeId,
      workspaceId,
      origin: IMAGE_ANNOTATE_ORIGIN,
      label: nextLabel,
      filename: `annotated_${Date.now()}.png`,
      extraData: { sourceImageUrl: previewUrl, annotateItems: items },
      getCurrentWorkspaceId,
      produce: (signal) => compositeAnnotationsToBlob(previewUrl, items, signal),
      onError: (msg) => toast.error(msg || t('imgTool.annotate.failed')),
    });
  }, [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId]);

  const handleReversePrompt = useCallback(async () => {
    if (!canOperateImage || !previewUrl || reversingRef.current) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    reversingRef.current = true;
    try {
      const nodeLabel = label
        ? `${label} ${t('imgTool.reversePrompt.suffix')}`
        : t('imgTool.reversePrompt.title');
      await runImageReversePromptTool({
        sourceNodeId: nodeId,
        workspaceId,
        imagePath: previewUrl,
        sourceLabel: label,
        nodeLabel,
        runningMessage: t('imgTool.reversePrompt.running'),
        locale: getLocale() === 'en' ? 'en' : 'zh',
        fallbackError: t('imgTool.reversePrompt.failed'),
        onError: (msg) => toast.error(msg || t('imgTool.reversePrompt.failed')),
      });
    } finally {
      reversingRef.current = false;
    }
  }, [canOperateImage, label, nodeId, previewUrl, t, workspaceId]);

  const handleLaunchPreset = useCallback((preset: PresetWorkflowSpec) => {
    if (!canOperateImage || !previewUrl) return;
    const model = resolveImageEditModel(useCanvasStore.getState().catalogRuntime);
    if (!model) {
      toast.error(t('imgTool.preset.noModel'));
      return;
    }
    const cfg = resolvePresetLaunchConfig(preset, model);
    const presetLabel = t(preset.labelKey as 'imgTool.preset.multiCamera9');
    const createdId = spawnCloudImageEditNode({
      sourceNodeId: nodeId,
      model,
      prompt: cfg.prompt,
      label: label ? `${label} ${presetLabel}` : presetLabel,
      aspectRatio: cfg.aspectRatio,
      preferredAspectRatio: cfg.preferredAspectRatio,
      nodeWidth: cfg.nodeWidth,
      nodeHeight: cfg.nodeHeight,
      presetMeta: cfg.presetMeta,
      origin: cfg.origin,
      autoRun: false,
    });
    if (createdId) {
      scheduleReveal({
        nodeId: createdId,
        carrier: 'downstream',
        panelWidthPx: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
      });
    }
  }, [canOperateImage, label, nodeId, previewUrl, scheduleReveal, t]);

  const nineGridSubItems = useMemo<FloatingPillMenuItem[]>(
    () => listPresetWorkflowsByGroup('nine_grid').map((preset) => ({
      key: `preset-${preset.id}`,
      label: t(preset.labelKey as 'imgTool.preset.multiCamera9'),
      onClick: () => handleLaunchPreset(preset),
    })),
    [handleLaunchPreset, t],
  );

  const portraitSubItems = useMemo<FloatingPillMenuItem[]>(
    () => [
      ...listPresetWorkflowsByGroup('portrait').map((preset) => ({
        key: `preset-${preset.id}`,
        label: t(preset.labelKey as 'imgTool.preset.portraitAdjust'),
        onClick: () => handleLaunchPreset(preset),
      })),
      {
        key: 'portrait-emotion-adjust',
        label: t('imgTool.emotion.title'),
        icon: Smile,
        onClick: () => setMode('emotion'),
      },
    ],
    [handleLaunchPreset, t],
  );

  const panoramaPreset = useMemo(
    () => listPresetWorkflowsByGroup('panorama')[0],
    [],
  );

  const gridSplitMenuItems = useMemo<FloatingPillMenuItem[]>(() => [
    ...GRID_SPLIT_PRESETS.map((preset) => ({
      key: `grid-split-${preset.rows}x${preset.cols}`,
      label: t(preset.labelKey as 'imgTool.gridSplit.preset2x2'),
      onClick: () => { handleGridSplit(preset.rows, preset.cols); },
    })),
    {
      key: 'grid-split-custom',
      label: t('imgTool.gridSplit.custom'),
      dividerBefore: true,
      customSubContent: ({ closeMenus }) => createElement(GridSplitPicker, {
        onSelect: (r, c) => { handleGridSplit(r, c); },
        onClose: closeMenus,
      }),
    },
  ], [handleGridSplit, t]);

  const handleApplyCrop = useCallback((rect: CropRect) => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    setMode('idle');
    const nextLabel = label ? `${label} ${t('imgTool.crop.suffix')}` : t('imgTool.crop.title');
    void runLocalDerivedImageTool({
      sourceNodeId: nodeId,
      workspaceId,
      origin: IMAGE_CROP_ORIGIN,
      label: nextLabel,
      filename: `cropped_${Date.now()}.png`,
      extraData: { sourceImageUrl: previewUrl, cropRect: rect },
      getCurrentWorkspaceId,
      produce: (signal) => cropImageToBlob(previewUrl, (w, h) => normalizedCropToPixels(rect, w, h), signal),
      onError: (msg) => toast.error(msg || t('imgTool.crop.failed')),
    });
  }, [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId]);

  const handleSubmitMultiAngle = useCallback(
    ({ prompt, model }: { prompt: string; model: ResolvedImageEditModel }) => {
      if (!canOperateImage || !previewUrl) return;
      setMode('idle');
      const nextLabel = label
        ? `${label} ${t('imgTool.multiAngle.suffix')}`
        : t('imgTool.multiAngle.title');
      spawnCloudImageEditNode({
        sourceNodeId: nodeId,
        model,
        prompt,
        label: nextLabel,
        origin: 'image_multi_angle',
        autoRun: true,
        onError: (msg) => toast.error(msg || t('imgTool.multiAngle.failed')),
      });
    },
    [canOperateImage, label, nodeId, previewUrl, t],
  );

  const handleSubmitRelight = useCallback(
    ({ prompt, model }: { prompt: string; model: ResolvedImageEditModel }) => {
      if (!canOperateImage || !previewUrl || relightingRef.current) return;
      relightingRef.current = true;
      setMode('idle');
      const nextLabel = label
        ? `${label} ${t('imgTool.relight.suffix')}`
        : t('imgTool.relight.title');
      spawnCloudImageEditNode({
        sourceNodeId: nodeId,
        model,
        prompt,
        label: nextLabel,
        origin: 'image_relight',
        autoRun: true,
        onError: (msg) => toast.error(msg || t('imgTool.relight.failed')),
      });
    },
    [canOperateImage, label, nodeId, previewUrl, t],
  );

  const handleSubmitEmotion = useCallback(
    ({ prompt, model }: { prompt: string; model: ResolvedImageEditModel }) => {
      if (!canOperateImage || !previewUrl || emotioningRef.current) return;
      emotioningRef.current = true;
      setMode('idle');
      const nextLabel = label
        ? `${label} ${t('imgTool.emotion.suffix')}`
        : t('imgTool.emotion.title');
      spawnCloudImageEditNode({
        sourceNodeId: nodeId,
        model,
        prompt,
        label: nextLabel,
        origin: 'image_emotion_adjust',
        autoRun: true,
        onError: (msg) => toast.error(msg || t('imgTool.emotion.failed')),
      });
    },
    [canOperateImage, label, nodeId, previewUrl, t],
  );

  const handleSubmitMask = useCallback(
    (payload: MaskEditorSubmitPayload) => {
      if (!canOperateImage || !previewUrl || maskSubmittingRef.current) return;
      if (!workspaceId) {
        toast.error(t('imgTool.error.noWorkspace'));
        return;
      }
      maskSubmittingRef.current = true;
      setMode('idle');
      const isErase = payload.variant === 'erase';
      const titleKey = isErase ? 'imgTool.mask.eraseTitle' : 'imgTool.mask.inpaintTitle';
      const suffixKey = isErase ? 'imgTool.mask.eraseSuffix' : 'imgTool.mask.inpaintSuffix';
      const resultLabel = label ? `${label} ${t(suffixKey)}` : t(titleKey);
      const guideLabel = label ? `${label} ${t('imgTool.mask.guideSuffix')}` : t('imgTool.mask.guideSuffix');
      void runGuidedCloudImageEdit({
        sourceNodeId: nodeId,
        workspaceId,
        guideOrigin: isErase ? 'image_erase_guide' : 'image_inpaint_guide',
        guideLabel,
        guideFilename: `${payload.variant}_mask_${Date.now()}.png`,
        guideBlob: payload.guideBlob,
        guideWidth: payload.guideWidth,
        guideHeight: payload.guideHeight,
        resultOrigin: isErase ? 'image_erase' : 'image_inpaint',
        resultLabel,
        prompt: payload.prompt,
        model: payload.model,
        useDualRef: payload.useDualRef,
        aspectRatio: payload.aspectRatio,
        resolution: payload.resolution,
        autoRun: true,
        getCurrentWorkspaceId,
        onError: (msg) => toast.error(msg || t('imgTool.mask.failed')),
      }).finally(() => {
        maskSubmittingRef.current = false;
      });
    },
    [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId],
  );

  const handleMaskError = useCallback(
    (message: string) => toast.error(message || t('imgTool.mask.failed')),
    [t],
  );

  const handleSubmitElementEdit = useCallback(
    (payload: ElementEditSubmitPayload) => {
      if (!canOperateImage || !previewUrl || elementSubmittingRef.current) return;
      if (!workspaceId) {
        toast.error(t('imgTool.error.noWorkspace'));
        return;
      }
      elementSubmittingRef.current = true;
      setMode('idle');
      const resultLabel = label ? `${label} ${t('imgTool.elEdit.suffix')}` : t('imgTool.elEdit.title');
      const guideLabel = label ? `${label} ${t('imgTool.elEdit.guideSuffix')}` : t('imgTool.elEdit.guideSuffix');
      void runGuidedCloudImageEdit({
        sourceNodeId: nodeId,
        workspaceId,
        guideOrigin: 'image_element_edit_guide',
        guideLabel,
        guideFilename: `element_guide_${Date.now()}.png`,
        guideBlob: payload.guideBlob,
        guideWidth: payload.guideWidth,
        guideHeight: payload.guideHeight,
        resultOrigin: 'image_element_edit',
        resultLabel,
        prompt: payload.prompt,
        model: payload.model,
        useDualRef: payload.useDualRef,
        autoRun: true,
        getCurrentWorkspaceId,
        onError: (msg) => toast.error(msg || t('imgTool.elEdit.failed')),
      }).finally(() => {
        elementSubmittingRef.current = false;
      });
    },
    [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId],
  );

  const handleElementEditError = useCallback(
    (message: string) => toast.error(message || t('imgTool.elEdit.failed')),
    [t],
  );

  const handleSubmitOutpaint = useCallback(
    (payload: OutpaintSubmitPayload) => {
      if (!canOperateImage || !previewUrl || outpaintingRef.current) return;
      if (!workspaceId) {
        toast.error(t('imgTool.error.noWorkspace'));
        return;
      }
      outpaintingRef.current = true;
      setMode('idle');
      const resultLabel = label ? `${label} ${t('imgTool.outpaint.suffix')}` : t('imgTool.outpaint.title');
      const guideLabel = label ? `${label} ${t('imgTool.outpaint.guideSuffix')}` : t('imgTool.outpaint.guideSuffix');
      void runGuidedCloudImageEdit({
        sourceNodeId: nodeId,
        workspaceId,
        guideOrigin: 'image_outpaint_guide',
        guideLabel,
        guideFilename: `outpaint_guide_${Date.now()}.png`,
        guideBlob: payload.guideBlob,
        guideWidth: payload.guideWidth,
        guideHeight: payload.guideHeight,
        resultOrigin: 'image_outpaint',
        resultLabel,
        prompt: payload.prompt,
        model: payload.model,
        useDualRef: false,
        aspectRatio: payload.aspectRatio,
        autoRun: true,
        getCurrentWorkspaceId,
        onError: (msg) => toast.error(msg || t('imgTool.outpaint.failed')),
      }).finally(() => {
        outpaintingRef.current = false;
      });
    },
    [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId],
  );

  const handleOutpaintError = useCallback(
    (message: string) => toast.error(message || t('imgTool.outpaint.failed')),
    [t],
  );
  const handleCreateHdUpscale = useCallback(() => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const source = store.nodes.find((n) => n.id === nodeId);
    if (!source) {
      toast.error(t('imgTool.hdUpscale.createFailed'));
      return;
    }
    const models = listImageUpscaleModels(store.catalogRuntime);
    const model = models[0] ?? null;
    const validation = model ? validateImageUpscaleSelection(model, createInitialImageUpscaleDraft(model)) : null;
    const validatedParams = validation?.ok ? validation.params : {};
    const sourceData = (source.data as Record<string, unknown> | undefined) ?? {};
    const dims = sourceData.dimensions as { width?: number; height?: number } | undefined;
    const sourceWidth = Number(sourceData.nodeWidth) || 350;
    const resultLabel = label
      ? `${label} ${t('imgTool.hdUpscale.suffix')}`
      : t('imgTool.hdUpscale.title');
    const plan = planImageUpscaleNode({
      sourceImageNodeId: nodeId,
      sourcePosition: source.position ?? { x: 0, y: 0 },
      sourceNodeWidth: sourceWidth,
      parentGroupId: source.parentId,
      label: resultLabel,
      model,
      validatedParams,
      aspectWidth: dims?.width,
      aspectHeight: dims?.height,
      currentNodes: store.nodes as never[],
    });
    const nodesWithWs = plan.addNodes.map((n) => ({
      ...n,
      data: { ...(n.data ?? {}), __workspaceId: workspaceId },
    }));
    const groupPatch = source.parentId
      ? buildParentGroupExpansionPatch(store.nodes as never[], source.parentId, nodesWithWs as never[], [])
      : null;
    const applied = store.applyCanvasInputMutation(
      {
        addNodes: nodesWithWs as never[],
        addEdges: plan.addEdges as never[],
        nodePatches: groupPatch ? [groupPatch as never] : [],
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('imgTool.hdUpscale.createFailed'));
      return;
    }
    store.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === plan.targetNodeId })));
    store.setSelectedElement('node', plan.targetNodeId);
    setMode('idle');
    scheduleReveal({ nodeId: plan.targetNodeId, carrier: 'downstream', panelWidthPx: 420 });
  }, [canOperateImage, label, nodeId, previewUrl, scheduleReveal, t, workspaceId]);
  const handleCreateRemoveBackground = useCallback(() => {
    if (!canOperateImage || !previewUrl) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const source = store.nodes.find((n) => n.id === nodeId);
    if (!source) {
      toast.error(t('imgTool.cutout.createFailed'));
      return;
    }
    const models = listImageCutoutModels(store.catalogRuntime);
    const model = models[0] ?? null;
    const validation = model ? validateImageCutoutSelection(model, createInitialImageCutoutDraft(model)) : null;
    const validatedParams = validation?.ok ? validation.params : {};
    const sourceData = (source.data as Record<string, unknown> | undefined) ?? {};
    const dims = sourceData.dimensions as { width?: number; height?: number } | undefined;
    const sourceWidth = Number(sourceData.nodeWidth) || 350;
    const resultLabel = label
      ? `${label} ${t('imgTool.cutout.suffix')}`
      : t('imgTool.cutout.title');
    const plan = planImageCutoutNode({
      sourceImageNodeId: nodeId,
      sourcePosition: source.position ?? { x: 0, y: 0 },
      sourceNodeWidth: sourceWidth,
      parentGroupId: source.parentId,
      label: resultLabel,
      model,
      validatedParams,
      subjectHint: '',
      aspectWidth: dims?.width,
      aspectHeight: dims?.height,
      currentNodes: store.nodes as never[],
    });
    const nodesWithWs = plan.addNodes.map((n) => ({
      ...n,
      data: { ...(n.data ?? {}), __workspaceId: workspaceId },
    }));
    const groupPatch = source.parentId
      ? buildParentGroupExpansionPatch(store.nodes as never[], source.parentId, nodesWithWs as never[], [])
      : null;
    const applied = store.applyCanvasInputMutation(
      {
        addNodes: nodesWithWs as never[],
        addEdges: plan.addEdges as never[],
        nodePatches: groupPatch ? [groupPatch as never] : [],
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('imgTool.cutout.createFailed'));
      return;
    }
    store.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === plan.targetNodeId })));
    store.setSelectedElement('node', plan.targetNodeId);
    setMode('idle');
    scheduleReveal({ nodeId: plan.targetNodeId, carrier: 'downstream', panelWidthPx: 420 });
  }, [canOperateImage, label, nodeId, previewUrl, scheduleReveal, t, workspaceId]);
  const handleSubmitRemoveWatermark = useCallback(
    (payload: ImageWatermarkSubmitPayload) => {
      if (!canOperateImage || !previewUrl) return;
      if (!workspaceId) {
        toast.error(t('imgTool.error.noWorkspace'));
        return;
      }
      setMode('idle');
      const sourceNode = useCanvasStore.getState().nodes.find((n) => n.id === nodeId);
      const sourceData = (sourceNode?.data as Record<string, unknown> | undefined) ?? {};
      const resolvedImagePath =
        (typeof sourceData.relativePath === 'string' && sourceData.relativePath)
        || (typeof sourceData.mediaUrl === 'string' && sourceData.mediaUrl)
        || (typeof sourceData.realPath === 'string' && sourceData.realPath)
        || previewUrl;
      const resultLabel = label
        ? `${label} ${t('imgTool.watermark.suffix')}`
        : t('imgTool.watermark.title');
      void runLocalWatermarkRemoveTool({
        sourceNodeId: nodeId,
        workspaceId,
        imagePath: resolvedImagePath,
        label: resultLabel,
        regions: payload.regions,
        method: payload.method,
        getCurrentWorkspaceId,
        onError: (msg) => toast.error(msg || t('imgTool.watermark.failed')),
      });
    },
    [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId],
  );
  const handleSubmitLayerSeparation = useCallback(
    (payload: LayerSeparationSubmitPayload) => {
      if (!canOperateImage || !previewUrl) return;
      if (layerSeparatingRef.current) {
        toast.error(t('imgTool.layerSep.busy'));
        return;
      }
      if (!workspaceId) {
        toast.error(t('imgTool.error.noWorkspace'));
        return;
      }
      layerSeparatingRef.current = true;
      setMode('idle');
      const sourceNode = useCanvasStore.getState().nodes.find((n) => n.id === nodeId);
      const sourceData = (sourceNode?.data as Record<string, unknown> | undefined) ?? {};
      const resolvedImagePath =
        (typeof sourceData.relativePath === 'string' && sourceData.relativePath)
        || (typeof sourceData.mediaUrl === 'string' && sourceData.mediaUrl)
        || (typeof sourceData.realPath === 'string' && sourceData.realPath)
        || previewUrl;
      const groupTitle = label
        ? `${label} ${t('imgTool.layerSep.groupTitle')}`
        : t('imgTool.layerSep.groupTitle');
      void runLayerSeparationTool({
        sourceNodeId: nodeId,
        workspaceId,
        imagePath: resolvedImagePath,
        sourceLabel: label,
        groupTitle,
        layerLabelPrefix: t('imgTool.layerSep.layerPrefix'),
        model: payload.model,
        resolution: payload.resolution,
        prompt: payload.prompt,
        boxes: payload.boxes,
        fallbackError: t('imgTool.layerSep.failed'),
        createFailedError: t('imgTool.layerSep.createFailed'),
        partialFailedMessage: (count) => t('imgTool.layerSep.partialFailed').replace('{count}', String(count)),
        getCurrentWorkspaceId,
        onError: (msg) => toast.error(msg || t('imgTool.layerSep.failed')),
      }).finally(() => {
        layerSeparatingRef.current = false;
      });
    },
    [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, t, workspaceId],
  );
  const handleCreateLipSync = useCallback(() => {
    if (!canOperateImage || !previewUrl) return;
    if (getCurrentWorkspaceId && workspaceId && getCurrentWorkspaceId() !== workspaceId) {
      return;
    }
    const models = listLipSyncModels(useCanvasStore.getState().catalogRuntime);
    const model = models[0] ?? null;
    const validation = model ? validateLipSyncSelection(model, createInitialLipSyncDraft(model)) : null;
    const validatedParams = validation?.ok ? validation.params : {};
    const resultLabel = label
      ? `${label} ${t('videoLipSync.nodeLabel')}`
      : t('videoLipSync.nodeLabel');
    const ok = commitLipSyncNode({
      workspaceId,
      imageNodeId: nodeId,
      label: resultLabel,
      model,
      validatedParams,
      noWorkspaceMessage: t('videoLipSync.noWorkspace'),
      createFailedMessage: t('videoLipSync.createFailed'),
      onCreated: (createdId) => {
        scheduleReveal({ nodeId: createdId, carrier: 'downstream', panelWidthPx: 480 });
      },
    });
    if (ok) setMode('idle');
  }, [canOperateImage, getCurrentWorkspaceId, label, nodeId, previewUrl, scheduleReveal, t, workspaceId]);
  const buildPrimaryAction = useCallback(
    (id: ImageToolId): FloatingPillAction | null => {
      if (isGenerating) return null;
      const meta = getImageToolMeta(id);
      if (!meta) return null;
      if (meta.importOnly && kind !== 'import') return null;
      if (id === 'layer_separation') {
        return {
          key: 'image-layer-separation',
          label: t('imgTool.layerSep.title'),
          icon: Layers,
          section: 'primary',
          title: t('imgTool.layerSep.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('layer_separation');
          },
        };
      }
      if (id === 'hd_upscale') {
        return {
          key: 'image-hd-upscale',
          label: t('imgTool.hdUpscale.shortLabel'),
          icon: Maximize2,
          section: 'primary',
          title: t('imgTool.hdUpscale.title'),
          onClick: (event) => {
            event.stopPropagation();
            handleCreateHdUpscale();
          },
        };
      }
      if (id === 'remove_background') {
        return {
          key: 'image-remove-background',
          label: t('imgTool.cutout.title'),
          icon: Scissors,
          section: 'primary',
          title: t('imgTool.cutout.title'),
          onClick: (event) => {
            event.stopPropagation();
            handleCreateRemoveBackground();
          },
        };
      }
      if (id === 'remove_watermark') {
        return {
          key: 'image-remove-watermark',
          label: t('imgTool.watermark.title'),
          icon: Eraser,
          section: 'primary',
          title: t('imgTool.watermark.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('remove_watermark');
          },
        };
      }
      if (id === 'lip_sync') {
        return {
          key: 'image-lip-sync',
          label: t('imgTool.lipSync.title'),
          icon: Mic,
          section: 'primary',
          title: t('imgTool.lipSync.title'),
          onClick: (event) => {
            event.stopPropagation();
            handleCreateLipSync();
          },
        };
      }
      if (id === 'element_edit') {
        return {
          key: 'image-element-edit',
          label: t('imgTool.elEdit.title'),
          icon: MousePointerClick,
          section: 'primary',
          title: t('imgTool.elEdit.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('element_edit');
          },
        };
      }
      if (id === 'multi_angle') {
        return {
          key: 'image-multi-angle',
          label: t('imgTool.multiAngle.title'),
          icon: Orbit,
          section: 'primary',
          title: t('imgTool.multiAngle.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('multi_angle');
          },
        };
      }
      if (id === 'outpaint') {
        return {
          key: 'image-outpaint',
          label: t('imgTool.outpaint.title'),
          icon: Expand,
          section: 'primary',
          title: t('imgTool.outpaint.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('outpaint');
          },
        };
      }
      if (id === 'relight') {
        return {
          key: 'image-relight',
          label: t('imgTool.relight.title'),
          icon: Sun,
          section: 'primary',
          title: t('imgTool.relight.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('relight');
          },
        };
      }
      if (id === 'erase') {
        return {
          key: 'image-erase',
          label: t('imgTool.mask.eraseTitle'),
          icon: Eraser,
          section: 'primary',
          title: t('imgTool.mask.eraseTitle'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('erase');
          },
        };
      }
      if (id === 'inpaint') {
        return {
          key: 'image-inpaint',
          label: t('imgTool.mask.inpaintTitle'),
          icon: Paintbrush,
          section: 'primary',
          title: t('imgTool.mask.inpaintTitle'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('inpaint');
          },
        };
      }
      if (id === 'grid_split') {
        return {
          key: 'grid-split',
          label: t('imgTool.gridSplit.title'),
          icon: Grid3x3,
          section: 'primary',
          title: t('imgTool.gridSplit.title'),
          menuItems: gridSplitMenuItems,
        };
      }
      if (id === 'crop') {
        return {
          key: 'image-crop',
          label: t('imgTool.crop.title'),
          icon: Crop,
          section: 'primary',
          title: t('imgTool.crop.title'),
          onClick: (event) => {
            event.stopPropagation();
            setMode('crop');
          },
        };
      }
      if (id === 'reverse_prompt') {
        return {
          key: 'image-reverse-prompt',
          label: t('imgTool.reversePrompt.title'),
          icon: Sparkles,
          section: 'primary',
          title: t('imgTool.reversePrompt.title'),
          onClick: (event) => {
            event.stopPropagation();
            void handleReversePrompt();
          },
        };
      }
      if (id === 'nine_grid') {
        return {
          key: 'image-nine-grid',
          label: t('imgTool.preset.groupNineGrid'),
          icon: LayoutGrid,
          section: 'primary',
          title: t('imgTool.preset.groupNineGrid'),
          menuItems: nineGridSubItems,
        };
      }
      if (id === 'portrait_adjust') {
        return {
          key: 'image-portrait-adjust',
          label: t('imgTool.preset.groupPortrait'),
          icon: Sparkles,
          section: 'primary',
          title: t('imgTool.preset.groupPortrait'),
          menuItems: portraitSubItems,
        };
      }
      if (id === 'panorama_720' && panoramaPreset) {
        return {
          key: 'image-panorama-720',
          label: t('imgTool.preset.panorama720'),
          icon: Compass,
          section: 'primary',
          title: t('imgTool.preset.panorama720'),
          onClick: (event) => {
            event.stopPropagation();
            handleLaunchPreset(panoramaPreset);
          },
        };
      }
      if (id === 'replace') {
        return {
          key: 'replace-media',
          label: t('pill.replace'),
          icon: RefreshCw,
          section: 'primary',
          title: t('pill.replace'),
          onClick: (event) => {
            event.stopPropagation();
            onReplace();
          },
        };
      }
      return null;
    },
    [gridSplitMenuItems, handleCreateHdUpscale, handleCreateLipSync, handleCreateRemoveBackground, handleLaunchPreset, handleReversePrompt, isGenerating, kind, nineGridSubItems, onReplace, panoramaPreset, portraitSubItems, t],
  );

  const pillActions = useMemo<FloatingPillAction[]>(() => {
    if (materialType !== 'image') return [saveFileAction, chatAction];
    if (!previewUrl || isOffline || isGenerating) return [saveFileAction, chatAction];

    const primaryActions: FloatingPillAction[] = [];
    for (const id of pinnedIds) {
      const action = buildPrimaryAction(id);
      if (action) primaryActions.push(action);
    }

    const moreItems: FloatingPillMenuItem[] = [];
    for (const meta of listMoreMenuImageTools(pinnedIds)) {
      if (meta.importOnly && kind !== 'import') continue;
      if (meta.id === 'layer_separation') {
        moreItems.push({
          key: 'image-layer-separation',
          label: t('imgTool.layerSep.title'),
          icon: Layers,
          onClick: () => setMode('layer_separation'),
        });
      }
      if (meta.id === 'hd_upscale') {
        moreItems.push({
          key: 'image-hd-upscale',
          label: t('imgTool.hdUpscale.title'),
          icon: Maximize2,
          onClick: () => handleCreateHdUpscale(),
        });
      }
      if (meta.id === 'remove_background') {
        moreItems.push({
          key: 'image-remove-background',
          label: t('imgTool.cutout.title'),
          icon: Scissors,
          onClick: () => handleCreateRemoveBackground(),
        });
      }
      if (meta.id === 'remove_watermark') {
        moreItems.push({
          key: 'image-remove-watermark',
          label: t('imgTool.watermark.title'),
          icon: Eraser,
          onClick: () => setMode('remove_watermark'),
        });
      }
      if (meta.id === 'lip_sync') {
        moreItems.push({
          key: 'image-lip-sync',
          label: t('imgTool.lipSync.title'),
          icon: Mic,
          onClick: () => handleCreateLipSync(),
        });
      }
      if (meta.id === 'element_edit') {
        moreItems.push({
          key: 'image-element-edit',
          label: t('imgTool.elEdit.title'),
          icon: MousePointerClick,
          onClick: () => setMode('element_edit'),
        });
      }
      if (meta.id === 'multi_angle') {
        moreItems.push({
          key: 'image-multi-angle',
          label: t('imgTool.multiAngle.title'),
          icon: Orbit,
          onClick: () => setMode('multi_angle'),
        });
      }
      if (meta.id === 'outpaint') {
        moreItems.push({
          key: 'image-outpaint',
          label: t('imgTool.outpaint.title'),
          icon: Expand,
          onClick: () => setMode('outpaint'),
        });
      }
      if (meta.id === 'relight') {
        moreItems.push({
          key: 'image-relight',
          label: t('imgTool.relight.title'),
          icon: Sun,
          onClick: () => setMode('relight'),
        });
      }
      if (meta.id === 'erase') {
        moreItems.push({
          key: 'image-erase',
          label: t('imgTool.mask.eraseTitle'),
          icon: Eraser,
          onClick: () => setMode('erase'),
        });
      }
      if (meta.id === 'inpaint') {
        moreItems.push({
          key: 'image-inpaint',
          label: t('imgTool.mask.inpaintTitle'),
          icon: Paintbrush,
          onClick: () => setMode('inpaint'),
        });
      }
      if (meta.id === 'grid_split') {
        moreItems.push({
          key: 'grid-split',
          label: t('imgTool.gridSplit.title'),
          icon: Grid3x3,
          customSubContent: ({ closeMenus }) => createElement(GridSplitPicker, {
            showPresets: true,
            onSelect: (r, c) => { void handleGridSplit(r, c); },
            onClose: closeMenus,
          }),
        });
      }
      if (meta.id === 'crop') {
        moreItems.push({
          key: 'image-crop',
          label: t('imgTool.crop.title'),
          icon: Crop,
          onClick: () => setMode('crop'),
        });
      }
      if (meta.id === 'reverse_prompt') {
        moreItems.push({
          key: 'image-reverse-prompt',
          label: t('imgTool.reversePrompt.title'),
          icon: Sparkles,
          onClick: () => { void handleReversePrompt(); },
        });
      }
      if (meta.id === 'nine_grid') {
        moreItems.push({
          key: 'image-nine-grid',
          label: t('imgTool.preset.groupNineGrid'),
          icon: LayoutGrid,
          subItems: nineGridSubItems,
        });
      }
      if (meta.id === 'portrait_adjust') {
        moreItems.push({
          key: 'image-portrait-adjust',
          label: t('imgTool.preset.groupPortrait'),
          icon: Sparkles,
          subItems: portraitSubItems,
        });
      }
      if (meta.id === 'panorama_720' && panoramaPreset) {
        moreItems.push({
          key: 'image-panorama-720',
          label: t('imgTool.preset.panorama720'),
          icon: Compass,
          onClick: () => handleLaunchPreset(panoramaPreset),
        });
      }
      if (meta.id === 'replace') {
        moreItems.push({
          key: 'replace-media',
          label: t('pill.replace'),
          icon: RefreshCw,
          onClick: () => onReplace(),
        });
      }
    }
    moreItems.push({
      key: 'customize-image-toolbar',
      label: t('imgTool.customize.entry'),
      icon: SlidersHorizontal,
      dividerBefore: moreItems.length > 0,
      onClick: () => setMode('customize'),
    });

    const moreAction: FloatingPillAction = {
      key: 'image-tools-more',
      label: t('pill.more'),
      section: 'primary',
      title: t('pill.more'),
      menuItems: moreItems,
    };

    const annotateAction: FloatingPillAction = {
      key: 'image-annotate',
      icon: PenLine,
      section: 'secondary',
      disabled: !canOperateImage,
      title: t('imgTool.annotate.title'),
      onClick: (event) => {
        event.stopPropagation();
        setMode('annotate');
      },
    };

    const rotateAction: FloatingPillAction = {
      key: 'image-rotate',
      icon: RotateCw,
      section: 'secondary',
      disabled: !canOperateImage,
      title: t('imgTool.rotate.title'),
      onClick: (event) => {
        event.stopPropagation();
        handleRotate();
      },
    };

    const previewAction: FloatingPillAction = {
      key: 'image-preview',
      icon: Maximize2,
      section: 'secondary',
      title: t('imgTool.preview.title'),
      onClick: (event) => {
        event.stopPropagation();
        setMode('lightbox');
      },
    };

    return [
      ...primaryActions,
      moreAction,
      annotateAction,
      rotateAction,
      previewAction,
      saveFileAction,
      chatAction,
    ];
  }, [
    buildPrimaryAction,
    canOperateImage,
    chatAction,
    handleCreateHdUpscale,
    handleCreateLipSync,
    handleCreateRemoveBackground,
    handleGridSplit,
    handleLaunchPreset,
    handleReversePrompt,
    handleRotate,
    isGenerating,
    isOffline,
    kind,
    materialType,
    nineGridSubItems,
    onReplace,
    panoramaPreset,
    pinnedIds,
    portraitSubItems,
    previewUrl,
    saveFileAction,
    t,
  ]);

  const overlayProps = useMemo<ImageToolsOverlayHostProps>(() => ({
    mode,
    pinnedIds,
    previewUrl,
    label,
    onSavePins: savePins,
    onApplyCrop: handleApplyCrop,
    onSaveAnnotate: handleSaveAnnotate,
    gridSplitSpec,
    onConfirmGridSplit: handleConfirmGridSplit,
    onSubmitMultiAngle: handleSubmitMultiAngle,
    onSubmitRelight: handleSubmitRelight,
    onSubmitEmotion: handleSubmitEmotion,
    onSubmitMask: handleSubmitMask,
    onMaskError: handleMaskError,
    onSubmitElementEdit: handleSubmitElementEdit,
    onElementEditError: handleElementEditError,
    onSubmitOutpaint: handleSubmitOutpaint,
    onOutpaintError: handleOutpaintError,
    onSubmitRemoveWatermark: handleSubmitRemoveWatermark,
    onSubmitLayerSeparation: handleSubmitLayerSeparation,
    onClose: closeMode,
  }), [closeMode, gridSplitSpec, handleApplyCrop, handleConfirmGridSplit, handleElementEditError, handleMaskError, handleOutpaintError, handleSaveAnnotate, handleSubmitElementEdit, handleSubmitEmotion, handleSubmitLayerSeparation, handleSubmitMask, handleSubmitMultiAngle, handleSubmitOutpaint, handleSubmitRelight, handleSubmitRemoveWatermark, label, mode, pinnedIds, previewUrl, savePins]);

  const inlineHostSlots = useMemo<ImageInlineHostSlots>(() => ({}), []);

  return {
    mode,
    pinnedIds,
    pillActions,
    savePins,
    closeMode,
    overlayProps,
    inlineHostSlots,
  };
}
