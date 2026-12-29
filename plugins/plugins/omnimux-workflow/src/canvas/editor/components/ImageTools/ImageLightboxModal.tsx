import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minus, Plus, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageLightboxModalProps {
  open: boolean;
  imageUrl?: string;
  label?: string;
  onClose: () => void;
}

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

export const ImageLightboxModal: React.FC<ImageLightboxModalProps> = ({
  open,
  imageUrl,
  label,
  onClose,
}) => {
  const t = useT();
  const [zoom, setZoom] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setZoom(1);
    setNaturalSize(null);
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open || !imageUrl) return;
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number((z + delta).toFixed(2)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        event.stopPropagation();
        setZoom((z) => Math.min(ZOOM_MAX, Number((z + ZOOM_STEP).toFixed(2))));
      } else if (event.key === '-') {
        event.preventDefault();
        event.stopPropagation();
        setZoom((z) => Math.max(ZOOM_MIN, Number((z - ZOOM_STEP).toFixed(2))));
      } else if (event.key === '0') {
        event.preventDefault();
        event.stopPropagation();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open || !imageUrl) return null;

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  return createPortal(
    <div
      className="wf-imgtool-lightbox wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={label || t('imgTool.preview.title')}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={onClose}
    >
      <button
        type="button"
        className="wf-imgtool-lightbox__close"
        aria-label={t('imgTool.common.close')}
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <X size={18} />
      </button>

      <div
        ref={stageRef}
        className="wf-imgtool-lightbox__stage"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={imageUrl}
          alt={label || t('imgTool.preview.title')}
          className="wf-imgtool-lightbox__img"
          style={{ transform: `scale(${zoom})` }}
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
            }
          }}
        />
      </div>

      <div className="wf-imgtool-lightbox__bar" onClick={(event) => event.stopPropagation()}>
        {naturalSize && (
          <span className="wf-imgtool-lightbox__meta">
            {naturalSize.width} × {naturalSize.height}
          </span>
        )}
        <button
          type="button"
          className="wf-imgtool-icon-btn"
          aria-label={t('imgTool.preview.zoomOut')}
          onClick={() => setZoom((z) => Math.max(ZOOM_MIN, Number((z - ZOOM_STEP).toFixed(2))))}
        >
          <Minus size={14} />
        </button>
        <span className="wf-imgtool-lightbox__pct">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="wf-imgtool-icon-btn"
          aria-label={t('imgTool.preview.zoomIn')}
          onClick={() => setZoom((z) => Math.min(ZOOM_MAX, Number((z + ZOOM_STEP).toFixed(2))))}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="wf-imgtool-icon-btn"
          aria-label={t('imgTool.preview.fit')}
          title={t('imgTool.preview.fit')}
          onClick={() => setZoom(1)}
        >
          <Maximize2 size={14} />
        </button>
      </div>
    </div>,
    portalRoot,
  );
};
