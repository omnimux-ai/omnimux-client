/**
 * videoAnchorCardPosition — pure viewport positioning math and React hook
 * for canvas-anchored floating video tool config cards.
 */

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

export interface AnchorRectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AnchorCardPlacement {
  mode: 'anchored' | 'centered';
  left: number;
  top: number;
  side: 'right' | 'left' | 'center';
  connectorOffsetY: number;
}

export interface ComputeAnchorCardPositionInput {
  anchorRect: AnchorRectLike | null;
  viewportWidth: number;
  viewportHeight: number;
  cardWidth: number;
  cardHeight: number;
  gap?: number;
  margin?: number;
  narrowBreakpoint?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function overlapRatio(
  cardLeft: number,
  cardRight: number,
  anchorLeft: number,
  anchorRight: number,
  anchorWidth: number,
): number {
  if (anchorWidth <= 0) return 0;
  const overlap = Math.max(0, Math.min(cardRight, anchorRight) - Math.max(cardLeft, anchorLeft));
  return overlap / anchorWidth;
}

export function computeAnchorCardPosition({
  anchorRect,
  viewportWidth,
  viewportHeight,
  cardWidth,
  cardHeight,
  gap = 16,
  margin = 16,
  narrowBreakpoint = 640,
}: ComputeAnchorCardPositionInput): AnchorCardPlacement {
  const safeVW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const safeVH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800;
  const safeW = Number.isFinite(cardWidth) && cardWidth > 0 ? cardWidth : 360;
  const safeH = Number.isFinite(cardHeight) && cardHeight > 0 ? cardHeight : 400;

  const centered: AnchorCardPlacement = {
    mode: 'centered',
    left: Math.round(Math.max(margin, (safeVW - safeW) / 2)),
    top: Math.round(Math.max(margin, (safeVH - safeH) / 2)),
    side: 'center',
    connectorOffsetY: Math.round(safeH / 2),
  };

  if (
    !anchorRect
    || safeVW <= narrowBreakpoint
    || !Number.isFinite(anchorRect.left)
    || !Number.isFinite(anchorRect.right)
    || !Number.isFinite(anchorRect.top)
    || !Number.isFinite(anchorRect.width)
    || !Number.isFinite(anchorRect.height)
    || anchorRect.width <= 0
    || anchorRect.height <= 0
    || anchorRect.right <= 0
    || anchorRect.left >= safeVW
  ) {
    return centered;
  }

  const rightLeft = anchorRect.right + gap;
  const leftLeft = anchorRect.left - safeW - gap;

  let side: 'right' | 'left' | null = null;
  let left = centered.left;

  if (
    rightLeft >= margin
    && rightLeft + safeW <= safeVW - margin
    && overlapRatio(rightLeft, rightLeft + safeW, anchorRect.left, anchorRect.right, anchorRect.width) <= 0.4
  ) {
    side = 'right';
    left = Math.round(rightLeft);
  } else if (
    leftLeft >= margin
    && leftLeft + safeW <= safeVW - margin
    && overlapRatio(leftLeft, leftLeft + safeW, anchorRect.left, anchorRect.right, anchorRect.width) <= 0.4
  ) {
    side = 'left';
    left = Math.round(leftLeft);
  }

  if (!side) {
    return centered;
  }

  const effectiveH = Math.min(safeH, Math.max(200, safeVH - margin * 2));
  const anchorCenterY = anchorRect.top + anchorRect.height / 2;
  const desiredTop = anchorCenterY - effectiveH / 2;
  const top = Math.round(clamp(desiredTop, margin, safeVH - effectiveH - margin));
  const connectorOffsetY = Math.round(clamp(anchorCenterY - top, 32, Math.max(32, effectiveH - 32)));

  return {
    mode: 'anchored',
    left,
    top,
    side,
    connectorOffsetY,
  };
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function useAnchorCardPlacement(options: {
  open: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  cardRef: RefObject<HTMLElement | null>;
  estimatedWidth: number;
  estimatedHeight: number;
}): AnchorCardPlacement {
  const { open, anchorRef, cardRef, estimatedWidth, estimatedHeight } = options;

  const computeNow = (): AnchorCardPlacement => {
    if (typeof window === 'undefined') {
      return computeAnchorCardPosition({
        anchorRect: null,
        viewportWidth: 1280,
        viewportHeight: 800,
        cardWidth: estimatedWidth,
        cardHeight: estimatedHeight,
      });
    }
    const anchorEl = anchorRef?.current ?? null;
    const rawRect = anchorEl ? anchorEl.getBoundingClientRect() : null;
    const anchorRect: AnchorRectLike | null = rawRect
      ? {
        left: rawRect.left,
        right: rawRect.right,
        top: rawRect.top,
        bottom: rawRect.bottom,
        width: rawRect.width,
        height: rawRect.height,
      }
      : null;
    const cardEl = cardRef.current;
    const measuredW = cardEl?.offsetWidth && cardEl.offsetWidth > 0 ? cardEl.offsetWidth : estimatedWidth;
    const measuredH = cardEl?.offsetHeight && cardEl.offsetHeight > 0 ? cardEl.offsetHeight : estimatedHeight;
    return computeAnchorCardPosition({
      anchorRect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      cardWidth: measuredW,
      cardHeight: measuredH,
    });
  };

  const [placement, setPlacement] = useState<AnchorCardPlacement>(() => computeNow());

  useIsoLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    let rafId: number | null = null;
    const update = () => {
      const next = computeNow();
      setPlacement((prev) => (
        prev.mode === next.mode
        && prev.left === next.left
        && prev.top === next.top
        && prev.side === next.side
        && prev.connectorOffsetY === next.connectorOffsetY
          ? prev
          : next
      ));
    };

    const scheduleUpdate = () => {
      if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        update();
      });
    };

    update();
    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('scroll', update, { passive: true, capture: true });
    window.addEventListener('wheel', scheduleUpdate, { passive: true, capture: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      if (cardRef.current) ro.observe(cardRef.current);
      if (anchorRef?.current) ro.observe(anchorRef.current);
    }

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, { capture: true });
      window.removeEventListener('wheel', scheduleUpdate, { capture: true });
      ro?.disconnect();
    };
  }, [open, anchorRef, estimatedWidth, estimatedHeight, placement.mode]);

  return placement;
}
