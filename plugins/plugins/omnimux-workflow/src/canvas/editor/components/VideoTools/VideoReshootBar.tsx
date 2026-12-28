/**
 * VideoReshootBar — inline clip reshoot bar hosted in VideoNodeInlineToolHost.
 *
 * Reuses VideoRangeScrubber for full-clip or sub-range selection, lets the user
 * optionally describe changes, displays the live resolved model/operation (or
 * explicit unavailable notice when no catalog model matches), and never
 * auto-submits paid generation.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { VideoRangeScrubber } from './VideoRangeScrubber';

export interface VideoReshootParams {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  prompt: string;
}

export interface VideoReshootBarProps {
  duration: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  resolvedModel: ResolvedCloudVideoModel | null;
  submitting?: boolean;
  onConfirm: (params: VideoReshootParams) => void;
  onCancel: () => void;
  onSeekPreview?: (seconds: number) => void;
}

const MIN_SPAN = 0.1;

export const VideoReshootBar: React.FC<VideoReshootBarProps> = ({
  duration,
  videoRef,
  resolvedModel,
  submitting = false,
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
  const [prompt, setPrompt] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (!touchedRef.current) {
      setStart(0);
      setEnd(safeDuration);
      return;
    }
    setStart((prev) => Math.max(0, Math.min(prev, safeDuration - MIN_SPAN)));
    setEnd((prev) => Math.max(MIN_SPAN, Math.min(prev || safeDuration, safeDuration)));
  }, [safeDuration]);

  useCanvasDismissLayer({
    open: true,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: !submitting,
    onDismiss: onCancel,
  });

  const handleRangeChange = useCallback((nextStart: number, nextEnd: number) => {
    touchedRef.current = true;
    setStart(nextStart);
    setEnd(nextEnd);
  }, []);

  const canConfirm = Boolean(resolvedModel) && !submitting && end - start >= MIN_SPAN - 1e-6;

  return (
    <div
      className="wf-video-trim-bar wf-video-reshoot-bar nodrag nowheel nopan"
      data-video-reshoot-bar="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-trim-bar__top">
        <button
          type="button"
          className="wf-video-tools-icon-btn"
          aria-label={t('videoTools.common.cancel')}
          title={t('videoTools.common.cancel')}
          disabled={submitting}
          onClick={onCancel}
        >
          <X size={14} aria-hidden="true" />
        </button>
        <span className="wf-video-reshoot-bar__title">{t('pill.clipReshoot')}</span>
        {resolvedModel ? (
          <span className="wf-video-reshoot-bar__model" data-reshoot-model={resolvedModel.modelId}>
            {resolvedModel.label}
          </span>
        ) : (
          <span className="wf-video-reshoot-bar__model wf-video-reshoot-bar__model--unavailable">
            {t('videoReshoot.noModelShort')}
          </span>
        )}
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-trim-bar__confirm wf-video-reshoot-bar__confirm"
          data-reshoot-confirm="true"
          disabled={!canConfirm}
          onClick={() => onConfirm({ startSeconds: start, endSeconds: end, durationSeconds: safeDuration, prompt })}
        >
          {submitting ? <Loader2 size={13} className="wf-slot-well__spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
          <span>{submitting ? t('videoReshoot.trimming') : t('videoReshoot.confirm')}</span>
        </button>
      </div>

      <VideoRangeScrubber
        duration={safeDuration}
        start={start}
        end={end}
        disabled={submitting}
        startAriaLabel={t('clipTrim.startLabel')}
        endAriaLabel={t('clipTrim.endLabel')}
        onChange={handleRangeChange}
        onSeekPreview={onSeekPreview}
      />

      <textarea
        className="wf-video-reshoot-bar__prompt"
        rows={2}
        maxLength={2000}
        disabled={submitting}
        value={prompt}
        placeholder={t('videoReshoot.promptPlaceholder')}
        aria-label={t('videoReshoot.promptLabel')}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape' && !submitting && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            onCancel();
          }
        }}
      />

      {!resolvedModel && (
        <p className="wf-video-reshoot-bar__notice" role="status" data-reshoot-unavailable="true">
          {t('videoReshoot.unavailableModel')}
        </p>
      )}
    </div>
  );
};

export default VideoReshootBar;
