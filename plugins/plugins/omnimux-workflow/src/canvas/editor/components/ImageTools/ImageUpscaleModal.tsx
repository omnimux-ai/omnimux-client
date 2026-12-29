/**
 * ImageUpscaleModal — opaque L2 modal for cloud image HD upscale (`image_upscale`).
 *
 * Dynamically renders live `image_upscale` catalog models and declared-only
 * `resolution` and `outputFormat` parameters. Creates an unsubmitted downstream
 * generation node (configure-before-run).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import {
  createInitialImageUpscaleDraft,
  listImageUpscaleModels,
  pruneImageUpscaleDraftForModel,
  validateImageUpscaleSelection,
  type ImageUpscaleDraft,
  type ResolvedImageUpscaleModel,
} from '../../../../shared/imageTools/imageUpscaleContract.ts';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageUpscaleSubmitPayload {
  model: ResolvedImageUpscaleModel;
  validatedParams: Record<string, string>;
}

export interface ImageUpscaleModalProps {
  open: boolean;
  label?: string;
  imageUrl?: string;
  width?: number;
  height?: number;
  onSubmit: (payload: ImageUpscaleSubmitPayload) => void;
  onClose: () => void;
}

function reconcileDraftForModel(
  prev: ImageUpscaleDraft,
  model: ResolvedImageUpscaleModel | null,
  backfillOutputFormat: boolean,
): ImageUpscaleDraft {
  const next = pruneImageUpscaleDraftForModel(prev, model);
  if (model?.defaultResolution && !next.resolution) {
    next.resolution = model.defaultResolution;
  }
  if (backfillOutputFormat && model?.defaultOutputFormat && !next.outputFormat) {
    next.outputFormat = model.defaultOutputFormat;
  }
  return next;
}

export const ImageUpscaleModal: React.FC<ImageUpscaleModalProps> = ({
  open,
  label,
  imageUrl,
  width,
  height,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((s) => (open ? s.catalogRuntime : null));
  const models = useMemo(() => listImageUpscaleModels(catalog), [catalog]);

  const [selectedModelId, setSelectedModelId] = useState('');
  const [draft, setDraft] = useState<ImageUpscaleDraft>({});
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const appliedModelIdRef = useRef('');
  const modelsRef = useRef(models);
  modelsRef.current = models;

  const activeModel = useMemo(
    () => models.find((m) => m.modelId === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId],
  );
  const validation = useMemo(
    () => validateImageUpscaleSelection(activeModel, draft),
    [activeModel, draft],
  );

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const first = modelsRef.current[0] ?? null;
      appliedModelIdRef.current = first?.modelId ?? '';
      setSelectedModelId(first?.modelId ?? '');
      setDraft(createInitialImageUpscaleDraft(first));
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      appliedModelIdRef.current = '';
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
      appliedModelIdRef.current = '';
      if (selectedModelId) setSelectedModelId('');
      setDraft({});
      return;
    }
    const modelChanged = appliedModelIdRef.current !== activeModel.modelId;
    if (modelChanged) {
      appliedModelIdRef.current = activeModel.modelId;
    }
    if (activeModel.modelId !== selectedModelId) {
      setSelectedModelId(activeModel.modelId);
    }
    setDraft((prev) => {
      const next = reconcileDraftForModel(prev, activeModel, modelChanged);
      if (prev.resolution === next.resolution && prev.outputFormat === next.outputFormat) {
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
      appliedModelIdRef.current = nextModel?.modelId ?? '';
      setSelectedModelId(modelId);
      setDraft((prev) => reconcileDraftForModel(prev, nextModel, true));
    },
    [models],
  );

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!open || !portalRoot) return null;

  const hasDims = typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0;
  const subParts: string[] = [];
  if (hasDims) subParts.push(`${Math.round(width!)}×${Math.round(height!)}`);
  subParts.push(t('imgTool.hdUpscale.keepRatioHint'));

  const canConfirm = Boolean(activeModel) && validation.ok;

  return createPortal(
    <div
      className="wf-imgtool-upscale-backdrop wf-canvas-root nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        if (e.button === 0 && e.target === e.currentTarget) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="wf-imgtool-upscale-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-imgtool-upscale-title"
        data-image-upscale-modal="true"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-imgtool-upscale-header">
          <div className="wf-imgtool-upscale-title-row">
            <Maximize2 size={16} aria-hidden="true" />
            <h2 id="wf-imgtool-upscale-title" className="wf-imgtool-upscale-title">
              {t('imgTool.hdUpscale.title')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-imgtool-upscale-close"
            aria-label={t('imgTool.hdUpscale.close')}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-imgtool-upscale-body">
          {!activeModel ? (
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-upscale-unavailable="true">
              {t('imgTool.hdUpscale.unavailable')}
            </div>
          ) : (
            <>
              <div className="wf-imgtool-upscale-source">
                {imageUrl ? (
                  <img src={imageUrl} alt={label || t('imgTool.hdUpscale.sourceFallback')} className="wf-imgtool-upscale-thumb" />
                ) : (
                  <div className="wf-imgtool-upscale-thumb wf-imgtool-upscale-thumb--empty" aria-hidden="true">IMG</div>
                )}
                <div className="wf-imgtool-upscale-source-meta">
                  <div className="wf-imgtool-upscale-source-name">
                    {label || t('imgTool.hdUpscale.sourceFallback')}
                  </div>
                  <div className="wf-imgtool-upscale-source-sub">{subParts.join(' ')}</div>
                </div>
              </div>

              <div className="wf-imgtool-upscale-section">
                <span className="wf-imgtool-upscale-label">{t('imgTool.hdUpscale.modelLabel')}</span>
                {models.length === 1 ? (
                  <div className="wf-imgtool-upscale-model-pill" data-image-upscale-model={activeModel.modelId}>
                    {activeModel.label}
                  </div>
                ) : (
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.hdUpscale.modelLabel')}>
                    {models.map((m) => {
                      const active = m.modelId === activeModel.modelId;
                      return (
                        <button
                          key={m.modelId}
                          type="button"
                          aria-pressed={active}
                          data-image-upscale-model={m.modelId}
                          className={`wf-imgtool-upscale-chip${active ? ' wf-imgtool-upscale-chip--active' : ''}`}
                          onClick={() => handleSelectModel(m.modelId)}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {activeModel.resolutionOptions.length > 0 && (
                <div className="wf-imgtool-upscale-section">
                  <span className="wf-imgtool-upscale-label">{t('imgTool.hdUpscale.resolutionLabel')}</span>
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.hdUpscale.resolutionLabel')}>
                    {!activeModel.defaultResolution && (
                      <button
                        type="button"
                        aria-pressed={!draft.resolution}
                        className={`wf-imgtool-upscale-chip${!draft.resolution ? ' wf-imgtool-upscale-chip--active' : ''}`}
                        onClick={() => setDraft((prev) => ({ ...prev, resolution: undefined }))}
                      >
                        {t('imgTool.hdUpscale.defaultOption')}
                      </button>
                    )}
                    {activeModel.resolutionOptions.map((opt) => {
                      const active = draft.resolution === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-image-upscale-res={opt.value}
                          className={`wf-imgtool-upscale-chip${active ? ' wf-imgtool-upscale-chip--active' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, resolution: opt.value }))}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeModel.outputFormatOptions.length > 0 && (
                <div className="wf-imgtool-upscale-section">
                  <span className="wf-imgtool-upscale-label">{t('imgTool.hdUpscale.formatLabel')}</span>
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.hdUpscale.formatLabel')}>
                    <button
                      type="button"
                      aria-pressed={!draft.outputFormat}
                      className={`wf-imgtool-upscale-chip${!draft.outputFormat ? ' wf-imgtool-upscale-chip--active' : ''}`}
                      onClick={() => setDraft((prev) => ({ ...prev, outputFormat: undefined }))}
                    >
                      {t('imgTool.hdUpscale.defaultOption')}
                    </button>
                    {activeModel.outputFormatOptions.map((opt) => {
                      const active = draft.outputFormat === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-image-upscale-fmt={opt.value}
                          className={`wf-imgtool-upscale-chip${active ? ' wf-imgtool-upscale-chip--active' : ''}`}
                          onClick={() => setDraft((prev) => ({ ...prev, outputFormat: opt.value }))}
                        >
                          {opt.label.toUpperCase()}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!validation.ok && (
                <div className="wf-imgtool-upscale-banner" role="alert" data-image-upscale-error="true">
                  {t('imgTool.hdUpscale.invalidParams')}
                </div>
              )}
            </>
          )}
        </div>

        <div className="wf-imgtool-upscale-footer">
          <span className="wf-imgtool-upscale-note">{t('imgTool.hdUpscale.footerNote')}</span>
          <div className="wf-imgtool-upscale-actions">
            <button type="button" className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--tonal" onClick={onClose}>
              {t('imgTool.hdUpscale.cancel')}
            </button>
            <button
              type="button"
              className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--primary"
              data-image-upscale-confirm="true"
              disabled={!canConfirm}
              onClick={() => {
                if (!activeModel || !validation.ok) return;
                onSubmit({ model: activeModel, validatedParams: validation.params });
              }}
            >
              {t('imgTool.hdUpscale.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};

export default ImageUpscaleModal;
