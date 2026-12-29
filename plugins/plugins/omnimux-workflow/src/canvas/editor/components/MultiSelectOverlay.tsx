import React, { memo, useMemo, type RefObject } from 'react';
import { useReactFlow, useStore, type Edge } from '@xyflow/react';
import type { CanvasNode } from '../utils/canvasInputMutationGateway';
import {
  withAbsolutePositions,
  type MultiSelectDropCompatibility,
  type MultiSelectDropTargetHit,
} from '../utils/planMultiSelectDragConnect';
import type { MultiSelectFanInTargetKind } from '../utils/planMultiSelectActions';
import { calculateGroupBounds } from '../utils/nodeVisualMath';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import MultiSelectOutputHandle from './MultiSelectOutputHandle';

export interface MultiSelectOverlayProps {
  containerRef: RefObject<HTMLDivElement | null>;
  selectedRegularNodes: CanvasNode[];
  allNodes: CanvasNode[];
  allEdges: Edge[];
  hiddenNodeIds: Set<string>;
  canAddToConversation: boolean;
  canSendToClip: boolean;
  showMergeVideos?: boolean;
  canMergeVideos?: boolean;
  showCompareVideos?: boolean;
  canCompareVideos?: boolean;
  showSlideshow?: boolean;
  canSlideshow?: boolean;
  showLipSync?: boolean;
  canLipSync?: boolean;
  onGroup: () => void;
  onCreateAsset: () => void;
  onLayout: (type: 'horizontal' | 'vertical' | 'grid') => void;
  onDuplicate: () => void;
  onAddToConversation: () => void;
  onSendToClip: () => void;
  onMergeVideos?: () => void;
  onCompareVideos?: () => void;
  onSlideshow?: () => void;
  onLipSync?: () => void;
  onSelectTarget: (targetKind: MultiSelectFanInTargetKind, targetPosition?: { x: number; y: number }) => void;
  onDropOnNode: (hit: MultiSelectDropTargetHit) => void;
  onHoverTargetChange: (
    target: { nodeId: string; compatibility: MultiSelectDropCompatibility } | null,
  ) => void;
}

/**
 * Isolates the `s.transform` viewport subscription to an overlay that ONLY mounts
 * when >= 2 regular nodes are selected, preventing root re-renders during normal panning.
 */
export const MultiSelectOverlay: React.FC<MultiSelectOverlayProps> = memo(({
  containerRef,
  selectedRegularNodes,
  allNodes,
  allEdges,
  hiddenNodeIds,
  canAddToConversation,
  canSendToClip,
  showMergeVideos = false,
  canMergeVideos = false,
  showCompareVideos = false,
  canCompareVideos = false,
  showSlideshow = false,
  canSlideshow = false,
  showLipSync = false,
  canLipSync = false,
  onGroup,
  onCreateAsset,
  onLayout,
  onDuplicate,
  onAddToConversation,
  onSendToClip,
  onMergeVideos,
  onCompareVideos,
  onSlideshow,
  onLipSync,
  onSelectTarget,
  onDropOnNode,
  onHoverTargetChange,
}) => {
  const reactFlowInstance = useReactFlow();
  const { screenToFlowPosition } = reactFlowInstance;
  const viewportTransform = useStore((s) => s.transform);

  const geometry = useMemo(() => {
    const flowNodesForBounds =
      typeof reactFlowInstance?.getNodes === 'function'
        ? reactFlowInstance.getNodes()
        : selectedRegularNodes;
    const absSelectedNodes = withAbsolutePositions(
      selectedRegularNodes,
      flowNodesForBounds as unknown as CanvasNode[],
    );
    const bounds = calculateGroupBounds(absSelectedNodes, 0);
    const flowCenterX = bounds.x + bounds.width / 2;
    const flowTopY = bounds.y;
    const flowRightX = bounds.x + bounds.width;
    const flowMidY = bounds.y + bounds.height / 2;
    const [rawVpx, rawVpy, rawZoom] = viewportTransform;
    const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const vpx = typeof rawVpx === 'number' && Number.isFinite(rawVpx) ? rawVpx : 0;
    const vpy = typeof rawVpy === 'number' && Number.isFinite(rawVpy) ? rawVpy : 0;

    const rawToolbarX = Math.round(vpx + flowCenterX * zoom);
    const rawToolbarY = Math.round(vpy + flowTopY * zoom);
    const rawHandleX = Math.round(vpx + flowRightX * zoom + 16);
    const rawHandleY = Math.round(vpy + flowMidY * zoom);
    const containerW = containerRef.current?.clientWidth ?? 0;
    const containerH = containerRef.current?.clientHeight ?? 0;
    const clampedToolbarX = containerW > 48
      ? Math.round(Math.min(Math.max(Math.min(280, containerW / 2), rawToolbarX), Math.max(containerW / 2, containerW - 280)))
      : rawToolbarX;
    const clampedToolbarY = containerH > 180
      ? Math.round(Math.min(Math.max(116, rawToolbarY), Math.max(116, containerH - 96)))
      : rawToolbarY;
    const clampedHandleX = containerW > 48
      ? Math.min(Math.max(24, rawHandleX), containerW - 28)
      : rawHandleX;
    const minHandleY = Math.max(132, clampedToolbarY + 28);
    const clampedHandleY = containerH > 180
      ? Math.min(Math.max(minHandleY, rawHandleY), Math.max(minHandleY, containerH - 56))
      : rawHandleY;

    return {
      toolbar: { x: clampedToolbarX, y: clampedToolbarY },
      handle: { x: clampedHandleX, y: clampedHandleY },
      viewport: { x: vpx, y: vpy, zoom },
    };
  }, [containerRef, reactFlowInstance, selectedRegularNodes, viewportTransform]);

  return (
    <>
      <FloatingSelectionToolbar
        visible
        selectedCount={selectedRegularNodes.length}
        position={geometry.toolbar}
        onGroup={onGroup}
        onCreateAsset={onCreateAsset}
        onLayout={onLayout}
        onDuplicate={onDuplicate}
        onAddToConversation={onAddToConversation}
        canAddToConversation={canAddToConversation}
        onSendToClip={onSendToClip}
        canSendToClip={canSendToClip}
        showMergeVideos={showMergeVideos}
        canMergeVideos={canMergeVideos}
        onMergeVideos={onMergeVideos}
        showCompareVideos={showCompareVideos}
        canCompareVideos={canCompareVideos}
        onCompareVideos={onCompareVideos}
        showSlideshow={showSlideshow}
        canSlideshow={canSlideshow}
        onSlideshow={onSlideshow}
        showLipSync={showLipSync}
        canLipSync={canLipSync}
        onLipSync={onLipSync}
      />
      <MultiSelectOutputHandle
        visible
        selectedNodes={selectedRegularNodes}
        allNodes={allNodes}
        allEdges={allEdges}
        hiddenNodeIds={hiddenNodeIds}
        position={geometry.handle}
        viewport={geometry.viewport}
        screenToFlowPosition={screenToFlowPosition}
        onSelectTarget={onSelectTarget}
        onDropOnNode={onDropOnNode}
        onHoverTargetChange={onHoverTargetChange}
      />
    </>
  );
});

MultiSelectOverlay.displayName = 'MultiSelectOverlay';
