import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Redo2, Trash2, Undo2, X } from 'lucide-react';
import { useT } from '../../../i18n';
import {
  DEFAULT_IMAGE_WATERMARK_METHOD,
  IMAGE_WATERMARK_MAX_REGIONS,
  IMAGE_WATERMARK_METHODS,
  IMAGE_WATERMARK_MIN_BOX,
  clampWatermarkBox,
  computeContainedImageRect,
  createWatermarkHistory,
  pushWatermarkHistory,
  redoWatermarkHistory,
  undoWatermarkHistory,
  type ImageWatermarkBox,
  type ImageWatermarkMethod,
} from '../../../../shared/imageTools/imageWatermarkContract.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageWatermarkSubmitPayload {
  regions: ImageWatermarkBox[];
  method: ImageWatermarkMethod;
}

export interface ImageWatermarkRemoveOverlayProps {
  open: boolean;
  imageUrl?: string;
  label?: string;
  onConfirm: (payload: ImageWatermarkSubmitPayload) => void;
  onClose: () => void;
}

interface DraftRegionItem {
  id: string;
  box: ImageWatermarkBox;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

export const ImageWatermarkRemoveOverlay: React.FC<ImageWatermarkRemoveOverlayProps> = ({
  open,
  imageUrl,
  label,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [history, setHistory] = useState(() => createWatermarkHistory<DraftRegionItem>([]));
  const [method, setMethod] = useState<ImageWatermarkMethod>(DEFAULT_IMAGE_WATERMARK_METHOD);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [draftBox, setDraftBox] = useState<ImageWatermarkBox | null>(null);
  const [movingBox, setMovingBox] = useState<{ id: string; box: ImageWatermarkBox } | null>(null);

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);
  const draftRef = useRef<ImageWatermarkBox | null>(null);
  const movingRef = useRef<{ id: string; box: ImageWatermarkBox } | null>(null);
  const regionsRef = useRef<DraftRegionItem[]>(history.present);
  regionsRef.current = history.present;
  const interactionRef = useRef<
    | { kind: 'draw'; pointerId: number; startX: number; startY: number; rect: DOMRect }
    | { kind: 'move'; pointerId: number; id: string; startX: number; startY: number; startBox: ImageWatermarkBox; rect: DOMRect }
    | null
  >(null);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => () => {
    wasOpenRef.current = false;
    if (prevFocusRef.current?.isConnected) {
      prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setHistory(createWatermarkHistory<DraftRegionItem>([]));
    setMethod(DEFAULT_IMAGE_WATERMARK_METHOD);
    setDraftBox(null);
    setMovingBox(null);
    draftRef.current = null;
    movingRef.current = null;
    interactionRef.current = null;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open) return;
    const el = stageWrapRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setContainerSize({ width: r.width, height: r.height });
      }
    };
    sync();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(sync);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, open]);

  const commitRegions = useCallback((next: DraftRegionItem[]) => {
    setHistory((prev) => pushWatermarkHistory(prev, next));
  }, []);

  const finishInteraction = useCallback((pointerId?: number, commit = true) => {
    const active = interactionRef.current;
    if (!active) return;
    if (pointerId !== undefined && active.pointerId !== pointerId) return;
    interactionRef.current = null;
    if (active.kind === 'draw') {
      const current = draftRef.current;
      draftRef.current = null;
      setDraftBox(null);
      if (
        commit
        && current
        && current.w >= IMAGE_WATERMARK_MIN_BOX
        && current.h >= IMAGE_WATERMARK_MIN_BOX
        && regionsRef.current.length < IMAGE_WATERMARK_MAX_REGIONS
      ) {
        const item: DraftRegionItem = {
          id: `wm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          box: clampWatermarkBox(current),
        };
        commitRegions([...regionsRef.current, item]);
      }
    } else {
      const current = movingRef.current;
      movingRef.current = null;
      setMovingBox(null);
      if (commit && current) {
        const changed =
          current.box.x !== active.startBox.x
          || current.box.y !== active.startBox.y;
        if (changed) {
          commitRegions(
            regionsRef.current.map((item) => (item.id === active.id ? { ...item, box: clampWatermarkBox(current.box) } : item)),
          );
        }
      }
    }
  }, [commitRegions]);

  useEffect(() => {
    if (!open) return;
    const onMove = (event: PointerEvent) => {
      const active = interactionRef.current;
      if (!active || event.pointerId !== active.pointerId) return;
      if (active.kind === 'draw') {
        const curX = clamp((event.clientX - active.rect.left) / active.rect.width, 0, 1);
        const curY = clamp((event.clientY - active.rect.top) / active.rect.height, 0, 1);
        const next: ImageWatermarkBox = {
          x: round4(Math.min(active.startX, curX)),
          y: round4(Math.min(active.startY, curY)),
          w: round4(Math.abs(curX - active.startX)),
          h: round4(Math.abs(curY - active.startY)),
        };
        draftRef.current = next;
        setDraftBox(next);
      } else {
        const dx = (event.clientX - active.startX) / active.rect.width;
        const dy = (event.clientY - active.startY) / active.rect.height;
        const next: ImageWatermarkBox = {
          ...active.startBox,
          x: round4(clamp(active.startBox.x + dx, 0, 1 - active.startBox.w)),
          y: round4(clamp(active.startBox.y + dy, 0, 1 - active.startBox.h)),
        };
        movingRef.current = { id: active.id, box: next };
        setMovingBox({ id: active.id, box: next });
      }
    };
    const onUp = (event: PointerEvent) => finishInteraction(event.pointerId, true);
    const onCancel = (event: PointerEvent) => finishInteraction(event.pointerId, false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [finishInteraction, open]);

  if (!open || !imageUrl || typeof document === 'undefined') return null;

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;
  const stageRect = computeContainedImageRect(
    Math.max(0, containerSize.width - 24),
    Math.max(0, containerSize.height - 24),
    naturalSize?.width,
    naturalSize?.height,
  );
  const regions = history.present;
  const displayed = regions.map((item) =>
    movingBox && movingBox.id === item.id ? { ...item, box: movingBox.box } : item,
  );

  const beginDraw = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (regions.length >= IMAGE_WATERMARK_MAX_REGIONS) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    const startX = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const startY = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    interactionRef.current = { kind: 'draw', pointerId: event.pointerId, startX, startY, rect };
    const init = { x: round4(startX), y: round4(startY), w: 0, h: 0 };
    draftRef.current = init;
    setDraftBox(init);
  };

  const beginMove = (id: string, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const target = regions.find((r) => r.id === id);
    if (!rect || !target || rect.width <= 0 || rect.height <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    interactionRef.current = {
      kind: 'move',
      pointerId: event.pointerId,
      id,
      startX: event.clientX,
      startY: event.clientY,
      startBox: target.box,
      rect,
    };
    movingRef.current = { id, box: target.box };
    setMovingBox({ id, box: target.box });
  };

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.watermark.title')}
      onPointerDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
        stopToolbarNativeEvent(e);
      }}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropDownRef.current = false;
      }}
    >
      <section
        className="wf-imgtool-dialog wf-imgtool-watermark-dialog"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-imgtool-watermark-header">
          <div>
            <h2 className="wf-imgtool-watermark-title">{t('imgTool.watermark.title')}</h2>
            <p className="wf-imgtool-watermark-desc">{t('imgTool.watermark.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-imgtool-watermark-icon-btn"
            aria-label={t('imgTool.watermark.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-imgtool-watermark-toolbar">
          <div className="wf-imgtool-watermark-tool-group">
            <span className="wf-imgtool-watermark-badge" data-testid="wf-watermark-count">
              {t('imgTool.watermark.count').replace('{count}', String(regions.length))}
            </span>
            <button
              type="button"
              className="wf-imgtool-watermark-tool-btn"
              disabled={history.past.length === 0}
              aria-label={t('imgTool.watermark.undo')}
              onClick={() => setHistory((prev) => undoWatermarkHistory(prev))}
            >
              <Undo2 size={13} />
              <span>{t('imgTool.watermark.undo')}</span>
            </button>
            <button
              type="button"
              className="wf-imgtool-watermark-tool-btn"
              disabled={history.future.length === 0}
              aria-label={t('imgTool.watermark.redo')}
              onClick={() => setHistory((prev) => redoWatermarkHistory(prev))}
            >
              <Redo2 size={13} />
              <span>{t('imgTool.watermark.redo')}</span>
            </button>
            <button
              type="button"
              className="wf-imgtool-watermark-tool-btn"
              disabled={regions.length === 0}
              aria-label={t('imgTool.watermark.clear')}
              onClick={() => commitRegions([])}
            >
              <Trash2 size={13} />
              <span>{t('imgTool.watermark.clear')}</span>
            </button>
          </div>

          <div className="wf-imgtool-watermark-segmented" role="group" aria-label={t('imgTool.watermark.methodLabel')}>
            {IMAGE_WATERMARK_METHODS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={method === m}
                className={`wf-imgtool-watermark-seg-btn${method === m ? ' wf-imgtool-watermark-seg-btn--active' : ''}`}
                onClick={() => setMethod(m)}
              >
                {t(`imgTool.watermark.method.${m}`)}
              </button>
            ))}
          </div>
        </div>

        <div ref={stageWrapRef} className="wf-imgtool-watermark-stage-wrap">
          <div
            ref={stageRef}
            className="wf-imgtool-watermark-stage"
            data-testid="wf-watermark-stage"
            style={
              stageRect.width > 0 && stageRect.height > 0
                ? { width: `${stageRect.width}px`, height: `${stageRect.height}px` }
                : undefined
            }
            onPointerDown={beginDraw}
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt={label || t('imgTool.watermark.title')}
              className="wf-imgtool-watermark-img"
              draggable={false}
              onLoad={(event) => {
                const el = event.currentTarget;
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNaturalSize({ width: el.naturalWidth, height: el.naturalHeight });
                }
              }}
            />
            {displayed.map((item) => (
              <div
                key={item.id}
                className="wf-imgtool-watermark-box"
                data-testid="wf-watermark-box"
                style={{
                  left: `${item.box.x * 100}%`,
                  top: `${item.box.y * 100}%`,
                  width: `${item.box.w * 100}%`,
                  height: `${item.box.h * 100}%`,
                }}
                onPointerDown={(e) => beginMove(item.id, e)}
              >
                <button
                  type="button"
                  className="wf-imgtool-watermark-box-del"
                  aria-label={t('imgTool.watermark.deleteBox')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    commitRegions(regions.filter((r) => r.id !== item.id));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            {draftBox && draftBox.w > 0 && draftBox.h > 0 && (
              <div
                className="wf-imgtool-watermark-box wf-imgtool-watermark-box--draft"
                style={{
                  left: `${draftBox.x * 100}%`,
                  top: `${draftBox.y * 100}%`,
                  width: `${draftBox.w * 100}%`,
                  height: `${draftBox.h * 100}%`,
                }}
              />
            )}
          </div>
        </div>

        <div className="wf-imgtool-watermark-footer">
          <span className="wf-imgtool-watermark-hint">{t('imgTool.watermark.hint')}</span>
          <div className="wf-imgtool-watermark-actions">
            <button type="button" className="wf-imgtool-watermark-btn" onClick={onClose}>
              {t('imgTool.watermark.cancel')}
            </button>
            <button
              type="button"
              className="wf-imgtool-watermark-btn wf-imgtool-watermark-btn--primary"
              disabled={regions.length === 0}
              data-testid="wf-watermark-submit"
              onClick={() => onConfirm({ regions: regions.map((r) => r.box), method })}
            >
              {t('imgTool.watermark.confirm')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    portalRoot,
  );
};
