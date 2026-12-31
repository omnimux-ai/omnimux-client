/**
 * ImageSlideshowConfigPanel — bottom ConfigPanelShell editor for multi-source
 * `image_slideshow` video draft nodes, replacing `ImageSlideshowModal`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DurationControl } from 'dsh-ui-kit/duration-control';
import { AlertCircle, ArrowDown, ArrowUp, Film, Trash2 } from 'lucide-react';
import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  IMAGE_SLIDESHOW_ASPECT_RATIOS,
  IMAGE_SLIDESHOW_DURATION_PRESETS,
  IMAGE_SLIDESHOW_MIN_IMAGES,
  IMAGE_SLIDESHOW_RESOLUTIONS,
  IMAGE_SLIDESHOW_TRANSITIONS,
  estimateSlideshowDurationSeconds,
  normalizeImageSlideshowDraft,
  validateImageSlideshowDraft,
  type ImageSlideshowAspectRatio,
  type ImageSlideshowAudioSummary,
  type ImageSlideshowDraft,
  type ImageSlideshowImageSummary,
  type ImageSlideshowResolution,
  type ImageSlideshowTransition,
} from '../../../../shared/videoTools/imageSlideshowContract.ts';
import type { CanvasNode } from '../../../../shared/graph/canvasInputMutationGateway.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { CustomSelect } from '../../../ui/CustomSelect';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { IMAGE_SLIDESHOW_ORIGIN } from '../../utils/planImageSlideshowDownstream.ts';
import { listCanvasLocalAudioCandidates } from '../../utils/planMultiSelectActions.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface ImageSlideshowConfigPanelProps {
  nodeId: string;
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

const TRANSITION_LABEL_KEY: Record<ImageSlideshowTransition, string> = {
  none: 'imageSlideshow.transition.none',
  fade: 'imageSlideshow.transition.fade',
  slide_left: 'imageSlideshow.transition.slideLeft',
  slide_right: 'imageSlideshow.transition.slideRight',
  zoom: 'imageSlideshow.transition.zoom',
};

const RATIO_LABEL_KEY: Record<ImageSlideshowAspectRatio, string> = {
  auto: 'imageSlideshow.ratio.auto',
  '16:9': '16:9',
  '9:16': '9:16',
  '1:1': '1:1',
  '4:3': '4:3',
  '3:4': '3:4',
};

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export const ImageSlideshowConfigPanel: React.FC<ImageSlideshowConfigPanelProps> = ({
  nodeId,
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const canvasNodes = useCanvasStore((s) => s.nodes);
  const dataRecord = nodeData as Record<string, unknown>;
  const sourceImageIds = useMemo(
    () => (Array.isArray(dataRecord.sourceImageNodeIds) ? (dataRecord.sourceImageNodeIds as string[]) : []),
    [dataRecord.sourceImageNodeIds],
  );
  const sourceImagePaths = useMemo(
    () => (Array.isArray(dataRecord.sourceImagePaths) ? (dataRecord.sourceImagePaths as string[]) : []),
    [dataRecord.sourceImagePaths],
  );
  const sourceAudioNodeId =
    typeof dataRecord.sourceAudioNodeId === 'string' && dataRecord.sourceAudioNodeId.trim()
      ? dataRecord.sourceAudioNodeId.trim()
      : '';
  const sourceAudioPath =
    typeof dataRecord.sourceAudioPath === 'string' && dataRecord.sourceAudioPath.trim()
      ? dataRecord.sourceAudioPath.trim()
      : '';
  const draft = useMemo(
    () => normalizeImageSlideshowDraft(dataRecord.slideshowDraft as Partial<ImageSlideshowDraft> | undefined),
    [dataRecord.slideshowDraft],
  );

  const [durValue, setDurValue] = useState<number>(draft.durationPerImage);
  const lastDurRef = useRef<number>(draft.durationPerImage);

  useEffect(() => {
    if (lastDurRef.current !== draft.durationPerImage) {
      lastDurRef.current = draft.durationPerImage;
      setDurValue(draft.durationPerImage);
    }
  }, [draft.durationPerImage]);

  const orderedImages = useMemo<ImageSlideshowImageSummary[]>(() => {
    const out: ImageSlideshowImageSummary[] = [];
    for (let i = 0; i < Math.max(sourceImageIds.length, sourceImagePaths.length); i += 1) {
      const id = sourceImageIds[i] ?? '';
      const path = sourceImagePaths[i] ?? '';
      const node = id ? canvasNodes.find((n) => n.id === id) : undefined;
      const nd = node?.data as Record<string, unknown> | undefined;
      const dims = (nd?.dimensions && typeof nd.dimensions === 'object')
        ? (nd.dimensions as { width?: unknown; height?: unknown })
        : undefined;
      out.push({
        nodeId: id || `img_${i + 1}`,
        imagePath: path,
        label: (typeof nd?.label === 'string' && nd.label.trim()) || id || `Image ${i + 1}`,
        width: readPositiveNumber(dims?.width),
        height: readPositiveNumber(dims?.height),
      });
    }
    return out;
  }, [canvasNodes, sourceImageIds, sourceImagePaths]);

  const audioCandidates = useMemo<ImageSlideshowAudioSummary[]>(
    () => listCanvasLocalAudioCandidates(
      canvasNodes as unknown as CanvasNode[],
      canvasNodes as unknown as CanvasNode[],
    ),
    [canvasNodes],
  );

  const selectedAudio = useMemo<ImageSlideshowAudioSummary | null>(() => {
    if (!sourceAudioNodeId) return null;
    const live = audioCandidates.find((a) => a.nodeId === sourceAudioNodeId);
    if (live) return live;
    if (!sourceAudioPath) return null;
    return {
      nodeId: sourceAudioNodeId,
      audioPath: sourceAudioPath,
      label: sourceAudioNodeId,
    };
  }, [audioCandidates, sourceAudioNodeId, sourceAudioPath]);

  const audioOptions = useMemo(() => {
    const list = audioCandidates.map((aud) => ({
      value: aud.nodeId,
      label: typeof aud.durationSeconds === 'number' && aud.durationSeconds > 0
        ? `${aud.label} (${aud.durationSeconds.toFixed(1)}s)`
        : aud.label,
    }));
    if (sourceAudioNodeId && !audioCandidates.some((a) => a.nodeId === sourceAudioNodeId)) {
      list.push({ value: sourceAudioNodeId, label: sourceAudioNodeId });
    }
    return [{ value: '', label: t('imageSlideshow.noAudio') }, ...list];
  }, [audioCandidates, sourceAudioNodeId, t]);

  const moveImage = useCallback((index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (index < 0 || index >= orderedImages.length || target < 0 || target >= orderedImages.length) return;
    const nextIds = orderedImages.map((img) => img.nodeId);
    const nextPaths = orderedImages.map((img) => img.imagePath);
    [nextIds[index], nextIds[target]] = [nextIds[target]!, nextIds[index]!];
    [nextPaths[index], nextPaths[target]] = [nextPaths[target]!, nextPaths[index]!];
    onUpdateNodeData({ sourceImageNodeIds: nextIds, sourceImagePaths: nextPaths });
  }, [onUpdateNodeData, orderedImages]);

  const removeImage = useCallback((index: number) => {
    if (orderedImages.length <= IMAGE_SLIDESHOW_MIN_IMAGES) return;
    if (index < 0 || index >= orderedImages.length) return;
    const removedId = orderedImages[index]!.nodeId;
    const nextIds = orderedImages.filter((_, i) => i !== index).map((img) => img.nodeId);
    const nextPaths = orderedImages.filter((_, i) => i !== index).map((img) => img.imagePath);
    const store = useCanvasStore.getState();
    const shouldDetachEdge = removedId && !nextIds.includes(removedId) && removedId !== sourceAudioNodeId;
    const detachEdgeIds = shouldDetachEdge
      ? store.edges.filter((e) => e.source === removedId && e.target === nodeId).map((e) => e.id)
      : [];
    if (store.nodes.some((n) => n.id === nodeId)) {
      const applied = store.applyCanvasInputMutation(
        {
          ...(detachEdgeIds.length ? { removeEdgeIds: detachEdgeIds } : {}),
          nodePatches: [{
            nodeId,
            data: { sourceImageNodeIds: nextIds, sourceImagePaths: nextPaths },
          }],
        },
        { undoStep: true },
      );
      if (applied && applied.status !== 'allowed') return;
    } else {
      onUpdateNodeData({ sourceImageNodeIds: nextIds, sourceImagePaths: nextPaths });
    }
  }, [nodeId, onUpdateNodeData, orderedImages, sourceAudioNodeId]);

  const patchDraft = useCallback((partial: Partial<ImageSlideshowDraft>) => {
    onUpdateNodeData({ slideshowDraft: { ...draft, ...partial } });
  }, [draft, onUpdateNodeData]);

  const handleDurationChange = useCallback((next: number) => {
    setDurValue(next);
    if (Number.isFinite(next)) {
      lastDurRef.current = next;
      patchDraft({ durationPerImage: next });
    }
  }, [patchDraft]);

  const handleSelectAudio = useCallback((nextAudioId: string) => {
    const nextAudio = nextAudioId ? audioCandidates.find((a) => a.nodeId === nextAudioId) ?? null : null;
    if (nextAudioId && !nextAudio && nextAudioId !== sourceAudioNodeId) return;

    const store = useCanvasStore.getState();
    const prevAudioId = sourceAudioNodeId;
    const imageIdSet = new Set(orderedImages.map((img) => img.nodeId));
    // Remove ONLY the previously bound audio lineage edge; never touch image edges.
    const removeEdgeIds = prevAudioId && prevAudioId !== nextAudioId && !imageIdSet.has(prevAudioId)
      ? store.edges.filter((e) => e.source === prevAudioId && e.target === nodeId).map((e) => e.id)
      : [];
    const hasNewEdge = Boolean(
      nextAudioId && store.edges.some((e) => e.source === nextAudioId && e.target === nodeId),
    );
    const addEdges = nextAudioId && !hasNewEdge && store.nodes.some((n) => n.id === nextAudioId)
      ? [{
        id: `edge_${nextAudioId}_${nodeId}_aud_${Date.now()}`,
        source: nextAudioId,
        target: nodeId,
        sourceHandle: 'out',
        targetHandle: 'in',
      }]
      : [];
    const nextDataPatch: Record<string, unknown> = nextAudioId
      ? {
        sourceAudioNodeId: nextAudioId,
        sourceAudioPath: nextAudio?.audioPath ?? sourceAudioPath,
      }
      : {
        sourceAudioNodeId: undefined,
        sourceAudioPath: undefined,
      };

    if (store.nodes.some((n) => n.id === nodeId)) {
      const applied = store.applyCanvasInputMutation(
        {
          ...(removeEdgeIds.length ? { removeEdgeIds } : {}),
          ...(addEdges.length ? { addEdges: addEdges as never[] } : {}),
          nodePatches: [{ nodeId, data: nextDataPatch }],
        },
        { undoStep: true },
      );
      if (applied && applied.status !== 'allowed') return;
    } else {
      onUpdateNodeData(nextDataPatch as Partial<MaterialNodeData>);
    }
  }, [audioCandidates, nodeId, onUpdateNodeData, orderedImages, sourceAudioNodeId, sourceAudioPath]);

  const validation = useMemo(
    () => validateImageSlideshowDraft(
      orderedImages.length,
      { ...draft, durationPerImage: durValue },
      Boolean(selectedAudio),
    ),
    [draft, durValue, orderedImages.length, selectedAudio],
  );

  const estimatedDuration = useMemo(
    () => estimateSlideshowDurationSeconds(orderedImages.length, durValue, draft.transitionType),
    [draft.transitionType, durValue, orderedImages.length],
  );

  const volumePct = Math.round(
    (Number.isFinite(draft.audioVolume) ? draft.audioVolume : DEFAULT_IMAGE_SLIDESHOW_DRAFT.audioVolume) * 100,
  );

  return (
    <div
      className="wf-vslideshow-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('imageSlideshow.title')}
      data-image-slideshow-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-vslideshow-panel__head">
        <div className="wf-vslideshow-panel__title-group">
          <Film size={14} aria-hidden="true" />
          <span className="wf-vslideshow-panel__title">{t('imageSlideshow.title')}</span>
        </div>
        <div className="wf-vslideshow-panel__summary">
          <span data-testid="wf-vslideshow-count">
            {t('imageSlideshow.imageCount').replace('{count}', String(orderedImages.length))}
          </span>
          {estimatedDuration !== null && (
            <span className="wf-vslideshow-panel__est" data-testid="wf-vslideshow-est">
              {t('imageSlideshow.estDuration').replace('{sec}', estimatedDuration.toFixed(1))}
            </span>
          )}
        </div>
      </div>

      <ul className="wf-vslideshow-panel__list" role="list">
        {orderedImages.map((img, idx) => {
          const dims = img.width && img.height ? `${img.width}×${img.height}` : '';
          return (
            <li key={`${img.nodeId}_${idx}`} className="wf-vslideshow-panel__item" data-testid="wf-vslideshow-item">
              <span className="wf-vslideshow-panel__index">{idx + 1}</span>
              <div className="wf-vslideshow-panel__meta">
                <div className="wf-vslideshow-panel__name" title={img.label}>{img.label}</div>
                {dims && <div className="wf-vslideshow-panel__sub">{dims}</div>}
              </div>
              <div className="wf-vslideshow-panel__actions">
                <button
                  type="button"
                  className="wf-vslideshow-panel__icon-btn"
                  aria-label={t('imageSlideshow.moveUp')}
                  title={t('imageSlideshow.moveUp')}
                  disabled={busy || idx === 0}
                  onClick={() => moveImage(idx, -1)}
                >
                  <ArrowUp size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="wf-vslideshow-panel__icon-btn"
                  aria-label={t('imageSlideshow.moveDown')}
                  title={t('imageSlideshow.moveDown')}
                  disabled={busy || idx === orderedImages.length - 1}
                  onClick={() => moveImage(idx, 1)}
                >
                  <ArrowDown size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="wf-vslideshow-panel__icon-btn"
                  aria-label={t('imageSlideshow.removeImage')}
                  title={t('imageSlideshow.removeImage')}
                  disabled={busy || orderedImages.length <= IMAGE_SLIDESHOW_MIN_IMAGES}
                  onClick={() => removeImage(idx)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="wf-vslideshow-panel__field">
        <div className="wf-vslideshow-panel__label-row">{t('imageSlideshow.durationLabel')}</div>
        <div className="wf-vslideshow-panel__dur-row">
          <div className="wf-vslideshow-panel__grid-4" role="group" aria-label={t('imageSlideshow.durationLabel')}>
            {IMAGE_SLIDESHOW_DURATION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={busy}
                aria-pressed={durValue === preset}
                className={`wf-vslideshow-panel__pill-btn${durValue === preset ? ' wf-vslideshow-panel__pill-btn--active' : ''}`}
                onClick={() => handleDurationChange(preset)}
              >
                {preset}s
              </button>
            ))}
          </div>
          <DurationControl
            layout="inline"
            min={0.5}
            max={30}
            step={0.5}
            disabled={busy}
            value={Number.isFinite(durValue) ? durValue : DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage}
            unit="s"
            showLimits
            inputTestId="wf-vslideshow-dur-input"
            ariaLabel={t('imageSlideshow.durationLabel')}
            onChange={handleDurationChange}
          />
        </div>
      </div>

      <div className="wf-vslideshow-panel__field">
        <div className="wf-vslideshow-panel__label-row">{t('imageSlideshow.transitionLabel')}</div>
        <div className="wf-vslideshow-panel__grid-5" role="group" aria-label={t('imageSlideshow.transitionLabel')}>
          {IMAGE_SLIDESHOW_TRANSITIONS.map((item: ImageSlideshowTransition) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.transitionType === item}
              className={`wf-vslideshow-panel__pill-btn${draft.transitionType === item ? ' wf-vslideshow-panel__pill-btn--active' : ''}`}
              onClick={() => patchDraft({ transitionType: item })}
            >
              {t(TRANSITION_LABEL_KEY[item])}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslideshow-panel__field">
        <div className="wf-vslideshow-panel__label-row">{t('imageSlideshow.ratioLabel')}</div>
        <div className="wf-vslideshow-panel__grid-6" role="group" aria-label={t('imageSlideshow.ratioLabel')}>
          {IMAGE_SLIDESHOW_ASPECT_RATIOS.map((item: ImageSlideshowAspectRatio) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.aspectRatio === item}
              className={`wf-vslideshow-panel__pill-btn${draft.aspectRatio === item ? ' wf-vslideshow-panel__pill-btn--active' : ''}`}
              onClick={() => patchDraft({ aspectRatio: item })}
            >
              {item === 'auto' ? t(RATIO_LABEL_KEY[item]) : item}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslideshow-panel__field">
        <div className="wf-vslideshow-panel__label-row">{t('imageSlideshow.resolutionLabel')}</div>
        <div className="wf-vslideshow-panel__grid-4" role="group" aria-label={t('imageSlideshow.resolutionLabel')}>
          {IMAGE_SLIDESHOW_RESOLUTIONS.map((item: ImageSlideshowResolution) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.resolution === item}
              className={`wf-vslideshow-panel__pill-btn${draft.resolution === item ? ' wf-vslideshow-panel__pill-btn--active' : ''}`}
              onClick={() => patchDraft({ resolution: item })}
            >
              {item === '4k' ? '4K' : item}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslideshow-panel__field">
        <span className="wf-vslideshow-panel__label-row">{t('imageSlideshow.audioLabel')}</span>
        <CustomSelect
          variant="standard"
          className="wf-vslideshow-panel__select"
          ariaLabel={t('imageSlideshow.audioLabel')}
          value={sourceAudioNodeId}
          options={audioOptions}
          disabled={busy}
          placeholder={t('imageSlideshow.noAudio')}
          triggerProps={{ 'data-testid': 'wf-vslideshow-audio-select' }}
          onChange={(nextVal) => handleSelectAudio(String(nextVal))}
        />
      </div>

      {selectedAudio && (
        <label className="wf-vslideshow-panel__vol-row" data-testid="wf-vslideshow-volume-row">
          <div className="wf-vslideshow-panel__label-row">
            <span>{t('imageSlideshow.volumeLabel')}</span>
            <span className="wf-vslideshow-panel__val">{volumePct}%</span>
          </div>
          <input
            type="range"
            disabled={busy}
            data-testid="wf-vslideshow-volume-range"
            min={10}
            max={200}
            step={10}
            value={volumePct}
            onChange={(event) => patchDraft({ audioVolume: Number(event.target.value) / 100 })}
          />
        </label>
      )}

      {!validation.ok && (
        <div className="wf-vslideshow-panel__alert" role="alert" data-testid="wf-vslideshow-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>
            {t(
              validation.reason === 'too_few_images'
                ? 'imageSlideshow.err.tooFewImages'
                : validation.reason === 'too_many_images'
                  ? 'imageSlideshow.err.tooManyImages'
                  : validation.reason === 'invalid_duration'
                    ? 'imageSlideshow.err.invalidDuration'
                    : validation.reason === 'total_too_long'
                      ? 'imageSlideshow.err.totalTooLong'
                      : validation.reason === 'invalid_volume'
                        ? 'imageSlideshow.err.invalidVolume'
                        : 'imageSlideshow.err.invalidParams',
            )}
          </span>
        </div>
      )}

      <div className="wf-vslideshow-panel__foot">
        <span className="wf-vslideshow-panel__foot-readout">
          {estimatedDuration !== null
            ? t('imageSlideshow.estDuration').replace('{sec}', estimatedDuration.toFixed(1))
            : t('imageSlideshow.confirm')}
        </span>
        <button
          type="button"
          data-testid="wf-vslideshow-confirm-btn"
          className="wf-vslideshow-panel__submit"
          aria-label={t('imageSlideshow.confirm')}
          title={t('imageSlideshow.confirm')}
          disabled={busy || !validation.ok}
          onClick={() => {
            if (busy || !validation.ok) return;
            onRun();
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default ImageSlideshowConfigPanel;

const ImageSlideshowOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => (
  <ImageSlideshowConfigPanel
    nodeId={nodeId}
    nodeData={nodeData}
    busy={execBusy || isDerivedTaskActive(IMAGE_SLIDESHOW_ORIGIN, nodeId)}
    onUpdateNodeData={onUpdateNodeData}
    onRun={() => { onTriggerDerivedAction?.(); }}
  />
);

registerOriginConfigPanel({
  origin: IMAGE_SLIDESHOW_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: ImageSlideshowOriginPanel,
});
