/**
 * ImageCutoutModal — opaque L2 modal for transparent-background cutout (`remove_background`).
 *
 * Dynamically renders live `image_to_image` / `multi_reference` catalog models
 * declaring `background: 'transparent'`, plus optional subject hint and declared
 * `resolution` / `outputFormat` parameters. Creates an unsubmitted downstream
 * generation node (configure-before-run).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Scissors, X } from 'lucide-react';
import {
  createInitialImageCutoutDraft,
  listImageCutoutModels,
  pruneImageCutoutDraftForModel,
  validateImageCutoutSelection,
  type ImageCutoutDraft,
  type ResolvedImageCutoutModel,
} from '../../../../shared/imageTools/imageCutoutContract.ts';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageCutoutSubmitPayload {
  model: ResolvedImageCutoutModel;
  validatedParams: Record<string, string>;
  subjectHint: string;
}

export interface ImageCutoutModalProps {
  open: boolean;
  label?: string;
  imageUrl?: string;
  onSubmit: (payload: ImageCutoutSubmitPayload) => void;
  onClose: () => void;
}

function reconcileCutoutDraft(
  prev: ImageCutoutDraft,
  model: ResolvedImageCutoutModel,
): ImageCutoutDraft {
  const pruned = pruneImageCutoutDraftForModel(prev, model);
  const initial = createInitialImageCutoutDraft(model);
  return {
    ...(pruned.resolution ? { resolution: pruned.resolution } : initial.resolution ? { resolution: initial.resolution } : {}),
    ...(pruned.outputFormat ? { outputFormat: pruned.outputFormat } : initial.outputFormat ? { outputFormat: initial.outputFormat } : {}),
  };
}

export const ImageCutoutModal: React.FC<ImageCutoutModalProps> = ({
  open,
  label,
  imageUrl,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((s) => (open ? s.catalogRuntime : null));
  const models = useMemo(() => listImageCutoutModels(catalog), [catalog]);

  const [selectedModelId, setSelectedModelId] = useState('');
  const [draft, setDraft] = useState<ImageCutoutDraft>({});
  const [subjectHint, setSubjectHint] = useState('');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const modelsRef = useRef(models);
  modelsRef.current = models;

  const activeModel = useMemo(
    () => models.find((m) => m.modelId === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId],
  );
  const validation = useMemo(
    () => validateImageCutoutSelection(activeModel, draft),
    [activeModel, draft],
  );

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const first = modelsRef.current[0] ?? null;
      setSelectedModelId(first?.modelId ?? '');
      setDraft(createInitialImageCutoutDraft(first));
      setSubjectHint('');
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
      const next = reconcileCutoutDraft(prev, activeModel);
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
      setSelectedModelId(modelId);
      setDraft((prev) => (nextModel ? reconcileCutoutDraft(prev, nextModel) : {}));
    },
    [models],
  );

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!open || !portalRoot) return null;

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
        aria-labelledby="wf-imgtool-cutout-title"
        data-image-cutout-modal="true"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-imgtool-upscale-header">
          <div className="wf-imgtool-upscale-title-row">
            <Scissors size={16} aria-hidden="true" />
            <h2 id="wf-imgtool-cutout-title" className="wf-imgtool-upscale-title">
              {t('imgTool.cutout.title')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-imgtool-upscale-close"
            aria-label={t('imgTool.common.close')}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-imgtool-upscale-body">
          {!activeModel ? (
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-cutout-unavailable="true">
              {t('imgTool.cutout.unavailable')}
            </div>
          ) : (
            <>
              <div className="wf-imgtool-upscale-source">
                {imageUrl ? (
                  <img src={imageUrl} alt={label || t('imgTool.cutout.sourceFallback')} className="wf-imgtool-upscale-thumb" />
                ) : (
                  <div className="wf-imgtool-upscale-thumb wf-imgtool-upscale-thumb--empty" aria-hidden="true">IMG</div>
                )}
                <div className="wf-imgtool-upscale-source-meta">
                  <div className="wf-imgtool-upscale-source-name">
                    {label || t('imgTool.cutout.sourceFallback')}
                  </div>
                  <div className="wf-imgtool-upscale-source-sub">{t('imgTool.cutout.subtitle')}</div>
                </div>
              </div>

              <div className="wf-imgtool-upscale-section">
                <span className="wf-imgtool-upscale-label">{t('imgTool.cutout.modelLabel')}</span>
                {models.length === 1 ? (
                  <div className="wf-imgtool-upscale-model-pill" data-image-cutout-model={activeModel.modelId}>
                    {activeModel.label}
                  </div>
                ) : (
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.cutout.modelLabel')}>
                    {models.map((m) => {
                      const active = m.modelId === activeModel.modelId;
                      return (
                        <button
                          key={m.modelId}
                          type="button"
                          aria-pressed={active}
                          data-image-cutout-model={m.modelId}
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

              <div className="wf-imgtool-upscale-section">
                <label className="wf-imgtool-upscale-label" htmlFor="wf-imgtool-cutout-subject">
                  {t('imgTool.cutout.subjectLabel')}
                </label>
                <input
                  id="wf-imgtool-cutout-subject"
                  type="text"
                  className="wf-imgtool-cutout-input"
                  value={subjectHint}
                  maxLength={120}
                  placeholder={t('imgTool.cutout.subjectPlaceholder')}
                  onChange={(e) => setSubjectHint(e.target.value)}
                />
              </div>

              {activeModel.resolutionOptions.length > 0 && (
                <div className="wf-imgtool-upscale-section">
                  <span className="wf-imgtool-upscale-label">{t('imgTool.cutout.resolutionLabel')}</span>
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.cutout.resolutionLabel')}>
                    {!activeModel.defaultResolution && (
                      <button
                        type="button"
                        aria-pressed={!draft.resolution}
                        className={`wf-imgtool-upscale-chip${!draft.resolution ? ' wf-imgtool-upscale-chip--active' : ''}`}
                        onClick={() => setDraft((prev) => ({ ...prev, resolution: undefined }))}
                      >
                        {t('imgTool.cutout.defaultOption')}
                      </button>
                    )}
                    {activeModel.resolutionOptions.map((opt) => {
                      const active = draft.resolution === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-image-cutout-res={opt.value}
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
                  <span className="wf-imgtool-upscale-label">{t('imgTool.cutout.formatLabel')}</span>
                  <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.cutout.formatLabel')}>
                    {!activeModel.defaultOutputFormat && (
                      <button
                        type="button"
                        aria-pressed={!draft.outputFormat}
                        className={`wf-imgtool-upscale-chip${!draft.outputFormat ? ' wf-imgtool-upscale-chip--active' : ''}`}
                        onClick={() => setDraft((prev) => ({ ...prev, outputFormat: undefined }))}
                      >
                        {t('imgTool.cutout.defaultOption')}
                      </button>
                    )}
                    {activeModel.outputFormatOptions.map((opt) => {
                      const active = draft.outputFormat === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          data-image-cutout-fmt={opt.value}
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
                <div className="wf-imgtool-upscale-banner" role="alert" data-image-cutout-error="true">
                  {t('imgTool.cutout.invalidParams')}
                </div>
              )}
            </>
          )}
        </div>

        <div className="wf-imgtool-upscale-footer">
          <span className="wf-imgtool-upscale-note">{t('imgTool.cutout.footerNote')}</span>
          <div className="wf-imgtool-upscale-actions">
            <button type="button" className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--tonal" onClick={onClose}>
              {t('imgTool.common.cancel')}
            </button>
            <button
              type="button"
              className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--primary"
              data-image-cutout-confirm="true"
              disabled={!canConfirm}
              onClick={() => {
                if (!activeModel || !validation.ok) return;
                onSubmit({ model: activeModel, validatedParams: validation.params, subjectHint });
              }}
            >
              {t('imgTool.cutout.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};

export default ImageCutoutModal;
