import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { useT } from '../../../i18n';
import {
  CROP_ASPECT_PRESETS,
  type CropAspectPresetId,
  type CropHandle,
  type CropRect,
  fitCropRectToAspect,
  normalizedCropToPixels,
  resizeCropRect,
  resolveCropAspect,
} from '../../../../shared/imageTools/cropMath.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageCropOverlayProps {
  open: boolean;
  imageUrl?: string;
  label?: string;
  onConfirm: (rect: CropRect) => void;
  onClose: () => void;
}

const DEFAULT_RECT: CropRect = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
const HANDLES: readonly CropHandle[] = ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'];

export const ImageCropOverlay: React.FC<ImageCropOverlayProps> = ({
  open,
  imageUrl,
  label,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [rect, setRect] = useState<CropRect>(DEFAULT_RECT);
  const [preset, setPreset] = useState<CropAspectPresetId>('free');
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const presetRef = useRef<CropAspectPresetId>('free');
  const dragRef = useRef<{ handle: CropHandle; startX: number; startY: number; startRect: CropRect } | null>(null);

  useEffect(() => {
    presetRef.current = preset;
  }, [preset]);

  useEffect(() => {
    if (!open) return;
    setRect(DEFAULT_RECT);
    setPreset('free');
    presetRef.current = 'free';
    dragRef.current = null;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'Enter') {
        const target = event.target;
        if (target instanceof HTMLElement && target.closest('button, a, input, select, textarea, [role="button"]')) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onConfirm(rect);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, onConfirm, open, rect]);

  useEffect(() => {
    if (!open) return;
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      const box = stageRef.current?.getBoundingClientRect();
      if (!drag || !box || box.width <= 0 || box.height <= 0) return;
      const dx = (event.clientX - drag.startX) / box.width;
      const dy = (event.clientY - drag.startY) / box.height;
      const natW = naturalSize?.width ?? 0;
      const natH = naturalSize?.height ?? 0;
      const aspect = resolveCropAspect(preset, natW, natH);
      setRect(resizeCropRect(drag.startRect, drag.handle, dx, dy, aspect, natW, natH));
    };
    const clearDrag = () => { dragRef.current = null; };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', clearDrag);
    window.addEventListener('pointercancel', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', clearDrag);
      window.removeEventListener('pointercancel', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, [naturalSize, open, preset]);

  if (!open || !imageUrl) return null;

  const px = naturalSize ? normalizedCropToPixels(rect, naturalSize.width, naturalSize.height) : null;
  const boxStyle: React.CSSProperties = {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
  const startDrag = (handle: CropHandle) => (event: React.PointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    dragRef.current = { handle, startX: event.clientX, startY: event.clientY, startRect: rect };
  };

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.crop.title')}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={onClose}
    >
      <div className="wf-imgtool-crop-dialog" onClick={(event) => event.stopPropagation()}>
        <div className="wf-imgtool-crop-bar">
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
          <div className="wf-imgtool-crop-ratios" role="group" aria-label={t('imgTool.crop.ratioLabel')}>
            {CROP_ASPECT_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={preset === item.id}
                className={`wf-imgtool-chip${preset === item.id ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => {
                  setPreset(item.id);
                  presetRef.current = item.id;
                  if (naturalSize) {
                    const aspect = resolveCropAspect(item.id, naturalSize.width, naturalSize.height);
                    setRect((prev) => fitCropRectToAspect(prev, aspect, naturalSize.width, naturalSize.height));
                  }
                }}
              >
                {t(item.labelKey as 'imgTool.crop.ratioFree')}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--primary"
            onClick={() => onConfirm(rect)}
          >
            <Check size={14} />
            <span>{t('imgTool.crop.apply')}</span>
          </button>
        </div>

        <div className="wf-imgtool-crop-stage-wrap">
          <div ref={stageRef} className="wf-imgtool-crop-stage">
            <img
              ref={imgRef}
              src={imageUrl}
              alt={label || t('imgTool.crop.title')}
              draggable={false}
              className="wf-imgtool-crop-img"
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  const nextSize = { width: img.naturalWidth, height: img.naturalHeight };
                  setNaturalSize(nextSize);
                  if (presetRef.current !== 'free') {
                    const aspect = resolveCropAspect(presetRef.current, nextSize.width, nextSize.height);
                    setRect((prev) => fitCropRectToAspect(prev, aspect, nextSize.width, nextSize.height));
                  }
                }
              }}
            />
            <div className="wf-imgtool-crop-mask-layer" aria-hidden="true">
              <div className="wf-imgtool-crop-shade" style={boxStyle} />
            </div>
            <div
              className="wf-imgtool-crop-box"
              style={boxStyle}
              onPointerDown={startDrag('move')}
            >
              <span className="wf-imgtool-crop-grid-v" style={{ left: '33.333%' }} />
              <span className="wf-imgtool-crop-grid-v" style={{ left: '66.667%' }} />
              <span className="wf-imgtool-crop-grid-h" style={{ top: '33.333%' }} />
              <span className="wf-imgtool-crop-grid-h" style={{ top: '66.667%' }} />
              {HANDLES.map((h) => (
                <span
                  key={h}
                  aria-label={h}
                  data-handle={h}
                  className={`wf-imgtool-crop-handle wf-imgtool-crop-handle--${h}`}
                  onPointerDown={startDrag(h)}
                />
              ))}
            </div>
            {px ? (
              <span className="wf-imgtool-crop-dim">
                {px.width} × {px.height}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};
