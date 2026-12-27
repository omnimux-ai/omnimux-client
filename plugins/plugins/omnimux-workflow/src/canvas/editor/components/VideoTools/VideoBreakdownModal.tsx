/**
 * VideoBreakdownModal — lightweight dimension picker for frame-by-frame video breakdown.
 * Opaque L2 modal consuming DESIGN.md v3.0 semantic tokens via `videoTools.css`.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Film, X } from 'lucide-react';
import {
  VIDEO_BREAKDOWN_DIMENSIONS,
  type VideoBreakdownDimension,
} from '../../../../shared/videoTools/breakdownContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoBreakdownModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  onConfirm: (dimensions: VideoBreakdownDimension[]) => void;
  onClose: () => void;
}

const DIM_LABEL_KEYS: Record<VideoBreakdownDimension, string> = {
  shots: 'breakdownVideo.dim.shots',
  motion: 'breakdownVideo.dim.motion',
  music: 'breakdownVideo.dim.music',
};

function formatMeta(durationSeconds?: number, width?: number, height?: number): string {
  const parts: string[] = [];
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    parts.push(`${durationSeconds.toFixed(1)}s`);
  }
  if (
    typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
  ) {
    parts.push(`${Math.round(width)}×${Math.round(height)}`);
  }
  return parts.join(' / ');
}

export const VideoBreakdownModal: React.FC<VideoBreakdownModalProps> = ({
  open,
  durationSeconds,
  width,
  height,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [selected, setSelected] = useState<VideoBreakdownDimension[]>([...VIDEO_BREAKDOWN_DIMENSIONS]);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSelected([...VIDEO_BREAKDOWN_DIMENSIONS]);
      const id = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(id); };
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

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const toggleDimension = useCallback((dim: VideoBreakdownDimension) => {
    setSelected((prev) => {
      if (prev.includes(dim)) {
        return prev.filter((item) => item !== dim);
      }
      return VIDEO_BREAKDOWN_DIMENSIONS.filter((d) => d === dim || prev.includes(d));
    });
  }, []);

  const canConfirm = selected.length > 0;
  const metaText = formatMeta(durationSeconds, width, height);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        if (event.target === event.currentTarget) onClose();
      }}
      onPointerDown={stopToolbarNativeEvent}
    >
      <div
        className="wf-video-tools-dialog wf-video-breakdown-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-breakdown-title"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 id="wf-video-breakdown-title" className="wf-video-tools-dialog__title">
              <Film size={16} aria-hidden="true" />
              <span>{t('breakdownVideo.modal.title')}</span>
            </h2>
            {metaText ? (
              <p className="wf-video-tools-dialog__desc">{metaText}</p>
            ) : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-tools-section">
          <span className="wf-video-tools-section-label">{t('breakdownVideo.modal.dimensionsLabel')}</span>
          <div className="wf-video-tools-chip-grid" role="group" aria-label={t('breakdownVideo.modal.dimensionsLabel')}>
            {VIDEO_BREAKDOWN_DIMENSIONS.map((dim) => {
              const active = selected.includes(dim);
              return (
                <button
                  key={dim}
                  type="button"
                  className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                  aria-pressed={active}
                  data-breakdown-dim={dim}
                  onClick={() => toggleDimension(dim)}
                >
                  {active ? <Check size={13} aria-hidden="true" /> : null}
                  <span>{t(DIM_LABEL_KEYS[dim])}</span>
                </button>
              );
            })}
          </div>
          {!canConfirm ? (
            <p className="wf-video-tools-empty-hint">{t('breakdownVideo.minDimension')}</p>
          ) : null}
        </div>

        <div className="wf-video-tools-dialog__footer">
          <div className="wf-video-tools-footer-right">
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--tonal"
              onClick={onClose}
            >
              {t('videoTools.common.cancel')}
            </button>
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--primary"
              disabled={!canConfirm}
              data-breakdown-confirm="true"
              onClick={() => {
                if (!canConfirm) return;
                onConfirm([...selected]);
                onClose();
              }}
            >
              {t('breakdownVideo.modal.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
