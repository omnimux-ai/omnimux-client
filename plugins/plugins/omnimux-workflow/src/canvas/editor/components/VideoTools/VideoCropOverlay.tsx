/**
 * VideoCropOverlay — in-place video frame crop mask, rule-of-thirds grid,
 * 8 accessible drag handles, and live W x H readout aligned to the rendered
 * `object-fit: contain` video rectangle inside the media card.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import type { CropNormalizedRect } from '../../utils/planVideoCropDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import {
  computeContainedVideoBox,
  computeEvenDisplayDims,
  resizeCropRect,
  type CropHandleId,
} from './videoCropGeometry';

export interface VideoCropOverlayProps {
  crop: CropNormalizedRect;
  sourceWidth?: number;
  sourceHeight?: number;
  onChange: (next: CropNormalizedRect) => void;
  onAspectFree?: () => void;
}

const HANDLES: readonly Exclude<CropHandleId, 'move'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const KEY_STEP = 0.02;

export const VideoCropOverlay: React.FC<VideoCropOverlayProps> = ({
  crop,
  sourceWidth,
  sourceHeight,
  onChange,
  onAspectFree,
}) => {
  const t = useT();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const dragRef = useRef<{
    pointerId: number;
    handle: CropHandleId;
    startX: number;
    startY: number;
    startRect: CropNormalizedRect;
    width: number;
    height: number;
  } | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onAspectFreeRef = useRef(onAspectFree);
  onAspectFreeRef.current = onAspectFree;

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize((prev) =>
          Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    sync();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(sync);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, []);

  const endDrag = useCallback((pointerId?: number) => {
    const active = dragRef.current;
    if (!active) return;
    if (pointerId !== undefined && active.pointerId !== pointerId) return;
    dragRef.current = null;
  }, []);

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (drag.width <= 0 || drag.height <= 0) return;
      const dx = (event.clientX - drag.startX) / drag.width;
      const dy = (event.clientY - drag.startY) / drag.height;
      onChangeRef.current(resizeCropRect(drag.startRect, drag.handle, dx, dy));
    };
    const handleUp = (event: PointerEvent) => {
      endDrag(event.pointerId);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [endDrag]);

  const startDrag = useCallback(
    (handle: CropHandleId, event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const box = stageRef.current?.getBoundingClientRect() ?? overlayRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;
      if (handle !== 'move') {
        onAspectFreeRef.current?.();
      }
      dragRef.current = {
        pointerId: event.pointerId,
        handle,
        startX: event.clientX,
        startY: event.clientY,
        startRect: crop,
        width: box.width,
        height: box.height,
      };
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch (error) {
        console.debug?.('[video-crop] pointer capture unavailable', error instanceof Error ? error.name : 'unknown');
      }
    },
    [crop],
  );

  const releaseDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      event.stopPropagation();
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch (error) {
        console.debug?.('[video-crop] pointer release skipped', error instanceof Error ? error.name : 'unknown');
      }
      endDrag(event.pointerId);
    },
    [endDrag],
  );

  const handleKeyNudge = useCallback(
    (handle: Exclude<CropHandleId, 'move'>, event: React.KeyboardEvent<HTMLButtonElement>) => {
      let dx = 0;
      let dy = 0;
      if (event.key === 'ArrowLeft') dx = -KEY_STEP;
      else if (event.key === 'ArrowRight') dx = KEY_STEP;
      else if (event.key === 'ArrowUp') dy = -KEY_STEP;
      else if (event.key === 'ArrowDown') dy = KEY_STEP;
      else return;
      event.preventDefault();
      event.stopPropagation();
      onAspectFreeRef.current?.();
      onChangeRef.current(resizeCropRect(crop, handle, dx, dy));
    },
    [crop],
  );

  const stageBox = computeContainedVideoBox(containerSize.width, containerSize.height, sourceWidth, sourceHeight);
  const dims = computeEvenDisplayDims(crop, sourceWidth, sourceHeight);
  const label = dims
    ? `${dims.width} x ${dims.height}`
    : `${Math.round(crop.width * 100)}% x ${Math.round(crop.height * 100)}%`;

  const topPct = crop.y * 100;
  const leftPct = crop.x * 100;
  const widthPct = crop.width * 100;
  const heightPct = crop.height * 100;
  const bottomPct = Math.max(0, 100 - topPct - heightPct);
  const rightPct = Math.max(0, 100 - leftPct - widthPct);

  return (
    <div
      ref={overlayRef}
      className="wf-video-crop-overlay nodrag nowheel nopan"
      data-video-crop-overlay="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        ref={stageRef}
        className="wf-video-crop-overlay__stage"
        data-crop-stage="true"
        style={{
          left: `${stageBox.left}%`,
          top: `${stageBox.top}%`,
          width: `${stageBox.width}%`,
          height: `${stageBox.height}%`,
        }}
      >
        <div className="wf-video-crop-overlay__mask-layer">
          <div className="wf-video-crop-overlay__mask" style={{ top: 0, left: 0, right: 0, height: `${topPct}%` }} />
          <div className="wf-video-crop-overlay__mask" style={{ bottom: 0, left: 0, right: 0, height: `${bottomPct}%` }} />
          <div
            className="wf-video-crop-overlay__mask"
            style={{ top: `${topPct}%`, bottom: `${bottomPct}%`, left: 0, width: `${leftPct}%` }}
          />
          <div
            className="wf-video-crop-overlay__mask"
            style={{ top: `${topPct}%`, bottom: `${bottomPct}%`, right: 0, width: `${rightPct}%` }}
          />
        </div>

        <div
          className="wf-video-crop-overlay__box"
          style={{
            top: `${topPct}%`,
            left: `${leftPct}%`,
            width: `${widthPct}%`,
            height: `${heightPct}%`,
          }}
          data-crop-handle="move"
          onPointerDown={(e) => startDrag('move', e)}
          onPointerUp={releaseDrag}
          onLostPointerCapture={(e) => endDrag(e.pointerId)}
        >
          <div className="wf-video-crop-overlay__grid-v" style={{ left: '33.333%' }} />
          <div className="wf-video-crop-overlay__grid-v" style={{ left: '66.666%' }} />
          <div className="wf-video-crop-overlay__grid-h" style={{ top: '33.333%' }} />
          <div className="wf-video-crop-overlay__grid-h" style={{ top: '66.666%' }} />
          <span className="wf-video-crop-overlay__badge" data-crop-dims="true">
            {label}
          </span>

          {HANDLES.map((handle) => (
            <button
              key={handle}
              type="button"
              tabIndex={0}
              aria-label={t(`videoCrop.handle.${handle}`)}
              data-crop-handle={handle}
              className={`wf-video-crop-overlay__handle wf-video-crop-overlay__handle--${handle}`}
              onPointerDown={(e) => startDrag(handle, e)}
              onPointerUp={releaseDrag}
              onLostPointerCapture={(e) => endDrag(e.pointerId)}
              onKeyDown={(e) => handleKeyNudge(handle, e)}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

export default VideoCropOverlay;
