import * as xyflow from '@xyflow/react';
import type { ReactFlowState } from '@xyflow/react';

const zoomSelector = (state: ReactFlowState): number => state.transform[2];

/**
 * Subscribe ONLY to React Flow viewport zoom (`transform[2]`), ignoring x/y panning.
 * Falls back to `useViewport().zoom` in isolated JSDOM test harnesses that mock only `useViewport`.
 */
export function useCanvasZoom(): number {
  if (typeof xyflow.useStore === 'function') {
    return xyflow.useStore(zoomSelector);
  }
  return xyflow.useViewport().zoom;
}
