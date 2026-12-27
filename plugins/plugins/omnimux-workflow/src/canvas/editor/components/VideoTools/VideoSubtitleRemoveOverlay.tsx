/**
 * VideoSubtitleRemoveOverlay — multi-box drawing/moving overlay aligned to the
 * rendered `object-fit: contain` video rectangle inside the media card.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '../../../i18n';
import type { CleanRegionBox } from '../../../../workflow/videoCleanRegion/schema.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { computeContainedVideoBox } from './videoCropGeometry';

export interface VideoSubtitleRemoveOverlayProps {
  regions: readonly CleanRegionBox[];
  sourceWidth?: number;
  sourceHeight?: number;
  onCommitRegions: (next: CleanRegionBox[]) => void;
}

const MIN_BOX = 0.02;
const MAX_BOXES = 32;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

export const VideoSubtitleRemoveOverlay: React.FC<VideoSubtitleRemoveOverlayProps> = ({
  regions,
  sourceWidth,
  sourceHeight,
  onCommitRegions,
}) => {
  const t = useT();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [draftBox, setDraftBox] = useState<CleanRegionBox | null>(null);
  const [movingBox, setMovingBox] = useState<{ index: number; box: CleanRegionBox } | null>(null);
  const draftBoxRef = useRef<CleanRegionBox | null>(null);
  const movingBoxRef = useRef<{ index: number; box: CleanRegionBox } | null>(null);

  const interactionRef = useRef<
    | {
        kind: 'draw';
        pointerId: number;
        startX: number;
        startY: number;
        rect: DOMRect;
      }
    | {
        kind: 'move';
        pointerId: number;
        index: number;
        startClientX: number;
        startClientY: number;
        startBox: CleanRegionBox;
        rect: DOMRect;
      }
    | null
  >(null);

  const regionsRef = useRef(regions);
  regionsRef.current = regions;
  const onCommitRef = useRef(onCommitRegions);
  onCommitRef.current = onCommitRegions;

  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setContainerSize((prev) =>
          Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5
            ? prev
            : { width: r.width, height: r.height },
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

  const finishInteraction = useCallback((pointerId?: number, commit = true) => {
    const active = interactionRef.current;
    if (!active) return;
    if (pointerId !== undefined && active.pointerId !== pointerId) return;
    interactionRef.current = null;
    if (active.kind === 'draw') {
      const current = draftBoxRef.current;
      draftBoxRef.current = null;
      setDraftBox(null);
      if (commit && current && current.w >= MIN_BOX && current.h >= MIN_BOX && regionsRef.current.length < MAX_BOXES) {
        onCommitRef.current([...regionsRef.current, current]);
      }
    } else {
      const current = movingBoxRef.current;
      movingBoxRef.current = null;
      setMovingBox(null);
      if (commit && current) {
        const next = regionsRef.current.map((item, idx) => (idx === current.index ? current.box : item));
        onCommitRef.current(next);
      }
    }
  }, []);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const active = interactionRef.current;
      if (!active || event.pointerId !== active.pointerId) return;
      if (active.kind === 'draw') {
        const curX = clamp((event.clientX - active.rect.left) / active.rect.width, 0, 1);
        const curY = clamp((event.clientY - active.rect.top) / active.rect.height, 0, 1);
        const x = Math.min(active.startX, curX);
        const y = Math.min(active.startY, curY);
        const w = Math.abs(curX - active.startX);
        const h = Math.abs(curY - active.startY);
        const nextDraft = { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
        draftBoxRef.current = nextDraft;
        setDraftBox(nextDraft);
      } else {
        const dx = (event.clientX - active.startClientX) / active.rect.width;
        const dy = (event.clientY - active.startClientY) / active.rect.height;
        const x = clamp(active.startBox.x + dx, 0, 1 - active.startBox.w);
        const y = clamp(active.startBox.y + dy, 0, 1 - active.startBox.h);
        const nextMoving = {
          index: active.index,
          box: { ...active.startBox, x: round4(x), y: round4(y) },
        };
        movingBoxRef.current = nextMoving;
        setMovingBox(nextMoving);
      }
    };
    const onUp = (event: PointerEvent) => {
      finishInteraction(event.pointerId, true);
    };
    const onCancel = (event: PointerEvent) => {
      finishInteraction(event.pointerId, false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [finishInteraction]);

  const beginDraw = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (regionsRef.current.length >= MAX_BOXES) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    const startX = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const startY = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    interactionRef.current = { kind: 'draw', pointerId: event.pointerId, startX, startY, rect };
    const initialDraft = { x: round4(startX), y: round4(startY), w: 0, h: 0 };
    draftBoxRef.current = initialDraft;
    setDraftBox(initialDraft);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch (error) {
      console.debug?.('[video-remove-subtitle] pointer capture unavailable', error instanceof Error ? error.name : 'unknown');
    }
  }, []);

  const beginMoveBox = useCallback((index: number, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const target = regionsRef.current[index];
    if (!rect || !target || rect.width <= 0 || rect.height <= 0) return;
    event.stopPropagation();
    event.preventDefault();
    interactionRef.current = {
      kind: 'move',
      pointerId: event.pointerId,
      index,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBox: target,
      rect,
    };
    const initialMoving = { index, box: target };
    movingBoxRef.current = initialMoving;
    setMovingBox(initialMoving);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch (error) {
      console.debug?.('[video-remove-subtitle] box pointer capture unavailable', error instanceof Error ? error.name : 'unknown');
    }
  }, []);

  const releasePointer = useCallback((event: React.PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch (error) {
      console.debug?.('[video-remove-subtitle] pointer release skipped', error instanceof Error ? error.name : 'unknown');
    }
    finishInteraction(event.pointerId, true);
  }, [finishInteraction]);

  const stageBox = computeContainedVideoBox(containerSize.width, containerSize.height, sourceWidth, sourceHeight);

  const displayedRegions = regions.map((box, index) =>
    movingBox && movingBox.index === index ? movingBox.box : box,
  );

  return (
    <div
      ref={overlayRef}
      className="wf-video-sub-overlay nodrag nowheel nopan"
      data-video-sub-overlay="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        ref={stageRef}
        className="wf-video-sub-overlay__stage"
        data-sub-stage="true"
        style={{
          left: `${stageBox.left}%`,
          top: `${stageBox.top}%`,
          width: `${stageBox.width}%`,
          height: `${stageBox.height}%`,
        }}
        onPointerDown={beginDraw}
        onPointerUp={releasePointer}
        onLostPointerCapture={(e) => finishInteraction(e.pointerId, true)}
      >
        {displayedRegions.length === 0 && !draftBox ? (
          <div className="wf-video-sub-overlay__hint">
            {t('removeSubtitle.drawHint')}
          </div>
        ) : null}

        {displayedRegions.map((box, idx) => (
          <div
            key={idx}
            className="wf-video-sub-overlay__box"
            data-sub-box={String(idx)}
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.w * 100}%`,
              height: `${box.h * 100}%`,
            }}
            onPointerDown={(e) => beginMoveBox(idx, e)}
            onPointerUp={releasePointer}
            onLostPointerCapture={(e) => finishInteraction(e.pointerId, true)}
          >
            <button
              type="button"
              className="wf-video-sub-overlay__remove"
              aria-label={t('removeSubtitle.deleteBox')}
              data-sub-box-remove={String(idx)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCommitRef.current(regionsRef.current.filter((_, i) => i !== idx));
              }}
            >
              <X size={10} aria-hidden="true" />
            </button>
          </div>
        ))}

        {draftBox && draftBox.w > 0 && draftBox.h > 0 ? (
          <div
            className="wf-video-sub-overlay__box wf-video-sub-overlay__box--draft"
            style={{
              left: `${draftBox.x * 100}%`,
              top: `${draftBox.y * 100}%`,
              width: `${draftBox.w * 100}%`,
              height: `${draftBox.h * 100}%`,
            }}
          />
        ) : null}
      </div>
    </div>
  );
};

export default VideoSubtitleRemoveOverlay;
