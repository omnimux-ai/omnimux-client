/**
 * VideoCompareModal — opaque L2 modal for dual-video split-screen comparison.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, ArrowLeftRight, X } from 'lucide-react';
import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  VIDEO_COMPARE_MAX_LABEL_LENGTH,
  validateVideoCompareDualDraft,
  type VideoCompareAudioSource,
  type VideoCompareClipSummary,
  type VideoCompareDualDraft,
  type VideoCompareDurationMode,
  type VideoCompareLayout,
} from '../../../../shared/videoTools/videoCompareContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoCompareModalProps {
  open: boolean;
  clips: readonly VideoCompareClipSummary[];
  onConfirm: (orderedClips: [VideoCompareClipSummary, VideoCompareClipSummary], draft: VideoCompareDualDraft) => void;
  onClose: () => void;
}

function formatClipSub(clip?: VideoCompareClipSummary): string {
  if (!clip) return '';
  const dims = clip.width && clip.height ? `${clip.width}×${clip.height}` : '';
  const dur = typeof clip.durationSeconds === 'number' && clip.durationSeconds > 0
    ? `${clip.durationSeconds.toFixed(1)}s`
    : '';
  return [dims, dur].filter(Boolean).join('  ');
}

export const VideoCompareModal: React.FC<VideoCompareModalProps> = ({
  open,
  clips,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [pair, setPair] = useState<VideoCompareClipSummary[]>([]);
  const [layout, setLayout] = useState<VideoCompareLayout>(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.layout);
  const [durationMode, setDurationMode] = useState<VideoCompareDurationMode>(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.durationMode);
  const [audioSource, setAudioSource] = useState<VideoCompareAudioSource>(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.audioSource);
  const [showLabels, setShowLabels] = useState<boolean>(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.showLabels);
  const [originalLabel, setOriginalLabel] = useState<string>('A');
  const [remakeLabel, setRemakeLabel] = useState<string>('B');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);
  const focusFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPair(clips.slice(0, 2));
      setLayout(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.layout);
      setDurationMode(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.durationMode);
      setAudioSource(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.audioSource);
      setShowLabels(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.showLabels);
      setOriginalLabel(t('videoCompare.defaultLabelA'));
      setRemakeLabel(t('videoCompare.defaultLabelB'));
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null;
        closeBtnRef.current?.focus();
      });
      return;
    }
    if (!open && wasOpen) {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
        focusFrameRef.current = null;
      }
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [clips, open, t]);

  useEffect(() => () => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }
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

  const handleSwap = useCallback(() => {
    setPair((prev) => (prev.length === 2 ? [prev[1]!, prev[0]!] : prev));
    setOriginalLabel(remakeLabel);
    setRemakeLabel(originalLabel);
  }, [originalLabel, remakeLabel]);

  const clipA = pair[0];
  const clipB = pair[1];

  const validation = useMemo(
    () =>
      validateVideoCompareDualDraft(
        pair.length,
        {
          mode: 'compare',
          layout,
          audioSource,
          durationMode,
          showLabels,
          originalLabel,
          remakeLabel,
        },
        clipA?.durationSeconds,
        clipB?.durationSeconds,
      ),
    [audioSource, clipA?.durationSeconds, clipB?.durationSeconds, durationMode, layout, originalLabel, pair.length, remakeLabel, showLabels],
  );

  const handleSubmit = useCallback(() => {
    if (pair.length !== 2 || !pair[0] || !pair[1]) return;
    const res = validateVideoCompareDualDraft(
      pair.length,
      {
        mode: 'compare',
        layout,
        audioSource,
        durationMode,
        showLabels,
        originalLabel: originalLabel.trim() || t('videoCompare.defaultLabelA'),
        remakeLabel: remakeLabel.trim() || t('videoCompare.defaultLabelB'),
      },
      pair[0].durationSeconds,
      pair[1].durationSeconds,
    );
    if (!res.ok) return;
    onConfirm([pair[0], pair[1]], res.draft);
  }, [audioSource, durationMode, layout, onConfirm, originalLabel, pair, remakeLabel, showLabels, t]);

  if (!open || typeof document === 'undefined') return null;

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
        aria-labelledby="wf-video-compare-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <h2 className="wf-video-tools-dialog__title" id="wf-video-compare-title">
            {t('videoCompare.dualTitle')}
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
          <div className="wf-vcompare-pair">
            <div className="wf-vcompare-card" data-testid="wf-vcompare-card-a">
              <div className="wf-vcompare-card__tag">{t('videoCompare.slotA')}</div>
              <div className="wf-vcompare-card__name" title={clipA?.label}>{clipA?.label}</div>
              {formatClipSub(clipA) && <div className="wf-vcompare-card__sub">{formatClipSub(clipA)}</div>}
            </div>
            <button
              type="button"
              data-testid="wf-vcompare-swap-btn"
              className="wf-vcompare-swap-btn"
              aria-label={t('videoCompare.swap')}
              title={t('videoCompare.swap')}
              onClick={handleSwap}
            >
              <ArrowLeftRight size={14} aria-hidden="true" />
            </button>
            <div className="wf-vcompare-card" data-testid="wf-vcompare-card-b">
              <div className="wf-vcompare-card__tag">{t('videoCompare.slotB')}</div>
              <div className="wf-vcompare-card__name" title={clipB?.label}>{clipB?.label}</div>
              {formatClipSub(clipB) && <div className="wf-vcompare-card__sub">{formatClipSub(clipB)}</div>}
            </div>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">{t('videoCompare.layoutLabel')}</div>
            <div className="wf-vcompare-segmented" role="group" aria-label={t('videoCompare.layoutLabel')}>
              <button
                type="button"
                aria-pressed={layout === 'side_by_side'}
                className={`wf-vcompare-seg-btn${layout === 'side_by_side' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setLayout('side_by_side')}
              >
                {t('videoCompare.layout.sideBySide')}
              </button>
              <button
                type="button"
                aria-pressed={layout === 'top_bottom'}
                className={`wf-vcompare-seg-btn${layout === 'top_bottom' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setLayout('top_bottom')}
              >
                {t('videoCompare.layout.topBottom')}
              </button>
            </div>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">{t('videoCompare.durationLabel')}</div>
            <div className="wf-vcompare-segmented" role="group" aria-label={t('videoCompare.durationLabel')}>
              <button
                type="button"
                aria-pressed={durationMode === 'shortest'}
                className={`wf-vcompare-seg-btn${durationMode === 'shortest' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setDurationMode('shortest')}
              >
                {t('videoCompare.duration.shortest')}
              </button>
              <button
                type="button"
                aria-pressed={durationMode === 'longest'}
                className={`wf-vcompare-seg-btn${durationMode === 'longest' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setDurationMode('longest')}
              >
                {t('videoCompare.duration.longest')}
              </button>
            </div>
          </div>

          <div className="wf-vcompare-field">
            <div className="wf-vcompare-label-row">{t('videoCompare.audioLabel')}</div>
            <div className="wf-vcompare-segmented" role="group" aria-label={t('videoCompare.audioLabel')}>
              <button
                type="button"
                aria-pressed={audioSource === 'original'}
                className={`wf-vcompare-seg-btn${audioSource === 'original' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setAudioSource('original')}
              >
                {t('videoCompare.audio.original')}
              </button>
              <button
                type="button"
                aria-pressed={audioSource === 'remake'}
                className={`wf-vcompare-seg-btn${audioSource === 'remake' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setAudioSource('remake')}
              >
                {t('videoCompare.audio.remake')}
              </button>
              <button
                type="button"
                aria-pressed={audioSource === 'none'}
                className={`wf-vcompare-seg-btn${audioSource === 'none' ? ' wf-vcompare-seg-btn--active' : ''}`}
                onClick={() => setAudioSource('none')}
              >
                {t('videoCompare.audio.none')}
              </button>
            </div>
          </div>

          <label className="wf-vcompare-switch-row">
            <span>{t('videoCompare.showLabels')}</span>
            <input
              type="checkbox"
              data-testid="wf-vcompare-show-labels"
              checked={showLabels}
              onChange={(event) => setShowLabels(event.target.checked)}
            />
          </label>

          {showLabels && (
            <div className="wf-vcompare-two-col">
              <label className="wf-vcompare-field">
                <span className="wf-vcompare-label-row">{t('videoCompare.labelA')}</span>
                <input
                  type="text"
                  data-testid="wf-vcompare-label-a"
                  className="wf-vcompare-input"
                  maxLength={VIDEO_COMPARE_MAX_LABEL_LENGTH}
                  value={originalLabel}
                  onChange={(event) => setOriginalLabel(event.target.value)}
                />
              </label>
              <label className="wf-vcompare-field">
                <span className="wf-vcompare-label-row">{t('videoCompare.labelB')}</span>
                <input
                  type="text"
                  data-testid="wf-vcompare-label-b"
                  className="wf-vcompare-input"
                  maxLength={VIDEO_COMPARE_MAX_LABEL_LENGTH}
                  value={remakeLabel}
                  onChange={(event) => setRemakeLabel(event.target.value)}
                />
              </label>
            </div>
          )}

          {!validation.ok && (
            <div className="wf-vcompare-alert" role="alert" data-testid="wf-vcompare-alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>
                {t(
                  validation.reason === 'duration_too_long'
                    ? 'videoCompare.err.durationTooLong'
                    : validation.reason === 'need_two_clips'
                      ? 'videoCompare.err.needTwoClips'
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
            data-testid="wf-vcompare-confirm-btn"
            className="wf-vcompare-btn wf-vcompare-btn--primary"
            disabled={!validation.ok}
            onClick={handleSubmit}
          >
            {t('videoCompare.confirmDual')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
