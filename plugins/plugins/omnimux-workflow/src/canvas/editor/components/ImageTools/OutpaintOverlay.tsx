import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import {
  listImageEditModels,
  resolveImageEditModel,
  snapAspectRatioToModel,
} from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  OUTPAINT_RATIO_PRESETS,
  clampOutpaintMargin,
  compileOutpaintPrompt,
  computeMarginsForRatio,
  computeOutpaintCanvasSize,
  createZeroOutpaintMargins,
  formatAspectRatioString,
  hasOutpaintExpansion,
  type OutpaintMargins,
  type OutpaintRatioId,
} from '../../../../shared/imageTools/outpaintMath.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot } from './ImageInlineSlotsContext';
import { compositeOutpaintCanvasBlob } from './outpaintCanvasCompositor.ts';

export interface OutpaintSubmitPayload {
  prompt: string;
  model: ResolvedImageEditModel;
  guideBlob: Blob;
  guideWidth: number;
  guideHeight: number;
  aspectRatio?: string;
}

export interface OutpaintOverlayProps {
  open: boolean;
  imageUrl?: string;
  initialSize?: { width: number; height: number };
  onSubmit: (payload: OutpaintSubmitPayload) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

type HandleDir = 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se';
const HANDLES: readonly HandleDir[] = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'];

export const OutpaintOverlay: React.FC<OutpaintOverlayProps> = ({
  open,
  imageUrl,
  initialSize,
  onSubmit,
  onError,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((state) => (open ? state.catalogRuntime : null));
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);

  const [preset, setPreset] = useState<OutpaintRatioId>('original');
  const [margins, setMargins] = useState<OutpaintMargins>(() => createZeroOutpaintMargins());
  const [userPrompt, setUserPrompt] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    () => (initialSize && initialSize.width > 0 && initialSize.height > 0
      ? { w: initialSize.width, h: initialSize.height }
      : null),
  );
  const [submitting, setSubmitting] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    dir: HandleDir;
    startX: number;
    startY: number;
    imgW: number;
    imgH: number;
    origin: OutpaintMargins;
  } | null>(null);
  const busyRef = useRef(false);
  const confirmGenRef = useRef(0);
  const confirmAbortRef = useRef<AbortController | null>(null);

  const invalidatePendingConfirm = () => {
    confirmGenRef.current += 1;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    busyRef.current = false;
  };

  useEffect(() => {
    invalidatePendingConfirm();
    if (!open) return undefined;
    setPreset('original');
    setMargins(createZeroOutpaintMargins());
    setUserPrompt('');
    setSubmitting(false);
    dragRef.current = null;
    return () => invalidatePendingConfirm();
  }, [imageUrl, open]);

  useEffect(() => {
    if (!open || !imageUrl) return undefined;
    if (initialSize && initialSize.width > 0 && initialSize.height > 0) {
      setNaturalSize({ w: initialSize.width, h: initialSize.height });
      return undefined;
    }
    setNaturalSize(null);
    if (typeof Image === 'undefined') return undefined;
    let cancelled = false;
    const probe = new Image();
    probe.onload = () => {
      if (cancelled) return;
      if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        setNaturalSize({ w: probe.naturalWidth, h: probe.naturalHeight });
      }
    };
    probe.onerror = () => {
      if (!cancelled) setNaturalSize(null);
    };
    probe.src = imageUrl;
    return () => {
      cancelled = true;
      probe.onload = null;
      probe.onerror = null;
    };
  }, [initialSize?.height, initialSize?.width, imageUrl, open]);

  useEffect(() => {
    if (!open) return;
    const valid = selectedModelId && models.some((m) => m.modelId === selectedModelId);
    if (!valid) {
      setSelectedModelId(resolveImageEditModel(catalog)?.modelId ?? '');
    }
  }, [catalog, models, open, selectedModelId]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event.buttons === 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
        dragRef.current = null;
        return;
      }
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const next: OutpaintMargins = { ...drag.origin };
      if (drag.dir.includes('w')) next.left = clampOutpaintMargin(drag.origin.left - dx / drag.imgW);
      if (drag.dir.includes('e')) next.right = clampOutpaintMargin(drag.origin.right + dx / drag.imgW);
      if (drag.dir.includes('n')) next.top = clampOutpaintMargin(drag.origin.top - dy / drag.imgH);
      if (drag.dir.includes('s')) next.bottom = clampOutpaintMargin(drag.origin.bottom + dy / drag.imgH);
      setMargins(next);
    };
    const clear = () => { dragRef.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', clear);
    window.addEventListener('pointercancel', clear);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', clear);
      window.removeEventListener('pointercancel', clear);
      window.removeEventListener('blur', clear);
    };
  }, []);

  if (!open || !imageUrl) return null;

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);
  const canExpand = hasOutpaintExpansion(margins);
  const previewLayout = naturalSize
    ? computeOutpaintCanvasSize(naturalSize.w, naturalSize.h, margins, 2048)
    : null;
  const totalW = 1 + margins.left + margins.right;
  const totalH = 1 + margins.top + margins.bottom;

  const handleSelectPreset = (nextId: OutpaintRatioId) => {
    setPreset(nextId);
    if (!naturalSize) return;
    setMargins(computeMarginsForRatio(naturalSize.w, naturalSize.h, nextId));
  };

  const handleClose = () => {
    invalidatePendingConfirm();
    onClose();
  };

  const handleConfirm = async () => {
    if (!activeModel || !canExpand || busyRef.current) return;
    const gen = confirmGenRef.current + 1;
    confirmGenRef.current = gen;
    const controller = new AbortController();
    confirmAbortRef.current = controller;
    busyRef.current = true;
    setSubmitting(true);
    try {
      const { blob, width, height } = await compositeOutpaintCanvasBlob(imageUrl, margins, 2048, controller.signal);
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      const desiredRatio = formatAspectRatioString(width, height);
      const aspectRatio = snapAspectRatioToModel(desiredRatio, activeModel.aspectRatioOptions);
      onSubmit({
        prompt: compileOutpaintPrompt(margins, userPrompt),
        model: activeModel,
        guideBlob: blob,
        guideWidth: width,
        guideHeight: height,
        ...(aspectRatio ? { aspectRatio } : {}),
      });
    } catch (error) {
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      onError(error instanceof Error && error.message ? error.message : t('imgTool.outpaint.failed'));
    } finally {
      if (confirmGenRef.current === gen) {
        confirmAbortRef.current = null;
        busyRef.current = false;
        setSubmitting(false);
      }
    }
  };

  return (
    <>
      <ImageInlineSlot slot="top-bar">
        <div
          className="wf-imgtool-inline-capsule wf-imgtool-inline-wrap-bar"
          role="toolbar"
          aria-label={t('imgTool.outpaint.title')}
          data-image-outpaint-toolbar="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={handleClose}
          >
            <X size={15} />
          </button>
          <span className="wf-imgtool-mask-title">{t('imgTool.outpaint.title')}</span>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <div className="wf-imgtool-crop-ratios" role="group" aria-label={t('imgTool.outpaint.ratios')}>
            {OUTPAINT_RATIO_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!naturalSize}
                aria-pressed={preset === item.id}
                className={`wf-imgtool-chip${preset === item.id ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => handleSelectPreset(item.id)}
              >
                {item.id === 'original' ? t('imgTool.outpaint.original') : item.id}
              </button>
            ))}
          </div>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="overlay">
        <div
          ref={stageRef}
          className="wf-imgtool-outpaint-inline-stage"
          data-image-outpaint-overlay="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="wf-imgtool-outpaint-inline-frame"
            style={{
              left: `${(-margins.left * 100).toFixed(3)}%`,
              top: `${(-margins.top * 100).toFixed(3)}%`,
              right: `${(-margins.right * 100).toFixed(3)}%`,
              bottom: `${(-margins.bottom * 100).toFixed(3)}%`,
            }}
          >
            {margins.top > 0 ? (
              <span
                className="wf-imgtool-outpaint-band wf-imgtool-outpaint-band--top"
                style={{ height: `${((margins.top / totalH) * 100).toFixed(3)}%` }}
                aria-hidden="true"
              />
            ) : null}
            {margins.bottom > 0 ? (
              <span
                className="wf-imgtool-outpaint-band wf-imgtool-outpaint-band--bottom"
                style={{ height: `${((margins.bottom / totalH) * 100).toFixed(3)}%` }}
                aria-hidden="true"
              />
            ) : null}
            {margins.left > 0 ? (
              <span
                className="wf-imgtool-outpaint-band wf-imgtool-outpaint-band--left"
                style={{
                  top: `${((margins.top / totalH) * 100).toFixed(3)}%`,
                  bottom: `${((margins.bottom / totalH) * 100).toFixed(3)}%`,
                  width: `${((margins.left / totalW) * 100).toFixed(3)}%`,
                }}
                aria-hidden="true"
              />
            ) : null}
            {margins.right > 0 ? (
              <span
                className="wf-imgtool-outpaint-band wf-imgtool-outpaint-band--right"
                style={{
                  top: `${((margins.top / totalH) * 100).toFixed(3)}%`,
                  bottom: `${((margins.bottom / totalH) * 100).toFixed(3)}%`,
                  width: `${((margins.right / totalW) * 100).toFixed(3)}%`,
                }}
                aria-hidden="true"
              />
            ) : null}
            {HANDLES.map((dir) => (
              <div
                key={dir}
                aria-label={dir}
                data-outpaint-handle={dir}
                className={`wf-imgtool-crop-handle wf-imgtool-outpaint-handle wf-imgtool-crop-handle--${dir}`}
                onPointerDown={(event) => {
                  stopToolbarNativeEvent(event);
                  if (event.button !== 0) return;
                  event.preventDefault();
                  const rect = stageRef.current?.getBoundingClientRect();
                  const w = rect?.width && rect.width > 0 ? rect.width : 1;
                  const h = rect?.height && rect.height > 0 ? rect.height : 1;
                  if (!naturalSize && rect && rect.width > 0 && rect.height > 0) {
                    setNaturalSize({
                      w: Math.max(1, Math.round(rect.width)),
                      h: Math.max(1, Math.round(rect.height)),
                    });
                  }
                  dragRef.current = {
                    dir,
                    startX: event.clientX,
                    startY: event.clientY,
                    imgW: w,
                    imgH: h,
                    origin: { ...margins },
                  };
                  setPreset('original');
                }}
              />
            ))}
            {previewLayout ? (
              <span
                className="wf-imgtool-crop-dim"
                data-outpaint-dim={`${previewLayout.canvasWidth}x${previewLayout.canvasHeight}`}
              >
                {previewLayout.canvasWidth} × {previewLayout.canvasHeight}
              </span>
            ) : null}
          </div>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="bottom-panel">
        <div
          className="wf-imgtool-action-card wf-imgtool-inline-action-card"
          data-image-outpaint-panel="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="text"
            value={userPrompt}
            aria-label={t('imgTool.outpaint.promptPlaceholder')}
            placeholder={t('imgTool.outpaint.promptPlaceholder')}
            className="wf-imgtool-action-card__input"
            onChange={(e) => setUserPrompt(e.target.value)}
          />
          <div className="wf-imgtool-action-card__row">
            <div className="wf-imgtool-action-card__params">
              {models.length > 0 ? (
                <select
                  className="wf-imgtool-select"
                  aria-label={t('imgTool.common.modelSelect')}
                  value={activeModel?.modelId ?? ''}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                >
                  {models.map((m) => (
                    <option key={m.modelId} value={m.modelId}>{m.label}</option>
                  ))}
                </select>
              ) : (
                <span className="wf-imgtool-error-inline">{t('imgTool.common.noEditModel')}</span>
              )}
            </div>
            <button
              type="button"
              className="wf-imgtool-btn wf-imgtool-btn--primary"
              disabled={!activeModel || !canExpand || submitting}
              onClick={() => void handleConfirm()}
            >
              <ArrowUp size={14} />
              <span>{t('imgTool.outpaint.submit')}</span>
            </button>
          </div>
        </div>
      </ImageInlineSlot>
    </>
  );
};
