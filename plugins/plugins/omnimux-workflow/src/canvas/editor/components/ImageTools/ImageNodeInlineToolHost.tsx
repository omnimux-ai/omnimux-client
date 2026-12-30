/**
 * ImageNodeInlineToolHost — node-anchored inline host for canvas image tools.
 *
 * Mirrors `VideoNodeInlineToolHost` while providing three mutually-coordinated
 * slots anchored to the image node DOM (no fullscreen modal backdrop):
 * - `top-bar`: counter-scaled capsule anchored 12px above the card
 * - `overlay`: direct card-surface interaction layer (`inset: 0`)
 * - `bottom-panel`: counter-scaled bar or config card anchored 12px below
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { ImageToolMode } from '../../../../shared/imageTools/types.ts';
import { isInlineImageToolMode, resolveInlinePanelWidth } from '../../../../shared/imageTools/inlineCarrier.ts';
import { useCanvasZoom } from '../../hooks/useCanvasZoom';
import { inverseScaleForZoom } from '../../utils/nodeVisualMath';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface ImageNodeInlineToolHostProps {
  mode: ImageToolMode;
  slot: 'top-bar' | 'overlay' | 'bottom-panel';
  topBarContent?: React.ReactNode;
  overlayContent?: React.ReactNode;
  bottomPanelContent?: React.ReactNode;
  /** Preferred bottom panel width in screen px (counter-scaled). */
  bottomPanelWidth?: number;
  /** Screen-px clearance above the card top edge (clears NodeHeader at any zoom). */
  topOffset?: number;
  /** Optional dismiss callback triggered by Escape when inline mode is active. */
  onDismiss?: () => void;
}

const DEFAULT_INLINE_TOP_OFFSET = 32;

export const ImageNodeInlineToolHost: React.FC<ImageNodeInlineToolHostProps> = ({
  mode,
  slot,
  topBarContent,
  overlayContent,
  bottomPanelContent,
  bottomPanelWidth,
  topOffset = DEFAULT_INLINE_TOP_OFFSET,
  onDismiss,
}) => {
  const active = isInlineImageToolMode(mode);
  const zoom = useCanvasZoom();
  const [viewportWidth, setViewportWidth] = useState<number | undefined>(
    () => (typeof window !== 'undefined' ? window.innerWidth : undefined),
  );

  useEffect(() => {
    if (!active || slot === 'overlay' || typeof window === 'undefined') return undefined;
    const sync = () => setViewportWidth(window.innerWidth);
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, [active, slot]);

  useCanvasDismissLayer({
    open: active && slot === 'overlay' && Boolean(onDismiss),
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: () => onDismiss?.(),
  });

  const counterScale = useMemo(() => inverseScaleForZoom(zoom), [zoom]);

  if (!active) return null;

  if (slot === 'overlay') {
    if (!overlayContent) return null;
    return (
      <div
        className="wf-imgtool-inline-host-overlay nodrag nowheel nopan"
        data-image-inline-overlay={mode}
        onPointerDown={stopToolbarNativeEvent}
        onMouseDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        {overlayContent}
      </div>
    );
  }

  if (slot === 'top-bar') {
    if (!topBarContent) return null;
    const maxW = resolveInlinePanelWidth(720, viewportWidth);
    return (
      <div
        className="wf-imgtool-inline-host-top nodrag nowheel nopan"
        data-image-inline-top-bar={mode}
        style={{
          top: -(topOffset * counterScale),
          maxWidth: maxW,
          transform: `translate(-50%, -100%) scale(${counterScale})`,
          transformOrigin: 'bottom center',
        }}
        onPointerDown={stopToolbarNativeEvent}
        onMouseDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        {topBarContent}
      </div>
    );
  }

  if (!bottomPanelContent) return null;
  const effectiveWidth = typeof bottomPanelWidth === 'number'
    ? resolveInlinePanelWidth(bottomPanelWidth, viewportWidth)
    : undefined;

  return (
    <div
      className="wf-imgtool-inline-host-bottom nodrag nowheel nopan"
      data-image-inline-bottom-panel={mode}
      style={{
        ...(effectiveWidth ? { width: effectiveWidth } : {}),
        transform: `translateX(-50%) scale(${counterScale})`,
        transformOrigin: 'top center',
      }}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      {bottomPanelContent}
    </div>
  );
};

export default ImageNodeInlineToolHost;
