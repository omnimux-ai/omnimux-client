/**
 * HeaderControls.tsx — Top-right capsule control bar for OmniMux Workflow Canvas.
 *
 * Provides streamlined viewport, layout, and execution operations aligned with modern
 * AI canvas experiences (Integrated Run All CTA, FitView, Zoom In/Out, Align Grid,
 * Minimap Popover toggle, and Split Layout mode dropdown).
 *
 * Like Toolbar, this component is a ReactFlow sibling: root must include
 * .nodrag .nopan and stop native pointer/mouse events.
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  useReactFlow,
  useStore,
  type ReactFlowState,
} from '@xyflow/react';
import {
  Maximize,
  Minus,
  Plus,
  LayoutGrid,
  Map,
  SplitSquareVertical,
  Play,
  Pause,
  X,
  RotateCcw,
  Undo2,
  Redo2,
  ListOrdered,
  Eye,
  EyeOff,
  Check,
  Grid,
} from 'lucide-react';
import { useExecutionStore, type ExecutionUiStatus } from '../../store/executionStore';
import { useT, type DictKey } from '../../i18n';
import { CustomDropdown, type DropdownMenuItem } from '../../ui';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';

export type SplitLayoutMode = 'split-left' | 'split-right' | 'canvas-only' | 'chat-only';

export interface HeaderControlsProps {
  isMinimapOpen: boolean;
  onToggleMinimap: () => void;
  onAlignGrid?: () => void;
  edgesHidden?: boolean;
  onToggleEdgesHidden?: () => void;
  snapToGrid?: boolean;
  onToggleSnapToGrid?: () => void;
  layoutMode?: SplitLayoutMode;
  onLayoutModeChange?: (mode: SplitLayoutMode) => void;
  onPauseExecution?: () => void;
  onResumeExecution?: () => void;
  onCancelExecution?: () => void;
  onResetExecution?: () => void;
  /** 执行队列面板是否展开（Issue 3625）。 */
  isQueueOpen?: boolean;
  onToggleQueue?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

const STATUS_LABEL_KEYS: Record<ExecutionUiStatus, DictKey> = {
  idle: 'exec.status.idle',
  pending: 'exec.status.pending',
  running: 'exec.status.running',
  paused: 'exec.status.paused',
  completed: 'exec.status.completed',
  error: 'exec.status.error',
  cancelled: 'exec.status.cancelled',
};

const zoomSelector = (s: ReactFlowState) => Math.round(s.transform[2] * 100);
const clampZoomPercent = (rawPercent: number): number => Math.min(200, Math.max(25, Math.round(rawPercent)));

const HeaderControls: React.FC<HeaderControlsProps> = ({
  isMinimapOpen,
  onToggleMinimap,
  onAlignGrid,
  edgesHidden = false,
  onToggleEdgesHidden,
  snapToGrid = false,
  onToggleSnapToGrid,
  layoutMode = 'split-left',
  onLayoutModeChange,
  onPauseExecution,
  onResumeExecution,
  onCancelExecution,
  onResetExecution,
  isQueueOpen = false,
  onToggleQueue,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}) => {
  const t = useT();
  const prefersReducedMotion = usePrefersReducedMotion();
  const { zoomIn, zoomOut, fitView, zoomTo } = useReactFlow();
  const zoomPercent = useStore(zoomSelector);
  const [isZoomPopoverOpen, setIsZoomPopoverOpen] = useState(false);
  const [zoomInput, setZoomInput] = useState(() => String(zoomPercent));
  const zoomPopoverWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isZoomPopoverOpen) {
      setZoomInput(String(zoomPercent));
    }
  }, [isZoomPopoverOpen, zoomPercent]);

  useCanvasDismissLayer({
    open: isZoomPopoverOpen,
    containsTarget: (target) => Boolean(zoomPopoverWrapRef.current?.contains(target)),
    onDismiss: () => setIsZoomPopoverOpen(false),
  });

  const status = useExecutionStore((state) => state.status);
  const progress = useExecutionStore((state) => state.progress);
  const error = useExecutionStore((state) => state.error);

  const busy = status === 'pending' || status === 'running';
  const paused = status === 'paused';
  const terminal = status === 'completed' || status === 'error' || status === 'cancelled';
  const hasProgress = progress.total > 0;

  const handleFitView = useCallback(() => {
    fitView({ duration: prefersReducedMotion ? 0 : 250, padding: 0.1 });
  }, [fitView, prefersReducedMotion]);

  const handleZoomIn = useCallback(() => {
    zoomIn({ duration: prefersReducedMotion ? 0 : 150 });
  }, [zoomIn, prefersReducedMotion]);

  const handleZoomOut = useCallback(() => {
    zoomOut({ duration: prefersReducedMotion ? 0 : 150 });
  }, [zoomOut, prefersReducedMotion]);

  const applyZoomPercent = useCallback(
    (rawPercent: number) => {
      const clamped = clampZoomPercent(rawPercent);
      zoomTo(clamped / 100, { duration: prefersReducedMotion ? 0 : 150 });
      setZoomInput(String(clamped));
      setIsZoomPopoverOpen(false);
    },
    [prefersReducedMotion, zoomTo],
  );

  const commitZoomInput = useCallback(() => {
    const trimmed = zoomInput.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      applyZoomPercent(parsed);
    }
  }, [applyZoomPercent, zoomInput]);

  const layoutMenuItems: DropdownMenuItem[] = [
    {
      key: 'split-left',
      label: t('header.splitLeft'),
      onClick: () => onLayoutModeChange?.('split-left'),
    },
    {
      key: 'split-right',
      label: t('header.splitRight'),
      onClick: () => onLayoutModeChange?.('split-right'),
    },
    {
      key: 'canvas-only',
      label: t('header.canvasOnly'),
      onClick: () => onLayoutModeChange?.('canvas-only'),
    },
    {
      key: 'chat-only',
      label: t('header.chatOnly'),
      onClick: () => onLayoutModeChange?.('chat-only'),
    },
  ];

  return (
    <div
      className="wf-header-controls nodrag nopan"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
    >
      {/* 1. 执行控制（闲态不提供全画布一键运行；仅在执行中或终态时展示状态胶囊） */}
      {(busy || paused || (terminal && onResetExecution)) && (
        <div
          className={`wf-header-capsule wf-header-capsule--exec ${
            busy || paused ? 'wf-header-capsule--busy' : 'wf-header-capsule--terminal'
          }`}
        >
          {busy || paused ? (
            <>
              <span className={`wf-header-capsule__status-pill wf-header-capsule__status-pill--${status}`}>
                {t(STATUS_LABEL_KEYS[status])}
                {hasProgress && ` (${progress.completed}/${progress.total})`}
              </span>

              {busy ? (
                <button
                  type="button"
                  className="wf-header-capsule__btn"
                  onClick={onPauseExecution}
                  title={t('exec.pauseTitle')}
                >
                  <Pause size={14} />
                </button>
              ) : (
                <button
                  type="button"
                  className="wf-header-capsule__btn wf-header-capsule__btn--active"
                  onClick={onResumeExecution}
                  title={t('exec.resumeTitle')}
                >
                  <Play size={14} />
                </button>
              )}

              <button
                type="button"
                className="wf-header-capsule__btn wf-header-capsule__btn--danger"
                onClick={onCancelExecution}
                title={t('exec.cancelTitle')}
              >
                <X size={14} />
              </button>
            </>
          ) : (
            <span className={`wf-header-capsule__status-pill wf-header-capsule__status-pill--${status}`}>
              {t(STATUS_LABEL_KEYS[status])}
            </span>
          )}

          {terminal && onResetExecution && (
            <button
              type="button"
              className="wf-header-capsule__btn"
              onClick={onResetExecution}
              title={t('exec.resetTitle')}
            >
              <RotateCcw size={14} />
            </button>
          )}
        </div>
      )}

      {/* 2. 视口与缩放胶囊 */}
      <div className="wf-header-capsule">
        {onUndo && onRedo && (
          <>
            <button
              type="button"
              className="wf-header-capsule__btn"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label={t('toolbar.undo')}
              title={t('toolbar.undoTitle')}
            >
              <Undo2 size={15} />
            </button>

            <button
              type="button"
              className="wf-header-capsule__btn"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label={t('toolbar.redo')}
              title={t('toolbar.redoTitle')}
            >
              <Redo2 size={15} />
            </button>

            <div className="wf-header-capsule__divider" />
          </>
        )}

        <button
          type="button"
          className="wf-header-capsule__btn"
          onClick={handleFitView}
          title={t('header.fitView')}
        >
          <Maximize size={15} />
        </button>

        <div className="wf-header-capsule__divider" />

        <button
          type="button"
          className="wf-header-capsule__btn"
          onClick={handleZoomOut}
          title={t('header.zoomOut')}
        >
          <Minus size={15} />
        </button>

        <div className="wf-header-capsule__zoom-wrap" ref={zoomPopoverWrapRef}>
          <button
            type="button"
            data-testid="wf-zoom-trigger"
            className={`wf-header-capsule__zoom-text ${isZoomPopoverOpen ? 'wf-header-capsule__zoom-text--open' : ''}`}
            onClick={() => setIsZoomPopoverOpen((prev) => !prev)}
            title={t('header.zoomPresets')}
            aria-expanded={isZoomPopoverOpen}
          >
            {zoomPercent}%
          </button>

          {isZoomPopoverOpen && (
            <div
              className="wf-zoom-popover"
              role="dialog"
              aria-label={t('header.zoomPresets')}
            >
              <div className="wf-zoom-popover__input-wrap">
                <input
                  type="number"
                  min={25}
                  max={200}
                  step={5}
                  data-testid="wf-zoom-input"
                  className="wf-zoom-popover__input"
                  aria-label={t('header.zoomInputLabel')}
                  value={zoomInput}
                  onChange={(e) => setZoomInput(e.target.value)}
                  onBlur={() => {
                    const trimmed = zoomInput.trim();
                    if (!trimmed) {
                      setZoomInput(String(zoomPercent));
                      return;
                    }
                    const parsed = Number(trimmed);
                    if (Number.isFinite(parsed)) {
                      const clamped = clampZoomPercent(parsed);
                      if (clamped !== zoomPercent) {
                        zoomTo(clamped / 100, { duration: prefersReducedMotion ? 0 : 150 });
                      }
                      setZoomInput(String(clamped));
                    } else {
                      setZoomInput(String(zoomPercent));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitZoomInput();
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      setIsZoomPopoverOpen(false);
                    }
                  }}
                />
                <span className="wf-zoom-popover__unit" aria-hidden="true">%</span>
              </div>

              <div className="wf-zoom-popover__actions">
                <button
                  type="button"
                  className="wf-zoom-popover__item"
                  onClick={handleZoomIn}
                >
                  <span>{t('header.zoomIn')}</span>
                  <span className="wf-zoom-popover__kbd">⌘ +</span>
                </button>
                <button
                  type="button"
                  className="wf-zoom-popover__item"
                  onClick={handleZoomOut}
                >
                  <span>{t('header.zoomOut')}</span>
                  <span className="wf-zoom-popover__kbd">⌘ -</span>
                </button>
                <button
                  type="button"
                  className="wf-zoom-popover__item"
                  onClick={() => {
                    handleFitView();
                    setIsZoomPopoverOpen(false);
                  }}
                >
                  <span>{t('header.fitView')}</span>
                  <span className="wf-zoom-popover__kbd">⌘ 1</span>
                </button>
              </div>

              <div className="wf-zoom-popover__divider" />

              <div className="wf-zoom-popover__presets">
                {([50, 100, 200] as const).map((pct) => {
                  const isCurrent = Math.abs(zoomPercent - pct) <= 2;
                  return (
                    <button
                      key={pct}
                      type="button"
                      data-testid={`wf-zoom-preset-${pct}`}
                      className={`wf-zoom-popover__item ${isCurrent ? 'is-active' : ''}`}
                      onClick={() => applyZoomPercent(pct)}
                    >
                      <span>{pct}%</span>
                      {isCurrent && <Check size={13} className="wf-zoom-popover__check" />}
                    </button>
                  );
                })}
              </div>

              <div className="wf-zoom-popover__divider" />

              <div className="wf-zoom-popover__actions">
                <button
                  type="button"
                  data-testid="wf-zoom-toggle-minimap"
                  className={`wf-zoom-popover__item ${isMinimapOpen ? 'is-active' : ''}`}
                  aria-pressed={isMinimapOpen}
                  onClick={() => {
                    onToggleMinimap();
                  }}
                >
                  <Map size={13} />
                  <span>{t('header.showMinimap')}</span>
                  {isMinimapOpen && <Check size={13} className="wf-zoom-popover__check" />}
                </button>

                {onToggleSnapToGrid && (
                  <button
                    type="button"
                    data-testid="wf-snap-grid-toggle"
                    className={`wf-zoom-popover__item ${snapToGrid ? 'is-active' : ''}`}
                    aria-pressed={snapToGrid}
                    onClick={onToggleSnapToGrid}
                  >
                    <Grid size={13} />
                    <span>{t('header.snapToGrid')}</span>
                    {snapToGrid && <Check size={13} className="wf-zoom-popover__check" />}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="wf-header-capsule__btn"
          onClick={handleZoomIn}
          title={t('header.zoomIn')}
        >
          <Plus size={15} />
        </button>
      </div>

      {/* 3. 辅助工具与小地图胶囊 */}
      <div className="wf-header-capsule">
        {onToggleEdgesHidden && (
          <button
            type="button"
            data-testid="wf-toggle-edges-btn"
            className={`wf-header-capsule__btn ${edgesHidden ? 'wf-header-capsule__btn--active' : ''}`}
            onClick={onToggleEdgesHidden}
            aria-pressed={edgesHidden}
            aria-label={edgesHidden ? t('header.showEdges') : t('header.hideEdges')}
            title={edgesHidden ? t('header.showEdges') : t('header.hideEdges')}
          >
            {edgesHidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}

        {onAlignGrid && (
          <button
            type="button"
            data-testid="wf-tidy-layout-btn"
            className="wf-header-capsule__btn"
            onClick={onAlignGrid}
            title={t('header.tidyLayout')}
          >
            <LayoutGrid size={15} />
          </button>
        )}

        {onToggleQueue && (
          <button
            type="button"
            className={`wf-header-capsule__btn ${isQueueOpen ? 'wf-header-capsule__btn--active' : ''}`}
            onClick={onToggleQueue}
            title={t('queue.title')}
            aria-expanded={isQueueOpen}
          >
            <ListOrdered size={15} />
          </button>
        )}

        <button
          type="button"
          className={`wf-header-capsule__btn ${isMinimapOpen ? 'wf-header-capsule__btn--active' : ''}`}
          onClick={onToggleMinimap}
          title={t('header.minimap')}
          aria-pressed={isMinimapOpen}
          aria-expanded={isMinimapOpen}
        >
          <Map size={15} />
        </button>

        {onLayoutModeChange && (
          <>
            <div className="wf-header-capsule__divider" />
            <CustomDropdown items={layoutMenuItems} selectedKeys={[layoutMode]} placement="bottomRight">
              <button
                type="button"
                className="wf-header-capsule__btn"
                title={t('header.splitLayout')}
              >
                <SplitSquareVertical size={15} />
              </button>
            </CustomDropdown>
          </>
        )}
      </div>
    </div>
  );
};

export default memo(HeaderControls);
