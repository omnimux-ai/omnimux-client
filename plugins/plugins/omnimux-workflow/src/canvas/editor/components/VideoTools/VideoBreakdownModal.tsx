/**
 * VideoBreakdownModal — canvas-anchored floating L2 config card for frame-by-frame
 * video breakdown. Anchors beside the source video node on desktop (zero full-screen
 * dimming veil) and gracefully falls back to centered modal mode when narrow or unanchored.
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
import { useAnchorCardPlacement } from './videoAnchorCardPosition';

export interface VideoBreakdownModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  anchorRef?: React.RefObject<HTMLElement | null>;
  videoUrl?: string;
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
  anchorRef,
  videoUrl,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [selected, setSelected] = useState<VideoBreakdownDimension[]>([...VIDEO_BREAKDOWN_DIMENSIONS]);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const placement = useAnchorCardPlacement({
    open,
    anchorRef,
    cardRef,
    estimatedWidth: 360,
    estimatedHeight: 400,
  });
  const isAnchored = placement.mode === 'anchored';

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSelected([...VIDEO_BREAKDOWN_DIMENSIONS]);
      backdropMouseDownRef.current = false;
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
    containsTarget: (target) => Boolean(cardRef.current?.contains(target)),
    dismissOnOutsidePointerDown: isAnchored,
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

  const cardNode = (
    <div
      ref={cardRef}
      className={`wf-video-anchor-card wf-video-breakdown-card nodrag nowheel nopan${isAnchored ? ' wf-video-anchor-card--in-shell' : ''}`}
      role="dialog"
      aria-modal={isAnchored ? 'false' : 'true'}
      aria-labelledby="wf-video-breakdown-title"
      data-video-breakdown-modal="true"
      data-anchor-mode={placement.mode}
      data-anchor-side={placement.side}
      onMouseDown={(event) => {
        backdropMouseDownRef.current = false;
        stopToolbarNativeEvent(event);
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >

      <div className="wf-video-anchor-card__header">
        <h2 id="wf-video-breakdown-title" className="wf-video-anchor-card__title">
          <Film size={15} aria-hidden="true" />
          <span>{t('breakdownVideo.modal.title')}</span>
        </h2>
        <div className="wf-video-anchor-card__head-right">
          {metaText ? (
            <span className="wf-video-anchor-card__meta">{metaText}</span>
          ) : null}
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="wf-video-anchor-card__preview-tray">
        <div className="wf-video-anchor-card__preview-frame">
          {videoUrl ? (
            <video
              src={videoUrl}
              muted
              playsInline
              preload="metadata"
              className="wf-video-anchor-card__video"
            />
          ) : (
            <div className="wf-video-anchor-card__preview-fallback" aria-hidden="true">
              <Film size={22} />
            </div>
          )}
        </div>
      </div>

      <div className="wf-video-anchor-card__section">
        <span className="wf-video-anchor-card__label">{t('breakdownVideo.modal.dimensionsLabel')}</span>
        <div className="wf-video-anchor-card__chips" role="group" aria-label={t('breakdownVideo.modal.dimensionsLabel')}>
          {VIDEO_BREAKDOWN_DIMENSIONS.map((dim) => {
            const active = selected.includes(dim);
            return (
              <button
                key={dim}
                type="button"
                className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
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

      <button
        type="button"
        className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-anchor-confirm"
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
  );

  return createPortal(
    <div
      className={isAnchored
        ? 'wf-video-anchor-shell nodrag nowheel nopan'
        : 'wf-video-anchor-backdrop nodrag nowheel nopan'}
      role={isAnchored ? undefined : 'presentation'}
      style={isAnchored ? { left: placement.left, top: placement.top } : undefined}
      onPointerDown={isAnchored ? undefined : stopToolbarNativeEvent}
      onMouseDown={isAnchored ? undefined : (event) => {
        stopToolbarNativeEvent(event);
        backdropMouseDownRef.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onClick={isAnchored ? undefined : (event) => {
        event.stopPropagation();
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      {isAnchored ? (
        <span
          className={`wf-video-anchor-card__connector wf-video-anchor-card__connector--${placement.side}`}
          style={{ top: placement.connectorOffsetY }}
          aria-hidden="true"
        />
      ) : null}
      {cardNode}
    </div>,
    document.body,
  );
};
