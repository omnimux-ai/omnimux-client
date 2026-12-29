import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';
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
  onSubmit: (payload: OutpaintSubmitPayload) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

type HandleDir = 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se';
const HANDLES: readonly HandleDir[] = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'];

export const OutpaintOverlay: React.FC<OutpaintOverlayProps> = ({
  open,
  imageUrl,
  onSubmit,
  onError,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((state) => state.catalogRuntime);
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);

  const [preset, setPreset] = useState<OutpaintRatioId>('original');
  const [margins, setMargins] = useState<OutpaintMargins>(() => createZeroOutpaintMargins());
  const [userPrompt, setUserPrompt] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [viewportW, setViewportW] = useState<number>(() => (typeof window !== 'undefined' ? window.innerWidth : 1024));
  const [submitting, setSubmitting] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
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
  const backdropDownRef = useRef(false);

  const invalidatePendingConfirm = () => {
    confirmGenRef.current += 1;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    busyRef.current = false;
  };

  useEffect(() => {
    invalidatePendingConfirm();
    if (!open) return;
    setPreset('original');
    setMargins(createZeroOutpaintMargins());
    setUserPrompt('');
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
    } else {
      setNaturalSize(null);
    }
    setSubmitting(false);
    dragRef.current = null;
    return () => invalidatePendingConfirm();
  }, [imageUrl, open]);

  useEffect(() => {
    if (!open) return;
    const valid = selectedModelId && models.some((m) => m.modelId === selectedModelId);
    if (!valid) {
      setSelectedModelId(resolveImageEditModel(catalog)?.modelId ?? '');
    }
  }, [catalog, models, open, selectedModelId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        invalidatePendingConfirm();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, open]);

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
    const onResize = () => setViewportW(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', clear);
      window.removeEventListener('pointercancel', clear);
      window.removeEventListener('blur', clear);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  if (!open || !imageUrl) return null;

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);
  const canExpand = hasOutpaintExpansion(margins);
  const previewLayout = naturalSize
    ? computeOutpaintCanvasSize(naturalSize.w, naturalSize.h, margins, 2048)
    : null;
  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  // Preview frame scales to stay inside both desktop and narrow (390px) viewports with handle margin.
  const baseW = 240;
  const maxPreviewW = Math.max(180, Math.min(380, viewportW - 110));
  const natRatio = naturalSize ? naturalSize.w / naturalSize.h : 1;
  const imgBoxW = natRatio >= 1 ? baseW : baseW * natRatio;
  const imgBoxH = natRatio >= 1 ? baseW / natRatio : baseW;
  const maxFrameScale = Math.min(
    1,
    maxPreviewW / Math.max(1, imgBoxW * (1 + margins.left + margins.right)),
    320 / Math.max(1, imgBoxH * (1 + margins.top + margins.bottom)),
  );
  const padL = imgBoxW * margins.left * maxFrameScale;
  const padR = imgBoxW * margins.right * maxFrameScale;
  const padT = imgBoxH * margins.top * maxFrameScale;
  const padB = imgBoxH * margins.bottom * maxFrameScale;
  const dispW = imgBoxW * maxFrameScale;
  const dispH = imgBoxH * maxFrameScale;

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

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.outpaint.title')}
      onPointerDown={(event) => {
        backdropDownRef.current = event.target === event.currentTarget;
        stopToolbarNativeEvent(event);
      }}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => {
        if (event.target === event.currentTarget && backdropDownRef.current) handleClose();
        backdropDownRef.current = false;
      }}
    >
      <div className="wf-imgtool-crop-dialog" onClick={(event) => event.stopPropagation()}>
        <div className="wf-imgtool-crop-bar">
          <button type="button" className="wf-imgtool-icon-btn" aria-label={t('imgTool.common.close')} onClick={handleClose}>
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

        <div className="wf-imgtool-outpaint-stage">
          <div
            className="wf-imgtool-outpaint-frame"
            style={{
              padding: `${padT}px ${padR}px ${padB}px ${padL}px`,
            }}
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt=""
              draggable={false}
              className="wf-imgtool-outpaint-img"
              style={{ width: `${dispW}px`, height: `${dispH}px` }}
              onLoad={(event) => {
                const el = event.currentTarget;
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
            />
            {HANDLES.map((dir) => (
              <div
                key={dir}
                className={`wf-imgtool-crop-handle wf-imgtool-crop-handle--${dir}`}
                onPointerDown={(event) => {
                  backdropDownRef.current = false;
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  event.preventDefault();
                  const rect = imgRef.current?.getBoundingClientRect();
                  const w = rect?.width || dispW || 1;
                  const h = rect?.height || dispH || 1;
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
              <span className="wf-imgtool-crop-dim">
                {previewLayout.canvasWidth} × {previewLayout.canvasHeight}
              </span>
            ) : null}
          </div>
        </div>

        <div className="wf-imgtool-action-card">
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
      </div>
    </div>,
    portalRoot,
  );
};
