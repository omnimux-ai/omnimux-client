/**
 * DOM + React Flow bridge for `planToolViewportPan`. Measures the live canvas
 * container and rendered node-local tool chrome so opening inline tools or
 * spawning downstream cards pans them cleanly into the safe viewport.
 */

import type { ImageToolMode } from '../../../shared/imageTools/types.ts';
import {
  DEFAULT_HEADER_CLEARANCE_PX,
  DEFAULT_SAFE_BOTTOM_DOCK_PX,
  DEFAULT_SAFE_BOTTOM_INLINE_PX,
  estimateInlineImageToolVerticalAllowances,
  planToolViewportPan,
  resolveAbsoluteNodeBounds,
  type CanvasNodeLike,
  type ViewportState,
} from './planToolViewportPan.ts';

export interface RevealToolTarget {
  nodeId: string;
  carrier: 'inline' | 'downstream';
  /** Optional inline image tool mode for fallback allowances before DOM paint. */
  imageMode?: ImageToolMode;
  /** Optional preferred width of a centered bottom panel or ConfigPanel in screen px. */
  panelWidthPx?: number;
  /** Optional fallback clearance above the card in screen px. */
  topAllowancePx?: number;
  /** Optional fallback clearance below the card in screen px. */
  bottomAllowancePx?: number;
}

const DEFAULT_DOWNSTREAM_TOP_ALLOWANCE_PX = 48;
const DEFAULT_DOWNSTREAM_BOTTOM_ALLOWANCE_PX = 180;
const DEFAULT_VIDEO_INLINE_BOTTOM_ALLOWANCE_PX = 96;

function escapeSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function findCanvasNodeElement(nodeId: string): HTMLElement | null {
  if (typeof document === 'undefined' || !nodeId) return null;
  const escaped = escapeSelectorValue(nodeId);
  return document.querySelector<HTMLElement>(`.wf-canvas-editor [data-id="${escaped}"]`);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function rectIfVisible(el: Element | null | undefined): DOMRect | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0 ? rect : null;
}

export function panViewportForTool(opts: {
  target: RevealToolTarget;
  nodes: readonly CanvasNodeLike[] | undefined;
  getViewport: () => ViewportState;
  setViewport: (viewport: ViewportState, options?: { duration?: number }) => void;
}): boolean {
  if (typeof document === 'undefined') return false;
  const { target, nodes, getViewport, setViewport } = opts;
  const nodeBounds = resolveAbsoluteNodeBounds(nodes, target.nodeId);
  if (!nodeBounds) return false;

  const viewport = getViewport();
  const nodeEl = findCanvasNodeElement(target.nodeId);
  const editorEl =
    nodeEl?.closest<HTMLElement>('.wf-canvas-editor')
    ?? document.querySelector<HTMLElement>('.wf-canvas-editor');
  if (!editorEl) return false;

  const containerRect = editorEl.getBoundingClientRect();
  if (containerRect.width <= 0 || containerRect.height <= 0) return false;

  const nodeRect = rectIfVisible(nodeEl);
  const topBarRect = rectIfVisible(nodeEl?.querySelector('[data-image-inline-top-bar]'));
  const bottomPanelRect = rectIfVisible(nodeEl?.querySelector('[data-image-inline-bottom-panel]'));
  const videoBarRect = rectIfVisible(nodeEl?.querySelector('[data-video-inline-bar]'));
  const configPanelRect = rectIfVisible(nodeEl?.querySelector('.wf-panel-shell'));

  const targetNode = Array.isArray(nodes) ? nodes.find((node) => node.id === target.nodeId) : undefined;
  const hasExplicitWidth = Boolean(
    (typeof targetNode?.measured?.width === 'number' && Number.isFinite(targetNode.measured.width) && targetNode.measured.width > 0)
    || (typeof targetNode?.width === 'number' && Number.isFinite(targetNode.width) && targetNode.width > 0)
    || (typeof targetNode?.data?.nodeWidth === 'number' && Number.isFinite(targetNode.data.nodeWidth) && targetNode.data.nodeWidth > 0),
  );
  const hasExplicitHeight = Boolean(
    (typeof targetNode?.measured?.height === 'number' && Number.isFinite(targetNode.measured.height) && targetNode.measured.height > 0)
    || (typeof targetNode?.height === 'number' && Number.isFinite(targetNode.height) && targetNode.height > 0)
    || (typeof targetNode?.data?.nodeHeight === 'number' && Number.isFinite(targetNode.data.nodeHeight) && targetNode.data.nodeHeight > 0),
  );
  const effectiveNodeBounds =
    target.carrier === 'downstream' && !videoBarRect && nodeRect && viewport.zoom > 0
      ? {
          ...nodeBounds,
          width: hasExplicitWidth ? nodeBounds.width : nodeRect.width / viewport.zoom,
          height: hasExplicitHeight ? nodeBounds.height : nodeRect.height / viewport.zoom,
        }
      : nodeBounds;

  const nodeExpectedTop = effectiveNodeBounds.y * viewport.zoom + viewport.y + containerRect.top;
  const nodeExpectedBottom = (effectiveNodeBounds.y + effectiveNodeBounds.height) * viewport.zoom + viewport.y + containerRect.top;

  const topEdges = [nodeRect?.top, topBarRect?.top].filter((v): v is number => typeof v === 'number');
  const bottomEdges = [
    nodeRect?.bottom,
    bottomPanelRect?.bottom,
    videoBarRect?.bottom,
    configPanelRect?.bottom,
  ].filter((v): v is number => typeof v === 'number');

  const measuredTopAllowance = topEdges.length > 0 ? Math.max(0, nodeExpectedTop - Math.min(...topEdges)) : 0;
  const measuredBottomAllowance =
    bottomEdges.length > 0 ? Math.max(0, Math.max(...bottomEdges) - nodeExpectedBottom) : 0;

  const fallbackInline =
    target.carrier === 'inline'
      ? target.imageMode
        ? estimateInlineImageToolVerticalAllowances(target.imageMode)
        : { topPx: 0, bottomPx: DEFAULT_VIDEO_INLINE_BOTTOM_ALLOWANCE_PX }
      : {
          topPx: DEFAULT_DOWNSTREAM_TOP_ALLOWANCE_PX,
          bottomPx: DEFAULT_DOWNSTREAM_BOTTOM_ALLOWANCE_PX,
        };

  const hasMeasuredTop = Boolean(topBarRect);
  const hasMeasuredBottom = Boolean(bottomPanelRect || videoBarRect || configPanelRect);
  const topAllowancePx =
    target.carrier === 'inline'
      ? hasMeasuredTop
        ? Math.max(measuredTopAllowance, target.topAllowancePx ?? 0)
        : hasMeasuredBottom
          ? Math.max(measuredTopAllowance, target.topAllowancePx ?? DEFAULT_HEADER_CLEARANCE_PX)
          : Math.max(measuredTopAllowance, target.topAllowancePx ?? fallbackInline.topPx)
      : Math.max(measuredTopAllowance, target.topAllowancePx ?? fallbackInline.topPx);
  const bottomAllowancePx =
    target.carrier === 'inline'
      ? hasMeasuredBottom || hasMeasuredTop
        ? Math.max(measuredBottomAllowance, target.bottomAllowancePx ?? 0)
        : Math.max(measuredBottomAllowance, target.bottomAllowancePx ?? fallbackInline.bottomPx)
      : hasMeasuredBottom
        ? Math.max(measuredBottomAllowance, target.bottomAllowancePx ?? 0)
        : Math.max(measuredBottomAllowance, target.bottomAllowancePx ?? fallbackInline.bottomPx);

  const panelWidthPx = Math.max(
    target.panelWidthPx ?? 0,
    topBarRect?.width ?? 0,
    bottomPanelRect?.width ?? 0,
    videoBarRect?.width ?? 0,
    configPanelRect?.width ?? 0,
  );

  const plan = planToolViewportPan({
    nodeBounds: effectiveNodeBounds,
    viewport,
    containerWidth: containerRect.width,
    containerHeight: containerRect.height,
    topAllowancePx,
    bottomAllowancePx,
    panelWidthPx,
    preferBottomVisible: target.carrier === 'downstream' || Boolean(configPanelRect),
    safeBottomPx:
      target.carrier === 'inline' || target.carrier === 'downstream' || Boolean(configPanelRect)
        ? DEFAULT_SAFE_BOTTOM_INLINE_PX
        : DEFAULT_SAFE_BOTTOM_DOCK_PX,
  });

  if (!plan.pan) return false;
  setViewport(plan.viewport, { duration: prefersReducedMotion() ? 0 : plan.duration });
  return true;
}
