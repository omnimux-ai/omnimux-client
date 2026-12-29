/**
 * VideoSlowmoCompareModal — opaque L2 modal for single-video reveal slow-motion comparison.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, X } from 'lucide-react';
import {
  VIDEO_COMPARE_FRAME_HOLD_PRESETS,
  VIDEO_COMPARE_FREEZE_PRESETS,
  VIDEO_COMPARE_ZOOM_PRESETS,
  buildDefaultRevealSlowmoDraft,
  estimateRevealSlowmoDurationSeconds,
  validateVideoCompareSlowmoDraft,
  type VideoCompareSlowmoDraft,
} from '../../../../shared/videoTools/videoCompareContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoSlowmoCompareModalProps {
  open: boolean;
  label: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  onConfirm: (draft: VideoCompareSlowmoDraft) => void;
  onClose: () => void;
}

export const VideoSlowmoCompareModal: React.FC<VideoSlowmoCompareModalProps> = ({
  open,
  label,
  durationSeconds,
  width,
  height,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [draft, setDraft] = useState<VideoCompareSlowmoDraft>(() => buildDefaultRevealSlowmoDraft(durationSeconds));
  const [startInput, setStartInput] = useState<string>('0.5');
  const [endInput, setEndInput] = useState<string>('2.5');
  const [leadInput, setLeadInput] = useState<string>('1');
  const [reactInput, setReactInput] = useState<string>('1');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const next = buildDefaultRevealSlowmoDraft(durationSeconds);
      setDraft(next);
      setStartInput(String(next.revealStartSeconds));
      setEndInput(String(next.revealEndSeconds));
      setLeadInput(String(next.leadInSeconds));
      setReactInput(String(next.reactionSeconds));
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [durationSeconds, open]);

  useEffect(() => () => {
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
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

  const parsedDraft = useMemo<VideoCompareSlowmoDraft>(() => ({
    ...draft,
    revealStartSeconds: startInput.trim() === '' ? NaN : Number(startInput),
    revealEndSeconds: endInput.trim() === '' ? NaN : Number(endInput),
    leadInSeconds: leadInput.trim() === '' ? NaN : Number(leadInput),
    reactionSeconds: reactInput.trim() === '' ? NaN : Number(reactInput),
  }), [draft, endInput, leadInput, reactInput, startInput]);

  const validation = useMemo(
    () => validateVideoCompareSlowmoDraft(parsedDraft, durationSeconds),
    [durationSeconds, parsedDraft],
  );

  const estimatedDuration = useMemo(
    () => (validation.ok ? estimateRevealSlowmoDurationSeconds(validation.draft, durationSeconds, 30) : null),
    [durationSeconds, validation],
  );

  const handleSubmit = useCallback(() => {
    const res = validateVideoCompareSlowmoDraft(parsedDraft, durationSeconds);
    if (!res.ok) return;
    onConfirm(res.draft);
  }, [durationSeconds, onConfirm, parsedDraft]);

  if (!open || typeof document === 'undefined') return null;

  const dims = width && height ? `${width}×${height}` : '';
  const srcDur = typeof durationSeconds === 'number' && durationSeconds > 0
    ? `${durationSeconds.toFixed(1)}s`
    : '';
  const est = estimatedDuration !== null
    ? t('videoCompare.estOutput').replace('{sec}', estimatedDuration.toFixed(1))
    : '';
  const summary = [dims, srcDur, est].filter(Boolean).join('  ');

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        backdropDownRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        stopToolbarNativeEvent(event);
        const shouldClose = backdropDownRef.current && event.target === event.currentTarget;
        backdropDownRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-vcompare-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-slowmo-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <h2 className="wf-video-tools-dialog__title" id="wf-video-slowmo-title">
            {t('videoCompare.slowmoTitle')}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoCompare.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-vcompare-body">
          <div className="wf-vcompare-card">
            <div className="wf-vcompare-card__tag">{t('videoCompare.sourceBadge')}</div>
            <div className="wf-vcompare-card__name" title={label}>{label || t('videoCompare.sourceFallback')}</div>
            {summary && (
              <div className="wf-vcompare-card__sub" data-testid="wf-vslowmo-summary">
                {summary}
              </div>
            )}
          </div>

          <div className="wf-vcompare-two-col">
            <label className="wf-vcompare-field">
              <span className="wf-vcompare-label-row">{t('videoCompare.startSeconds')}</span>
              <input
                type="number"
                data-testid="wf-vslowmo-start"
                className="wf-vcompare-input"
                step="0.1"
                min="0"
                value={startInput}
                onChange={(event) => setStartInput(event.target.value)}
              />
            </label>
            <label className="wf-vcompare-field">
              <span className="wf-vcompare-label-row">{t('videoCompare.endSeconds')}</span>
              <input
                type="number"
                data-testid="wf-vslowmo-end"
                className="wf-vcompare-input"
                step="0.1"
                min="0.1"
                value={endInput}
                onChange={(event) => setEndInput(event.target.value)}
              />
            </label>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">
              <span>{t('videoCompare.frameHoldLabel')}</span>
              <span className="wf-vcompare-val">{draft.frameHoldSeconds.toFixed(2)}s</span>
            </div>
            <div className="wf-vcompare-presets" role="group" aria-label={t('videoCompare.frameHoldLabel')}>
              {VIDEO_COMPARE_FRAME_HOLD_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={draft.frameHoldSeconds === preset}
                  className={`wf-vcompare-preset-btn${draft.frameHoldSeconds === preset ? ' wf-vcompare-preset-btn--active' : ''}`}
                  onClick={() => setDraft((prev) => ({ ...prev, frameHoldSeconds: preset }))}
                >
                  {preset}s
                </button>
              ))}
            </div>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">
              <span>{t('videoCompare.freezeLabel')}</span>
              <span className="wf-vcompare-val">
                {draft.freezeSeconds === 0 ? t('videoCompare.freezeNone') : `${draft.freezeSeconds.toFixed(1)}s`}
              </span>
            </div>
            <div className="wf-vcompare-presets" role="group" aria-label={t('videoCompare.freezeLabel')}>
              {VIDEO_COMPARE_FREEZE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={draft.freezeSeconds === preset}
                  className={`wf-vcompare-preset-btn${draft.freezeSeconds === preset ? ' wf-vcompare-preset-btn--active' : ''}`}
                  onClick={() => setDraft((prev) => ({ ...prev, freezeSeconds: preset }))}
                >
                  {preset === 0 ? t('videoCompare.freezeNone') : `${preset}s`}
                </button>
              ))}
            </div>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">
              <span>{t('videoCompare.zoomLabel')}</span>
              <span className="wf-vcompare-val">{draft.zoomFactor}x</span>
            </div>
            <div className="wf-vcompare-presets" role="group" aria-label={t('videoCompare.zoomLabel')}>
              {VIDEO_COMPARE_ZOOM_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={draft.zoomFactor === preset}
                  className={`wf-vcompare-preset-btn${draft.zoomFactor === preset ? ' wf-vcompare-preset-btn--active' : ''}`}
                  onClick={() => setDraft((prev) => ({ ...prev, zoomFactor: preset }))}
                >
                  {preset}x
                </button>
              ))}
            </div>
          </div>

          <div className="wf-vcompare-two-col">
            <label className="wf-vcompare-field">
              <span className="wf-vcompare-label-row">{t('videoCompare.leadInSeconds')}</span>
              <input
                type="number"
                data-testid="wf-vslowmo-lead"
                className="wf-vcompare-input"
                step="0.1"
                min="0"
                max="10"
                value={leadInput}
                onChange={(event) => setLeadInput(event.target.value)}
              />
            </label>
            <label className="wf-vcompare-field">
              <span className="wf-vcompare-label-row">{t('videoCompare.reactionSeconds')}</span>
              <input
                type="number"
                data-testid="wf-vslowmo-react"
                className="wf-vcompare-input"
                step="0.1"
                min="0"
                max="10"
                value={reactInput}
                onChange={(event) => setReactInput(event.target.value)}
              />
            </label>
          </div>

          {!validation.ok && (
            <div className="wf-vcompare-alert" role="alert" data-testid="wf-vslowmo-alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>
                {t(
                  validation.reason === 'duration_too_long'
                    ? 'videoCompare.err.durationTooLong'
                    : validation.reason === 'span_too_long'
                      ? 'videoCompare.err.spanTooLong'
                      : validation.reason === 'exceeds_duration'
                        ? 'videoCompare.err.exceedsDuration'
                        : validation.reason === 'invalid_range'
                          ? 'videoCompare.err.invalidRange'
                          : 'videoCompare.err.invalidParams',
                )}
              </span>
            </div>
          )}
        </div>

        <div className="wf-vcompare-footer">
          <button type="button" className="wf-vcompare-btn" onClick={onClose}>
            {t('videoCompare.cancel')}
          </button>
          <button
            type="button"
            data-testid="wf-vslowmo-confirm-btn"
            className="wf-vcompare-btn wf-vcompare-btn--primary"
            disabled={!validation.ok}
            onClick={handleSubmit}
          >
            {t('videoCompare.confirmSlowmo')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
