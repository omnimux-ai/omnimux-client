/**
 * VideoDepthModal — canvas-anchored floating L2 config card for `深度视频`.
 * Exposes `video_depth` quality preset (`fast` / `quality`), polarity inversion
 * (`invert`), and original-vs-depth side-by-side comparison (`sideBySide`).
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Scan, X } from 'lucide-react';
import { VIDEO_DEPTH_MODES, type VideoDepthMode } from '../../../../workflow/videoDepth/schema.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { useAnchorCardPlacement } from './videoAnchorCardPosition';

export interface VideoDepthOptions {
  mode: VideoDepthMode;
  invert: boolean;
  sideBySide: boolean;
}

export interface VideoDepthModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  anchorRef?: React.RefObject<HTMLElement | null>;
  videoUrl?: string;
  onConfirm: (options: VideoDepthOptions) => void;
  onClose: () => void;
}

const MODE_LABEL_KEYS: Record<VideoDepthMode, string> = {
  fast: 'depthVideo.modal.modeFast',
  quality: 'depthVideo.modal.modeQuality',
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

export const VideoDepthModal: React.FC<VideoDepthModalProps> = ({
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
  const [mode, setMode] = useState<VideoDepthMode>('fast');
  const [invert, setInvert] = useState(false);
  const [sideBySide, setSideBySide] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const placement = useAnchorCardPlacement({
    open,
    anchorRef,
    cardRef,
    estimatedWidth: 380,
    estimatedHeight: 470,
  });
  const isAnchored = placement.mode === 'anchored';

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMode('fast');
      setInvert(false);
      setSideBySide(false);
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

  if (!open || typeof document === 'undefined') return null;

  const metaText = formatMeta(durationSeconds, width, height);

  const cardNode = (
    <div
      ref={cardRef}
      className={`wf-video-anchor-card wf-video-depth-card nodrag nowheel nopan${isAnchored ? ' wf-video-anchor-card--in-shell' : ''}`}
      role="dialog"
      aria-modal={isAnchored ? 'false' : 'true'}
      aria-labelledby="wf-video-depth-title"
      data-video-depth-modal="true"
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
        <h2 id="wf-video-depth-title" className="wf-video-anchor-card__title">
          <Scan size={15} aria-hidden="true" />
          <span>{t('depthVideo.modal.title')}</span>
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
              <Scan size={22} />
            </div>
          )}
        </div>
      </div>

      <div className="wf-video-anchor-card__section">
        <span className="wf-video-anchor-card__label">{t('depthVideo.modal.qualityLabel')}</span>
        <div className="wf-video-anchor-card__chips" role="group" aria-label={t('depthVideo.modal.qualityLabel')}>
          {VIDEO_DEPTH_MODES.map((item) => {
            const active = mode === item;
            return (
              <button
                key={item}
                type="button"
                className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
                aria-pressed={active}
                data-depth-mode={item}
                onClick={() => setMode(item)}
              >
                {active ? <Check size={13} aria-hidden="true" /> : null}
                <span>{t(MODE_LABEL_KEYS[item])}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="wf-video-anchor-card__section">
        <span className="wf-video-anchor-card__label">{t('depthVideo.modal.outputLabel')}</span>
        <div className="wf-video-anchor-switch-list">
          <div className="wf-video-anchor-switch-row">
            <div className="wf-video-anchor-switch-text">
              <span className="wf-video-anchor-switch-title">{t('depthVideo.modal.invertTitle')}</span>
              <span className="wf-video-anchor-switch-sub">{t('depthVideo.modal.invertSub')}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={invert}
              aria-label={t('depthVideo.modal.invertTitle')}
              className={`wf-video-intro-switch${invert ? ' wf-video-intro-switch--on' : ''}`}
              data-depth-invert="true"
              onClick={() => setInvert((v) => !v)}
            >
              <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
            </button>
          </div>
          <div className="wf-video-anchor-switch-row">
            <div className="wf-video-anchor-switch-text">
              <span className="wf-video-anchor-switch-title">{t('depthVideo.modal.sideBySideTitle')}</span>
              <span className="wf-video-anchor-switch-sub">{t('depthVideo.modal.sideBySideSub')}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={sideBySide}
              aria-label={t('depthVideo.modal.sideBySideTitle')}
              className={`wf-video-intro-switch${sideBySide ? ' wf-video-intro-switch--on' : ''}`}
              data-depth-side-by-side="true"
              onClick={() => setSideBySide((v) => !v)}
            >
              <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-anchor-confirm"
        data-depth-confirm="true"
        onClick={() => {
          onConfirm({ mode, invert, sideBySide });
          onClose();
        }}
      >
        {t('depthVideo.modal.confirm')}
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
