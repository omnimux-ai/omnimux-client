/**
 * VideoRetimeModal — opaque L2 modal for local FFmpeg speed adjustment (`video-retime`).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import {
  DEFAULT_VIDEO_RETIME_DRAFT,
  VIDEO_RETIME_MAX_SPEED,
  VIDEO_RETIME_MIN_SPEED,
  VIDEO_RETIME_SPEED_PRESETS,
  formatRetimeSpeedLabel,
  recommendVideoRetimeMode,
  validateVideoRetimeDraft,
  type VideoRetimeDraft,
  type VideoRetimeMode,
} from '../../../../shared/videoTools/videoRetimeContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoRetimeModalProps {
  open: boolean;
  label?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  fps?: number;
  onConfirm: (draft: VideoRetimeDraft) => void;
  onClose: () => void;
}

export const VideoRetimeModal: React.FC<VideoRetimeModalProps> = ({
  open,
  label,
  durationSeconds,
  width,
  height,
  fps,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [speed, setSpeed] = useState<number>(DEFAULT_VIDEO_RETIME_DRAFT.speed);
  const [speedInput, setSpeedInput] = useState<string>(String(DEFAULT_VIDEO_RETIME_DRAFT.speed));
  const [mode, setMode] = useState<VideoRetimeMode>(DEFAULT_VIDEO_RETIME_DRAFT.mode);
  const [manualMode, setManualMode] = useState(false);
  const [keepAudio, setKeepAudio] = useState<boolean>(DEFAULT_VIDEO_RETIME_DRAFT.keepAudio);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSpeed(DEFAULT_VIDEO_RETIME_DRAFT.speed);
      setSpeedInput(String(DEFAULT_VIDEO_RETIME_DRAFT.speed));
      setMode(DEFAULT_VIDEO_RETIME_DRAFT.mode);
      setManualMode(false);
      setKeepAudio(DEFAULT_VIDEO_RETIME_DRAFT.keepAudio);
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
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

  const applySpeed = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    setSpeedInput(String(Number(nextSpeed.toFixed(2))));
    if (!manualMode && Number.isFinite(nextSpeed)) {
      setMode(recommendVideoRetimeMode(nextSpeed));
    }
  }, [manualMode]);

  const handleModeSelect = useCallback((nextMode: VideoRetimeMode) => {
    setManualMode(true);
    setMode(nextMode);
  }, []);

  const validation = validateVideoRetimeDraft({ speed, mode, keepAudio }, durationSeconds, fps);
  const validationErrorKey = !validation.ok
    ? ({
        invalid_speed: 'videoRetime.err.invalidSpeed',
        noop: 'videoRetime.err.noop',
        too_short: 'videoRetime.err.tooShort',
        too_long: 'videoRetime.err.tooLong',
        too_many_frames: 'videoRetime.err.tooManyFrames',
      } as Record<string, string>)[validation.reason]
    : undefined;

  const handleSubmit = useCallback(() => {
    const res = validateVideoRetimeDraft({ speed, mode, keepAudio }, durationSeconds, fps);
    if (!res.ok) return;
    onConfirm(res.draft);
  }, [durationSeconds, fps, keepAudio, mode, onConfirm, speed]);

  if (!open || typeof document === 'undefined') return null;

  const hasDuration = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0;
  const outDurationText = hasDuration && Number.isFinite(speed) && speed > 0
    ? `${durationSeconds.toFixed(1)}s → ${(durationSeconds / speed).toFixed(1)}s`
    : '';
  const dimsText = width && height ? `${width} × ${height}` : '';
  const metaText = [dimsText, outDurationText].filter(Boolean).join('  ');

  const modeHint = manualMode
    ? t('videoRetime.modeHint.manual')
    : speed < 1
      ? t('videoRetime.modeHint.slow')
      : t('videoRetime.modeHint.fast');

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-video-retime-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-retime-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 className="wf-video-tools-dialog__title" id="wf-video-retime-title">
              {t('videoRetime.title')}
            </h2>
            <p className="wf-video-tools-dialog__desc">{t('videoRetime.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoRetime.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-video-retime-body">
          <div className="wf-video-upscale-source">
            <div className="wf-video-upscale-source__badge">{t('videoRetime.sourceBadge')}</div>
            <div className="wf-video-upscale-source__meta">
              <div className="wf-video-upscale-source__name">{label || t('videoRetime.sourceFallback')}</div>
              {metaText && (
                <div className="wf-video-upscale-source__sub" data-testid="wf-video-retime-duration">
                  {metaText}
                </div>
              )}
            </div>
          </div>

          <div className="wf-video-retime-field">
            <div className="wf-video-retime-label">
              <span>{t('videoRetime.speedLabel')}</span>
              <span className="wf-video-retime-readout" data-testid="wf-video-retime-speed-readout">
                {Number.isFinite(speed) ? formatRetimeSpeedLabel(speed) : '--'}
              </span>
            </div>
            <div className="wf-video-retime-presets">
              {VIDEO_RETIME_SPEED_PRESETS.map((preset) => {
                const active = Math.abs(preset - speed) < 0.001;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    className={`wf-video-retime-preset${active ? ' wf-video-retime-preset--active' : ''}`}
                    onClick={() => applySpeed(preset)}
                  >
                    {formatRetimeSpeedLabel(preset)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="wf-video-retime-slider-row">
            <input
              type="range"
              className="wf-video-retime-range"
              aria-label={t('videoRetime.speedLabel')}
              min={VIDEO_RETIME_MIN_SPEED}
              max={VIDEO_RETIME_MAX_SPEED}
              step={0.05}
              value={Math.min(VIDEO_RETIME_MAX_SPEED, Math.max(VIDEO_RETIME_MIN_SPEED, Number.isFinite(speed) ? speed : 0.5))}
              onChange={(event) => applySpeed(Number(event.target.value))}
            />
            <input
              type="number"
              className="wf-video-retime-num-input"
              aria-label={t('videoRetime.customSpeedLabel')}
              min={VIDEO_RETIME_MIN_SPEED}
              max={VIDEO_RETIME_MAX_SPEED}
              step={0.05}
              value={speedInput}
              onChange={(event) => {
                const raw = event.target.value;
                setSpeedInput(raw);
                const parsed = Number(raw);
                if (raw.trim() !== '' && Number.isFinite(parsed)) {
                  setSpeed(parsed);
                  if (!manualMode && parsed >= VIDEO_RETIME_MIN_SPEED && parsed <= VIDEO_RETIME_MAX_SPEED) {
                    setMode(recommendVideoRetimeMode(parsed));
                  }
                } else {
                  setSpeed(Number.NaN);
                }
              }}
            />
          </div>

          <div className="wf-video-retime-field">
            <div className="wf-video-retime-label">
              <span>{t('videoRetime.modeLabel')}</span>
              <span className="wf-video-retime-hint">{modeHint}</span>
            </div>
            <div className="wf-video-retime-segmented" role="tablist" aria-label={t('videoRetime.modeLabel')}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'smooth'}
                className={`wf-video-retime-seg-btn${mode === 'smooth' ? ' wf-video-retime-seg-btn--active' : ''}`}
                onClick={() => handleModeSelect('smooth')}
              >
                {t('videoRetime.mode.smooth')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'even'}
                className={`wf-video-retime-seg-btn${mode === 'even' ? ' wf-video-retime-seg-btn--active' : ''}`}
                onClick={() => handleModeSelect('even')}
              >
                {t('videoRetime.mode.even')}
              </button>
            </div>
          </div>

          <label className="wf-video-retime-switch-row">
            <span>{t('videoRetime.keepAudioLabel')}</span>
            <input
              type="checkbox"
              checked={keepAudio}
              onChange={(event) => setKeepAudio(event.target.checked)}
            />
          </label>

          {!validation.ok && (
            <div className="wf-video-retime-alert" role="alert" data-testid="wf-video-retime-alert">
              {validationErrorKey ? t(validationErrorKey) : validation.message}
            </div>
          )}
        </div>

        <div className="wf-video-retime-footer">
          <button
            type="button"
            className="wf-video-retime-btn"
            onClick={onClose}
          >
            {t('videoRetime.cancel')}
          </button>
          <button
            type="button"
            className="wf-video-retime-btn wf-video-retime-btn--primary"
            disabled={!validation.ok}
            data-testid="wf-video-retime-submit"
            onClick={handleSubmit}
          >
            {t('videoRetime.confirm')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
