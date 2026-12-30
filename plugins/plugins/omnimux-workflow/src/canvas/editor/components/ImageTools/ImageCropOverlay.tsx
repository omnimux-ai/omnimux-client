import React, { useEffect, useRef, useState } from 'react';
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
import { ImageInlineSlot } from './ImageInlineSlotsContext';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface ImageCropOverlayProps {
  open: boolean;
  imageUrl?: string;
  label?: string;
  initialSize?: { width: number; height: number };
  onConfirm: (rect: CropRect) => void;
  onClose: () => void;
}

const DEFAULT_RECT: CropRect = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
const HANDLES: readonly CropHandle[] = ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'];

export const ImageCropOverlay: React.FC<ImageCropOverlayProps> = ({
  open,
  imageUrl,
  label,
  initialSize,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [rect, setRect] = useState<CropRect>(DEFAULT_RECT);
  const [preset, setPreset] = useState<CropAspectPresetId>('free');
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(
    () => (initialSize && initialSize.width > 0 && initialSize.height > 0 ? initialSize : null),
  );
  const stageRef = useRef<HTMLDivElement | null>(null);
  const presetRef = useRef<CropAspectPresetId>('free');
  const dragRef = useRef<{ handle: CropHandle; startX: number; startY: number; startRect: CropRect } | null>(null);

  useEffect(() => {
    presetRef.current = preset;
  }, [preset]);

  useEffect(() => {
    if (!open || !imageUrl) return;
    setRect(DEFAULT_RECT);
    setPreset('free');
    presetRef.current = 'free';
    dragRef.current = null;
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open || !imageUrl) return;
    if (initialSize && initialSize.width > 0 && initialSize.height > 0) {
      setNaturalSize(initialSize);
      return;
    }
    setNaturalSize(null);
    if (typeof Image === 'undefined') return;
    let cancelled = false;
    const probe = new Image();
    probe.onload = () => {
      if (cancelled) return;
      if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        const nextSize = { width: probe.naturalWidth, height: probe.naturalHeight };
        setNaturalSize(nextSize);
        if (presetRef.current !== 'free') {
          const aspect = resolveCropAspect(presetRef.current, nextSize.width, nextSize.height);
          setRect((prev) => fitCropRectToAspect(prev, aspect, nextSize.width, nextSize.height));
        }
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key === 'Enter') {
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
  }, [onConfirm, open, rect]);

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

  const applyPreset = (nextPreset: CropAspectPresetId) => {
    setPreset(nextPreset);
    presetRef.current = nextPreset;
    if (naturalSize) {
      const aspect = resolveCropAspect(nextPreset, naturalSize.width, naturalSize.height);
      setRect((prev) => fitCropRectToAspect(prev, aspect, naturalSize.width, naturalSize.height));
    }
  };

  return (
    <>
      <ImageInlineSlot slot="top-bar">
        <div
          className="wf-imgtool-inline-capsule wf-imgtool-inline-capsule--scroll"
          role="toolbar"
          aria-label={label ? `${label} ${t('imgTool.crop.title')}` : t('imgTool.crop.title')}
          data-image-crop-toolbar="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <div className="wf-imgtool-crop-ratios" role="group" aria-label={t('imgTool.crop.ratioLabel')}>
            {CROP_ASPECT_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={preset === item.id}
                className={`wf-imgtool-chip${preset === item.id ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => applyPreset(item.id)}
              >
                {t(item.labelKey as 'imgTool.crop.ratioFree')}
              </button>
            ))}
          </div>
          {px ? (
            <span className="wf-imgtool-crop-inline-dim" data-crop-pixels={`${px.width}x${px.height}`}>
              {px.width}×{px.height}
            </span>
          ) : null}
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--primary"
            data-image-crop-confirm="true"
            onClick={() => onConfirm(rect)}
          >
            <Check size={14} />
            <span>{t('imgTool.crop.apply')}</span>
          </button>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="overlay">
        <div
          ref={stageRef}
          className="wf-imgtool-crop-inline-stage"
          data-image-crop-overlay="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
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
        </div>
      </ImageInlineSlot>
    </>
  );
};
