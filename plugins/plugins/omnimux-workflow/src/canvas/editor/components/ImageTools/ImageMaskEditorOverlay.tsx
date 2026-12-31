import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Brush, Eraser, Redo2, Sparkles, Square, Undo2, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import {
  listImageEditModels,
  resolveImageEditModel,
} from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  clamp01,
  compileErasePrompt,
  compileInpaintPrompt,
  createEmptyMaskHistory,
  pushMaskStroke,
  redoMaskStroke,
  selectMaskReferenceMode,
  summarizeMaskBounds,
  undoMaskStroke,
  type MaskEditVariant,
  type MaskHistoryState,
  type MaskPoint,
  type MaskStroke,
  type MaskToolKind,
} from '../../../../shared/imageTools/maskEditPrompt.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot } from './ImageInlineSlotsContext';
import { compositeMaskGuideBlob } from './maskCanvasCompositor.ts';

function resolvePreviewMaskColor(canvas: HTMLCanvasElement): string {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return 'CanvasText';
  }
  const styles = window.getComputedStyle(canvas);
  const donePrimary = styles.getPropertyValue('--dsw-alias-state-done-primary').trim();
  if (donePrimary) return donePrimary;
  const brandIndigo = styles.getPropertyValue('--wb-brand-indigo').trim();
  if (brandIndigo) return brandIndigo;
  return 'CanvasText';
}

export interface MaskEditorSubmitPayload {
  variant: MaskEditVariant;
  prompt: string;
  model: ResolvedImageEditModel;
  guideBlob: Blob;
  guideWidth: number;
  guideHeight: number;
  useDualRef: boolean;
  aspectRatio?: string;
  resolution?: string;
}

export interface ImageMaskEditorOverlayProps {
  open: boolean;
  variant: MaskEditVariant;
  imageUrl?: string;
  initialSize?: { width: number; height: number };
  onSubmit: (payload: MaskEditorSubmitPayload) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

const DEFAULT_BRUSH_RADIUS = 0.045;
const MIN_BRUSH_RADIUS = 0.015;
const MAX_BRUSH_RADIUS = 0.12;

export const ImageMaskEditorOverlay: React.FC<ImageMaskEditorOverlayProps> = ({
  open,
  variant,
  imageUrl,
  initialSize,
  onSubmit,
  onError,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((state) => (open ? state.catalogRuntime : null));
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);

  const [tool, setTool] = useState<MaskToolKind>('brush');
  const [brushRadius, setBrushRadius] = useState(DEFAULT_BRUSH_RADIUS);
  const [history, setHistory] = useState<MaskHistoryState>(() => createEmptyMaskHistory());
  const [draftStroke, setDraftStroke] = useState<MaskStroke | null>(null);
  const [inpaintPrompt, setInpaintPrompt] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [aspectRatio, setAspectRatio] = useState('');
  const [resolution, setResolution] = useState('');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    () => (initialSize && initialSize.width > 0 && initialSize.height > 0
      ? { w: initialSize.width, h: initialSize.height }
      : null),
  );
  const [submitting, setSubmitting] = useState(false);
  const [themeRevision, setThemeRevision] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef<MaskStroke | null>(null);
  const startPointRef = useRef<MaskPoint | null>(null);
  const seqRef = useRef(0);
  const busyRef = useRef(false);
  const confirmGenRef = useRef(0);
  const confirmAbortRef = useRef<AbortController | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const invalidatePendingConfirm = () => {
    confirmGenRef.current += 1;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    busyRef.current = false;
  };

  useEffect(() => {
    invalidatePendingConfirm();
    if (!open) return undefined;
    setTool('brush');
    setBrushRadius(DEFAULT_BRUSH_RADIUS);
    setHistory(createEmptyMaskHistory());
    setDraftStroke(null);
    draftRef.current = null;
    startPointRef.current = null;
    setInpaintPrompt('');
    setSubmitting(false);
    return () => invalidatePendingConfirm();
  }, [imageUrl, open, variant]);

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

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);

  useEffect(() => {
    if (!open || !activeModel) return;
    setAspectRatio((prev) => (
      activeModel.aspectRatioOptions.some((o) => o.value === prev)
        ? prev
        : (activeModel.defaultAspectRatio ?? activeModel.aspectRatioOptions[0]?.value ?? '')
    ));
    setResolution((prev) => (
      activeModel.resolutionOptions.some((o) => o.value === prev)
        ? prev
        : (activeModel.defaultResolution ?? activeModel.resolutionOptions[0]?.value ?? '')
    ));
  }, [activeModel, open]);

  useEffect(() => {
    const clearDraft = () => {
      draftRef.current = null;
      startPointRef.current = null;
      setDraftStroke(null);
    };
    window.addEventListener('blur', clearDraft);
    window.addEventListener('pointercancel', clearDraft);
    return () => {
      window.removeEventListener('blur', clearDraft);
      window.removeEventListener('pointercancel', clearDraft);
    };
  }, []);

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => {
      setThemeRevision((prev) => prev + 1);
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
    return () => observer.disconnect();
  }, [open]);

  // Re-render live preview mask layer whenever strokes, theme, or natural dimensions change.
  useEffect(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas || !naturalSize) return;
    const w = Math.min(800, naturalSize.w);
    const h = Math.max(1, Math.round((naturalSize.h / naturalSize.w) * w));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    const previewColor = resolvePreviewMaskColor(canvas);
    const minEdge = Math.min(w, h);
    const renderList = draftStroke ? [...history.strokes, draftStroke] : history.strokes;
    for (const stroke of renderList) {
      if (stroke.kind === 'box') {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = previewColor;
        ctx.fillRect(stroke.x * w, stroke.y * h, stroke.w * w, stroke.h * h);
        continue;
      }
      if (stroke.points.length === 0) continue;
      const safeRadius = Number.isFinite(stroke.radius) ? Math.max(0.01, Math.min(0.25, stroke.radius)) : DEFAULT_BRUSH_RADIUS;
      const r = Math.max(2, safeRadius * minEdge);
      ctx.globalCompositeOperation = stroke.kind === 'eraser' ? 'destination-out' : 'source-over';
      ctx.strokeStyle = previewColor;
      ctx.fillStyle = previewColor;
      ctx.lineWidth = r * 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (stroke.points.length === 1) {
        const pt = stroke.points[0]!;
        ctx.beginPath();
        ctx.arc(pt.x * w, pt.y * h, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        stroke.points.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x * w, pt.y * h);
          else ctx.lineTo(pt.x * w, pt.y * h);
        });
        ctx.stroke();
      }
    }
  }, [draftStroke, history.strokes, naturalSize, themeRevision]);

  const summary = useMemo(() => summarizeMaskBounds(history.strokes), [history.strokes]);

  if (!open || !imageUrl) return null;

  const toPoint = (clientX: number, clientY: number): MaskPoint | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  };

  const commitDraft = () => {
    const done = draftRef.current;
    draftRef.current = null;
    startPointRef.current = null;
    setDraftStroke(null);
    if (done) {
      setHistory((prev) => pushMaskStroke(prev, done));
    }
  };

  const needsPrompt = variant === 'inpaint';
  const canSubmit = Boolean(
    activeModel
    && summary.hasMask
    && (!needsPrompt || inpaintPrompt.trim().length > 0)
    && !submitting,
  );
  const title = t(variant === 'erase' ? 'imgTool.mask.eraseTitle' : 'imgTool.mask.inpaintTitle');

  const handleClose = () => {
    invalidatePendingConfirm();
    onClose();
  };

  const handleConfirm = async () => {
    if (!canSubmit || !activeModel || busyRef.current) return;
    const gen = confirmGenRef.current + 1;
    confirmGenRef.current = gen;
    const controller = new AbortController();
    confirmAbortRef.current = controller;
    busyRef.current = true;
    setSubmitting(true);
    try {
      const refMode = selectMaskReferenceMode(activeModel);
      const { blob, width, height } = await compositeMaskGuideBlob(imageUrl, history.strokes, controller.signal);
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      const prompt = variant === 'erase'
        ? compileErasePrompt(summary, refMode)
        : compileInpaintPrompt(inpaintPrompt, summary, refMode);
      onSubmit({
        variant,
        prompt,
        model: activeModel,
        guideBlob: blob,
        guideWidth: width,
        guideHeight: height,
        useDualRef: refMode === 'dual',
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
      });
    } catch (error) {
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      onError(error instanceof Error && error.message ? error.message : t('imgTool.mask.failed'));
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
          aria-label={title}
          data-image-mask-toolbar={variant}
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
          <span className="wf-imgtool-mask-title">{title}</span>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={tool === 'brush'}
            className={`wf-imgtool-chip${tool === 'brush' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => setTool('brush')}
          >
            <Brush size={13} />
            <span>{t('imgTool.mask.brush')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'box'}
            className={`wf-imgtool-chip${tool === 'box' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => setTool('box')}
          >
            <Square size={13} />
            <span>{t('imgTool.mask.box')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'eraser'}
            className={`wf-imgtool-chip${tool === 'eraser' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => setTool('eraser')}
          >
            <Eraser size={13} />
            <span>{t('imgTool.mask.eraser')}</span>
          </button>
          <input
            type="range"
            min={MIN_BRUSH_RADIUS}
            max={MAX_BRUSH_RADIUS}
            step={0.005}
            value={brushRadius}
            aria-label={t('imgTool.mask.brushSize')}
            className="wf-imgtool-range"
            onChange={(e) => setBrushRadius(Number(e.target.value))}
          />
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.mask.undo')}
            disabled={history.strokes.length === 0}
            onClick={() => setHistory((prev) => undoMaskStroke(prev))}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.mask.redo')}
            disabled={history.redoStack.length === 0}
            onClick={() => setHistory((prev) => redoMaskStroke(prev))}
          >
            <Redo2 size={14} />
          </button>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="overlay">
        <div
          ref={stageRef}
          className="wf-imgtool-annotate-inline-board"
          data-image-mask-overlay={variant}
          onPointerDown={(event) => {
            stopToolbarNativeEvent(event);
            if (event.button !== 0) return;
            if (!naturalSize) {
              const box = stageRef.current?.getBoundingClientRect();
              if (box && box.width > 0 && box.height > 0) {
                setNaturalSize({
                  w: Math.max(1, Math.round(box.width)),
                  h: Math.max(1, Math.round(box.height)),
                });
              }
            }
            event.preventDefault();
            const pt = toPoint(event.clientX, event.clientY);
            if (!pt) return;
            seqRef.current += 1;
            const id = `mask_${seqRef.current}`;
            startPointRef.current = pt;
            const initial: MaskStroke = tool === 'box'
              ? { id, kind: 'box', x: pt.x, y: pt.y, w: 0, h: 0 }
              : { id, kind: tool, radius: brushRadius, points: [pt] };
            draftRef.current = initial;
            setDraftStroke(initial);
            if (typeof event.currentTarget.setPointerCapture === 'function') {
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch (err) {
                console.warn('[omnimux-workflow/mask] setPointerCapture failed', err);
              }
            }
          }}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
          onPointerMove={(event) => {
            const current = draftRef.current;
            const start = startPointRef.current;
            if (!current || !start) return;
            if (event.buttons === 0) {
              commitDraft();
              return;
            }
            const pt = toPoint(event.clientX, event.clientY);
            if (!pt) return;
            if (current.kind === 'box') {
              const next: MaskStroke = {
                ...current,
                x: Math.min(start.x, pt.x),
                y: Math.min(start.y, pt.y),
                w: Math.abs(pt.x - start.x),
                h: Math.abs(pt.y - start.y),
              };
              draftRef.current = next;
              setDraftStroke(next);
            } else {
              const next: MaskStroke = {
                ...current,
                points: [...current.points, pt],
              };
              draftRef.current = next;
              setDraftStroke(next);
            }
          }}
          onPointerUp={commitDraft}
          onLostPointerCapture={commitDraft}
        >
          <canvas ref={maskCanvasRef} className="wf-imgtool-annotate-svg wf-imgtool-mask-canvas" aria-hidden="true" />
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="bottom-panel">
        <div
          className={`wf-imgtool-action-card wf-imgtool-inline-action-card${variant === 'erase' ? ' wf-imgtool-action-card--compact' : ''}`}
          data-image-mask-panel={variant}
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          {needsPrompt ? (
            <input
              type="text"
              value={inpaintPrompt}
              aria-label={t('imgTool.mask.promptPlaceholder')}
              placeholder={t('imgTool.mask.promptPlaceholder')}
              className="wf-imgtool-action-card__input"
              onChange={(e) => setInpaintPrompt(e.target.value)}
            />
          ) : null}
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
              {activeModel && activeModel.aspectRatioOptions.length >= 2 ? (
                <select
                  className="wf-imgtool-select"
                  aria-label={t('imgTool.mask.aspectRatio')}
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value)}
                >
                  {activeModel.aspectRatioOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              ) : null}
              {activeModel && activeModel.resolutionOptions.length >= 2 ? (
                <select
                  className="wf-imgtool-select"
                  aria-label={t('imgTool.mask.resolution')}
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                >
                  {activeModel.resolutionOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              ) : null}
            </div>
            {variant === 'erase' ? (
              <button
                type="button"
                className="wf-imgtool-btn wf-imgtool-btn--primary wf-imgtool-btn--square"
                aria-label={t('imgTool.mask.eraseSubmit')}
                title={t('imgTool.mask.eraseSubmit')}
                disabled={!canSubmit}
                onClick={() => void handleConfirm()}
              >
                <ArrowUp size={15} />
              </button>
            ) : (
              <button
                type="button"
                className="wf-imgtool-btn wf-imgtool-btn--primary"
                disabled={!canSubmit}
                onClick={() => void handleConfirm()}
              >
                <Sparkles size={14} />
                <span>{t('imgTool.mask.inpaintSubmit')}</span>
              </button>
            )}
          </div>
        </div>
      </ImageInlineSlot>
    </>
  );
};
