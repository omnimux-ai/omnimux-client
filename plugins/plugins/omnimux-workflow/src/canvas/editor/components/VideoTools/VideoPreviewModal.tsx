/**
 * VideoPreviewModal — full-screen darkroom lightbox for canvas video nodes.
 *
 * Uses native `<video controls>` inside an opaque portal backdrop with
 * keyboard Escape dismissal and focus restoration to the triggering control.
 */

import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoPreviewModalProps {
  open: boolean;
  src?: string;
  title?: string;
  width?: number;
  height?: number;
  onClose: () => void;
}

export const VideoPreviewModal: React.FC<VideoPreviewModalProps> = ({
  open,
  src,
  title,
  width,
  height,
  onClose,
}) => {
  const t = useT();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const active = Boolean(open && src);

  useEffect(() => {
    if (!active) return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = requestAnimationFrame(() => closeBtnRef.current?.focus());
    return () => {
      cancelAnimationFrame(id);
      if (prevFocusRef.current?.isConnected) {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
    };
  }, [active]);

  useCanvasDismissLayer({
    open: active,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  if (!active || typeof document === 'undefined') return null;

  const hasDims =
    typeof width === 'number' && Number.isFinite(width) && width > 0 &&
    typeof height === 'number' && Number.isFinite(height) && height > 0;

  return createPortal(
    <div
      className="wf-video-preview-backdrop nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={title || t('videoTools.preview.title')}
      data-video-preview-modal="true"
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        if (event.target === event.currentTarget) onClose();
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-preview-header">
        <div className="wf-video-preview-meta">
          <h2 className="wf-video-preview-title">{title || t('videoTools.preview.title')}</h2>
          {hasDims ? <span className="wf-video-preview-dims">{`${width} × ${height}`}</span> : null}
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          className="wf-video-preview-close"
          aria-label={t('videoTools.common.close')}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="wf-video-preview-stage">
        <video
          src={src}
          controls
          autoPlay
          playsInline
          className="wf-video-preview-video"
        />
      </div>
    </div>,
    document.body,
  );
};

export default VideoPreviewModal;
