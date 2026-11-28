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

import { memo, useCallback } from 'react';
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
} from 'lucide-react';
import { useExecutionStore, type ExecutionUiStatus } from '../../store/executionStore';
import { useT, type DictKey } from '../../i18n';
import { CustomDropdown, type DropdownMenuItem } from '../../ui';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';

export type SplitLayoutMode = 'split-left' | 'split-right' | 'canvas-only' | 'chat-only';

export interface HeaderControlsProps {
  isMinimapOpen: boolean;
  onToggleMinimap: () => void;
  onAlignGrid?: () => void;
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

const HeaderControls: React.FC<HeaderControlsProps> = ({
  isMinimapOpen,
  onToggleMinimap,
  onAlignGrid,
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
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const zoomPercent = useStore(zoomSelector);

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

        <span className="wf-header-capsule__zoom-text" onClick={handleFitView} title={t('header.fitView')}>
          {zoomPercent}%
        </span>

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
        {onAlignGrid && (
          <button
            type="button"
            className="wf-header-capsule__btn"
            onClick={onAlignGrid}
            title={t('header.alignGrid')}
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
