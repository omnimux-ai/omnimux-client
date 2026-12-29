/**
 * VideoTrimBar — inline clip trim control bar rendered below a video card.
 *
 * Includes cancel, dual-handle VideoRangeScrubber, optional exact second inputs,
 * keep/mute audio toggle, and confirm button. Escape dismisses via the shared
 * canvas dismiss coordinator without deselecting the node.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Hash, Volume2, VolumeX, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { VideoRangeScrubber } from './VideoRangeScrubber';
import { useVideoFilmstrip } from './videoFilmstripExtractor';

export interface VideoTrimParams {
  startSeconds: number;
  endSeconds: number;
  keepAudio: boolean;
}

export interface VideoTrimBarProps {
  duration: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onConfirm: (params: VideoTrimParams) => void;
  onCancel: () => void;
  onSeekPreview?: (seconds: number) => void;
}

const MIN_SPAN = 0.1;

export const VideoTrimBar: React.FC<VideoTrimBarProps> = ({
  duration,
  videoRef,
  onConfirm,
  onCancel,
  onSeekPreview,
}) => {
  const t = useT();
  const [liveDuration, setLiveDuration] = useState<number | undefined>(() => {
    const d = videoRef?.current?.duration;
    return typeof d === 'number' && Number.isFinite(d) && d >= MIN_SPAN ? d : undefined;
  });

  useEffect(() => {
    const el = videoRef?.current;
    if (!el) return;
    const sync = () => {
      if (Number.isFinite(el.duration) && el.duration >= MIN_SPAN) {
        setLiveDuration(el.duration);
      }
    };
    sync();
    el.addEventListener('loadedmetadata', sync);
    el.addEventListener('durationchange', sync);
    return () => {
      el.removeEventListener('loadedmetadata', sync);
      el.removeEventListener('durationchange', sync);
    };
  }, [videoRef]);

  const effectiveDuration =
    liveDuration !== undefined
      ? liveDuration
      : (Number.isFinite(duration) && duration >= MIN_SPAN ? duration : 10);
  const safeDuration = Number(effectiveDuration.toFixed(2));
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(safeDuration);
  const [startDraft, setStartDraft] = useState('0');
  const [endDraft, setEndDraft] = useState(String(safeDuration));
  const [keepAudio, setKeepAudio] = useState(true);
  const [showExact, setShowExact] = useState(false);
  const touchedRef = useRef(false);
  const filmstrip = useVideoFilmstrip(videoRef, safeDuration);

  useEffect(() => {
    if (!touchedRef.current) {
      setStart(0);
      setEnd(safeDuration);
      setStartDraft('0');
      setEndDraft(String(safeDuration));
      return;
    }
    setStart((prev) => {
      const next = Math.max(0, Math.min(prev, safeDuration - MIN_SPAN));
      setStartDraft(String(Number(next.toFixed(2))));
      return next;
    });
    setEnd((prev) => {
      const next = Math.max(MIN_SPAN, Math.min(prev || safeDuration, safeDuration));
      setEndDraft(String(Number(next.toFixed(2))));
      return next;
    });
  }, [safeDuration]);

  useCanvasDismissLayer({
    open: true,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onCancel,
  });

  const handleRangeChange = useCallback((nextStart: number, nextEnd: number) => {
    touchedRef.current = true;
    setStart(nextStart);
    setEnd(nextEnd);
    setStartDraft(String(nextStart));
    setEndDraft(String(nextEnd));
  }, []);

  const commitStartDraft = useCallback((raw: string): number => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setStartDraft(String(start));
      return start;
    }
    touchedRef.current = true;
    const clamped = Number(Math.max(0, Math.min(parsed, end - MIN_SPAN)).toFixed(2));
    setStart(clamped);
    setStartDraft(String(clamped));
    onSeekPreview?.(clamped);
    return clamped;
  }, [end, onSeekPreview, start]);

  const commitEndDraft = useCallback((raw: string): number => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setEndDraft(String(end));
      return end;
    }
    touchedRef.current = true;
    const clamped = Number(Math.max(start + MIN_SPAN, Math.min(parsed, safeDuration)).toFixed(2));
    setEnd(clamped);
    setEndDraft(String(clamped));
    onSeekPreview?.(clamped);
    return clamped;
  }, [end, onSeekPreview, safeDuration, start]);

  const canConfirm = end - start >= MIN_SPAN - 1e-6 && start >= 0;

  return (
    <div
      className={`wf-video-trim-bar wf-video-darkroom-bar wf-video-trim-bar--darkroom${showExact ? ' wf-video-trim-bar--expanded' : ''} nodrag nowheel nopan`}
      data-video-trim-bar="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-trim-bar__top">
        <button
          type="button"
          className="wf-video-darkroom-icon-btn"
          aria-label={t('videoTools.common.cancel')}
          title={t('videoTools.common.cancel')}
          onClick={onCancel}
        >
          <X size={14} aria-hidden="true" />
        </button>

        <VideoRangeScrubber
          duration={safeDuration}
          start={start}
          end={end}
          minSpan={MIN_SPAN}
          startAriaLabel={t('clipTrim.startLabel')}
          endAriaLabel={t('clipTrim.endLabel')}
          frames={filmstrip.frames}
          darkroom
          showInlineDurationPill
          onChange={handleRangeChange}
          onSeekPreview={onSeekPreview}
        />

        <div className="wf-video-trim-bar__actions">
          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${showExact ? ' wf-video-darkroom-icon-btn--active' : ''}`}
            aria-label={t('clipTrim.exactToggle')}
            title={t('clipTrim.exactToggle')}
            aria-pressed={showExact}
            onClick={() => setShowExact((v) => !v)}
          >
            <Hash size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${!keepAudio ? ' wf-video-darkroom-icon-btn--muted' : ''}`}
            aria-label={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            title={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            aria-pressed={keepAudio}
            data-trim-audio-toggle="true"
            onClick={() => setKeepAudio((v) => !v)}
          >
            {keepAudio ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--darkroom-ink wf-video-trim-bar__confirm"
            disabled={!canConfirm}
            data-trim-confirm="true"
            onClick={() => {
              const s = showExact ? commitStartDraft(startDraft) : start;
              const e = showExact ? commitEndDraft(endDraft) : end;
              onConfirm({ startSeconds: s, endSeconds: Math.max(s + MIN_SPAN, e), keepAudio });
            }}
          >
            <Check size={13} aria-hidden="true" />
            <span>{t('clipTrim.confirm')}</span>
          </button>
        </div>
      </div>

      {showExact ? (
        <div className="wf-video-trim-bar__exact">
          <label className="wf-video-trim-bar__field">
            <span>{t('clipTrim.startLabel')}</span>
            <input
              type="number"
              min={0}
              max={Math.max(0, Number((end - MIN_SPAN).toFixed(2)))}
              step={0.1}
              value={startDraft}
              onChange={(e) => setStartDraft(e.target.value)}
              onBlur={() => { commitStartDraft(startDraft); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitStartDraft(startDraft);
                }
              }}
            />
          </label>
          <label className="wf-video-trim-bar__field">
            <span>{t('clipTrim.endLabel')}</span>
            <input
              type="number"
              min={Number((start + MIN_SPAN).toFixed(2))}
              max={safeDuration}
              step={0.1}
              value={endDraft}
              onChange={(e) => setEndDraft(e.target.value)}
              onBlur={() => { commitEndDraft(endDraft); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitEndDraft(endDraft);
                }
              }}
            />
          </label>
        </div>
      ) : null}
    </div>
  );
};

export default VideoTrimBar;
