import React, { useState, useEffect, useRef, useMemo, useId } from 'react';
import { ArrowUp } from 'lucide-react';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';
import { toast } from '../../ui';
import { CustomModal } from '../../ui/CustomModal';
import { useT } from '../../i18n';
import {
  CanvasOutlineView,
  ProjectAssetsView,
  SubjectLibraryView,
  HoverInspector,
  CanvasItemContextMenu,
  AssetItemContextMenu,
  FolderContextMenu,
  extractCanvasAssets,
} from './assets';
import type { FlowNodeLike } from './assets/extractCanvasAssets';
import type {
  ActiveTab,
  AssetItem,
  CanvasNodeItem,
  ContextMenuState,
  HoverInspectorState,
  ViewMode,
} from './assets/types';
import {
  useDrawerResize,
  executeCanvasImport,
  executeAssetsImport,
  executeCreateFolder,
  AssetsDrawerHeader,
  createConversationItem,
  dispatchAddToSubjects,
  dispatchSaveToAssets,
  dispatchCanvasUtilityAction,
  executeAssetMenuAction,
  executeFolderMenuAction,
  instantiateSubjectToProject,
  createNewSubject,
  type AssetRecord,
  type PromptRequest,
  type ConfirmRequest,
} from './assets/drawer';
import { useProjectAssets } from '../hooks/useProjectAssets';
import { useAsyncInstanceGuard } from '../hooks/useAsyncInstanceGuard.ts';
import { useAddToConversation } from '../../hooks/useAddToConversation';
import { useSubjectLibrary } from '../hooks/useSubjectLibrary';

export type { AssetRecord };

interface AssetsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertAsset?: (asset: AssetRecord) => void;
  activeCategory?: string;
  onCategoryChange?: (category: string) => void;
  nodes?: FlowNodeLike[] | null;
  onFocusNode?: (nodeId: string) => void;
  workspaceId?: string | null;
  focusSearchSeq?: number;
}

function isInvalidLocalPath(filePath?: string): boolean {
  if (!filePath) return true;
  return filePath.startsWith('blob:');
}

function clearHoverTimer(ref: React.MutableRefObject<ReturnType<typeof setTimeout> | null>): void {
  if (!ref.current) return;
  clearTimeout(ref.current);
  ref.current = null;
}

interface CanvasTabWrapProps {
  nodes: CanvasNodeItem[];
  viewMode: ViewMode;
  focusSearchSeq?: number;
  onFocusNode: (nodeId: string) => void;
  onAddToConversation?: (item: CanvasNodeItem) => void;
  onContextMenu: (e: React.MouseEvent, item: CanvasNodeItem) => void;
  onHoverItem: (item: AssetItem | CanvasNodeItem | null, e?: React.MouseEvent) => void;
  onViewModeChange: React.Dispatch<React.SetStateAction<ViewMode>>;
  onImport: () => void;
}

const CanvasTabWrap: React.FC<CanvasTabWrapProps> = ({
  nodes,
  viewMode,
  focusSearchSeq = 0,
  onFocusNode,
  onAddToConversation,
  onContextMenu,
  onHoverItem,
  onViewModeChange,
  onImport,
}) => {
  const t = useT();
  return (
    <div className="wf-drawer-tab-canvas-wrap">
      <CanvasOutlineView
        nodes={nodes}
        focusSearchSeq={focusSearchSeq}
        onFocusNode={onFocusNode}
        onAddToConversation={onAddToConversation}
        onContextMenu={onContextMenu}
        onHoverItem={onHoverItem}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        onRefresh={() => {}}
      />
      <div className="wf-assets-bottom-bar-compact">
        <button
          type="button"
          className="wf-assets-action-primary-btn-compact"
          style={{ width: '100%' }}
          onClick={onImport}
        >
          <ArrowUp size={13} />
          <span>{t('assets.importFile') || '导入文件'}</span>
        </button>
      </div>
    </div>
  );
};

export function executeCanvasMenuAction(
  action: string,
  item: CanvasNodeItem,
  options: {
    handleFocusNode: (id: string) => void;
    addToConversation: (item: any) => void;
    subjectLibrary: any;
    projectAssets: any;
    setCanvasViewMode: React.Dispatch<React.SetStateAction<ViewMode>>;
    canvasViewMode: ViewMode;
    guard: any;
    ticket: any;
  },
): void {
  const {
    handleFocusNode,
    addToConversation,
    subjectLibrary,
    projectAssets,
    setCanvasViewMode,
    canvasViewMode,
    guard,
    ticket,
  } = options;

  switch (action) {
    case 'add-to-canvas':
    case 'focus-in-canvas':
      handleFocusNode(item.id);
      break;
    case 'add-to-dialog':
    case 'add-to-chat':
    case 'add-to-conversation':
      addToConversation(createConversationItem(item, 'canvas'));
      break;
    case 'add-to-subjects':
      if (isInvalidLocalPath(item.real_path)) {
        toast.warning('无法索引此文件（无本地路径）');
        break;
      }
      void dispatchAddToSubjects({ real_path: item.real_path, name: item.name }, subjectLibrary, guard, ticket);
      break;
    case 'save-to-assets':
      if (isInvalidLocalPath(item.real_path)) {
        toast.warning('无法索引此文件（无本地路径）');
        break;
      }
      void dispatchSaveToAssets({ real_path: item.real_path, name: item.name }, projectAssets, guard, ticket);
      break;
    default:
      dispatchCanvasUtilityAction(action, item, setCanvasViewMode, canvasViewMode);
      break;
  }
}

export const AssetsDrawer: React.FC<AssetsDrawerProps> = ({
  isOpen,
  onClose,
  onInsertAsset,
  nodes: propNodes,
  onFocusNode: propOnFocusNode,
  workspaceId,
  focusSearchSeq = 0,
}) => {
  const t = useT();
  const guard = useAsyncInstanceGuard(JSON.stringify([workspaceId, isOpen]));
  const [activeTab, setActiveTab] = useState<ActiveTab>('canvas');
  const [viewState, setViewState] = useState<'normal' | 'subject-library'>('normal');
  const [canvasViewMode, setCanvasViewMode] = useState<ViewMode>('tree');

  useEffect(() => {
    if (focusSearchSeq > 0) {
      setActiveTab('canvas');
      setViewState('normal');
    }
  }, [focusSearchSeq]);

  const { drawerWidth, isResizing, startResize } = useDrawerResize();
  const { addToConversation } = useAddToConversation();

  const canvasNodes = useMemo(() => extractCanvasAssets(propNodes), [propNodes]);
  const projectAssets = useProjectAssets(workspaceId ?? null);
  const subjectLibrary = useSubjectLibrary(isOpen && viewState === 'subject-library');

  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    targetType: 'canvas-item',
  });

  const [hoverInspector, setHoverInspector] = useState<HoverInspectorState>({
    visible: false,
    x: 0,
    y: 0,
  });
  type DrawerDialogState =
    | ({ kind: 'prompt'; value: string; error: string; resolve: (value: string | null) => void } & PromptRequest)
    | ({ kind: 'confirm'; resolve: (confirmed: boolean) => void } & ConfirmRequest);
  const [dialogState, setDialogState] = useState<DrawerDialogState | null>(null);
  const promptInputId = useId();
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  const requestPrompt = (req: PromptRequest): Promise<string | null> =>
    new Promise((resolve) => {
      setDialogState({
        kind: 'prompt',
        ...req,
        value: req.defaultValue ?? '',
        error: '',
        resolve,
      });
    });

  const requestConfirm = (req: ConfirmRequest): Promise<boolean> =>
    new Promise((resolve) => {
      setDialogState({
        kind: 'confirm',
        ...req,
        resolve,
      });
    });

  const closeDialog = (accepted = false) => {
    setDialogState((prev) => {
      if (!prev) return null;
      if (prev.kind === 'prompt') {
        if (accepted) {
          const trimmed = prev.value.trim();
          if (!trimmed) {
            return prev;
          }
          prev.resolve(trimmed);
          return null;
        }
        prev.resolve(null);
        return null;
      }
      prev.resolve(accepted);
      return null;
    });
  };

  useEffect(() => {
    return () => clearHoverTimer(hoverTimerRef);
  }, []);

  const handleFocusNode = (nodeId: string) => {
    if (propOnFocusNode) {
      propOnFocusNode(nodeId);
      return;
    }
    const el = document.getElementById(nodeId) || document.querySelector(`[data-id="${nodeId}"]`);
    if (!el) return;
    const behavior: ScrollBehavior = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
      ? 'auto'
      : 'smooth';
    el.scrollIntoView({ behavior, block: 'center' });
    el.classList.add('highlight-pulse');
    setTimeout(() => el.classList.remove('highlight-pulse'), 1800);
  };

  const handleHoverItem = (item: AssetItem | CanvasNodeItem | null, e?: React.MouseEvent) => {
    clearHoverTimer(hoverTimerRef);

    if (!item || !e) {
      setHoverInspector({ visible: false, x: 0, y: 0, anchorRect: null, item: null });
      return;
    }

    const currentTarget = e.currentTarget as HTMLElement | null;
    const rect = currentTarget?.getBoundingClientRect();
    const anchorRect = rect
      ? {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
        }
      : null;
    const drawerRect = drawerRef.current?.getBoundingClientRect();
    const drawerLeft = drawerRect ? drawerRect.left : undefined;

    const { clientX, clientY } = e;
    hoverTimerRef.current = setTimeout(() => {
      setHoverInspector({
        visible: true,
        x: clientX,
        y: clientY,
        anchorRect,
        drawerLeft,
        item,
      });
    }, 200);
  };

  const handleCanvasContextMenu = (e: React.MouseEvent, item: CanvasNodeItem) => {
    setContextMenu({
      visible: true,
      x: e.clientX,
      y: e.clientY,
      targetType: 'canvas-item',
      targetItem: item,
    });
  };

  const handleAssetContextMenu = (e: React.MouseEvent, item: AssetItem, isFolder: boolean) => {
    setContextMenu({
      visible: true,
      x: e.clientX,
      y: e.clientY,
      targetType: isFolder ? 'asset-folder' : 'asset-item',
      targetItem: item,
    });
  };

  const handleCanvasMenuAction = (action: string, item: CanvasNodeItem) => {
    const ticket = guard.capture();
    executeCanvasMenuAction(action, item, {
      handleFocusNode,
      addToConversation,
      subjectLibrary,
      projectAssets,
      setCanvasViewMode,
      canvasViewMode,
      guard,
      ticket,
    });
  };

  const handleAssetMenuAction = (action: string, item: AssetItem) => {
    const ticket = guard.capture();
    void executeAssetMenuAction(action, item, {
      guard,
      ticket,
      onInsertAsset,
      insertToConversation: (it, kind) => addToConversation(createConversationItem(it, kind)),
      projectAssets,
      requestPrompt,
      requestConfirm,
      t,
    });
  };

  const handleFolderMenuAction = (action: string, item: AssetItem) => {
    const ticket = guard.capture();
    void executeFolderMenuAction(action, item, {
      guard,
      ticket,
      projectAssets,
      requestPrompt,
      requestConfirm,
      t,
    });
  };

  const subjectImportPending = useRef(false);
  const handleSelectSubjectFile = async (subject: { id: string; name: string }, file: { id?: string }) => {
    if (!file.id || subjectImportPending.current) return;
    subjectImportPending.current = true;
    const ticket = guard.capture();
    try {
      await instantiateSubjectToProject(subject, projectAssets, guard, ticket, (assets) => {
        for (const asset of assets) onInsertAsset?.(asset);
      }, [file.id]);
    } finally {
      subjectImportPending.current = false;
    }
  };

  const handleCreateSubject = () => {
    const ticket = guard.capture();
    void createNewSubject(subjectLibrary, guard, ticket, requestPrompt, t);
  };

  const handleCanvasImport = () => void executeCanvasImport({ guard, workspaceId, onInsertAsset });
  const handleAssetsImport = () => void executeAssetsImport({ guard, projectAssets });
  const handleCreateFolder = () => void executeCreateFolder({ guard, projectAssets, requestPrompt, t });

  const handleRefreshAssets = () => {
    void projectAssets.refresh();
  };

  if (!isOpen) return null;

  return (
    <div
      ref={drawerRef}
      className="wf-assets-drawer-root nodrag nopan"
      style={{ width: `${drawerWidth}px` }}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`wf-drawer-resize-handle ${isResizing ? 'resizing' : ''}`} onMouseDown={startResize} />

      <AssetsDrawerHeader
        activeTab={activeTab}
        viewState={viewState}
        onSelectCanvas={() => {
          setActiveTab('canvas');
          setViewState('normal');
        }}
        onSelectAssets={() => {
          setActiveTab('assets');
        }}
        onClose={() => {
          guard.invalidate();
          onClose();
        }}
      />

      <div className="wf-drawer-body">
        {viewState === 'subject-library' && (
          <SubjectLibraryView
            subjects={subjectLibrary.subjects}
            categories={subjectLibrary.categories}
            error={subjectLibrary.error}
            onBack={() => setViewState('normal')}
            onSelectFile={handleSelectSubjectFile}
            onCreateSubject={handleCreateSubject}
          />
        )}
        {viewState === 'normal' && activeTab === 'canvas' && (
          <CanvasTabWrap
            nodes={canvasNodes}
            viewMode={canvasViewMode}
            focusSearchSeq={focusSearchSeq}
            onFocusNode={handleFocusNode}
            onAddToConversation={(item) => addToConversation(createConversationItem(item, 'canvas'))}
            onContextMenu={handleCanvasContextMenu}
            onHoverItem={handleHoverItem}
            onViewModeChange={setCanvasViewMode}
            onImport={handleCanvasImport}
          />
        )}
        {viewState === 'normal' && activeTab === 'assets' && (
          <ProjectAssetsView
            assets={projectAssets.assets}
            onOpenSubjects={() => setViewState('subject-library')}
            onContextMenu={handleAssetContextMenu}
            onHoverItem={handleHoverItem}
            onImportFiles={handleAssetsImport}
            onCreateFolder={handleCreateFolder}
            onInsertToCanvas={(item) => onInsertAsset?.(item)}
            onRefresh={handleRefreshAssets}
          />
        )}
      </div>

      <HoverInspector
        isOpen={hoverInspector.visible}
        x={hoverInspector.x}
        y={hoverInspector.y}
        anchorRect={hoverInspector.anchorRect}
        drawerLeft={hoverInspector.drawerLeft}
        item={hoverInspector.item || null}
      />

      <CanvasItemContextMenu
        isOpen={contextMenu.visible && contextMenu.targetType === 'canvas-item'}
        x={contextMenu.x}
        y={contextMenu.y}
        item={(contextMenu.targetItem as CanvasNodeItem) || null}
        onAction={handleCanvasMenuAction}
        onClose={() => setContextMenu((prev) => ({ ...prev, visible: false }))}
      />

      <AssetItemContextMenu
        isOpen={contextMenu.visible && contextMenu.targetType === 'asset-item'}
        x={contextMenu.x}
        y={contextMenu.y}
        item={(contextMenu.targetItem as AssetItem) || null}
        onAction={handleAssetMenuAction}
        onClose={() => setContextMenu((prev) => ({ ...prev, visible: false }))}
      />

      <FolderContextMenu
        isOpen={contextMenu.visible && contextMenu.targetType === 'asset-folder'}
        x={contextMenu.x}
        y={contextMenu.y}
        item={(contextMenu.targetItem as AssetItem) || null}
        onAction={handleFolderMenuAction}
        onClose={() => setContextMenu((prev) => ({ ...prev, visible: false }))}
      />

      <CustomModal
        open={Boolean(dialogState)}
        onCancel={() => closeDialog(false)}
        title={dialogState?.title ?? ''}
        width={400}
        footer={
          dialogState?.kind === 'prompt' ? (
            <>
              <button
                type="button"
                className="wf-modal-btn wf-modal-btn--secondary"
                onClick={() => closeDialog(false)}
              >
                {t('assets.dialog.cancel')}
              </button>
              <button
                type="button"
                className="wf-modal-btn wf-modal-btn--primary"
                onClick={() => {
                  if (!dialogState.value.trim()) {
                    setDialogState((prev) => (prev && prev.kind === 'prompt' ? { ...prev, error: t('assets.dialog.emptyName') } : prev));
                    return;
                  }
                  closeDialog(true);
                }}
              >
                {dialogState.confirmLabel ?? t('assets.dialog.save')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="wf-modal-btn wf-modal-btn--secondary"
                autoFocus
                onClick={() => closeDialog(false)}
              >
                {t('assets.dialog.cancel')}
              </button>
              <button
                type="button"
                className={`wf-modal-btn ${dialogState?.danger ? 'wf-modal-btn--danger' : 'wf-modal-btn--primary'}`}
                onClick={() => closeDialog(true)}
              >
                {dialogState?.confirmLabel ?? t('assets.dialog.confirm')}
              </button>
            </>
          )
        }
      >
        {dialogState?.kind === 'prompt' ? (
          <div>
            {dialogState.label ? (
              <label htmlFor={promptInputId} className="wf-modal-desc" style={{ display: 'block' }}>
                {dialogState.label}
              </label>
            ) : null}
            <input
              id={promptInputId}
              type="text"
              className="wf-modal-input"
              autoFocus
              placeholder={dialogState.placeholder ?? ''}
              value={dialogState.value}
              onChange={(e) => {
                const nextVal = e.target.value;
                setDialogState((prev) => (prev && prev.kind === 'prompt' ? { ...prev, value: nextVal, error: '' } : prev));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  if (!dialogState.value.trim()) {
                    setDialogState((prev) => (prev && prev.kind === 'prompt' ? { ...prev, error: t('assets.dialog.emptyName') } : prev));
                    return;
                  }
                  closeDialog(true);
                }
              }}
            />
            {dialogState.error ? <p className="wf-modal-error" role="alert">{dialogState.error}</p> : null}
          </div>
        ) : dialogState ? (
          <p className="wf-modal-desc">{dialogState.message}</p>
        ) : null}
      </CustomModal>
    </div>
  );
};

export default AssetsDrawer;
