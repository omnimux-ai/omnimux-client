/**
 * VideoUpscaleModal — opaque L2 modal for cloud video HD upscale (`video_upscale`).
 *
 * Dynamically renders only live catalog models and declared operation parameters.
 * Creates an unsubmitted downstream generation node (configure-before-run).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  createInitialVideoUpscaleDraft,
  extractVideoUpscaleSchema,
  pruneVideoUpscaleDraftForModel,
  validateVideoUpscaleSelection,
  type VideoUpscaleDraft,
  type VideoUpscaleNumericField,
  type VideoUpscaleOption,
  type VideoUpscaleValidationResult,
} from '../../../../shared/videoTools/videoUpscaleContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoUpscaleModalProps {
  open: boolean;
  label?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  models: readonly ResolvedCloudVideoModel[];
  onConfirm: (payload: { modelId: string; draft: VideoUpscaleDraft }) => void;
  onClose: () => void;
}

function formatValidationError(
  result: Exclude<VideoUpscaleValidationResult, { ok: true }>,
  t: (key: string) => string,
): string {
  switch (result.reason) {
    case 'resolution_conflict':
      return t('videoUpscale.errConflict');
    case 'not_integer':
      return t('videoUpscale.errInteger');
    case 'out_of_range':
      return `${t('videoUpscale.errRange')} (${result.min ?? '-'} - ${result.max ?? '-'})`;
    case 'invalid_number':
      return t('videoUpscale.errNumber');
    case 'no_model':
      return t('videoUpscale.unavailable');
    default:
      return t('videoUpscale.invalidParams');
  }
}

function formatNumericHint(spec: VideoUpscaleNumericField): string {
  if (spec.min !== undefined && spec.max !== undefined) return `${spec.min}-${spec.max}`;
  if (spec.min !== undefined) return `>= ${spec.min}`;
  if (spec.max !== undefined) return `<= ${spec.max}`;
  return '';
}

function formatUpscaleChipLabel(
  key: 'enhanceStyle' | 'scene' | 'bitrateLevel',
  opt: VideoUpscaleOption,
  t: (k: string) => string,
): string {
  const dictKey = `videoUpscale.${key}.${opt.value}`;
  const translated = t(dictKey);
  return translated === dictKey ? opt.label : translated;
}

export const VideoUpscaleModal: React.FC<VideoUpscaleModalProps> = ({
  open,
  label,
  durationSeconds,
  width,
  height,
  models,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [draft, setDraft] = useState<VideoUpscaleDraft>({});
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const modelsRef = useRef(models);
  modelsRef.current = models;

  const activeModel = useMemo(
    () => models.find((m) => m.modelId === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId],
  );
  const schema = useMemo(() => extractVideoUpscaleSchema(activeModel), [activeModel]);
  const validation = useMemo(
    () => validateVideoUpscaleSelection(activeModel, draft),
    [activeModel, draft],
  );

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const first = modelsRef.current[0] ?? null;
      setSelectedModelId(first?.modelId ?? '');
      setDraft(createInitialVideoUpscaleDraft(first));
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => () => {
    if (wasOpenRef.current && prevFocusRef.current?.isConnected) {
      prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, []);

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
      const next = pruneVideoUpscaleDraftForModel(prev, activeModel);
      const prevKeys = Object.keys(prev) as Array<keyof VideoUpscaleDraft>;
      const nextKeys = Object.keys(next) as Array<keyof VideoUpscaleDraft>;
      if (prevKeys.length === nextKeys.length && prevKeys.every((k) => prev[k] === next[k])) {
        return prev;
      }
      return next;
    });
  }, [activeModel, open, selectedModelId]);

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
      setDraft((prev) => pruneVideoUpscaleDraftForModel(prev, nextModel));
    },
    [models],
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

  const metaParts: string[] = [];
  if (
    typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
  ) {
    metaParts.push(`${Math.round(width)}×${Math.round(height)}`);
  }
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    metaParts.push(`${durationSeconds.toFixed(1)}s`);
  }

  const fpsPresets = schema.fps
    ? [30, 60].filter(
      (val) => (schema.fps!.min === undefined || val >= schema.fps!.min)
        && (schema.fps!.max === undefined || val <= schema.fps!.max),
    )
    : [];

  const canConfirm = Boolean(activeModel) && validation.ok;

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        if (e.button === 0 && e.target === e.currentTarget) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="wf-video-tools-dialog wf-video-upscale-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-upscale-title"
        data-video-upscale-modal="true"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-tools-dialog__header">
          <div className="wf-video-tools-dialog__title-row">
            <Maximize2 size={16} aria-hidden="true" />
            <h2 id="wf-video-upscale-title" className="wf-video-tools-dialog__title">
              {t('videoUpscale.title')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-upscale-body">
          {!activeModel ? (
            <div className="wf-video-upscale-banner" role="alert" data-video-upscale-unavailable="true">
              {t('videoUpscale.unavailable')}
            </div>
          ) : (
            <>
              <div className="wf-video-upscale-source">
                <div className="wf-video-upscale-source__badge" aria-hidden="true">MP4</div>
                <div className="wf-video-upscale-source__meta">
                  <div className="wf-video-upscale-source__name">
                    {label || t('videoUpscale.sourceFallback')}
                  </div>
                  {metaParts.length > 0 && (
                    <div className="wf-video-upscale-source__sub">{metaParts.join(' ')}</div>
                  )}
                </div>
              </div>

              <div className="wf-video-upscale-section">
                <span className="wf-video-tools-section-label">{t('videoUpscale.modelLabel')}</span>
                <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.modelLabel')}>
                  {models.map((m) => {
                    const active = m.modelId === activeModel.modelId;
                    return (
                      <button
                        key={m.modelId}
                        type="button"
                        aria-pressed={active}
                        data-video-upscale-model={m.modelId}
                        className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                        onClick={() => handleSelectModel(m.modelId)}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {schema.resolution.length > 0 && (
                <div className="wf-video-upscale-section">
                  <span className="wf-video-tools-section-label">{t('videoUpscale.resolutionLabel')}</span>
                  <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.resolutionLabel')}>
                    <button
                      type="button"
                      aria-pressed={!draft.resolution && !draft.resolutionLimit}
                      className={`wf-video-tools-chip${!draft.resolution && !draft.resolutionLimit ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, resolution: undefined, resolutionLimit: undefined }))}
                    >
                      {t('videoUpscale.defaultOption')}
                    </button>
                    {schema.resolution.map((opt) => {
                      const active = draft.resolution === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-video-upscale-res={opt.value}
                          className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                          onClick={() => setDraft((prev) => ({
                            ...prev,
                            resolution: opt.value,
                            resolutionLimit: undefined,
                          }))}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {schema.resolutionLimit && (
                <div className="wf-video-upscale-section">
                  <label htmlFor="wf-video-upscale-res-limit" className="wf-video-tools-section-label">
                    {t('videoUpscale.resolutionLimitLabel')}
                  </label>
                  <input
                    id="wf-video-upscale-res-limit"
                    type="number"
                    className="wf-video-upscale-input"
                    min={schema.resolutionLimit.min}
                    max={schema.resolutionLimit.max}
                    step={schema.resolutionLimit.integer ? 1 : 'any'}
                    placeholder={formatNumericHint(schema.resolutionLimit)}
                    value={draft.resolutionLimit ?? ''}
                    data-video-upscale-limit="true"
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft((prev) => ({
                        ...prev,
                        resolutionLimit: val || undefined,
                        ...(val ? { resolution: undefined } : {}),
                      }));
                    }}
                    onKeyDown={handleKeyDownStop}
                  />
                </div>
              )}

              {schema.enhanceStyle.length > 0 && (
                <div className="wf-video-upscale-section">
                  <span className="wf-video-tools-section-label">{t('videoUpscale.enhanceStyleLabel')}</span>
                  <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.enhanceStyleLabel')}>
                    <button
                      type="button"
                      aria-pressed={!draft.enhanceStyle}
                      className={`wf-video-tools-chip${!draft.enhanceStyle ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, enhanceStyle: undefined }))}
                    >
                      {t('videoUpscale.defaultOption')}
                    </button>
                    {schema.enhanceStyle.map((opt) => {
                      const active = draft.enhanceStyle === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, enhanceStyle: opt.value }))}
                        >
                          {formatUpscaleChipLabel('enhanceStyle', opt, t)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {schema.scene.length > 0 && (
                <div className="wf-video-upscale-section">
                  <span className="wf-video-tools-section-label">{t('videoUpscale.sceneLabel')}</span>
                  <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.sceneLabel')}>
                    <button
                      type="button"
                      aria-pressed={!draft.scene}
                      className={`wf-video-tools-chip${!draft.scene ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, scene: undefined }))}
                    >
                      {t('videoUpscale.defaultOption')}
                    </button>
                    {schema.scene.map((opt) => {
                      const active = draft.scene === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, scene: opt.value }))}
                        >
                          {formatUpscaleChipLabel('scene', opt, t)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {schema.bitrateLevel.length > 0 && (
                <div className="wf-video-upscale-section">
                  <span className="wf-video-tools-section-label">{t('videoUpscale.bitrateLevelLabel')}</span>
                  <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.bitrateLevelLabel')}>
                    <button
                      type="button"
                      aria-pressed={!draft.bitrateLevel}
                      className={`wf-video-tools-chip${!draft.bitrateLevel ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, bitrateLevel: undefined }))}
                    >
                      {t('videoUpscale.defaultOption')}
                    </button>
                    {schema.bitrateLevel.map((opt) => {
                      const active = draft.bitrateLevel === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, bitrateLevel: opt.value }))}
                        >
                          {formatUpscaleChipLabel('bitrateLevel', opt, t)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {schema.fps && (
                <div className="wf-video-upscale-section">
                  <label htmlFor="wf-video-upscale-fps" className="wf-video-tools-section-label">
                    {t('videoUpscale.fpsLabel')}
                  </label>
                  <div className="wf-video-tools-chip-grid">
                    <button
                      type="button"
                      aria-pressed={!draft.fps}
                      className={`wf-video-tools-chip${!draft.fps ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, fps: undefined }))}
                    >
                      {t('videoUpscale.sourceFpsOption')}
                    </button>
                    {fpsPresets.map((preset) => {
                      const presetStr = String(preset);
                      const active = draft.fps === presetStr;
                      return (
                        <button
                          key={preset}
                          type="button"
                          aria-pressed={active}
                          className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, fps: presetStr }))}
                        >
                          {`${preset} fps`}
                        </button>
                      );
                    })}
                    <input
                      id="wf-video-upscale-fps"
                      type="number"
                      className="wf-video-upscale-input wf-video-upscale-input--compact"
                      min={schema.fps.min}
                      max={schema.fps.max}
                      step={schema.fps.integer ? 1 : 'any'}
                      placeholder={formatNumericHint(schema.fps)}
                      value={draft.fps ?? ''}
                      onChange={(e) => setDraft((prev) => ({ ...prev, fps: e.target.value || undefined }))}
                      onKeyDown={handleKeyDownStop}
                    />
                  </div>
                </div>
              )}

              {schema.bitrate && (
                <div className="wf-video-upscale-section">
                  <label htmlFor="wf-video-upscale-bitrate" className="wf-video-tools-section-label">
                    {t('videoUpscale.bitrateLabel')}
                  </label>
                  <input
                    id="wf-video-upscale-bitrate"
                    type="number"
                    className="wf-video-upscale-input"
                    min={schema.bitrate.min}
                    max={schema.bitrate.max}
                    step={schema.bitrate.integer ? 1 : 'any'}
                    placeholder={formatNumericHint(schema.bitrate)}
                    value={draft.bitrate ?? ''}
                    onChange={(e) => setDraft((prev) => ({ ...prev, bitrate: e.target.value || undefined }))}
                    onKeyDown={handleKeyDownStop}
                  />
                </div>
              )}

              {!validation.ok && (
                <div className="wf-video-upscale-banner" role="alert" data-video-upscale-error="true">
                  {formatValidationError(validation, t)}
                </div>
              )}
            </>
          )}
        </div>

        <div className="wf-video-tools-dialog__footer wf-video-upscale-footer">
          <span className="wf-video-upscale-note">{t('videoUpscale.footerNote')}</span>
          <div className="wf-video-tools-footer-right">
            <button type="button" className="wf-video-tools-btn wf-video-tools-btn--tonal" onClick={onClose}>
              {t('videoTools.common.cancel')}
            </button>
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--primary"
              data-video-upscale-confirm="true"
              disabled={!canConfirm}
              onClick={() => {
                if (!activeModel || !validation.ok) return;
                onConfirm({ modelId: activeModel.modelId, draft });
              }}
            >
              {t('videoUpscale.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default VideoUpscaleModal;
