/**
 * In-island clipboard + selection mutations (Gxgen pattern: ref, not the
 * system clipboard). Extracted from CanvasEditor so the ReactFlow shell
 * does not own copy/paste/delete/select-all mechanics.
 */
import { useCallback, useRef, type MutableRefObject } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useCanvasStore } from '../../store/canvasStore';
import { copyNodesToClipboard, pasteFromClipboard, type ClipboardData } from '../utils/clipboardUtils';
import {
  collectVisibleSelectedGraphIds,
  planCanvasSelectionDeletion,
  type PendingGroupDelete,
} from '../utils/nodeVisualMath';

export interface CanvasClipboard {
  clipboardRef: MutableRefObject<ClipboardData>;
  clipboardTokenRef: MutableRefObject<string | null>;
  hasClipboard: boolean;
  copySelectedNodes: () => boolean;
  pasteNodes: (targetPosition?: { x: number; y: number }) => void;
  duplicateSelectedNodes: () => void;
  deleteSelectedNodes: () => void;
  selectAllNodes: () => void;
  clearSelection: () => void;
}

export function useCanvasClipboard(
  setNodes: (updater: (current: ReturnType<typeof useCanvasStore.getState>['nodes']) => ReturnType<typeof useCanvasStore.getState>['nodes']) => void,
  setSelectedElement: (type: 'none' | 'node', id: string | null) => void,
  onConfirmGroupDelete?: (plan: PendingGroupDelete) => void,
): CanvasClipboard {
  const clipboardRef = useRef<ClipboardData>({ nodes: [], edges: [] });
  const clipboardTokenRef = useRef<string | null>(null);
  const lastPastePositionRef = useRef<{ x: number; y: number } | null>(null);
  const hasClipboard = clipboardRef.current.nodes.length > 0;

  const copySelectedNodes = useCallback(() => {
    const state = useCanvasStore.getState();
    const { visibleNodes, visibleEdges } = collectVisibleSelectedGraphIds(state.nodes, state.edges);
    const clipboard = copyNodesToClipboard(visibleNodes, visibleEdges);
    if (clipboard.nodes.length > 0) {
      clipboardRef.current = clipboard;
      clipboardTokenRef.current = uuidv4();
      lastPastePositionRef.current = null;
      return true;
    }
    return false;
  }, []);

  const pasteNodes = useCallback((targetPosition?: { x: number; y: number }) => {
    const result = pasteFromClipboard(
      clipboardRef.current,
      targetPosition,
      lastPastePositionRef.current,
    );
    if (!result) return;
    lastPastePositionRef.current = result.newPastePosition;
    const state = useCanvasStore.getState();
    state.applyCanvasInputMutation({
      addNodes: result.nodes,
      addEdges: result.edges,
      nodePatches: state.nodes.map((node) => ({
        nodeId: node.id,
        data: {},
        node: { selected: false },
      })),
    }, { undoStep: true });
  }, []);

  const duplicateSelectedNodes = useCallback(() => {
    if (!copySelectedNodes()) return;
    pasteNodes();
  }, [copySelectedNodes, pasteNodes]);

  const deleteSelectedNodes = useCallback(() => {
    const state = useCanvasStore.getState();
    const plan = planCanvasSelectionDeletion(state.nodes, state.edges);
    if (plan.removeNodeIds.length === 0 && plan.removeEdgeIds.length === 0) return;
    if (plan.pendingGroupDelete && onConfirmGroupDelete) {
      onConfirmGroupDelete(plan.pendingGroupDelete);
      return;
    }
    state.applyCanvasInputMutation(
      { removeNodeIds: plan.removeNodeIds, removeEdgeIds: plan.removeEdgeIds },
      { undoStep: true },
    );
  }, [onConfirmGroupDelete]);

  const selectAllNodes = useCallback(() => {
    setNodes((current) => current.map((node) => ({ ...node, selected: true })));
  }, [setNodes]);

  const clearSelection = useCallback(() => {
    setNodes((current) => current.map((node) => ({ ...node, selected: false })));
    const state = useCanvasStore.getState();
    const edgeDeselects = state.edges
      .filter((edge) => edge.selected)
      .map((edge) => ({ id: edge.id, type: 'select' as const, selected: false }));
    if (edgeDeselects.length > 0) {
      state.onEdgesChange(edgeDeselects);
    }
    setSelectedElement('none', null);
  }, [setNodes, setSelectedElement]);

  return {
    clipboardRef,
    clipboardTokenRef,
    hasClipboard,
    copySelectedNodes,
    pasteNodes,
    duplicateSelectedNodes,
    deleteSelectedNodes,
    selectAllNodes,
    clearSelection,
  };
}
