/**
 * VideoRangeScrubber — reusable dual-handle timeline range picker.
 *
 * Shared by Clip Trim (PR 2), Clip Reshoot (PR 8), and Smart Extend (PR 9).
 * Supports pointer dragging on either handle or the selected range window,
 * keyboard nudging (ArrowLeft/ArrowRight +/-0.1s, Shift +/-1s), and optional
 * live video preview seeking.
 */

import React, { useCallback, useRef } from 'react';
import { formatTrimSeconds } from '../../utils/planVideoTrimDownstream.ts';

export interface VideoRangeScrubberProps {
  duration: number;
  start: number;
  end: number;
  minSpan?: number;
  disabled?: boolean;
  startAriaLabel?: string;
  endAriaLabel?: string;
  onChange: (nextStart: number, nextEnd: number) => void;
  onSeekPreview?: (seconds: number) => void;
}

type DragKind = 'start' | 'end' | 'window';

function clampRange(
  duration: number,
  rawStart: number,
  rawEnd: number,
  minSpan: number,
): [number, number] {
  const max = Math.max(minSpan, Number.isFinite(duration) ? duration : minSpan);
  const span = Math.min(minSpan, max);
  const start = Math.max(0, Math.min(rawStart, max - span));
  const end = Math.max(start + span, Math.min(rawEnd, max));
  return [Number(start.toFixed(2)), Number(end.toFixed(2))];
}

export const VideoRangeScrubber: React.FC<VideoRangeScrubberProps> = ({
  duration,
  start,
  end,
  minSpan = 0.1,
  disabled = false,
  startAriaLabel = '开始时间',
  endAriaLabel = '结束时间',
  onChange,
  onSeekPreview,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    kind: DragKind;
    originX: number;
    originStart: number;
    originEnd: number;
    trackWidth: number;
  } | null>(null);

  const safeDuration = Math.max(minSpan, Number.isFinite(duration) && duration > 0 ? duration : minSpan);
  const [clampedStart, clampedEnd] = clampRange(safeDuration, start, end, minSpan);
  const leftPct = (clampedStart / safeDuration) * 100;
  const widthPct = Math.max(0, ((clampedEnd - clampedStart) / safeDuration) * 100);

  const beginDrag = useCallback(
    (kind: DragKind, event: React.PointerEvent<HTMLElement>) => {
      if (disabled) return;
      event.preventDefault();
      event.stopPropagation();
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;

      dragRef.current = {
        kind,
        originX: event.clientX,
        originStart: clampedStart,
        originEnd: clampedEnd,
        trackWidth: rect.width,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [clampedEnd, clampedStart, disabled],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      event.stopPropagation();
      const deltaSeconds = ((event.clientX - drag.originX) / drag.trackWidth) * safeDuration;

      if (drag.kind === 'start') {
        const [ns, ne] = clampRange(safeDuration, drag.originStart + deltaSeconds, drag.originEnd, minSpan);
        onChange(ns, ne);
        onSeekPreview?.(ns);
      } else if (drag.kind === 'end') {
        const [ns, ne] = clampRange(safeDuration, drag.originStart, drag.originEnd + deltaSeconds, minSpan);
        onChange(ns, ne);
        onSeekPreview?.(ne);
      } else {
        const span = Math.min(drag.originEnd - drag.originStart, safeDuration);
        const shiftedStart = Math.max(0, Math.min(safeDuration - span, drag.originStart + deltaSeconds));
        const ns = Number(shiftedStart.toFixed(2));
        const ne = Number(Math.min(safeDuration, shiftedStart + span).toFixed(2));
        onChange(ns, ne);
        onSeekPreview?.(ns);
      }
    },
    [minSpan, onChange, onSeekPreview, safeDuration],
  );

  const endDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    event.stopPropagation();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  }, []);

  const handleKeyDown = useCallback(
    (kind: 'start' | 'end', event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (disabled) return;
      const step = event.shiftKey ? 1 : 0.1;
      let nextRawStart = clampedStart;
      let nextRawEnd = clampedEnd;
      if (event.key === 'ArrowLeft') {
        if (kind === 'start') nextRawStart -= step;
        else nextRawEnd -= step;
      } else if (event.key === 'ArrowRight') {
        if (kind === 'start') nextRawStart += step;
        else nextRawEnd += step;
      } else if (event.key === 'Home') {
        if (kind === 'start') nextRawStart = 0;
        else nextRawEnd = clampedStart + minSpan;
      } else if (event.key === 'End') {
        if (kind === 'start') nextRawStart = clampedEnd - minSpan;
        else nextRawEnd = safeDuration;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const [ns, ne] = clampRange(safeDuration, nextRawStart, nextRawEnd, minSpan);
      onChange(ns, ne);
      onSeekPreview?.(kind === 'start' ? ns : ne);
    },
    [clampedEnd, clampedStart, disabled, minSpan, onChange, onSeekPreview, safeDuration],
  );

  return (
    <div className="wf-video-scrubber nodrag nowheel nopan">
      <div
        ref={trackRef}
        className="wf-video-scrubber__track"
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <div
          className="wf-video-scrubber__selection"
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          onPointerDown={(e) => beginDrag('window', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
        <button
          type="button"
          className="wf-video-scrubber__handle wf-video-scrubber__handle--start"
          style={{ left: `${leftPct}%` }}
          disabled={disabled}
          role="slider"
          aria-label={startAriaLabel}
          aria-valuemin={0}
          aria-valuemax={Number((clampedEnd - Math.min(minSpan, safeDuration)).toFixed(2))}
          aria-valuenow={clampedStart}
          aria-valuetext={formatTrimSeconds(clampedStart)}
          data-scrubber-handle="start"
          onPointerDown={(e) => beginDrag('start', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={(e) => handleKeyDown('start', e)}
        />
        <button
          type="button"
          className="wf-video-scrubber__handle wf-video-scrubber__handle--end"
          style={{ left: `${leftPct + widthPct}%` }}
          disabled={disabled}
          role="slider"
          aria-label={endAriaLabel}
          aria-valuemin={Number((clampedStart + Math.min(minSpan, safeDuration)).toFixed(2))}
          aria-valuemax={Number(safeDuration.toFixed(2))}
          aria-valuenow={clampedEnd}
          aria-valuetext={formatTrimSeconds(clampedEnd)}
          data-scrubber-handle="end"
          onPointerDown={(e) => beginDrag('end', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={(e) => handleKeyDown('end', e)}
        />
      </div>
      <div className="wf-video-scrubber__readout">
        <span>{formatTrimSeconds(clampedStart)}</span>
        <span className="wf-video-scrubber__duration">{formatTrimSeconds(Math.max(0, clampedEnd - clampedStart))}</span>
        <span>{formatTrimSeconds(clampedEnd)}</span>
      </div>
    </div>
  );
};

export default VideoRangeScrubber;
