/**
 * ImageLayerSeparationOverlay — B1 inline on-canvas editor for `图层分离`.
 *
 * Mounts inside source-node `<ImageInlineSlot>` (`top-bar`, `overlay`,
 * `bottom-panel` width 480px) with zero fullscreen backdrop or duplicate `<img>`:
 * - Top capsule: `[× | 图层分离 | 撤销 | 重做]`
 * - Overlay: centered translucent hint when 0 boxes; drag normalized bounding
 *   boxes with index badges and double-click / button delete
 * - Bottom panel: optional prompt textarea, live `1K`/`2K` resolution chips,
 *   equal-width `取消` + primary `拆分` (disabled with explicit banner when
 *   catalog has no live `layer_decomposition` model).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Redo2, Trash2, Undo2, X } from 'lucide-react';
import {
  MAX_LAYER_SEPARATION_BOXES,
  createInitialLayerSeparationDraft,
  listLayerSeparationModels,
  normalizeLayerBox,
  validateLayerSeparationSelection,
  type LayerSeparationBox,
  type ResolvedLayerSeparationModel,
} from '../../../../shared/imageTools/layerSeparationContract.ts';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot } from './ImageInlineSlotsContext';

export interface LayerSeparationSubmitPayload {
  model: ResolvedLayerSeparationModel;
  resolution?: string;
  prompt: string;
  boxes: LayerSeparationBox[];
}

export interface ImageLayerSeparationOverlayProps {
  open: boolean;
  onSubmit: (payload: LayerSeparationSubmitPayload) => void;
  onClose: () => void;
}

interface BoxHistory {
  past: LayerSeparationBox[][];
  present: LayerSeparationBox[];
  future: LayerSeparationBox[][];
}

const EMPTY_HISTORY: BoxHistory = { past: [], present: [], future: [] };

export const ImageLayerSeparationOverlay: React.FC<ImageLayerSeparationOverlayProps> = ({
  open,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((s) => s.catalogRuntime);
  const models = useMemo(() => listLayerSeparationModels(catalog), [catalog]);
  const activeModel = models[0] ?? null;

  const [history, setHistory] = useState<BoxHistory>(EMPTY_HISTORY);
  const [prompt, setPrompt] = useState('');
  const [resolution, setResolution] = useState<string | undefined>(() =>
    createInitialLayerSeparationDraft(activeModel).resolution,
  );
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const drawRef = useRef<{ pointerId: number; startX: number; startY: number; rect: DOMRect } | null>(null);
  const boxSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setHistory(EMPTY_HISTORY);
    setPrompt('');
    setDraftBox(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setResolution((prev) => {
      if (prev && activeModel?.resolutionOptions.some((opt) => opt.value === prev)) {
        return prev;
      }
      return createInitialLayerSeparationDraft(activeModel).resolution;
    });
  }, [activeModel, open]);

  useEffect(() => {
    if (!open) return undefined;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    };
  }, [open]);

  const pushBoxes = useCallback((next: LayerSeparationBox[]) => {
    setHistory((prev) => ({
      past: [...prev.past.slice(-24), prev.present],
      present: next,
      future: [],
    }));
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1]!;
      return {
        past: prev.past.slice(0, -1),
        present: previous,
        future: [prev.present, ...prev.future],
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0]!;
      return {
        past: [...prev.past, prev.present],
        present: next,
        future: prev.future.slice(1),
      };
    });
  }, []);

  const handleDeleteBox = useCallback((boxId: string) => {
    setHistory((prev) => ({
      past: [...prev.past.slice(-24), prev.present],
      present: prev.present.filter((b) => b.id !== boxId),
      future: [],
    }));
  }, []);

  const toNorm = (clientX: number, clientY: number, rect: DOMRect) => ({
    x: rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0,
    y: rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0,
  });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-layer-box-delete="true"]')) return;
    if (history.present.length >= MAX_LAYER_SEPARATION_BOXES) return;
    const stage = stageRef.current;
    if (!stage) return;
    stopToolbarNativeEvent(e);
    const rect = stage.getBoundingClientRect();
    const pt = toNorm(e.clientX, e.clientY, rect);
    drawRef.current = { pointerId: e.pointerId, startX: pt.x, startY: pt.y, rect };
    setDraftBox({ x: pt.x, y: pt.y, width: 0, height: 0 });
    stage.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = drawRef.current;
    if (!active || active.pointerId !== e.pointerId) return;
    const pt = toNorm(e.clientX, e.clientY, active.rect);
    setDraftBox({
      x: Math.min(active.startX, pt.x),
      y: Math.min(active.startY, pt.y),
      width: Math.abs(pt.x - active.startX),
      height: Math.abs(pt.y - active.startY),
    });
  };

  const finishDraw = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const active = drawRef.current;
    if (!active || active.pointerId !== e.pointerId) return;
    drawRef.current = null;
    if (commit) {
      const pt = toNorm(e.clientX, e.clientY, active.rect);
      const normalized = normalizeLayerBox({
        x: active.startX,
        y: active.startY,
        width: pt.x - active.startX,
        height: pt.y - active.startY,
      });
      if (normalized) {
        boxSeqRef.current += 1;
        pushBoxes([
          ...history.present,
          { id: `layer_box_${boxSeqRef.current}`, ...normalized },
        ]);
      }
    }
    setDraftBox(null);
  };

  if (!open) return null;

  const validation = validateLayerSeparationSelection(activeModel, { resolution, prompt });
  const canSubmit = Boolean(activeModel) && validation.ok;

  return (
    <>
      <ImageInlineSlot slot="top-bar">
        <div
          className="wf-imgtool-inline-capsule wf-imgtool-inline-capsule--scroll nodrag nowheel nopan"
          data-layer-separation-topbar="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            title={t('imgTool.common.close')}
            data-layer-separation-close="true"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <span className="wf-imgtool-layer-title">
            <Layers size={14} aria-hidden="true" />
            <span>{t('imgTool.layerSep.title')}</span>
          </span>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            disabled={history.past.length === 0}
            aria-label={t('imgTool.layerSep.undo')}
            title={t('imgTool.layerSep.undo')}
            data-layer-separation-undo="true"
            onClick={handleUndo}
          >
            <Undo2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            disabled={history.future.length === 0}
            aria-label={t('imgTool.layerSep.redo')}
            title={t('imgTool.layerSep.redo')}
            data-layer-separation-redo="true"
            onClick={handleRedo}
          >
            <Redo2 size={14} aria-hidden="true" />
          </button>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="overlay">
        <div
          ref={stageRef}
          className="wf-imgtool-layer-stage nodrag nowheel nopan"
          data-layer-separation-overlay="true"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishDraw(e, true)}
          onPointerCancel={(e) => finishDraw(e, false)}
          onClick={(e) => e.stopPropagation()}
        >
          {history.present.length === 0 && !draftBox && (
            <div className="wf-imgtool-layer-hint" data-layer-separation-hint="true">
              {t('imgTool.layerSep.boxHint')}
            </div>
          )}

          {history.present.map((box, idx) => (
            <div
              key={box.id}
              className="wf-imgtool-layer-box"
              data-layer-separation-box={box.id}
              style={{
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.width * 100}%`,
                height: `${box.height * 100}%`,
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                handleDeleteBox(box.id);
              }}
            >
              <span className="wf-imgtool-layer-box__badge">{idx + 1}</span>
              <button
                type="button"
                className="wf-imgtool-layer-box__delete"
                data-layer-box-delete="true"
                aria-label={t('imgTool.layerSep.deleteBox')}
                title={t('imgTool.layerSep.deleteBox')}
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteBox(box.id);
                }}
              >
                <Trash2 size={11} aria-hidden="true" />
              </button>
            </div>
          ))}

          {draftBox && (
            <div
              className="wf-imgtool-layer-box wf-imgtool-layer-box--draft"
              style={{
                left: `${draftBox.x * 100}%`,
                top: `${draftBox.y * 100}%`,
                width: `${draftBox.width * 100}%`,
                height: `${draftBox.height * 100}%`,
              }}
            />
          )}
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="bottom-panel">
        <div
          className="wf-imgtool-inline-panel wf-imgtool-layer-panel nodrag nowheel nopan"
          role="region"
          aria-label={t('imgTool.layerSep.title')}
          data-layer-separation-panel="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="wf-imgtool-layer-panel__head">
            <span className="wf-imgtool-layer-panel__title">{t('imgTool.layerSep.title')}</span>
            {activeModel && activeModel.resolutionOptions.length > 0 && (
              <div
                className="wf-imgtool-layer-res"
                role="group"
                aria-label={t('imgTool.layerSep.resolutionLabel')}
              >
                {activeModel.resolutionOptions.map((opt) => {
                  const active = resolution === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      data-layer-separation-res={opt.value}
                      className={`wf-imgtool-layer-res__btn${active ? ' wf-imgtool-layer-res__btn--active' : ''}`}
                      onClick={() => setResolution(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <textarea
            className="wf-imgtool-layer-textarea"
            aria-label={t('imgTool.layerSep.promptPlaceholder')}
            data-layer-separation-prompt="true"
            rows={2}
            maxLength={2000}
            value={prompt}
            placeholder={t('imgTool.layerSep.promptPlaceholder')}
            onChange={(e) => setPrompt(e.target.value)}
          />

          {!activeModel && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-layer-separation-unavailable="true">
              {t('imgTool.layerSep.unavailable')}
            </div>
          )}

          <div className="wf-imgtool-layer-panel__foot">
            <button
              type="button"
              className="wf-imgtool-layer-btn wf-imgtool-layer-btn--cancel"
              data-layer-separation-cancel="true"
              onClick={onClose}
            >
              {t('imgTool.layerSep.cancel')}
            </button>
            <button
              type="button"
              className="wf-imgtool-layer-btn wf-imgtool-layer-btn--primary"
              data-layer-separation-submit="true"
              disabled={!canSubmit}
              title={!activeModel ? t('imgTool.layerSep.unavailable') : undefined}
              onClick={() => {
                if (!canSubmit || !activeModel) return;
                onSubmit({
                  model: activeModel,
                  ...(resolution ? { resolution } : {}),
                  prompt,
                  boxes: history.present,
                });
              }}
            >
              {t('imgTool.layerSep.submit')}
            </button>
          </div>
        </div>
      </ImageInlineSlot>
    </>
  );
};

export default ImageLayerSeparationOverlay;
