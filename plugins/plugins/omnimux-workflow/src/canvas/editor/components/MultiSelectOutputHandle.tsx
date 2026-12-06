/**
 * MultiSelectOutputHandle — 多选包围盒右侧聚合 `+` 手柄（支持点击菜单 + 拖拽批量连线 / 空白建节点）。
 *
 * 交互规约（对齐 LibTV 交互链路，界面采用 OmniMux 原生中性配色体系）：
 * 1. 点击（位移 < 4px）：在旁侧打开 CanvasNodeActionMenu（按多选共同兼容类型启用/禁用）。
 * 2. 拖拽（位移 >= 4px）：每个已选节点的右侧输出端口同时引出平滑汇聚贝塞尔曲线至随指针移动的 `+` 徽章。
 * 3. 拖到已有节点松手：兼容/部分兼容时吸附并批量连线（单步撤销），全不兼容则拦截提示。
 * 4. 拖到空白画布松手：冻结汇聚预览线并在落点打开创建菜单，选定后在该位置建节点并一键串联。
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBezierPath, Position, type Edge } from '@xyflow/react';
import { Plus } from 'lucide-react';
import { useT } from '../../i18n';
import type { CanvasNode } from '../utils/canvasInputMutationGateway';
import {
  resolveMultiSelectFanInOptions,
  type MultiSelectFanInTargetKind,
} from '../utils/planMultiSelectActions.ts';
import {
  resolveMultiSelectDropSpawnPosition,
  resolveMultiSelectDropTarget,
  resolveSelectedRightHandleAnchors,
  type MultiSelectDropCompatibility,
  type MultiSelectDropTargetHit,
} from '../utils/planMultiSelectDragConnect.ts';
import CanvasNodeActionMenu, { type CanvasNodeActionMenuOption } from './CanvasNodeActionMenu';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';

export interface MultiSelectOutputHandleProps {
  visible: boolean;
  selectedNodes: readonly CanvasNode[];
  allNodes?: readonly CanvasNode[];
  allEdges?: readonly Edge[];
  hiddenNodeIds?: ReadonlySet<string>;
  position: { x: number; y: number };
  viewport?: { x: number; y: number; zoom: number };
  screenToFlowPosition?: (pos: { x: number; y: number }) => { x: number; y: number };
  onSelectTarget: (targetKind: MultiSelectFanInTargetKind, targetPosition?: { x: number; y: number }) => void;
  onDropOnNode?: (hit: MultiSelectDropTargetHit) => void;
  onHoverTargetChange?: (
    target: { nodeId: string; compatibility: MultiSelectDropCompatibility } | null,
  ) => void;
}

const DRAG_INTENT_THRESHOLD = 4;
// .wf-action-menu has content width 278px + 12px horizontal padding + 2px border = 292px rendered.
const ACTION_MENU_BORDER_BOX_EXTRA = 14;
const ACTION_MENU_RENDERED_WIDTH = 278 + ACTION_MENU_BORDER_BOX_EXTRA;
const ACTION_MENU_EDGE_PADDING = 12;

interface MenuState {
  open: boolean;
  mode: 'click' | 'drop';
  align: 'start' | 'end';
  x: number;
  y: number;
  dropFlowPos: { x: number; y: number } | null;
}

interface PreviewState {
  phase: 'dragging' | 'frozen';
  endpointFlow: { x: number; y: number };
  hit: MultiSelectDropTargetHit | null;
}

interface DragGestureState {
  pointerId: number;
  startX: number;
  startY: number;
  latestClientX: number;
  latestClientY: number;
  dragIntent: boolean;
  latestFlowPos: { x: number; y: number };
  latestHit: MultiSelectDropTargetHit | null;
}

const CLOSED_MENU_STATE: MenuState = {
  open: false,
  mode: 'click',
  align: 'start',
  x: 0,
  y: 0,
  dropFlowPos: null,
};

function resolveMenuPlacement(
  anchorLeft: number,
  anchorRight: number,
  anchorTop: number,
  horizontalGap: number,
): { align: 'start' | 'end'; x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const fitsRight = anchorRight + horizontalGap + ACTION_MENU_RENDERED_WIDTH + ACTION_MENU_EDGE_PADDING <= vw;
  if (fitsRight) {
    return { align: 'start', x: anchorRight + horizontalGap, y: anchorTop };
  }
  const fitsLeft = anchorLeft - horizontalGap - ACTION_MENU_RENDERED_WIDTH >= ACTION_MENU_EDGE_PADDING;
  return fitsLeft
    ? { align: 'end', x: anchorLeft - horizontalGap - ACTION_MENU_BORDER_BOX_EXTRA, y: anchorTop }
    : { align: 'start', x: anchorRight + horizontalGap, y: anchorTop };
}

function pointerIdOf(event: { pointerId?: number }): number {
  return typeof event.pointerId === 'number' && Number.isFinite(event.pointerId) ? event.pointerId : 0;
}

export const MultiSelectOutputHandle: React.FC<MultiSelectOutputHandleProps> = memo(({
  visible,
  selectedNodes,
  allNodes,
  allEdges,
  hiddenNodeIds,
  position,
  viewport = { x: 0, y: 0, zoom: 1 },
  screenToFlowPosition,
  onSelectTarget,
  onDropOnNode,
  onHoverTargetChange,
}) => {
  const t = useT();
  const handleBtnRef = useRef<HTMLButtonElement | null>(null);
  const [menuState, setMenuState] = useState<MenuState>(CLOSED_MENU_STATE);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const gestureRef = useRef<DragGestureState | null>(null);
  const suppressNextClickRef = useRef(false);
  const clickResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const cleanupTrailingClickRef = useRef<(() => void) | null>(null);
  const lastHoverNotifiedRef = useRef<{ nodeId: string; compatibility: MultiSelectDropCompatibility } | null>(null);

  const connectableSelectedNodes = useMemo(
    () => selectedNodes.filter((n) => n.type !== 'group' && n.type !== 'comfy-page'),
    [selectedNodes],
  );
  const liveNodes = useMemo(
    () => (allNodes && allNodes.length > 0 ? allNodes : connectableSelectedNodes),
    [allNodes, connectableSelectedNodes],
  );
  const liveEdges = useMemo(() => allEdges ?? [], [allEdges]);

  const latestPropsRef = useRef({
    selectedNodes: connectableSelectedNodes,
    liveNodes,
    liveEdges,
    hiddenNodeIds,
    viewport,
    screenToFlowPosition,
    onDropOnNode,
    onHoverTargetChange,
  });
  latestPropsRef.current = {
    selectedNodes: connectableSelectedNodes,
    liveNodes,
    liveEdges,
    hiddenNodeIds,
    viewport,
    screenToFlowPosition,
    onDropOnNode,
    onHoverTargetChange,
  };

  const emitHoverTarget = useCallback(
    (hit: MultiSelectDropTargetHit | null) => {
      const next = hit ? { nodeId: hit.nodeId, compatibility: hit.compatibility } : null;
      const prev = lastHoverNotifiedRef.current;
      if (prev?.nodeId === next?.nodeId && prev?.compatibility === next?.compatibility) {
        return;
      }
      lastHoverNotifiedRef.current = next;
      latestPropsRef.current.onHoverTargetChange?.(next);
    },
    [],
  );

  const resolveFlowPoint = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const props = latestPropsRef.current;
    if (typeof props.screenToFlowPosition === 'function') {
      return props.screenToFlowPosition({ x: clientX, y: clientY });
    }
    const containerEl = handleBtnRef.current?.closest('.wf-canvas-editor') ?? handleBtnRef.current?.parentElement;
    const rect = containerEl?.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const zoom = props.viewport.zoom > 0 ? props.viewport.zoom : 1;
    return {
      x: (clientX - rect.left - props.viewport.x) / zoom,
      y: (clientY - rect.top - props.viewport.y) / zoom,
    };
  }, []);

  const toContainerPx = useCallback(
    (flowPoint: { x: number; y: number }): { x: number; y: number } => {
      const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
      return {
        x: viewport.x + flowPoint.x * zoom,
        y: viewport.y + flowPoint.y * zoom,
      };
    },
    [viewport.x, viewport.y, viewport.zoom],
  );

  const cleanupWindowListeners = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
  }, []);

  const scheduleClickReset = useCallback(() => {
    suppressNextClickRef.current = true;
    cleanupTrailingClickRef.current?.();
    if (clickResetTimerRef.current !== null) {
      clearTimeout(clickResetTimerRef.current);
    }

    // Chromium fires a synthetic click on the lowest common ancestor (.wf-canvas-editor)
    // whenever pointerdown lands on '+' and pointerup lands on ReactFlow pane/nodes.
    const swallowTrailingClick = (clickEvent: MouseEvent) => {
      const target = clickEvent.target as Element | null;
      if (!target) return;
      if (target.closest?.('.wf-action-menu')) return;
      const isHandleOrBackdrop =
        target === handleBtnRef.current
        || handleBtnRef.current?.contains(target)
        || target.classList?.contains('wf-canvas-editor')
        || target.classList?.contains('react-flow__pane')
        || Boolean(target.closest?.('.react-flow__pane'));
      if (isHandleOrBackdrop) {
        clickEvent.stopPropagation();
        clickEvent.preventDefault();
      }
    };
    window.addEventListener('click', swallowTrailingClick, true);
    const removeTrailingGuard = () => {
      window.removeEventListener('click', swallowTrailingClick, true);
      cleanupTrailingClickRef.current = null;
    };
    cleanupTrailingClickRef.current = removeTrailingGuard;

    clickResetTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = false;
      removeTrailingGuard();
      clickResetTimerRef.current = null;
    }, 0);
  }, []);

  const cleanupEscapeTrailingRef = useRef<(() => void) | null>(null);

  const armPostEscapePointerGuard = useCallback((pointerId: number) => {
    cleanupEscapeTrailingRef.current?.();
    const onReleaseAfterCancel = (upEvent: PointerEvent) => {
      if (pointerIdOf(upEvent) !== pointerId) return;
      cleanupEscapeTrailingRef.current?.();
      scheduleClickReset();
    };
    window.addEventListener('pointerup', onReleaseAfterCancel, true);
    window.addEventListener('pointercancel', onReleaseAfterCancel, true);
    const safetyTimer = setTimeout(() => {
      cleanupEscapeTrailingRef.current?.();
    }, 5000);
    cleanupEscapeTrailingRef.current = () => {
      window.removeEventListener('pointerup', onReleaseAfterCancel, true);
      window.removeEventListener('pointercancel', onReleaseAfterCancel, true);
      clearTimeout(safetyTimer);
      cleanupEscapeTrailingRef.current = null;
    };
  }, [scheduleClickReset]);

  const cancelActiveGesture = useCallback(() => {
    const active = gestureRef.current;
    cleanupWindowListeners();
    gestureRef.current = null;
    if (active) {
      armPostEscapePointerGuard(active.pointerId);
    }
    setPreview((prev) => (prev?.phase === 'dragging' ? null : prev));
    emitHoverTarget(null);
  }, [armPostEscapePointerGuard, cleanupWindowListeners, emitHoverTarget]);

  useEffect(() => {
    if (!visible || connectableSelectedNodes.length < 2) {
      cleanupWindowListeners();
      cleanupEscapeTrailingRef.current?.();
      gestureRef.current = null;
      setMenuState(CLOSED_MENU_STATE);
      setPreview(null);
      emitHoverTarget(null);
    }
  }, [visible, connectableSelectedNodes.length, cleanupWindowListeners, emitHoverTarget]);

  useEffect(() => {
    return () => {
      cleanupWindowListeners();
      cleanupEscapeTrailingRef.current?.();
      cleanupTrailingClickRef.current?.();
      if (clickResetTimerRef.current !== null) {
        clearTimeout(clickResetTimerRef.current);
        clickResetTimerRef.current = null;
      }
      if (lastHoverNotifiedRef.current !== null) {
        lastHoverNotifiedRef.current = null;
        latestPropsRef.current.onHoverTargetChange?.(null);
      }
    };
  }, [cleanupWindowListeners]);

  const fanInOptions = useMemo<CanvasNodeActionMenuOption[]>(() => {
    if (!visible || connectableSelectedNodes.length < 2) return [];
    return resolveMultiSelectFanInOptions(connectableSelectedNodes).map((opt) => ({
      key: opt.key,
      label: t(opt.labelKey as any),
      description: opt.disabled ? t('multiSelect.fanIn.incompatible') : t(opt.descKey as any),
      icon: opt.icon,
      disabled: opt.disabled,
    }));
  }, [connectableSelectedNodes, t, visible]);

  const menuTitle = useMemo(() => {
    const count = connectableSelectedNodes.length;
    return t('multiSelect.fanIn.titleWithCount').replace('{count}', String(count));
  }, [connectableSelectedNodes.length, t]);

  const openClickMenuFromButton = useCallback((btn: HTMLElement | null) => {
    const rect = btn?.getBoundingClientRect?.();
    const placement = rect
      ? resolveMenuPlacement(rect.left, rect.right, rect.top - 12, 8)
      : resolveMenuPlacement(position.x - 14, position.x + 14, position.y - 12, 8);
    setPreview(null);
    setMenuState((prev) => {
      if (prev.open && prev.mode === 'click') {
        return CLOSED_MENU_STATE;
      }
      return {
        open: true,
        mode: 'click',
        align: placement.align,
        x: placement.x,
        y: placement.y,
        dropFlowPos: null,
      };
    });
  }, [position.x, position.y]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      stopToolbarNativeEvent(event);
      event.preventDefault();
      if (!visible || connectableSelectedNodes.length < 2) return;

      cleanupWindowListeners();
      cleanupEscapeTrailingRef.current?.();
      const pid = pointerIdOf(event);
      const startFlow = resolveFlowPoint(event.clientX, event.clientY);

      gestureRef.current = {
        pointerId: pid,
        startX: event.clientX,
        startY: event.clientY,
        latestClientX: event.clientX,
        latestClientY: event.clientY,
        dragIntent: false,
        latestFlowPos: startFlow,
        latestHit: null,
      };

      const onWindowPointerMove = (moveEvent: PointerEvent) => {
        const active = gestureRef.current;
        if (!active || pointerIdOf(moveEvent) !== active.pointerId) return;

        const dist = Math.hypot(moveEvent.clientX - active.startX, moveEvent.clientY - active.startY);
        if (!active.dragIntent && dist < DRAG_INTENT_THRESHOLD) {
          return;
        }

        if (!active.dragIntent) {
          active.dragIntent = true;
          setMenuState(CLOSED_MENU_STATE);
        }

        const props = latestPropsRef.current;
        const cursorFlowPos = resolveFlowPoint(moveEvent.clientX, moveEvent.clientY);
        const hit = resolveMultiSelectDropTarget({
          cursorFlowPos,
          selectedNodes: props.selectedNodes,
          allNodes: props.liveNodes,
          allEdges: props.liveEdges,
          hiddenNodeIds: props.hiddenNodeIds,
        });

        active.latestClientX = moveEvent.clientX;
        active.latestClientY = moveEvent.clientY;
        active.latestFlowPos = cursorFlowPos;
        active.latestHit = hit;

        const endpointFlow = hit && hit.compatibility !== 'invalid' ? hit.snapPoint : cursorFlowPos;
        setPreview({ phase: 'dragging', endpointFlow, hit });
        emitHoverTarget(hit);
      };

      const onWindowPointerUp = (upEvent: PointerEvent) => {
        const active = gestureRef.current;
        if (!active || pointerIdOf(upEvent) !== active.pointerId) return;

        cleanupWindowListeners();
        gestureRef.current = null;
        scheduleClickReset();
        emitHoverTarget(null);

        if (!active.dragIntent) {
          openClickMenuFromButton(handleBtnRef.current);
          return;
        }

        const props = latestPropsRef.current;
        const hasUpCoords =
          Number.isFinite(upEvent.clientX)
          && Number.isFinite(upEvent.clientY)
          && (upEvent.clientX !== 0 || upEvent.clientY !== 0);
        const dropFlowPos = hasUpCoords
          ? resolveFlowPoint(upEvent.clientX, upEvent.clientY)
          : active.latestFlowPos;
        const finalHit = hasUpCoords
          ? resolveMultiSelectDropTarget({
              cursorFlowPos: dropFlowPos,
              selectedNodes: props.selectedNodes,
              allNodes: props.liveNodes,
              allEdges: props.liveEdges,
              hiddenNodeIds: props.hiddenNodeIds,
            })
          : (resolveMultiSelectDropTarget({
              cursorFlowPos: dropFlowPos,
              selectedNodes: props.selectedNodes,
              allNodes: props.liveNodes,
              allEdges: props.liveEdges,
              hiddenNodeIds: props.hiddenNodeIds,
            }) ?? active.latestHit);

        if (finalHit) {
          setPreview(null);
          setMenuState(CLOSED_MENU_STATE);
          props.onDropOnNode?.(finalHit);
          return;
        }

        const clientX = hasUpCoords ? upEvent.clientX : active.latestClientX;
        const clientY = hasUpCoords ? upEvent.clientY : active.latestClientY;
        const dropPlacement = resolveMenuPlacement(clientX, clientX, clientY - 12, 18);
        setPreview({ phase: 'frozen', endpointFlow: dropFlowPos, hit: null });
        setMenuState({
          open: true,
          mode: 'drop',
          align: dropPlacement.align,
          x: dropPlacement.x,
          y: dropPlacement.y,
          dropFlowPos,
        });
      };

      const onWindowPointerCancel = (cancelEvent: PointerEvent) => {
        const active = gestureRef.current;
        if (!active || pointerIdOf(cancelEvent) !== active.pointerId) return;
        cancelActiveGesture();
      };

      const onWindowKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        if (gestureRef.current?.dragIntent) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          keyEvent.stopImmediatePropagation?.();
        }
        cancelActiveGesture();
      };

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      window.addEventListener('pointercancel', onWindowPointerCancel);
      window.addEventListener('keydown', onWindowKeyDown, true);

      cleanupListenersRef.current = () => {
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerup', onWindowPointerUp);
        window.removeEventListener('pointercancel', onWindowPointerCancel);
        window.removeEventListener('keydown', onWindowKeyDown, true);
      };
    },
    [
      visible,
      connectableSelectedNodes.length,
      cleanupWindowListeners,
      resolveFlowPoint,
      emitHoverTarget,
      scheduleClickReset,
      openClickMenuFromButton,
      cancelActiveGesture,
    ],
  );

  const previewRender = useMemo(() => {
    if (!preview || !visible || connectableSelectedNodes.length < 2) return null;
    const anchors = resolveSelectedRightHandleAnchors(connectableSelectedNodes, liveNodes);
    const targetPx = toContainerPx(preview.endpointFlow);
    const paths = anchors.map((anchor) => {
      const sourcePx = toContainerPx({ x: anchor.x, y: anchor.y });
      const [d] = getBezierPath({
        sourceX: sourcePx.x,
        sourceY: sourcePx.y,
        sourcePosition: Position.Right,
        targetX: targetPx.x,
        targetY: targetPx.y,
        targetPosition: Position.Left,
      });
      return { nodeId: anchor.nodeId, d };
    });
    return {
      targetPx,
      paths,
      compatibility: preview.hit?.compatibility ?? null,
    };
  }, [preview, visible, connectableSelectedNodes, liveNodes, toContainerPx]);

  if (!visible || connectableSelectedNodes.length < 2) return null;

  const isHandleHiddenForPreview = preview !== null;
  const pathStateClass = previewRender?.compatibility === 'invalid'
    ? ' wf-multi-connect-preview__path--invalid'
    : previewRender?.compatibility
      ? ' wf-multi-connect-preview__path--valid'
      : '';
  const endpointStateClass = previewRender?.compatibility === 'invalid'
    ? ' wf-multi-connect-endpoint--invalid'
    : previewRender?.compatibility
      ? ' wf-multi-connect-endpoint--valid'
      : '';

  return (
    <>
      {previewRender ? (
        <>
          <svg
            data-testid="wf-multi-connect-preview"
            className="wf-multi-connect-preview"
            aria-hidden="true"
          >
            {previewRender.paths.map((item) => (
              <path
                key={item.nodeId}
                data-source-id={item.nodeId}
                className={`wf-multi-connect-preview__path${pathStateClass}`}
                d={item.d}
              />
            ))}
          </svg>
          <div
            data-testid="wf-multi-connect-endpoint"
            className={`wf-multi-connect-endpoint${endpointStateClass}`}
            style={{
              left: `${previewRender.targetPx.x}px`,
              top: `${previewRender.targetPx.y}px`,
            }}
            aria-hidden="true"
          >
            <Plus size={15} strokeWidth={2.25} />
          </div>
        </>
      ) : null}

      <button
        ref={handleBtnRef}
        type="button"
        data-testid="wf-multi-select-output-handle"
        className={`wf-multi-select-handle nodrag nopan${isHandleHiddenForPreview ? ' wf-multi-select-handle--dragging' : ''}`}
        style={{ left: `${position.x}px`, top: `${position.y}px` }}
        title={t('multiSelect.fanIn.trigger')}
        aria-label={t('multiSelect.fanIn.trigger')}
        aria-expanded={menuState.open}
        onPointerDown={handlePointerDown}
        onMouseDown={stopToolbarNativeEvent}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
          }
          openClickMenuFromButton(e.currentTarget);
        }}
      >
        <Plus size={15} strokeWidth={2.25} />
      </button>

      <CanvasNodeActionMenu
        visible={menuState.open}
        x={menuState.x}
        y={menuState.y}
        align={menuState.align}
        title={menuTitle}
        options={fanInOptions}
        anchorRef={menuState.mode === 'click' ? handleBtnRef : undefined}
        onSelect={(key) => {
          const targetKind = key as MultiSelectFanInTargetKind;
          const targetPosition =
            menuState.mode === 'drop' && menuState.dropFlowPos
              ? resolveMultiSelectDropSpawnPosition({
                  dropFlowPos: menuState.dropFlowPos,
                  targetKind,
                })
              : undefined;
          setMenuState(CLOSED_MENU_STATE);
          setPreview(null);
          onSelectTarget(targetKind, targetPosition);
        }}
        onClose={() => {
          setMenuState(CLOSED_MENU_STATE);
          setPreview(null);
        }}
      />
    </>
  );
});

MultiSelectOutputHandle.displayName = 'MultiSelectOutputHandle';
export default MultiSelectOutputHandle;
