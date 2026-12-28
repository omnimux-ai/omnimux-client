/**
 * VideoMergeModal — opaque L2 modal for ordering and merging multiple local videos.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import {
  DEFAULT_VIDEO_MERGE_DRAFT,
  VIDEO_MERGE_MIN_CLIPS,
  validateVideoMergeRequestDraft,
  type VideoMergeClipSummary,
  type VideoMergeDraft,
  type VideoMergeMode,
} from '../../../../shared/videoTools/videoMergeContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoMergeModalProps {
  open: boolean;
  clips: readonly VideoMergeClipSummary[];
  onConfirm: (orderedClips: VideoMergeClipSummary[], draft: VideoMergeDraft) => void;
  onClose: () => void;
}

export const VideoMergeModal: React.FC<VideoMergeModalProps> = ({
  open,
  clips,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [orderedClips, setOrderedClips] = useState<VideoMergeClipSummary[]>([]);
  const [mode, setMode] = useState<VideoMergeMode>(DEFAULT_VIDEO_MERGE_DRAFT.mode);
  const [keepAudio, setKeepAudio] = useState<boolean>(DEFAULT_VIDEO_MERGE_DRAFT.keepAudio);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOrderedClips([...clips]);
      setMode(DEFAULT_VIDEO_MERGE_DRAFT.mode);
      setKeepAudio(DEFAULT_VIDEO_MERGE_DRAFT.keepAudio);
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [clips, open]);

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

  const moveClip = useCallback((index: number, delta: -1 | 1) => {
    setOrderedClips((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[index]!;
      next[index] = next[target]!;
      next[target] = temp;
      return next;
    });
  }, []);

  const removeClip = useCallback((index: number) => {
    setOrderedClips((prev) => {
      if (prev.length <= VIDEO_MERGE_MIN_CLIPS) return prev;
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const knownTotalDuration = useMemo(() => {
    if (orderedClips.length === 0) return undefined;
    const allKnown = orderedClips.every(
      (c) => typeof c.durationSeconds === 'number' && Number.isFinite(c.durationSeconds) && c.durationSeconds > 0,
    );
    if (!allKnown) return undefined;
    return orderedClips.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);
  }, [orderedClips]);

  const validation = useMemo(
    () => validateVideoMergeRequestDraft(orderedClips.length, { mode, keepAudio }, knownTotalDuration),
    [keepAudio, knownTotalDuration, mode, orderedClips.length],
  );

  const handleSubmit = useCallback(() => {
    const res = validateVideoMergeRequestDraft(orderedClips.length, { mode, keepAudio }, knownTotalDuration);
    if (!res.ok) return;
    onConfirm(orderedClips, res.draft);
  }, [keepAudio, knownTotalDuration, mode, onConfirm, orderedClips]);

  if (!open || typeof document === 'undefined') return null;

  const modeHint = mode === 'auto'
    ? t('videoMerge.modeHint.auto')
    : t('videoMerge.modeHint.copy');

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
        className="wf-video-tools-dialog wf-vmerge-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-merge-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 className="wf-video-tools-dialog__title" id="wf-video-merge-title">
              {t('videoMerge.title')}
            </h2>
            <p className="wf-video-tools-dialog__desc">{t('videoMerge.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoMerge.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-vmerge-body">
          <div className="wf-vmerge-field">
            <div className="wf-vmerge-summary">
              <span data-testid="wf-vmerge-clip-count">
                {t('videoMerge.clipCount').replace('{count}', String(orderedClips.length))}
              </span>
              {knownTotalDuration !== undefined && (
                <span className="wf-vmerge-summary-total" data-testid="wf-vmerge-total-duration">
                  {t('videoMerge.totalDuration').replace('{sec}', knownTotalDuration.toFixed(1))}
                </span>
              )}
            </div>
            <ul className="wf-vmerge-list" role="list">
              {orderedClips.map((clip, idx) => {
                const dims = clip.width && clip.height ? `${clip.width}×${clip.height}` : '';
                const dur = typeof clip.durationSeconds === 'number' && clip.durationSeconds > 0
                  ? `${clip.durationSeconds.toFixed(1)}s`
                  : '';
                const sub = [dims, dur].filter(Boolean).join('  ');
                return (
                  <li key={clip.nodeId} className="wf-vmerge-item" data-testid="wf-vmerge-item">
                    <span className="wf-vmerge-index">{idx + 1}</span>
                    <div className="wf-vmerge-meta">
                      <div className="wf-vmerge-name" title={clip.label}>
                        {clip.label}
                      </div>
                      {sub && <div className="wf-vmerge-sub">{sub}</div>}
                    </div>
                    <div className="wf-vmerge-actions">
                      <button
                        type="button"
                        className="wf-vmerge-icon-btn"
                        aria-label={t('videoMerge.moveUp')}
                        title={t('videoMerge.moveUp')}
                        disabled={idx === 0}
                        onClick={() => moveClip(idx, -1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="wf-vmerge-icon-btn"
                        aria-label={t('videoMerge.moveDown')}
                        title={t('videoMerge.moveDown')}
                        disabled={idx === orderedClips.length - 1}
                        onClick={() => moveClip(idx, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="wf-vmerge-icon-btn"
                        aria-label={t('videoMerge.removeClip')}
                        title={t('videoMerge.removeClip')}
                        disabled={orderedClips.length <= VIDEO_MERGE_MIN_CLIPS}
                        onClick={() => removeClip(idx)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="wf-vmerge-field">
            <div className="wf-vmerge-label-row">
              <span>{t('videoMerge.modeLabel')}</span>
              <span className="wf-vmerge-hint">{modeHint}</span>
            </div>
            <div className="wf-vmerge-segmented" role="group" aria-label={t('videoMerge.modeLabel')}>
              <button
                type="button"
                aria-pressed={mode === 'auto'}
                className={`wf-vmerge-seg-btn${mode === 'auto' ? ' wf-vmerge-seg-btn--active' : ''}`}
                onClick={() => setMode('auto')}
              >
                {t('videoMerge.mode.auto')}
              </button>
              <button
                type="button"
                aria-pressed={mode === 'copy'}
                className={`wf-vmerge-seg-btn${mode === 'copy' ? ' wf-vmerge-seg-btn--active' : ''}`}
                onClick={() => setMode('copy')}
              >
                {t('videoMerge.mode.copy')}
              </button>
            </div>
          </div>

          <label className="wf-vmerge-switch-row">
            <span>{t('videoMerge.keepAudioLabel')}</span>
            <input
              type="checkbox"
              checked={keepAudio}
              onChange={(event) => setKeepAudio(event.target.checked)}
            />
          </label>

          {!validation.ok && (
            <div className="wf-vmerge-alert" role="alert" data-testid="wf-vmerge-alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>
                {t(
                  validation.reason === 'too_few_clips'
                    ? 'videoMerge.err.tooFewClips'
                    : validation.reason === 'too_many_clips'
                      ? 'videoMerge.err.tooManyClips'
                      : validation.reason === 'invalid_mode'
                        ? 'videoMerge.err.invalidMode'
                        : mode === 'copy'
                          ? 'videoMerge.err.tooLongCopy'
                          : 'videoMerge.err.tooLongAuto',
                )}
              </span>
            </div>
          )}
        </div>

        <div className="wf-vmerge-footer">
          <button type="button" className="wf-vmerge-btn" onClick={onClose}>
            {t('videoMerge.cancel')}
          </button>
          <button
            type="button"
            data-testid="wf-vmerge-confirm-btn"
            className="wf-vmerge-btn wf-vmerge-btn--primary"
            disabled={!validation.ok}
            onClick={handleSubmit}
          >
            {t('videoMerge.confirm')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
