/**
 * LipSyncConfigPanel — dedicated ConfigPanelShell panel for downstream
 * `video_lip_sync` video cards (width 480px).
 *
 * Displays symmetric image `[1]` and audio candidate pickers backed by
 * `CustomSelect` (plus optional upload/resource picker triggers) that wire
 * graph edges and `slotBindings`, and gates Generate strictly on bound image
 * + audio + live `digital_human` video model.
 */

import React, { useCallback, useId, useMemo } from 'react';
import { DurationControl } from 'dsh-ui-kit/duration-control';
import { ArrowUp, Mic, Upload } from 'lucide-react';
import type { CapabilityCatalog } from '../../../../../../shared/api';
import type { SlotBindings } from '../../../../../../shared/graph/feedSlot/types.ts';
import type { ResolvedCloudVideoModel } from '../../../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  createInitialLipSyncDraft,
  extractLipSyncSchema,
  listCanvasLipSyncCandidates,
  listLipSyncModels,
  pruneLipSyncDraftForModel,
  resolveLipSyncInputSlots,
  suggestLipSyncDuration,
  validateLipSyncSelection,
  type LipSyncDraft,
  type LipSyncValidationResult,
} from '../../../../../../shared/videoTools/lipSyncContract.ts';
import { managedVideoLinePricingFingerprint } from '../../../../../../shared/validation/managedVideoExecution.ts';
import { useT } from '../../../../../i18n';
import { useCanvasStore } from '../../../../../store/canvasStore';
import { toast } from '../../../../../ui';
import { CustomSelect } from '../../../../../ui/CustomSelect';
import { stopToolbarNativeEvent } from '../../../toolbarPointerGuard';
import type { OriginConfigPanelProps } from '../originPanelRegistry';

function readDraft(params: Record<string, unknown>): LipSyncDraft {
  return {
    ...(typeof params.resolution === 'string' && params.resolution.trim()
      ? { resolution: params.resolution.trim() }
      : {}),
    ...(typeof params.aspectRatio === 'string' && params.aspectRatio.trim()
      ? { aspectRatio: params.aspectRatio.trim() }
      : {}),
    ...(typeof params.duration === 'string' && params.duration.trim()
      ? { duration: params.duration.trim() }
      : typeof params.duration === 'number' && Number.isFinite(params.duration)
        ? { duration: String(params.duration) }
        : {}),
  };
}

function formatLipSyncError(
  result: Exclude<LipSyncValidationResult, { ok: true }>,
  t: (key: string) => string,
): string {
  switch (result.reason) {
    case 'no_model':
      return t('videoLipSync.unavailable');
    case 'not_integer':
      return t('videoLipSync.errInteger');
    case 'out_of_range':
      return t('videoLipSync.errRange')
        .replace('{min}', String(result.min ?? '-'))
        .replace('{max}', String(result.max ?? '-'));
    case 'invalid_number':
      return t('videoLipSync.errNumber');
    default:
      return t('videoLipSync.invalidParams');
  }
}

function buildCanonicalRouting(
  model: ResolvedCloudVideoModel,
  catalog: CapabilityCatalog | null,
): Record<string, unknown> | undefined {
  const rawGroupId = typeof model.routing?.groupId === 'string' ? model.routing.groupId.trim() : '';
  if (!rawGroupId || rawGroupId === 'auto') return undefined;
  const routing: Record<string, unknown> = {
    strategy: 'auto',
    channelGroupId: rawGroupId,
    allowedGroups: [rawGroupId],
    sourceType: 'official',
  };
  const catalogModel = Array.isArray(catalog?.models)
    ? catalog.models.find((row) => row.id === model.modelId || row.aliases?.includes(model.modelId))
    : undefined;
  if (catalogModel && catalogModel.effectiveVideoVersion !== undefined) {
    const group = (catalogModel.channelGroups ?? []).find((item) => item.id === rawGroupId);
    if (group) {
      routing.videoLineQuote = managedVideoLinePricingFingerprint(group);
    }
  }
  return routing;
}

function buildParams(
  baseParams: Record<string, unknown>,
  model: ResolvedCloudVideoModel,
  catalog: CapabilityCatalog | null,
  draft: LipSyncDraft,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseParams };
  delete next.resolution;
  delete next.aspectRatio;
  delete next.duration;
  delete next.routing;
  next.model = model.modelId;
  next.operation = 'digital_human';
  const routing = buildCanonicalRouting(model, catalog);
  if (routing) next.routing = routing;
  if (draft.resolution) next.resolution = draft.resolution;
  if (draft.aspectRatio) next.aspectRatio = draft.aspectRatio;
  if (draft.duration !== undefined && draft.duration !== '') {
    const num = Number(draft.duration);
    next.duration = Number.isFinite(num) && draft.duration.trim() !== '' ? num : draft.duration;
  }
  return next;
}

export const LipSyncConfigPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  catalog,
  onUpdateNodeData,
  onGenerate,
  execBusy,
  isSubmitting = false,
  onOpenResourcePicker,
}) => {
  const t = useT();
  const idPrefix = useId();
  const modelSelectId = `${idPrefix}-model`;
  const imageSelectId = `${idPrefix}-image`;
  const audioSelectId = `${idPrefix}-audio`;
  const durationInputId = `${idPrefix}-duration`;
  const controlsDisabled = execBusy || isSubmitting;

  const canvasNodes = useCanvasStore((s) => s.nodes);

  const imageCandidates = useMemo(
    () => listCanvasLipSyncCandidates(canvasNodes as never[], 'image'),
    [canvasNodes],
  );
  const audioCandidates = useMemo(
    () => listCanvasLipSyncCandidates(canvasNodes as never[], 'audio'),
    [canvasNodes],
  );

  const params = useMemo(
    () => (nodeData.params && typeof nodeData.params === 'object' ? (nodeData.params as Record<string, unknown>) : {}),
    [nodeData.params],
  );
  const models = useMemo(() => listLipSyncModels(catalog), [catalog]);
  const storedModelId = typeof params.model === 'string' ? params.model.trim() : '';
  const exactModel = useMemo(
    () => (storedModelId ? models.find((m) => m.modelId === storedModelId) ?? null : null),
    [models, storedModelId],
  );
  const isStaleModel = Boolean(storedModelId && !exactModel && models.length > 0);
  const activeModel = exactModel ?? (storedModelId ? null : models[0] ?? null);
  const schema = useMemo(() => extractLipSyncSchema(activeModel), [activeModel]);
  const slots = useMemo(() => resolveLipSyncInputSlots(activeModel), [activeModel]);

  const slotBindings = useMemo(
    () => (nodeData.slotBindings && typeof nodeData.slotBindings === 'object'
      ? (nodeData.slotBindings as SlotBindings)
      : {}),
    [nodeData.slotBindings],
  );

  const boundImageBinding = useMemo(
    () => slotBindings[slots.imageSlot.slot]?.find((b) => b.use === 'active') ?? null,
    [slotBindings, slots.imageSlot.slot],
  );
  const boundAudioBinding = useMemo(
    () => slotBindings[slots.audioSlot.slot]?.find((b) => b.use === 'active') ?? null,
    [slotBindings, slots.audioSlot.slot],
  );
  const isV1Binding = (nodeData as { inputBindingVersion?: unknown }).inputBindingVersion === 1;

  const boundImageId = useMemo(() => {
    if (boundImageBinding?.sourceNodeId) return boundImageBinding.sourceNodeId;
    if (isV1Binding) return '';
    const raw = (nodeData as { sourceImageNodeId?: unknown }).sourceImageNodeId;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  }, [boundImageBinding, isV1Binding, nodeData]);

  const boundAudioId = useMemo(() => {
    if (boundAudioBinding?.sourceNodeId) return boundAudioBinding.sourceNodeId;
    if (isV1Binding) return '';
    const raw = (nodeData as { sourceAudioNodeId?: unknown }).sourceAudioNodeId;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  }, [boundAudioBinding, isV1Binding, nodeData]);

  const boundImage = useMemo(
    () => imageCandidates.find((c) => c.nodeId === boundImageId) ?? null,
    [boundImageId, imageCandidates],
  );
  const boundAudio = useMemo(
    () => audioCandidates.find((c) => c.nodeId === boundAudioId) ?? null,
    [audioCandidates, boundAudioId],
  );
  const draft = useMemo(
    () => (!storedModelId && activeModel
      ? { ...createInitialLipSyncDraft(activeModel, boundAudio?.durationSeconds), ...readDraft(params) }
      : readDraft(params)),
    [activeModel, boundAudio?.durationSeconds, params, storedModelId],
  );

  const validation = useMemo(
    () => validateLipSyncSelection(activeModel, draft),
    [activeModel, draft],
  );

  const imageOptions = useMemo(() => [
    { value: '', label: t('videoLipSync.unboundOption') },
    ...imageCandidates.map((cand) => ({
      value: cand.nodeId,
      label: cand.width && cand.height
        ? `${cand.label} (${Math.round(cand.width)}×${Math.round(cand.height)})`
        : cand.label,
    })),
  ], [imageCandidates, t]);

  const audioOptions = useMemo(() => [
    { value: '', label: t('imgTool.lipSync.pickAudio') },
    ...audioCandidates.map((cand) => ({
      value: cand.nodeId,
      label: cand.durationSeconds !== undefined
        ? `${cand.label} (${cand.durationSeconds.toFixed(1)}s)`
        : cand.label,
    })),
  ], [audioCandidates, t]);

  const modelOptions = useMemo(() => models.map((m) => ({
    value: m.modelId,
    label: m.label,
  })), [models]);

  const handleSelectModel = useCallback(
    (modelId: string) => {
      const nextModel = models.find((m) => m.modelId === modelId) ?? null;
      if (!nextModel) return;
      const hasUserEditedDuration = Boolean(
        (nodeData as { lipSyncDurationEdited?: unknown }).lipSyncDurationEdited,
      );
      const pruned = pruneLipSyncDraftForModel(draft, nextModel, boundAudio?.durationSeconds, {
        preserveDuration: hasUserEditedDuration || (boundAudio?.durationSeconds === undefined && Boolean(draft.duration)),
      });
      onUpdateNodeData({ params: buildParams(params, nextModel, catalog, pruned) });
    },
    [boundAudio?.durationSeconds, catalog, draft, models, nodeData, onUpdateNodeData, params],
  );

  const patchDraft = useCallback(
    (partial: Partial<LipSyncDraft>, options?: { markDurationEdited?: boolean }) => {
      if (!activeModel) return;
      const updates: Record<string, unknown> = {
        params: buildParams(params, activeModel, catalog, { ...draft, ...partial }),
      };
      if (options?.markDurationEdited) {
        updates.lipSyncDurationEdited = true;
      }
      onUpdateNodeData(updates as Partial<typeof nodeData>);
    },
    [activeModel, catalog, draft, onUpdateNodeData, params],
  );

  const ensureModelPersisted = useCallback((): boolean => {
    if (!activeModel) return false;
    if (storedModelId) return true;
    const nextParams = buildParams(params, activeModel, catalog, draft);
    const store = useCanvasStore.getState();
    if (store.nodes.some((n) => n.id === nodeId)) {
      const applied = store.applyCanvasInputMutation({
        nodePatches: [{ nodeId, data: { params: nextParams } }],
      });
      if (applied.status !== 'allowed') {
        toast.error(t('videoLipSync.createFailed'));
        return false;
      }
      return true;
    }
    onUpdateNodeData({ params: nextParams });
    return true;
  }, [activeModel, catalog, draft, nodeId, onUpdateNodeData, params, storedModelId, t]);

  const handlePickImage = useCallback(
    (nextImageNodeId: string) => {
      const store = useCanvasStore.getState();
      const freshEdges = store.edges;
      const freshNode = store.nodes.find((n) => n.id === nodeId);
      const freshNodeData = (freshNode?.data && typeof freshNode.data === 'object'
        ? (freshNode.data as Record<string, unknown>)
        : (nodeData as Record<string, unknown>));
      const freshBindingsSource = (freshNodeData.slotBindings && typeof freshNodeData.slotBindings === 'object'
        ? (freshNodeData.slotBindings as SlotBindings)
        : slotBindings);
      const prevBindings: SlotBindings = { ...freshBindingsSource };
      const existingImageBindings = prevBindings[slots.imageSlot.slot] ?? [];
      const removeEdgeIds = existingImageBindings
        .map((item) => item.edgeId)
        .filter((eid) => typeof eid === 'string' && freshEdges.some((e) => e.id === eid));

      if (!nextImageNodeId) {
        delete prevBindings[slots.imageSlot.slot];
        const applied = store.applyCanvasInputMutation(
          {
            removeEdgeIds,
            nodePatches: [{
              nodeId,
              data: {
                slotBindings: prevBindings,
                sourceImageNodeId: undefined,
              },
            }],
          },
          { undoStep: true },
        );
        if (applied.status !== 'allowed') {
          toast.error(t('videoLipSync.createFailed'));
        }
        return;
      }

      const existingEdge = freshEdges.find(
        (e) => e.source === nextImageNodeId && e.target === nodeId,
      );
      const edgeId = existingEdge?.id ?? `edge_${nextImageNodeId}_${nodeId}_img_${Date.now()}`;
      const nextBindings: SlotBindings = {
        ...prevBindings,
        [slots.imageSlot.slot]: [
          {
            edgeId,
            sourceNodeId: nextImageNodeId,
            use: 'active',
            role: slots.imageSlot.role,
            pinned: true,
            ordinal: 0,
          },
        ],
      };

      const freshParams = (freshNodeData.params && typeof freshNodeData.params === 'object'
        ? (freshNodeData.params as Record<string, unknown>)
        : params);
      const nextParams = activeModel && !storedModelId
        ? buildParams(freshParams, activeModel, catalog, draft)
        : freshParams;

      const applied = store.applyCanvasInputMutation(
        {
          removeEdgeIds: removeEdgeIds.filter((eid) => eid !== edgeId),
          addEdges: existingEdge
            ? []
            : [{
              id: edgeId,
              source: nextImageNodeId,
              target: nodeId,
              sourceHandle: 'out',
              targetHandle: 'in',
            } as never],
          nodePatches: [{
            nodeId,
            data: {
              slotBindings: nextBindings,
              sourceImageNodeId: nextImageNodeId,
              params: nextParams,
            },
          }],
        },
        { undoStep: true },
      );
      if (applied.status !== 'allowed') {
        toast.error(t('videoLipSync.createFailed'));
      }
    },
    [activeModel, catalog, draft, nodeData, nodeId, params, slotBindings, slots.imageSlot.role, slots.imageSlot.slot, storedModelId, t],
  );

  const handlePickAudio = useCallback(
    (nextAudioNodeId: string) => {
      const store = useCanvasStore.getState();
      const freshEdges = store.edges;
      const freshNode = store.nodes.find((n) => n.id === nodeId);
      const freshNodeData = (freshNode?.data && typeof freshNode.data === 'object'
        ? (freshNode.data as Record<string, unknown>)
        : (nodeData as Record<string, unknown>));
      const freshBindingsSource = (freshNodeData.slotBindings && typeof freshNodeData.slotBindings === 'object'
        ? (freshNodeData.slotBindings as SlotBindings)
        : slotBindings);
      const prevBindings: SlotBindings = { ...freshBindingsSource };
      const existingAudioBindings = prevBindings[slots.audioSlot.slot] ?? [];
      const removeEdgeIds = existingAudioBindings
        .map((item) => item.edgeId)
        .filter((eid) => typeof eid === 'string' && freshEdges.some((e) => e.id === eid));

      if (!nextAudioNodeId) {
        delete prevBindings[slots.audioSlot.slot];
        const applied = store.applyCanvasInputMutation(
          {
            removeEdgeIds,
            nodePatches: [{
              nodeId,
              data: {
                slotBindings: prevBindings,
                sourceAudioNodeId: undefined,
              },
            }],
          },
          { undoStep: true },
        );
        if (applied.status !== 'allowed') {
          toast.error(t('videoLipSync.createFailed'));
        }
        return;
      }

      const audioCand = audioCandidates.find((c) => c.nodeId === nextAudioNodeId);
      const existingEdge = freshEdges.find(
        (e) => e.source === nextAudioNodeId && e.target === nodeId,
      );
      const edgeId = existingEdge?.id ?? `edge_${nextAudioNodeId}_${nodeId}_aud_${Date.now()}`;
      const nextBindings: SlotBindings = {
        ...prevBindings,
        [slots.audioSlot.slot]: [
          {
            edgeId,
            sourceNodeId: nextAudioNodeId,
            use: 'active',
            role: slots.audioSlot.role,
            pinned: true,
            ordinal: 1,
          },
        ],
      };

      const freshParams = (freshNodeData.params && typeof freshNodeData.params === 'object'
        ? (freshNodeData.params as Record<string, unknown>)
        : params);
      const hasUserEditedDuration = Boolean(freshNodeData.lipSyncDurationEdited);
      const shouldSuggestDuration = Boolean(
        activeModel && audioCand?.durationSeconds !== undefined && (!draft.duration || !hasUserEditedDuration),
      );
      const nextParams = activeModel
        ? (shouldSuggestDuration
          ? buildParams(freshParams, activeModel, catalog, {
            ...draft,
            duration: suggestLipSyncDuration(schema, audioCand?.durationSeconds, activeModel.defaultParams.duration),
          })
          : (!storedModelId ? buildParams(freshParams, activeModel, catalog, draft) : freshParams))
        : freshParams;

      const applied = store.applyCanvasInputMutation(
        {
          removeEdgeIds: removeEdgeIds.filter((eid) => eid !== edgeId),
          addEdges: existingEdge
            ? []
            : [{
              id: edgeId,
              source: nextAudioNodeId,
              target: nodeId,
              sourceHandle: 'out',
              targetHandle: 'in',
            } as never],
          nodePatches: [{
            nodeId,
            data: {
              slotBindings: nextBindings,
              sourceAudioNodeId: nextAudioNodeId,
              params: nextParams,
            },
          }],
        },
        { undoStep: true },
      );
      if (applied.status !== 'allowed') {
        toast.error(t('videoLipSync.createFailed'));
      }
    },
    [activeModel, audioCandidates, catalog, draft, nodeData, nodeId, params, schema, slotBindings, slots.audioSlot.role, slots.audioSlot.slot, storedModelId, t],
  );

  const hasBoundImage = Boolean(boundImage);
  const hasBoundAudio = Boolean(boundAudio);
  const canSubmit = Boolean(activeModel) && validation.ok && hasBoundImage && hasBoundAudio && !controlsDisabled;

  const missingHint = !hasBoundAudio
    ? t('imgTool.lipSync.audioRequiredHint')
    : !hasBoundImage
      ? t('imgTool.lipSync.imageMissingHint')
      : '';

  const hasFiniteDurationRange = Boolean(
    schema.durationRange
    && typeof schema.durationRange.min === 'number'
    && typeof schema.durationRange.max === 'number'
    && Number.isFinite(schema.durationRange.min)
    && Number.isFinite(schema.durationRange.max)
    && schema.durationRange.max > schema.durationRange.min
    && ((typeof schema.durationRange.step === 'number' && Number.isFinite(schema.durationRange.step) && schema.durationRange.step > 0)
      || schema.durationRange.integer === true),
  );

  return (
    <div
      className="wf-imgtool-special-panel wf-imgtool-lipsync-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('imgTool.lipSync.title')}
      data-image-lipsync-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-imgtool-special-panel__head">
        <div className="wf-imgtool-upscale-title-row">
          <Mic size={14} aria-hidden="true" />
          <span className="wf-imgtool-special-panel__title">{t('imgTool.lipSync.title')}</span>
        </div>
        <span className="wf-imgtool-lipsync-badge">{t('imgTool.lipSync.outputBadge')}</span>
      </div>

      <div className="wf-imgtool-lipsync-slots">
        <div className="wf-imgtool-lipsync-slot" data-lipsync-image-slot="true">
          <div className="wf-imgtool-lipsync-slot__head">
            <label htmlFor={imageSelectId}>{t('videoLipSync.imageSlotLabel')}</label>
            <div className="wf-imgtool-lipsync-media">
              <span className="wf-imgtool-lipsync-slot__index">[1]</span>
              {onOpenResourcePicker && (
                <button
                  type="button"
                  className="wf-imgtool-lipsync-upload-btn"
                  aria-label={t('videoLipSync.imageSlotLabel')}
                  title={t('videoLipSync.imageSlotLabel')}
                  disabled={controlsDisabled || !activeModel}
                  data-lipsync-upload-image="true"
                  onClick={() => {
                    if (!ensureModelPersisted()) return;
                    onOpenResourcePicker({
                      targetSlot: slots.imageSlot.slot,
                      operationId: 'digital_human',
                      slotRole: slots.imageSlot.role,
                      acceptedTypes: ['image'],
                      max: 1,
                      ...(boundImageBinding?.edgeId ? { replaceEdgeId: boundImageBinding.edgeId } : {}),
                    });
                  }}
                >
                  <Upload size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          {boundImage && (
            <div className="wf-imgtool-lipsync-media">
              {boundImage.previewUrl && (
                <img src={boundImage.previewUrl} alt={boundImage.label} className="wf-imgtool-lipsync-thumb" />
              )}
              <span className="wf-imgtool-lipsync-name">{boundImage.label}</span>
            </div>
          )}
          <CustomSelect
            id={imageSelectId}
            variant="standard"
            className="wf-imgtool-special-select"
            ariaLabel={t('videoLipSync.imageSlotLabel')}
            value={boundImage?.nodeId ?? ''}
            options={imageOptions}
            disabled={controlsDisabled}
            placeholder={t('videoLipSync.unboundOption')}
            triggerProps={{ 'data-lipsync-image-select': 'true' }}
            onChange={(nextVal) => handlePickImage(String(nextVal))}
          />
        </div>

        <div className="wf-imgtool-lipsync-slot" data-lipsync-audio-slot="true">
          <div className="wf-imgtool-lipsync-slot__head">
            <label htmlFor={audioSelectId}>{t('videoLipSync.audioSlotLabel')}</label>
            {onOpenResourcePicker && (
              <button
                type="button"
                className="wf-imgtool-lipsync-upload-btn"
                disabled={controlsDisabled || !activeModel}
                data-lipsync-upload-audio="true"
                onClick={() => {
                  if (!ensureModelPersisted()) return;
                  onOpenResourcePicker({
                    targetSlot: slots.audioSlot.slot,
                    operationId: 'digital_human',
                    slotRole: slots.audioSlot.role,
                    acceptedTypes: ['audio'],
                    max: 1,
                    ...(boundAudioBinding?.edgeId ? { replaceEdgeId: boundAudioBinding.edgeId } : {}),
                  });
                }}
              >
                <Upload size={11} aria-hidden="true" />
                <span>{t('imgTool.lipSync.uploadAudio')}</span>
              </button>
            )}
          </div>
          <CustomSelect
            id={audioSelectId}
            variant="standard"
            className="wf-imgtool-special-select"
            ariaLabel={t('videoLipSync.audioSlotLabel')}
            value={boundAudio?.nodeId ?? ''}
            options={audioOptions}
            disabled={controlsDisabled}
            placeholder={t('imgTool.lipSync.pickAudio')}
            triggerProps={{ 'data-lipsync-audio-select': 'true' }}
            onChange={(nextVal) => handlePickAudio(String(nextVal))}
          />
        </div>
      </div>

      {models.length === 0 ? (
        <div className="wf-imgtool-upscale-banner" role="alert" data-lipsync-unavailable="true">
          {t('videoLipSync.unavailable')}
        </div>
      ) : (
        <div className="wf-imgtool-special-panel__body">
          <div className="wf-imgtool-upscale-section">
            <label htmlFor={modelSelectId} className="wf-imgtool-upscale-label">
              {t('videoLipSync.modelLabel')}
            </label>
            {models.length === 1 && activeModel ? (
              <div className="wf-imgtool-upscale-model-pill" data-lipsync-model={activeModel.modelId}>
                {activeModel.label}
              </div>
            ) : (
              <CustomSelect
                id={modelSelectId}
                variant="standard"
                className="wf-imgtool-special-select"
                ariaLabel={t('videoLipSync.modelLabel')}
                value={activeModel?.modelId ?? ''}
                options={modelOptions}
                disabled={controlsDisabled}
                placeholder={t('imgTool.common.selectModel')}
                triggerProps={{ 'data-lipsync-model-select': 'true' }}
                onChange={(nextVal) => handleSelectModel(String(nextVal))}
              />
            )}
          </div>

          {isStaleModel && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-lipsync-stale-model="true">
              {t('imgTool.common.staleModel')}
            </div>
          )}

          {activeModel && schema.resolution.length > 0 && (
            <div className="wf-imgtool-upscale-section">
              <span className="wf-imgtool-upscale-label">{t('videoLipSync.resolutionLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('videoLipSync.resolutionLabel')}>
                {schema.resolution.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={draft.resolution === opt.value}
                    className={`wf-imgtool-upscale-chip${draft.resolution === opt.value ? ' wf-imgtool-upscale-chip--active' : ''}`}
                    onClick={() => patchDraft({ resolution: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && schema.aspectRatio.length > 0 && (
            <div className="wf-imgtool-upscale-section">
              <span className="wf-imgtool-upscale-label">{t('videoLipSync.aspectRatioLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('videoLipSync.aspectRatioLabel')}>
                {schema.aspectRatio.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={draft.aspectRatio === opt.value}
                    className={`wf-imgtool-upscale-chip${draft.aspectRatio === opt.value ? ' wf-imgtool-upscale-chip--active' : ''}`}
                    onClick={() => patchDraft({ aspectRatio: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && (schema.durationOptions.length > 0 || schema.durationRange) && (
            <div className="wf-imgtool-upscale-section">
              <label htmlFor={durationInputId} className="wf-imgtool-upscale-label">
                {t('videoLipSync.durationLabel')}
              </label>
              {schema.durationOptions.length > 0 ? (
                <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('videoLipSync.durationLabel')}>
                  {schema.durationOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={draft.duration === opt.value}
                      className={`wf-imgtool-upscale-chip${draft.duration === opt.value ? ' wf-imgtool-upscale-chip--active' : ''}`}
                      onClick={() => patchDraft({ duration: opt.value }, { markDurationEdited: true })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : hasFiniteDurationRange ? (
                <DurationControl
                  layout="inline"
                  inputId={durationInputId}
                  inputTestId="wf-lipsync-duration-input"
                  min={schema.durationRange!.min!}
                  max={schema.durationRange!.max!}
                  step={schema.durationRange!.step ?? 1}
                  disabled={controlsDisabled}
                  value={
                    draft.duration !== undefined && draft.duration !== '' && Number.isFinite(Number(draft.duration))
                      ? Number(draft.duration)
                      : schema.durationRange!.min!
                  }
                  unit="s"
                  showLimits
                  ariaLabel={t('videoLipSync.durationLabel')}
                  onChange={(next) => patchDraft({ duration: String(next) }, { markDurationEdited: true })}
                />
              ) : (
                <input
                  id={durationInputId}
                  type="number"
                  disabled={controlsDisabled}
                  className="wf-imgtool-cutout-input"
                  data-lipsync-duration-input="true"
                  min={schema.durationRange!.min}
                  max={schema.durationRange!.max}
                  step={schema.durationRange!.step ?? (schema.durationRange!.integer ? 1 : 'any')}
                  value={draft.duration ?? ''}
                  onChange={(e) => patchDraft({ duration: e.target.value }, { markDurationEdited: true })}
                />
              )}
            </div>
          )}

          {activeModel && !validation.ok && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-lipsync-error="true">
              {formatLipSyncError(validation, t)}
            </div>
          )}
        </div>
      )}

      <div className="wf-imgtool-special-panel__foot">
        <span className="wf-imgtool-upscale-note">{missingHint}</span>
        <button
          type="button"
          className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--primary"
          data-image-lipsync-submit="true"
          disabled={!canSubmit}
          title={missingHint || undefined}
          onClick={() => {
            if (!canSubmit || !activeModel) return;
            if (!ensureModelPersisted()) return;
            onGenerate();
          }}
        >
          <ArrowUp size={14} aria-hidden="true" />
          <span>{t('imgTool.common.generate')}</span>
        </button>
      </div>
    </div>
  );
};

export default LipSyncConfigPanel;
