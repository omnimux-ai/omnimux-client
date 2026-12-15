import { useLayoutEffect, type RefObject } from 'react';
import { useStoreApi } from '@xyflow/react';
import { inverseScaleForZoom } from '../utils/nodeVisualMath';

export interface CanvasZoomSyncProps {
  containerRef: RefObject<HTMLDivElement | null>;
}

/**
 * Imperatively syncs `--wf-zoom` and `--wf-inv-scale` onto `.wf-canvas-editor`
 * when `transform[2]` (zoom) changes, keeping React completely out of pan/zoom hot paths.
 */
export const CanvasZoomSync: React.FC<CanvasZoomSyncProps> = ({ containerRef }) => {
  const store = useStoreApi();

  useLayoutEffect(() => {
    let prevZoom = NaN;
    const syncZoom = () => {
      const container = containerRef.current;
      if (!container) return;
      const zoom = store.getState().transform[2];
      if (!Number.isFinite(zoom) || zoom <= 0 || zoom === prevZoom) return;
      prevZoom = zoom;
      container.style.setProperty('--wf-zoom', String(zoom));
      container.style.setProperty('--wf-inv-scale', String(inverseScaleForZoom(zoom)));
    };

    syncZoom();
    return store.subscribe(syncZoom);
  }, [containerRef, store]);

  return null;
};
