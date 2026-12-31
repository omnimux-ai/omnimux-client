/**
 * VideoLipSyncModal — reusable opaque L2 modal for creating an unsubmitted
 * cloud lip-sync (`digital_human`) video generation node from image, audio,
 * or multi-select (1 image + 1 audio) canvas entries.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DurationControl } from 'dsh-ui-kit/duration-control';
import { AlertCircle, X } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  createInitialLipSyncDraft,
  extractLipSyncSchema,
  listLipSyncModels,
  pruneLipSyncDraftForModel,
  suggestLipSyncDuration,
  validateLipSyncSelection,
  type LipSyncCanvasCandidate,
  type LipSyncDraft,
  type LipSyncValidationResult,
} from '../../../../shared/videoTools/lipSyncContract.ts';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoLipSyncSubmitPayload {
  model: ResolvedCloudVideoModel;
  validatedParams: Record<string, string | number>;
  imageNodeId?: string;
  audioNodeId?: string;
}

export interface VideoLipSyncModalProps {
  open: boolean;
  workspaceId: string | null;
  lockedImage?: LipSyncCanvasCandidate | null;
  lockedAudio?: LipSyncCanvasCandidate | null;
  imageCandidates?: readonly LipSyncCanvasCandidate[];
  audioCandidates?: readonly LipSyncCanvasCandidate[];
  onSubmit: (payload: VideoLipSyncSubmitPayload) => void;
  onClose: () => void;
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

export const VideoLipSyncModal: React.FC<VideoLipSyncModalProps> = ({
  open,
  workspaceId,
  lockedImage = null,
  lockedAudio = null,
  imageCandidates = [],
  audioCandidates = [],
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((s) => (open ? s.catalogRuntime : null));
  const models = useMemo(() => listLipSyncModels(catalog), [catalog]);

  const [selectedModelId, setSelectedModelId] = useState('');
  const [selectedImageId, setSelectedImageId] = useState('');
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [draft, setDraft] = useState<LipSyncDraft>({});
  const [durationTouched, setDurationTouched] = useState(false);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const openedWsRef = useRef<string | null>(null);
  const durationTouchedRef = useRef(durationTouched);
  durationTouchedRef.current = durationTouched;
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const lockedImageRef = useRef(lockedImage);
  lockedImageRef.current = lockedImage;
  const lockedAudioRef = useRef(lockedAudio);
  lockedAudioRef.current = lockedAudio;
  const imageCandidatesRef = useRef(imageCandidates);
  imageCandidatesRef.current = imageCandidates;
  const audioCandidatesRef = useRef(audioCandidates);
  audioCandidatesRef.current = audioCandidates;

  const activeModel = useMemo(
    () => models.find((m) => m.modelId === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId],
  );
  const schema = useMemo(() => extractLipSyncSchema(activeModel), [activeModel]);
  const activeAudio = useMemo(() => {
    if (lockedAudio) return lockedAudio;
    return audioCandidates.find((c) => c.nodeId === selectedAudioId) ?? null;
  }, [audioCandidates, lockedAudio, selectedAudioId]);
  const activeImageId = lockedImage?.nodeId
    || (selectedImageId && imageCandidates.some((c) => c.nodeId === selectedImageId) ? selectedImageId : undefined);
  const activeAudioId = lockedAudio?.nodeId
    || (selectedAudioId && audioCandidates.some((c) => c.nodeId === selectedAudioId) ? selectedAudioId : undefined);
  const suggestedAudioDuration = useMemo(
    () => (activeAudio?.durationSeconds !== undefined
      ? suggestLipSyncDuration(schema, activeAudio.durationSeconds, activeModel?.defaultParams.duration)
      : undefined),
    [activeAudio?.durationSeconds, activeModel?.defaultParams.duration, schema],
  );

  const validation = useMemo(
    () => validateLipSyncSelection(activeModel, draft),
    [activeModel, draft],
  );

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openedWsRef.current = workspaceIdRef.current;
      const firstModel = modelsRef.current[0] ?? null;
      const initImg = lockedImageRef.current?.nodeId ?? '';
      const initAudObj = lockedAudioRef.current ?? null;
      const initAud = lockedAudioRef.current?.nodeId ?? '';
      setSelectedModelId(firstModel?.modelId ?? '');
      setSelectedImageId(initImg);
      setSelectedAudioId(initAud);
      setDurationTouched(false);
      setDraft(createInitialLipSyncDraft(firstModel, initAudObj?.durationSeconds));
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      openedWsRef.current = null;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!openedWsRef.current && workspaceId) {
      openedWsRef.current = workspaceId;
      return;
    }
    if (openedWsRef.current && workspaceId !== openedWsRef.current) {
      onClose();
    }
  }, [onClose, open, workspaceId]);

  useEffect(() => () => {
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!lockedImage && selectedImageId && !imageCandidates.some((c) => c.nodeId === selectedImageId)) {
      setSelectedImageId('');
    }
  }, [imageCandidates, lockedImage, open, selectedImageId]);

  useEffect(() => {
    if (!open) return;
    if (!lockedAudio && selectedAudioId && !audioCandidates.some((c) => c.nodeId === selectedAudioId)) {
      setSelectedAudioId('');
    }
  }, [audioCandidates, lockedAudio, open, selectedAudioId]);

  useEffect(() => {
    if (!open) return;
    if (!activeModel) {
      if (selectedModelId) setSelectedModelId('');
      setDraft({});
      return;
    }
    if (activeModel.modelId !== selectedModelId) {
      setSelectedModelId(activeModel.modelId);
    }
    setDraft((prev) => {
      const next = pruneLipSyncDraftForModel(prev, activeModel, activeAudio?.durationSeconds, {
        preserveDuration: durationTouchedRef.current || Boolean(prev.duration),
      });
      if (
        prev.resolution === next.resolution
        && prev.aspectRatio === next.aspectRatio
        && prev.duration === next.duration
      ) {
        return prev;
      }
      return next;
    });
  }, [activeAudio?.durationSeconds, activeModel, open, selectedModelId]);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const handleSelectModel = useCallback(
    (modelId: string) => {
      const nextModel = models.find((m) => m.modelId === modelId) ?? null;
      setSelectedModelId(modelId);
      setDurationTouched(false);
      setDraft((prev) => pruneLipSyncDraftForModel(prev, nextModel, activeAudio?.durationSeconds, {
        preserveDuration: false,
      }));
    },
    [activeAudio?.durationSeconds, models],
  );

  const handleSelectAudioCandidate = useCallback(
    (nextAudioId: string) => {
      setSelectedAudioId(nextAudioId);
      if (!durationTouched && activeModel) {
        const cand = audioCandidates.find((c) => c.nodeId === nextAudioId);
        const suggested = suggestLipSyncDuration(schema, cand?.durationSeconds, activeModel.defaultParams.duration);
        if (suggested !== undefined) {
          setDraft((prev) => ({ ...prev, duration: suggested }));
        }
      }
    },
    [activeModel, audioCandidates, durationTouched, schema],
  );

  const handleKeyDownStop = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        onClose();
      }
    },
    [onClose],
  );

  if (!open || typeof document === 'undefined') return null;

  const durationPresets = schema.durationRange
    ? [5, 8, 10, 15].filter(
        (v) => (schema.durationRange!.min === undefined || v >= schema.durationRange!.min)
          && (schema.durationRange!.max === undefined || v <= schema.durationRange!.max),
      )
    : [];

  const canConfirm = Boolean(activeModel) && validation.ok && Boolean(activeImageId || activeAudioId);

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        backdropDownRef.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onClick={(event) => {
        stopToolbarNativeEvent(event);
        const shouldClose = backdropDownRef.current && event.target === event.currentTarget;
        backdropDownRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-vlipsync-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-vlipsync-title"
        data-testid="wf-vlipsync-modal"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 id="wf-vlipsync-title" className="wf-video-tools-dialog__title">
              {t('videoLipSync.title')}
            </h2>
            <p className="wf-video-tools-dialog__desc">{t('videoLipSync.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoLipSync.cancel')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-vlipsync-body">
          {!activeModel ? (
            <div className="wf-vlipsync-alert" role="alert" data-testid="wf-vlipsync-unavailable">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{t('videoLipSync.unavailable')}</span>
            </div>
          ) : (
            <>
              <div className="wf-vlipsync-slots">
                <div className="wf-vlipsync-slot" data-testid="wf-vlipsync-image-slot">
                  <div className="wf-vlipsync-slot-head">
                    <span>{t('videoLipSync.imageSlotLabel')}</span>
                    {lockedImage && <span className="wf-vlipsync-badge">{t('videoLipSync.lockedBadge')}</span>}
                  </div>
                  {lockedImage ? (
                    <div className="wf-vlipsync-slot-media">
                      {lockedImage.previewUrl && (
                        <img src={lockedImage.previewUrl} alt={lockedImage.label} className="wf-vlipsync-thumb" />
                      )}
                      <div className="wf-vlipsync-slot-meta">
                        <div className="wf-vlipsync-slot-name">{lockedImage.label}</div>
                        {lockedImage.width && lockedImage.height && (
                          <div className="wf-vlipsync-slot-sub">{`${Math.round(lockedImage.width)}×${Math.round(lockedImage.height)}`}</div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <select
                      className="wf-vlipsync-select"
                      data-testid="wf-vlipsync-image-select"
                      aria-label={t('videoLipSync.imageSlotLabel')}
                      value={selectedImageId}
                      onChange={(e) => setSelectedImageId(e.target.value)}
                    >
                      <option value="">{t('videoLipSync.unboundOption')}</option>
                      {imageCandidates.map((cand) => (
                        <option key={cand.nodeId} value={cand.nodeId}>
                          {cand.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="wf-vlipsync-slot" data-testid="wf-vlipsync-audio-slot">
                  <div className="wf-vlipsync-slot-head">
                    <span>{t('videoLipSync.audioSlotLabel')}</span>
                    {lockedAudio && <span className="wf-vlipsync-badge">{t('videoLipSync.lockedBadge')}</span>}
                  </div>
                  {lockedAudio ? (
                    <div className="wf-vlipsync-slot-meta">
                      <div className="wf-vlipsync-slot-name">{lockedAudio.label}</div>
                      {lockedAudio.durationSeconds !== undefined && (
                        <div className="wf-vlipsync-slot-sub">
                          {t('videoLipSync.audioDuration').replace('{sec}', lockedAudio.durationSeconds.toFixed(1))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <select
                      className="wf-vlipsync-select"
                      data-testid="wf-vlipsync-audio-select"
                      aria-label={t('videoLipSync.audioSlotLabel')}
                      value={selectedAudioId}
                      onChange={(e) => handleSelectAudioCandidate(e.target.value)}
                    >
                      <option value="">{t('videoLipSync.unboundOption')}</option>
                      {audioCandidates.map((cand) => (
                        <option key={cand.nodeId} value={cand.nodeId}>
                          {cand.durationSeconds !== undefined
                            ? `${cand.label} (${cand.durationSeconds.toFixed(1)}s)`
                            : cand.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <div className="wf-vlipsync-field">
                <span className="wf-vlipsync-label">{t('videoLipSync.modelLabel')}</span>
                {models.length === 1 ? (
                  <div className="wf-vlipsync-model-pill" data-testid="wf-vlipsync-model-pill">
                    {activeModel.label}
                  </div>
                ) : (
                  <div className="wf-vlipsync-chips" role="group" aria-label={t('videoLipSync.modelLabel')}>
                    {models.map((m) => {
                      const active = m.modelId === activeModel.modelId;
                      return (
                        <button
                          key={m.modelId}
                          type="button"
                          aria-pressed={active}
                          className={`wf-vlipsync-chip${active ? ' wf-vlipsync-chip--active' : ''}`}
                          onClick={() => handleSelectModel(m.modelId)}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {schema.resolution.length > 0 && (
                <div className="wf-vlipsync-field">
                  <span className="wf-vlipsync-label">{t('videoLipSync.resolutionLabel')}</span>
                  <div className="wf-vlipsync-chips" role="group" aria-label={t('videoLipSync.resolutionLabel')}>
                    {schema.resolution.map((opt) => {
                      const active = draft.resolution === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-testid={`wf-vlipsync-res-${opt.value}`}
                          className={`wf-vlipsync-chip${active ? ' wf-vlipsync-chip--active' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, resolution: opt.value }))}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {schema.aspectRatio.length > 0 && (
                <div className="wf-vlipsync-field">
                  <span className="wf-vlipsync-label">{t('videoLipSync.aspectRatioLabel')}</span>
                  <div className="wf-vlipsync-chips" role="group" aria-label={t('videoLipSync.aspectRatioLabel')}>
                    {schema.aspectRatio.map((opt) => {
                      const active = draft.aspectRatio === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-testid={`wf-vlipsync-ar-${opt.value}`}
                          className={`wf-vlipsync-chip${active ? ' wf-vlipsync-chip--active' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, aspectRatio: opt.value }))}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {(schema.durationOptions.length > 0 || schema.durationRange) && (
                <div className="wf-vlipsync-field">
                  <label className="wf-vlipsync-label" htmlFor="wf-vlipsync-duration">
                    {t('videoLipSync.durationLabel')}
                  </label>
                  {schema.durationOptions.length > 0 ? (
                    <div className="wf-vlipsync-chips" role="group" aria-label={t('videoLipSync.durationLabel')}>
                      {schema.durationOptions.map((opt) => {
                        const active = draft.duration === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            aria-pressed={active}
                            className={`wf-vlipsync-chip${active ? ' wf-vlipsync-chip--active' : ''}`}
                            onClick={() => {
                              setDurationTouched(true);
                              setDraft((prev) => ({ ...prev, duration: opt.value }));
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="wf-vlipsync-duration-row">
                      {durationPresets.map((preset) => {
                        const presetStr = String(preset);
                        const active = draft.duration === presetStr;
                        return (
                          <button
                            key={preset}
                            type="button"
                            aria-pressed={active}
                            className={`wf-vlipsync-chip${active ? ' wf-vlipsync-chip--active' : ''}`}
                            onClick={() => {
                              setDurationTouched(true);
                              setDraft((prev) => ({ ...prev, duration: presetStr }));
                            }}
                          >
                            {`${preset}s`}
                          </button>
                        );
                      })}
                      {typeof schema.durationRange!.min === 'number'
                        && typeof schema.durationRange!.max === 'number'
                        && Number.isFinite(schema.durationRange!.min)
                        && Number.isFinite(schema.durationRange!.max)
                        && schema.durationRange!.max > schema.durationRange!.min
                        && ((typeof schema.durationRange!.step === 'number' && Number.isFinite(schema.durationRange!.step) && schema.durationRange!.step > 0)
                          || schema.durationRange!.integer === true) ? (
                          <DurationControl
                            layout="inline"
                            inputId="wf-vlipsync-duration"
                            inputTestId="wf-vlipsync-duration-input"
                            min={schema.durationRange!.min}
                            max={schema.durationRange!.max}
                            step={schema.durationRange!.step ?? 1}
                            value={
                              draft.duration !== undefined && draft.duration !== '' && Number.isFinite(Number(draft.duration))
                                ? Number(draft.duration)
                                : schema.durationRange!.min
                            }
                            unit="s"
                            showLimits
                            ariaLabel={t('videoLipSync.durationLabel')}
                            onChange={(next) => {
                              setDurationTouched(true);
                              setDraft((prev) => ({ ...prev, duration: String(next) }));
                            }}
                          />
                        ) : (
                          <input
                            id="wf-vlipsync-duration"
                            type="number"
                            className="wf-vlipsync-input"
                            data-testid="wf-vlipsync-duration-input"
                            min={schema.durationRange!.min}
                            max={schema.durationRange!.max}
                            step={schema.durationRange!.step ?? (schema.durationRange!.integer ? 1 : 'any')}
                            value={draft.duration ?? ''}
                            onChange={(e) => {
                              setDurationTouched(true);
                              setDraft((prev) => ({ ...prev, duration: e.target.value }));
                            }}
                            onKeyDown={handleKeyDownStop}
                          />
                        )}
                    </div>
                  )}
                  {schema.durationRange && (
                    <span className="wf-vlipsync-hint">
                      {(activeAudio?.durationSeconds !== undefined && !durationTouched && draft.duration === suggestedAudioDuration
                        ? t('videoLipSync.durationAutoHint')
                        : t('videoLipSync.durationRangeHint'))
                        .replace('{min}', String(schema.durationRange.min ?? '-'))
                        .replace('{max}', String(schema.durationRange.max ?? '-'))}
                    </span>
                  )}
                </div>
              )}

              {!validation.ok && (
                <div className="wf-vlipsync-alert" role="alert" data-testid="wf-vlipsync-error">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{formatLipSyncError(validation, t)}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="wf-vlipsync-footer">
          <span className="wf-vlipsync-note">{t('videoLipSync.footerNote')}</span>
          <div className="wf-vlipsync-actions">
            <button type="button" className="wf-vlipsync-btn" onClick={onClose}>
              {t('videoLipSync.cancel')}
            </button>
            <button
              type="button"
              data-testid="wf-vlipsync-confirm-btn"
              className="wf-vlipsync-btn wf-vlipsync-btn--primary"
              disabled={!canConfirm}
              onClick={() => {
                if (!activeModel || !validation.ok) return;
                if (openedWsRef.current && openedWsRef.current !== workspaceId) return;
                onSubmit({
                  model: activeModel,
                  validatedParams: validation.params,
                  ...(activeImageId ? { imageNodeId: activeImageId } : {}),
                  ...(activeAudioId ? { audioNodeId: activeAudioId } : {}),
                });
              }}
            >
              {t('videoLipSync.confirm')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
};

export default VideoLipSyncModal;
