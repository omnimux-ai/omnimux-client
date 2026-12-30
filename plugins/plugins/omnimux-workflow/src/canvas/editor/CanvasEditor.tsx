/**
 * Ported (narrowed) from Gxgen `CanvasEditor.tsx` (validated by the
 * extraction spike). nodeTypes now generate from the node registry;
 * ReactFlow interaction flags carry over verbatim.
 *
 * M2 additions: undo/redo history (canvasStore History slice), the
 * keyboard-shortcut base set (copy/paste/delete/select-all), the basic
 * context menu (add/delete/copy) and clipboard support — all ported in
 * shape from Gxgen useCanvasHistory / useKeyboardShortcuts / useCanvasMenu.
 *
 * Clipboard and context-menu mechanics live in dedicated hooks so this
 * file stays the ReactFlow wiring shell.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  PanOnScrollMode,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Node,
  type NodeChange,
  type Edge,
} from '@xyflow/react';
// NOTE: '@xyflow/react/dist/style.css' is injected by src/canvas/index.tsx
// (esbuild text-loader turns CSS imports into strings — they need manual
// <style> injection; see the island entry for the shared injector).
import { Upload } from 'lucide-react';
import { toast, CustomModal } from '../ui';
import { useCanvasStore, useGraphStore, useCanUndo, useCanRedo } from '../store/canvasStore';
import type { MaterialType } from '../types/materialNode';
import AnimatedEdge from './components/AnimatedEdge';
import Toolbar, { type CanvasPointerMode } from './components/Toolbar';
import HeaderControls from './components/HeaderControls';
import ExecutionQueuePanel from './components/ExecutionQueuePanel';
import { CanvasPageHeader } from './components/CanvasPageHeader';
import AssetsDrawer, { type AssetRecord } from './components/AssetsDrawer';
import ShortcutsModal from './components/ShortcutsModal';
import PublishWizardModalV2 from './components/publish/PublishWizardModalV2.tsx';
import { computeWorkflowHash } from './components/publish/topologyAnalyzer.ts';
import type { GroupPublishVerification } from '../../shared/canvasTypes';
import CanvasNodeActionMenu from './components/CanvasNodeActionMenu';
import ContextMenu from './components/ContextMenu';
import AddNodeMenu from './components/AddNodeMenu';
import { CanvasRuntimeProvider } from './CanvasRuntimeContext';
import { CanvasZoomSync } from './components/CanvasZoomSync';
import { MultiSelectOverlay } from './components/MultiSelectOverlay';
import {
  planMultiSelectBatchConnectToTarget,
  type MultiSelectDropCompatibility,
  type MultiSelectDropTargetHit,
} from './utils/planMultiSelectDragConnect.ts';
import CanvasRefPickBanner from './components/CanvasRefPickBanner';
import { stopToolbarNativeEvent } from './components/toolbarPointerGuard';
import { useCanvasDismissLayer } from './utils/canvasDismissLayer.ts';
import { classifyCanvasRefPickCandidates, planCanvasRefPickCommit } from './utils/canvasRefPickPolicy.ts';
import { copyNodesToClipboard, pasteFromClipboard } from './utils/clipboardUtils';
import type { CanvasNode } from './utils/canvasInputMutationGateway';
import { planDagTidyLayout } from './utils/planDagTidyLayout.ts';
import {
  planBatchConversationPayloads,
  planMultiSelectFanInMutation,
  planQuickConnectEdges,
  planQuickLipSync,
  planQuickMergeVideos,
  planQuickCompareVideos,
  planQuickSlideshow,
  listCanvasLocalAudioCandidates,
  planQuickSendToClip,
  type MultiSelectFanInTargetKind,
} from './utils/planMultiSelectActions.ts';
import { isDerivedTargetStillActive } from './utils/derivedTaskActivity.ts';
import type { VideoMergeClipSummary } from '../../shared/videoTools/videoMergeContract.ts';
import { useVideoMergeAction } from './hooks/useVideoMergeAction';
import { VideoMergeModal } from './components/VideoTools/VideoMergeModal';
import type { VideoCompareClipSummary } from '../../shared/videoTools/videoCompareContract.ts';
import { useVideoCompareAction } from './hooks/useVideoCompareAction';
import { VideoCompareModal } from './components/VideoTools/VideoCompareModal';
import type {
  ImageSlideshowAudioSummary,
  ImageSlideshowImageSummary,
} from '../../shared/videoTools/imageSlideshowContract.ts';
import { useImageSlideshowAction } from './hooks/useImageSlideshowAction';
import { ImageSlideshowModal } from './components/VideoTools/ImageSlideshowModal';
import { VideoLipSyncModal } from './components/VideoTools/VideoLipSyncModal';
import type { LipSyncCanvasCandidate } from '../../shared/videoTools/lipSyncContract.ts';
import { commitLipSyncNode } from './utils/commitLipSyncNode.ts';
import { deliverToConversation } from '../hooks/useAddToConversation';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useConnectionMenu } from './hooks/useConnectionMenu';
import { useCanvasClipboard } from './hooks/useCanvasClipboard';
import { useCanvasPaste } from './hooks/useCanvasPaste.ts';
import { useCanvasFileDrop } from './hooks/useCanvasFileDrop.ts';
import { useCanvasContextMenu } from './hooks/useCanvasContextMenu';
import {
  resolveNodeLocalFileTarget,
  revealCanvasNodeFileLocation,
} from './utils/nodeFileActions.ts';
import { useT } from '../i18n';
import { CANVAS_ZOOM_CONFIG } from './utils/nodeSizeConfig';
import { validateConnection, rejectReasonKey } from './utils/connectionValidator';
import { DEFAULT_CANVAS_EDGE_OPTIONS } from './utils/canvasConnectionUtils';
import { applyFocusCanvasNode, findCollapsedAncestorGroupIds } from './utils/focusCanvasNode';
import { createMaterialNode, appendWithSelectionReset } from './utils/nodeFactory';
import { pickLocalFiles } from '../bridge/apiClient.ts';
import { useAsyncInstanceGuard } from './hooks/useAsyncInstanceGuard.ts';
import { ingestPickedPathsToProjectDrafts } from './utils/ingestProjectDrafts.ts';
import { reportLocalFilePickerFailure } from './utils/reportLocalFilePickerFailure.ts';
import { classifyAssetImport } from './utils/assetImportAdapter.ts';
import { planStandaloneImportNodes } from './utils/resourcePickerPolicy.ts';
import { buildNodeTypes, createNode, registerNodeDefinition } from '../nodes/registry';
import { materialNodeDefinition } from '../nodes/definitions/material';
import { tableNodeDefinition } from '../nodes/definitions/table';
import { videoCompositionNodeDefinition } from '../nodes/definitions/videoComposition';
import { groupNodeDefinition } from '../nodes/definitions/group';
import { directorNodeDefinition } from '../nodes/definitions/director.tsx';
import { comfyPageNodeDefinition } from '../nodes/definitions/comfyPage.tsx';
import { BatchCreateAssetModal, type MediaAssetItem } from './components/BatchCreateAssetModal';
import { CreateWorkflowModal } from './components/CreateWorkflowModal';
import {
  calculateGroupBounds,
  childIdsOfGroup,
  descendantIdsOfGroup,
  formatGroupDeleteConfirmMessage,
  planAlignLayout,
  planSingleNodeDeletion,
  planViewportSpawnPosition,
  projectGroupDimensions,
  projectGroupVisibility,
  type PendingGroupDelete,
} from './utils/nodeVisualMath';
import { resolveWorkflowTemplateScope, toFlatTemplateSnapshot } from './utils/workflowTemplateScope';
import { createTemplate, getTemplate, listTemplates } from '../bridge/templateApi';
import { sanitizeEdges, sanitizeNodes } from '../bridge/persistSanitize';
import { planInstantiateTemplate } from './utils/planInstantiateTemplate';
import { SpreadsheetStage } from '../components/table-node/stage/SpreadsheetStage';
import { TextStage } from '../components/text-stage/TextStage';
import { CanvasNoticeHost } from './notices/CanvasNoticeHost';
import { canvasNoticeService } from './notices/canvasNoticeService.ts';
import { useTextStageStore } from '../store/textStageStore';
import { registerTableCanvasSyncHandler, registerTableCanvasRowCountQuery } from '../store/tableStore';
import { formatTablePreviewRows } from '../../shared/types/htable.ts';
import type { CapabilityCatalog } from '../../shared/api';

// 抽屉独立隔离保护器：确保抽屉内部发生任何未捕获错误时，画布绝不崩溃或黑屏
class DrawerErrorBoundary extends React.Component<
  { children: React.ReactNode; onClose: () => void },
  { hasError: boolean; errorMsg: string }
> {
  constructor(props: { children: React.ReactNode; onClose: () => void }) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorMsg: error.message };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[AssetsDrawer ErrorBoundary] 捕获到抽屉渲染错误:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="wf-assets-drawer-root nodrag nopan"
          style={{ width: '320px', padding: '16px', color: '#fff', background: '#18181b' }}
        >
          <div style={{ fontSize: '13px', fontWeight: 600, color: '#ef4444', marginBottom: '8px' }}>
            资产抽屉加载异常
          </div>
          <div style={{ fontSize: '11px', color: '#a1a1aa', marginBottom: '12px' }}>
            {this.state.errorMsg || '组件渲染发生未知错误'}
          </div>
          <button
            type="button"
            style={{
              padding: '4px 12px',
              borderRadius: '6px',
              background: 'var(--dsw-alias-button-primary-fill, #fff)',
              color: 'var(--dsw-alias-label-primary-inverted, #000)',
              border: 'none',
              cursor: 'pointer',
            }}
            onClick={() => {
              this.setState({ hasError: false, errorMsg: '' });
              this.props.onClose();
            }}
          >
            重置并关闭
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Register node definitions once at module load (extension point ①).
// nodeTypes built outside the component to prevent re-creation (Gxgen rule).
registerNodeDefinition(materialNodeDefinition);
registerNodeDefinition(tableNodeDefinition);
registerNodeDefinition(videoCompositionNodeDefinition);
registerNodeDefinition(groupNodeDefinition);
registerNodeDefinition(directorNodeDefinition);
registerNodeDefinition(comfyPageNodeDefinition);

const nodeTypes = buildNodeTypes();

const edgeTypes = {
  default: AnimatedEdge,
  animated: AnimatedEdge,
};

const FIT_VIEW_OPTIONS = { maxZoom: 1 } as const;
const DEFAULT_VIEWPORT = { x: 0, y: 0, zoom: 1 } as const;
const PAN_ON_DRAG: number[] = [1, 2];
const CONNECTION_RADIUS = 96;
const SNAP_GRID: [number, number] = [24, 24];
const EMPTY_TEMPLATE_SCOPE = { nodeCount: 0, nodes: [] as Node[], edges: [] as Edge[] };

interface CanvasEditorProps {
  catalog: CapabilityCatalog | null;
  workspaceId?: string | null;
  sessionId?: string;
  /**
   * M4 组/子集执行入口：右键「执行选中节点 / 执行此节点」回调
   * （subset 模式：nodeIds + 传递上游闭包，由 host 解析）。
   */
  onExecuteNodeIds?: (nodeIds: string[], meta?: { groupId?: string; graphHash?: string }) => void;
  onSwitchWorkspaceId?: (newWorkspaceId: string) => void;
  /**
   * 「项目」页「AI应用」卡片「编辑」带过来的目标工作流组 id：
   * 画布 hydrate 完成后聚焦该组（组中心 + 单选），组工具条随之可见。
   */
  focusGroupId?: string | null;
  clipMediaFocus?: { requestId: string; nodeId: string; projectId: string };
}

const CanvasEditorContent: React.FC<CanvasEditorProps> = ({
  catalog,
  workspaceId,
  sessionId,
  onExecuteNodeIds,
  onSwitchWorkspaceId,
  focusGroupId,
  clipMediaFocus,
}) => {
  const t = useT();
  const importGuard = useAsyncInstanceGuard(workspaceId);
  const workspaceIdRef = useRef<string | null>(workspaceId ?? null);
  useEffect(() => {
    workspaceIdRef.current = workspaceId ?? null;
  }, [workspaceId]);
  useEffect(() => () => {
    workspaceIdRef.current = null;
  }, []);
  const { screenToFlowPosition, fitView, zoomTo, setCenter } = useReactFlow();
  const reactFlowInstance = useReactFlow();
  const { nodes, edges, onNodesChange, onEdgesChange } = useGraphStore();
  const applyCanvasInputMutation = useCanvasStore((state) => state.applyCanvasInputMutation);
  const setNodes = useCanvasStore((state) => state.setNodes);
  const setSelectedElement = useCanvasStore((state) => state.setSelectedElement);
  const groupNodes = useCanvasStore((state) => state.groupNodes);
  const ungroup = useCanvasStore((state) => state.ungroup);
  const toggleGroupCollapse = useCanvasStore((state) => state.toggleGroupCollapse);
  const pushHistory = useCanvasStore((state) => state.pushHistory);
  const undo = useCanvasStore((state) => state.undo);
  const redo = useCanvasStore((state) => state.redo);
  const edgesHidden = useCanvasStore((state) => state.edgesHidden);
  const toggleEdgesHidden = useCanvasStore((state) => state.toggleEdgesHidden);
  const setHoveredNodeId = useCanvasStore((state) => state.setHoveredNodeId);
  const snapToGrid = useCanvasStore((state) => state.snapToGrid);
  const toggleSnapToGrid = useCanvasStore((state) => state.toggleSnapToGrid);
  const refPickSession = useCanvasStore((state) => state.refPickSession);
  const recordRefPickNode = useCanvasStore((state) => state.recordRefPickNode);
  const cancelRefPickSession = useCanvasStore((state) => state.cancelRefPickSession);
  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  // T05：结构硬拒绝（自连/成环等）→ 画板级 Toast（3s 自动淡出，相同文案防堆叠）。
  const publishStructureReject = useCallback((message: string) => {
    canvasNoticeService.publish({ kind: 'structure_reject', message });
  }, []);
  const [isMinimapOpen, setIsMinimapOpen] = useState(false);
  const [isAssetsOpen, setIsAssetsOpen] = useState(false);
  const [outlineFocusSearchSeq, setOutlineFocusSearchSeq] = useState(0);
  const [tabAddMenu, setTabAddMenu] = useState<{
    screenX: number;
    screenY: number;
    flowPos: { x: number; y: number };
  } | null>(null);
  const tabAddPopoverRef = useRef<HTMLDivElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const altDragClonedRef = useRef(false);
  const isDraggingNodesRef = useRef(false);
  const sawDraggingNodeRef = useRef(false);
  const isMovingCanvasRef = useRef(false);
  const projectedNodeCacheRef = useRef<
    Map<string, { source: Node; hidden: boolean; extraClassName: string; result: Node }>
  >(new Map());
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [targetGroupForPublish, setTargetGroupForPublish] = useState<{
    id: string;
    title: string;
    nodes: Node[];
    edges: Edge[];
    verification?: GroupPublishVerification;
  } | null>(null);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  const [assetsCategoryIndex, setAssetsCategoryIndex] = useState<number | undefined>(undefined);
  const [pointerMode, setPointerMode] = useState<CanvasPointerMode>('select');
  const [batchAssetModalOpen, setBatchAssetModalOpen] = useState(false);
  const [batchAssetItems, setBatchAssetItems] = useState<MediaAssetItem[]>([]);
  const [createWorkflowModalOpen, setCreateWorkflowModalOpen] = useState(false);
  const [targetGroupForWorkflow, setTargetGroupForWorkflow] = useState<{ id: string; title: string; nodeCount: number } | null>(null);
  const [workflowTemplates, setWorkflowTemplates] = useState<Array<{ id: string; name: string; nodeCount: number; description?: string; tags?: string[] }>>([]);
  // 执行队列面板开关（Issue 3625）：面板为纯只读消费，不参与调度。
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<PendingGroupDelete | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const nodeCreateCounter = useRef(0);
  const groupVisibilityCacheRef = useRef<{
    nodes: Node[];
    edges: Edge[];
    result: { hiddenNodeIds: Set<string>; flowEdges: Edge[] };
  } | null>(null);

  const { hiddenNodeIds, flowEdges } = useMemo(() => {
    const prev = groupVisibilityCacheRef.current;
    if (prev && prev.edges === edges && prev.nodes.length === nodes.length) {
      let unchanged = true;
      for (let i = 0; i < nodes.length; i++) {
        const a = prev.nodes[i];
        const b = nodes[i];
        if (
          !a ||
          !b ||
          a.id !== b.id ||
          a.type !== b.type ||
          a.parentId !== b.parentId ||
          a.hidden !== b.hidden ||
          Boolean(a.data?.isCollapsed) !== Boolean(b.data?.isCollapsed)
        ) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) {
        return prev.result;
      }
    }
    const nextResult = projectGroupVisibility(nodes, edges);
    groupVisibilityCacheRef.current = { nodes, edges, result: nextResult };
    return nextResult;
  }, [nodes, edges]);

  const hasNodeSelection = useMemo(
    () => nodes.some((node) => node.selected && !hiddenNodeIds.has(node.id)),
    [nodes, hiddenNodeIds],
  );

  const hasSelection = useMemo(
    () => hasNodeSelection || flowEdges.some((edge) => edge.selected),
    [hasNodeSelection, flowEdges],
  );

  const selectedRegularNodes = useMemo(
    () => nodes.filter((node) => node.selected && node.type !== 'group' && !hiddenNodeIds.has(node.id)),
    [nodes, hiddenNodeIds],
  );

  /**
   * 入口卡路径（未指定分组）的模板范围 = 整块画布（Issue 3659）。
   * 模态提示与提交取同一份，避免「提示 0 个节点」与真实范围不一致。
   */
  const canvasTemplateScope = useMemo(
    () => (createWorkflowModalOpen ? resolveWorkflowTemplateScope(nodes, edges, null) : EMPTY_TEMPLATE_SCOPE),
    [createWorkflowModalOpen, nodes, edges],
  );

  const [multiDropHoverTarget, setMultiDropHoverTarget] = useState<{
    nodeId: string;
    compatibility: MultiSelectDropCompatibility;
  } | null>(null);

  const handleMultiSelectCreateAsset = useCallback(() => {
    const selectedIds = useCanvasStore
      .getState()
      .nodes.filter((n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id))
      .map((n) => n.id);
    window.dispatchEvent(
      new CustomEvent('omnimux:workflow:batch-create-asset', {
        detail: { nodeIds: selectedIds },
      }),
    );
  }, [hiddenNodeIds]);

  const handleNodeMouseEnter = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      if (useCanvasStore.getState().edgesHidden) {
        setHoveredNodeId(node.id);
      }
    },
    [setHoveredNodeId],
  );

  const handleNodeMouseLeave = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      if (useCanvasStore.getState().hoveredNodeId === node.id) {
        setHoveredNodeId(null);
      }
    },
    [setHoveredNodeId],
  );

  const batchChatPlan = useMemo(
    () => planBatchConversationPayloads(selectedRegularNodes as unknown as CanvasNode[]),
    [selectedRegularNodes],
  );

  const clipPlan = useMemo(
    () =>
      planQuickSendToClip(
        selectedRegularNodes as unknown as CanvasNode[],
        nodes as unknown as CanvasNode[],
      ),
    [selectedRegularNodes, nodes],
  );

  const mergeVideosPlan = useMemo(
    () =>
      planQuickMergeVideos(
        selectedRegularNodes as unknown as CanvasNode[],
        nodes as unknown as CanvasNode[],
      ),
    [selectedRegularNodes, nodes],
  );

  const [mergeModalClips, setMergeModalClips] = useState<VideoMergeClipSummary[] | null>(null);
  const mergeModalWorkspaceIdRef = useRef<string | null>(null);

  const compareVideosPlan = useMemo(
    () =>
      planQuickCompareVideos(
        selectedRegularNodes as unknown as CanvasNode[],
        nodes as unknown as CanvasNode[],
      ),
    [selectedRegularNodes, nodes],
  );
  const [compareModalClips, setCompareModalClips] = useState<[VideoCompareClipSummary, VideoCompareClipSummary] | null>(null);
  const compareModalWorkspaceIdRef = useRef<string | null>(null);

  const slideshowPlan = useMemo(
    () =>
      planQuickSlideshow(
        selectedRegularNodes as unknown as CanvasNode[],
        nodes as unknown as CanvasNode[],
      ),
    [selectedRegularNodes, nodes],
  );
  const [slideshowModalState, setSlideshowModalState] = useState<{
    images: ImageSlideshowImageSummary[];
    audios: ImageSlideshowAudioSummary[];
    initialAudioNodeId?: string;
  } | null>(null);
  const slideshowModalWorkspaceIdRef = useRef<string | null>(null);

  const lipSyncPlan = useMemo(
    () => planQuickLipSync(selectedRegularNodes as unknown as CanvasNode[]),
    [selectedRegularNodes],
  );
  const [lipSyncModalPair, setLipSyncModalPair] = useState<{
    image: LipSyncCanvasCandidate;
    audio: LipSyncCanvasCandidate;
  } | null>(null);
  const lipSyncModalWorkspaceIdRef = useRef<string | null>(null);

  useEffect(() => {
    setMergeModalClips(null);
    mergeModalWorkspaceIdRef.current = null;
    setCompareModalClips(null);
    compareModalWorkspaceIdRef.current = null;
    setSlideshowModalState(null);
    slideshowModalWorkspaceIdRef.current = null;
    setLipSyncModalPair(null);
    lipSyncModalWorkspaceIdRef.current = null;
  }, [workspaceId]);

  const isMergeTargetActive = useCallback(
    (targetWorkspaceId: string, targetNodeId: string) =>
      isDerivedTargetStillActive({
        workspaceId: targetWorkspaceId,
        targetNodeId,
        currentWorkspaceId: workspaceIdRef.current,
        currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
      }),
    [],
  );

  const videoMergeAction = useVideoMergeAction({
    getWorkspaceId: () => workspaceIdRef.current,
    isTargetActive: isMergeTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => setSelectedElement('node', targetNodeId),
    t,
  });

  const videoCompareAction = useVideoCompareAction({
    getWorkspaceId: () => workspaceIdRef.current,
    isTargetActive: isMergeTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => setSelectedElement('node', targetNodeId),
    t,
  });

  const imageSlideshowAction = useImageSlideshowAction({
    getWorkspaceId: () => workspaceIdRef.current,
    isTargetActive: isMergeTargetActive,
    applyCanvasInputMutation,
    onSelectTarget: (targetNodeId) => setSelectedElement('node', targetNodeId),
    t,
  });

  const handleOpenSlideshowModal = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const plan = planQuickSlideshow(
      liveSelected as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
    );
    if (!plan.ok) {
      toast.warning(t('multiSelect.toast.needTwoReadyImages'));
      return;
    }
    const visibleNodes = liveState.nodes.filter((n) => !hiddenNodeIds.has(n.id));
    const audios = listCanvasLocalAudioCandidates(
      visibleNodes as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
    );
    slideshowModalWorkspaceIdRef.current = workspaceIdRef.current;
    setSlideshowModalState({
      images: plan.readyImages,
      audios,
      initialAudioNodeId: plan.preselectedAudio?.nodeId,
    });
  }, [hiddenNodeIds, t]);

  const handleOpenCompareVideosModal = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const plan = planQuickCompareVideos(
      liveSelected as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
    );
    if (!plan.ok) {
      toast.warning(t('multiSelect.toast.needTwoReadyCompareVideos'));
      return;
    }
    compareModalWorkspaceIdRef.current = workspaceIdRef.current;
    setCompareModalClips(plan.readyClips);
  }, [hiddenNodeIds, t]);

  const handleOpenMergeVideosModal = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const plan = planQuickMergeVideos(
      liveSelected as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
    );
    if (!plan.ok) {
      toast.warning(t('multiSelect.toast.needTwoReadyVideos'));
      return;
    }
    mergeModalWorkspaceIdRef.current = workspaceIdRef.current;
    setMergeModalClips(plan.readyClips);
  }, [hiddenNodeIds, t]);

  const handleOpenLipSyncModal = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const plan = planQuickLipSync(liveSelected as unknown as CanvasNode[]);
    if (!plan.ok) {
      toast.warning(t('multiSelect.toast.needReadyImageAndAudio'));
      return;
    }
    lipSyncModalWorkspaceIdRef.current = workspaceIdRef.current;
    setLipSyncModalPair({ image: plan.image, audio: plan.audio });
  }, [hiddenNodeIds, t]);

  useCanvasDismissLayer({
    open: Boolean(tabAddMenu),
    containsTarget: (target) => Boolean(tabAddPopoverRef.current?.contains(target)),
    onDismiss: () => setTabAddMenu(null),
  });

  const refreshWorkflowTemplates = useCallback(async () => {
    const result = await listTemplates();
    if (!result.ok) return;
    setWorkflowTemplates((result.body.templates || []).map((template) => ({
      id: template.id,
      name: template.name,
      nodeCount: template.nodeCount,
      description: template.description,
      tags: template.tags,
    })));
  }, []);

  useEffect(() => {
    void refreshWorkflowTemplates();
  }, [refreshWorkflowTemplates]);

  // 全屏 TextStage 提交同步器
  useEffect(() => {
    const unregister = useTextStageStore.getState().registerCommitHandler((nodeId, payload) => {
      setNodes((currentNodes) =>
        currentNodes.map((n) => {
          if (n.id !== nodeId) return n;
          const isText = (n.data as any)?.materialType === 'text';
          const trimmed = payload.content.trim();
          return {
            ...n,
            data: {
              ...(n.data || {}),
              label: payload.title,
              content: payload.content,
              versions: payload.versions,
              wordCount: payload.wordCount,
              charCount: payload.charCount,
              status: trimmed ? 'ready' : 'empty',
              ...(isText ? {
                nodeKind: trimmed ? 'import' : 'generate',
                ...(trimmed ? { selectedTool: 'text-editor', prompt: undefined } : {}),
              } : {}),
              generatedContent: undefined,
            },
          };
        }),
      );
    });
    return unregister;
  }, [setNodes]);

  // 全表 TableStage / TableNode 提交同步器与状态查询器
  useEffect(() => {
    const unregisterSync = registerTableCanvasSyncHandler((tableId, doc) => {
      setNodes((currentNodes) =>
        currentNodes.map((n) => {
          if (n.id !== tableId && (n.data as any)?.tableId !== tableId) return n;
          const previewRows = formatTablePreviewRows(doc, 3);
          return {
            ...n,
            data: {
              ...(n.data || {}),
              label: doc.title || (n.data as any)?.label || '表格',
              title: doc.title || (n.data as any)?.title || '表格',
              tableId,
              tablePath: `.omnimux/tables/${tableId}.htable`,
              rowCount: doc.rows.length,
              columnCount: doc.columns.length,
              previewRows,
              status: doc.rows.length > 0 ? 'ready' : 'empty',
            },
          };
        }),
      );
    });

    const unregisterQuery = registerTableCanvasRowCountQuery((tableId) => {
      const node = useCanvasStore.getState().nodes.find(
        (n) => n.id === tableId || (n.data as any)?.tableId === tableId,
      );
      return typeof (node?.data as any)?.rowCount === 'number' ? (node?.data as any)?.rowCount : 0;
    });

    return () => {
      unregisterSync();
      unregisterQuery();
    };
  }, [setNodes]);

  const getCanvasScreenCenter = useCallback(() => {
    const rect = canvasContainerRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    if (typeof window !== 'undefined') {
      return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    }
    return { x: 640, y: 360 };
  }, []);

  const handleInsertTemplate = useCallback(async (templateId: string) => {
    const result = await getTemplate(templateId);
    if (!result.ok || !result.body.template) {
      toast.error(result.body.message || result.body.error || t('template.toast.loadFailed'));
      return;
    }
    const origin = screenToFlowPosition(getCanvasScreenCenter());
    const instantiated = planInstantiateTemplate(result.body.template, origin);
    applyCanvasInputMutation({
      addNodes: instantiated.nodes,
      addEdges: instantiated.edges,
    }, { undoStep: true });
  }, [applyCanvasInputMutation, screenToFlowPosition, getCanvasScreenCenter, t]);

  const handleGroupSelected = useCallback(() => {
    const topLevelNodes = selectedRegularNodes.filter((n) => !n.parentId);
    if (topLevelNodes.length < 2) {
      const hasGroupedNode = selectedRegularNodes.some((n) => Boolean(n.parentId));
      if (hasGroupedNode) {
        toast.warning(t('group.toast.alreadyInGroup'));
      } else {
        toast.warning(t('group.toast.cannotGroup'));
      }
      return;
    }

    const groupId = groupNodes(topLevelNodes.map((n) => n.id), t('group.defaultTitle'));
    if (!groupId) {
      toast.error(t('group.toast.failed'));
    }
  }, [selectedRegularNodes, groupNodes, t]);

  const handleCreateWorkflowFromMenu = useCallback(
    (position: { x: number; y: number }) => {
      const topLevelNodes = selectedRegularNodes.filter((n) => !n.parentId);
      if (topLevelNodes.length >= 2) {
        handleGroupSelected();
        return;
      }

      // 空白画布或单节点右键：在当前鼠标坐标处创建空模板组容器
      const existingGroups = nodes.filter((n) => n.type === 'group');
      const groupTitle = `模板-${existingGroups.length + 1}`;
      const groupId = `group_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const width = 640;
      const height = 360;
      const newGroupNode = {
        id: groupId,
        type: 'group',
        position: { x: position.x, y: position.y },
        width,
        height,
        selected: true,
        style: {
          width,
          height,
          zIndex: 0,
        },
        data: {
          title: groupTitle,
          color: '',
          isCollapsed: false,
          expandedBounds: { width, height },
          minWidth: 260,
          minHeight: 120,
          padding: 32,
          nodeIds: [],
        },
      };

      setNodes((current) => [
        ...current.map((n) => (n.selected ? { ...n, selected: false } : n)),
        newGroupNode as never,
      ]);
      setSelectedElement('node', groupId);
    },
    [nodes, selectedRegularNodes, handleGroupSelected, setNodes, setSelectedElement, t],
  );

  const handleAlignLayout = useCallback(
    (layoutType: 'horizontal' | 'vertical' | 'grid', targetNodes = selectedRegularNodes) => {
      if (targetNodes.length < 2) return;
      pushHistory();
      const updatedNodes = planAlignLayout(targetNodes, layoutType, { gap: 40 });
      const updatedMap = new Map(updatedNodes.map((n) => [n.id, n]));

      const firstParentId = targetNodes[0]?.parentId;
      const isSameGroup = Boolean(firstParentId && targetNodes.every((n) => n.parentId === firstParentId));

      setNodes((current) => {
        const nextNodes = current.map((n) => updatedMap.get(n.id) || n);
        if (isSameGroup && firstParentId) {
          const groupChildren = nextNodes.filter((n) => n.parentId === firstParentId && n.type !== 'group');
          if (groupChildren.length > 0) {
            const bounds = calculateGroupBounds(groupChildren, 32);
            return nextNodes.map((n) => {
              if (n.id === firstParentId && n.type === 'group') {
                return {
                  ...n,
                  width: bounds.width,
                  height: bounds.height,
                  style: {
                    ...(n.style || {}),
                    width: bounds.width,
                    height: bounds.height,
                  },
                  data: {
                    ...(n.data || {}),
                    minWidth: bounds.minWidth,
                    minHeight: bounds.minHeight,
                  },
                };
              }
              return n;
            });
          }
        }
        return nextNodes;
      });
    },
    [selectedRegularNodes, pushHistory, setNodes],
  );

  // 监听组事件 (整组执行 / 创建工作流 / 组内布局)
  useEffect(() => {
    const handleExecuteGroupEvent = (e: Event) => {
      const { nodes: liveNodes, edges: liveEdges } = useCanvasStore.getState();
      const customEvt = e as CustomEvent<{ groupId: string; nodeIds?: string[] }>;
      const liveIds = customEvt.detail?.groupId
        ? childIdsOfGroup(liveNodes, customEvt.detail.groupId)
        : [];
      const nodeIds = liveIds.length > 0 ? liveIds : (customEvt.detail?.nodeIds || []);
      if (nodeIds.length > 0 && onExecuteNodeIds) {
        const nodeIdSet = new Set(nodeIds);
        const childNodes = liveNodes.filter((node) => nodeIdSet.has(node.id));
        const childEdges = liveEdges.filter((edge) => nodeIdSet.has(edge.source) && nodeIdSet.has(edge.target));
        onExecuteNodeIds(nodeIds, {
          ...(customEvt.detail?.groupId ? { groupId: customEvt.detail.groupId } : {}),
          graphHash: computeWorkflowHash(childNodes, childEdges),
        });
      }
    };

    const handleLayoutGroupEvent = (e: Event) => {
      const liveNodes = useCanvasStore.getState().nodes;
      const customEvt = e as CustomEvent<{ groupId: string; layoutType: 'horizontal' | 'vertical' | 'grid' }>;
      const { groupId, layoutType } = customEvt.detail;
      const groupChildren = liveNodes.filter((n) => n.parentId === groupId);
      if (groupChildren.length >= 2) {
        handleAlignLayout(layoutType, groupChildren);
      }
    };

    const handleBatchAssetEvent = (e: Event) => {
      const liveNodes = useCanvasStore.getState().nodes;
      const customEvt = e as CustomEvent<{ nodeIds: string[] }>;
      const targetIds = customEvt.detail?.nodeIds || [];
      const targetNodes = liveNodes.filter((n) => targetIds.includes(n.id));
      const items: MediaAssetItem[] = targetNodes.map((n) => {
        const d = (n.data || {}) as Record<string, unknown>;
        return {
          id: n.id,
          nodeId: n.id,
          nodeTitle: (d.label as string) || (d.title as string) || (d.name as string) || n.id,
          type: (d.materialType as any) || (n.type as any) || 'image',
          previewUrl: d.previewUrl as string | undefined,
          content: d.content as string | undefined,
          realPath: d.realPath as string | undefined,
        };
      });
      setBatchAssetItems(items);
      setBatchAssetModalOpen(true);
    };

    const handleCreateSubworkflowEvent = (e: Event) => {
      const liveNodes = useCanvasStore.getState().nodes;
      const customEvt = e as CustomEvent<{ groupId: string; groupTitle: string; nodeIds: string[] }>;
      const { groupId, groupTitle } = customEvt.detail;
      const groupChildren = liveNodes.filter((n) => n.parentId === groupId);
      setTargetGroupForWorkflow({
        id: groupId,
        title: groupTitle || t('template.modal.defaultName'),
        nodeCount: groupChildren.length,
      });
      setCreateWorkflowModalOpen(true);
    };

    const handlePublishAppEvent = (e: Event) => {
      const { nodes: liveNodes, edges: liveEdges } = useCanvasStore.getState();
      const customEvt = e as CustomEvent<{ groupId: string; groupTitle: string }>;
      const { groupId, groupTitle } = customEvt.detail;
      const childIds = new Set(childIdsOfGroup(liveNodes, groupId));
      const childNodes = liveNodes.filter((n) => childIds.has(n.id));
      const childEdges = liveEdges.filter((edge) => childIds.has(edge.source) && childIds.has(edge.target));
      if (childNodes.length === 0) {
        toast.warning(t('group.toast.emptyWarn'));
        return;
      }
      const groupNode = liveNodes.find((node) => node.id === groupId && node.type === 'group');
      setTargetGroupForPublish({
        id: groupId,
        title: groupTitle || t('template.modal.defaultName'),
        nodes: childNodes,
        edges: childEdges,
        verification: groupNode?.data?.publishVerification as GroupPublishVerification | undefined,
      });
      setIsPublishModalOpen(true);
    };

    const handleDeleteGroupEvent = (e: Event) => {
      const liveNodes = useCanvasStore.getState().nodes;
      const customEvt = e as CustomEvent<{ groupId: string; groupTitle: string }>;
      const { groupId, groupTitle } = customEvt.detail;
      const plan = planSingleNodeDeletion(liveNodes, groupId);
      setPendingDeleteGroup(
        plan.pendingGroupDelete
          ? { ...plan.pendingGroupDelete, groupTitle: groupTitle || plan.pendingGroupDelete.groupTitle }
          : {
              groupIds: [groupId],
              groupTitle: groupTitle || groupId,
              extraNodeIds: [],
              removeEdgeIds: [],
              descendantCount: descendantIdsOfGroup(liveNodes, groupId).length,
            },
      );
    };

    window.addEventListener('omnimux:workflow:execute-group', handleExecuteGroupEvent);
    window.addEventListener('omnimux:workflow:layout-group', handleLayoutGroupEvent);
    window.addEventListener('omnimux:workflow:batch-create-asset', handleBatchAssetEvent);
    window.addEventListener('omnimux:workflow:create-subworkflow', handleCreateSubworkflowEvent);
    window.addEventListener('omnimux:workflow:publish-app', handlePublishAppEvent);
    window.addEventListener('omnimux:workflow:delete-group', handleDeleteGroupEvent);

    return () => {
      window.removeEventListener('omnimux:workflow:execute-group', handleExecuteGroupEvent);
      window.removeEventListener('omnimux:workflow:layout-group', handleLayoutGroupEvent);
      window.removeEventListener('omnimux:workflow:batch-create-asset', handleBatchAssetEvent);
      window.removeEventListener('omnimux:workflow:create-subworkflow', handleCreateSubworkflowEvent);
      window.removeEventListener('omnimux:workflow:publish-app', handlePublishAppEvent);
      window.removeEventListener('omnimux:workflow:delete-group', handleDeleteGroupEvent);
    };
  }, [onExecuteNodeIds, handleAlignLayout, t]);

  const clipboard = useCanvasClipboard(setNodes, setSelectedElement, setPendingDeleteGroup);

  // W3 T3.4: release menu + rejection toast three-branch split.
  const connectionMenuTitle = t('menu.generateFromNode');
  const {
    menuState: connectionMenuState,
    onConnectStart: handleConnectStart,
    onConnectEnd: handleConnectEnd,
    onMenuSelect: handleConnectionMenuSelect,
    onMenuClose: handleConnectionMenuClose,
  } = useConnectionMenu({ onReject: publishStructureReject });

  const syncCanvasInteracting = useCallback(() => {
    const container = canvasContainerRef.current;
    if (!container) return;
    if (isDraggingNodesRef.current || isMovingCanvasRef.current) {
      container.setAttribute('data-canvas-interacting', 'true');
    } else {
      container.removeAttribute('data-canvas-interacting');
    }
  }, []);

  useEffect(() => {
    if (!isDraggingNodesRef.current) {
      sawDraggingNodeRef.current = false;
      return;
    }
    if (nodes.some((n) => n.dragging)) {
      sawDraggingNodeRef.current = true;
      return;
    }
    if (sawDraggingNodeRef.current) {
      isDraggingNodesRef.current = false;
      sawDraggingNodeRef.current = false;
      syncCanvasInteracting();
    }
  }, [nodes, syncCanvasInteracting]);

  useEffect(() => {
    const clearInteraction = () => {
      if (!isDraggingNodesRef.current && !isMovingCanvasRef.current) return;
      isDraggingNodesRef.current = false;
      sawDraggingNodeRef.current = false;
      isMovingCanvasRef.current = false;
      syncCanvasInteracting();
    };
    window.addEventListener('blur', clearInteraction);
    return () => window.removeEventListener('blur', clearInteraction);
  }, [syncCanvasInteracting]);

  // History recording: skip continuous drag frames and flush once on drag stop.
  useEffect(() => {
    if (!altDragClonedRef.current && !isDraggingNodesRef.current) {
      pushHistory();
    }
  }, [nodes, edges, pushHistory]);

  // Nodes carry the capability catalog down to node components via data
  // injection (plain object; island-internal, never persisted — stripped
  // before save by the persistence layer).
  // M5 perf: memoized — without this every editor re-render rebuilt all
  // node/data objects, defeating React Flow's internal node memoization and
  // re-rendering every (memo'd) MaterialNode on each keystroke/selection.
  useEffect(() => {
    if (refPickSession && !nodes.some((n) => n.id === refPickSession.targetNodeId)) {
      cancelRefPickSession();
    }
  }, [refPickSession, nodes, cancelRefPickSession]);

  const refPickClassification = useMemo(() => {
    if (!refPickSession) return null;
    return classifyCanvasRefPickCandidates({
      targetNodeId: refPickSession.targetNodeId,
      nodes: nodes as unknown as CanvasNode[],
      edges,
      allowedTypes: refPickSession.allowedTypes,
    });
  }, [refPickSession, nodes, edges]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      if (!useCanvasStore.getState().refPickSession) {
        onNodesChange(changes);
        return;
      }
      const filtered = changes.filter((change) => change.type !== 'select');
      if (filtered.length > 0) {
        onNodesChange(filtered);
      }
    },
    [onNodesChange],
  );

  const flowNodes = useMemo(() => {
    const prevCache = projectedNodeCacheRef.current;
    const nextCache = new Map<
      string,
      { source: Node; hidden: boolean; extraClassName: string; result: Node }
    >();
    const projectedList = nodes.map((node) => {
      const hidden = hiddenNodeIds.has(node.id);
      const pickClass = !refPickSession
        ? ''
        : node.id === refPickSession.targetNodeId
          ? 'wf-node--ref-pick-target'
          : refPickClassification?.connectedIds.has(node.id)
            ? 'wf-node--ref-pick-connected'
            : refPickClassification?.eligibleIds.has(node.id)
              ? 'wf-node--ref-pick-eligible'
              : 'wf-node--ref-pick-dimmed';
      const multiDropClass =
        multiDropHoverTarget?.nodeId === node.id
          ? multiDropHoverTarget.compatibility === 'invalid'
            ? 'wf-node--multi-drop-invalid'
            : 'wf-node--multi-drop-valid'
          : '';
      const extraClassName =
        pickClass && multiDropClass ? `${pickClass} ${multiDropClass}` : pickClass || multiDropClass;

      const cached = prevCache.get(node.id);
      if (
        cached &&
        cached.source === node &&
        cached.hidden === hidden &&
        cached.extraClassName === extraClassName
      ) {
        nextCache.set(node.id, cached);
        return cached.result;
      }

      const projected = projectGroupDimensions(node);
      const mergedClassName =
        [projected.className, extraClassName].filter(Boolean).join(' ') || undefined;
      const result: Node = {
        ...projected,
        ...(mergedClassName ? { className: mergedClassName } : {}),
        hidden,
      };
      nextCache.set(node.id, { source: node, hidden, extraClassName, result });
      return result;
    });
    projectedNodeCacheRef.current = nextCache;
    return projectedList;
  }, [nodes, hiddenNodeIds, refPickSession, refPickClassification, multiDropHoverTarget]);

  // 「项目」页「AI应用」卡片「编辑」的定位落点：等目标工作流组进入 nodes
  // （hydrateGraph 是异步的）后聚焦一次。同一 focusGroupId 只处理一次；
  // 目标组不在当前画布里时保持现状，不伪造定位成功。
  const focusedGroupRef = useRef<string | null>(null);
  useEffect(() => {
    const targetGroupId = typeof focusGroupId === 'string' ? focusGroupId.trim() : '';
    if (!targetGroupId || focusedGroupRef.current === targetGroupId) return;
    if (!nodes.some((node) => node.id === targetGroupId)) return;
    const focused = applyFocusCanvasNode({
      nodes: flowNodes,
      nodeId: targetGroupId,
      setCenter,
      setNodes,
    });
    if (focused) focusedGroupRef.current = targetGroupId;
  }, [focusGroupId, nodes, flowNodes, setCenter, setNodes]);

  const focusedClipReturn = useRef<string | undefined>(undefined);
  const viewportReady = reactFlowInstance.viewportInitialized;
  useEffect(() => {
    if (!clipMediaFocus || !viewportReady || focusedClipReturn.current === clipMediaFocus.requestId) return;
    const node = nodes.find(item => item.id === clipMediaFocus.nodeId && item.type === 'video_composition'
      && 'projectId' in item.data && item.data.projectId === clipMediaFocus.projectId && !hiddenNodeIds.has(item.id));
    if (node && applyFocusCanvasNode({ nodes: flowNodes, nodeId: node.id, setCenter, setNodes })) {
      focusedClipReturn.current = clipMediaFocus.requestId;
      setSelectedElement('node', node.id);
    }
  }, [clipMediaFocus, viewportReady, flowNodes, setCenter, setNodes, setSelectedElement]);

  // 连线入口：store.onConnect 内部经 mutation gateway 校验
  const handleConnect = useCallback(
    (connection: Connection) => {
      const plan = applyCanvasInputMutation({ addEdges: [connection] });
      if (plan.status === 'rejected') {
        publishStructureReject(t(rejectReasonKey(plan.reasonCode)));
      }
    },
    [applyCanvasInputMutation, publishStructureReject, t],
  );

  // 拖线过程中的实时校验（同 Gxgen isValidConnection 接线）
  // Issue #466：与 mutation gateway 使用同一 evaluator + 同一 catalog 注入。
  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      const state = useCanvasStore.getState();
      return validateConnection(connection, state.nodes, state.edges);
    },
    [],
  );

  // 工具栏添加节点（错位网格摆放，避免节点互相遮挡 Handle —— spike 坑 #2）；
  // 右键菜单可传入显式落点。
  // 「导入素材」：先弹系统选文件器，确认后再按文件落导入节点；取消则不建空节点。
  const getViewportSpawnPosition = useCallback(
    (index: number, nodeType?: string) => {
      if (typeof screenToFlowPosition === 'function') {
        const center = screenToFlowPosition(getCanvasScreenCenter());
        const zoom = typeof reactFlowInstance?.getViewport === 'function'
          ? reactFlowInstance.getViewport().zoom
          : 1;
        return planViewportSpawnPosition({
          center,
          existingNodes: useCanvasStore.getState().nodes,
          nodeType,
          zoom,
        });
      }
      return {
        x: 120 + (index % 3) * 420,
        y: 120 + Math.floor(index / 3) * 360,
      };
    },
    [screenToFlowPosition, getCanvasScreenCenter, reactFlowInstance],
  );

  const handleAddNode = useCallback(
    async (type: MaterialType | 'table' | 'video_composition' | 'import_asset' | 'director' | 'comfy-page', position?: { x: number; y: number }) => {
      const index = nodeCreateCounter.current;

      if (type === 'import_asset') {
        const ticket = importGuard.capture();
        if (!importGuard.isCurrent(ticket)) return;
        const picked = await pickLocalFiles().catch(() => null);
        if (!importGuard.isCurrent(ticket)) return;
        if (!picked || !picked.ok) {
          reportLocalFilePickerFailure(picked, t);
          return;
        }
        const paths = picked.body.paths ?? [];
        if (paths.length === 0) return;
        if (!workspaceId) {
          toast.warning(t('paste.noWorkspace'));
          return;
        }
        const ingested = await ingestPickedPathsToProjectDrafts(workspaceId, paths).catch(() => null);
        if (!importGuard.isCurrent(ticket)) return;
        const drafts = ingested?.drafts ?? [];
        if (drafts.length === 0) {
          toast.warning(t('picker.unsupported'));
          return;
        }
        const plan = planStandaloneImportNodes({ files: drafts, origin: position ?? { x: 0, y: 0 } });
        if (!plan.hasWork || !plan.addNodes?.length) return;
        let addNodes = plan.addNodes;
        if (!position) {
          const zoom = typeof reactFlowInstance?.getViewport === 'function'
            ? reactFlowInstance.getViewport().zoom
            : 1;
          const batchOrigin = typeof screenToFlowPosition === 'function'
            ? planViewportSpawnPosition({
                center: screenToFlowPosition(getCanvasScreenCenter()),
                existingNodes: useCanvasStore.getState().nodes,
                batchNodes: plan.addNodes,
                zoom,
              })
            : {
                x: 120 + (index % 3) * 420,
                y: 120 + Math.floor(index / 3) * 360,
              };
          addNodes = plan.addNodes.map((node) => ({
            ...node,
            position: {
              x: node.position.x + batchOrigin.x,
              y: node.position.y + batchOrigin.y,
            },
          }));
        }
        const applied = applyCanvasInputMutation({ addNodes });
        if (applied.status !== 'allowed') {
          toast.error(t('picker.commitFailed'));
          return;
        }
        const importedIds = new Set(addNodes.map((node) => node.id));
        setNodes((current) => current.map((node) => {
          if (importedIds.has(node.id)) return node;
          return node.selected ? { ...node, selected: false } : node;
        }));
        nodeCreateCounter.current += addNodes.length;
        return;
      }

      const targetPosition = position ?? getViewportSpawnPosition(index, type);

      if (type === 'table' || type === 'video_composition' || type === 'director' || type === 'comfy-page') {
        const created = createNode(type, targetPosition, `node_${type}_${Date.now()}`);
        if (!created) return;
        nodeCreateCounter.current += 1;
        setNodes((current) => appendWithSelectionReset(current, [{ ...created, selected: true } as never]));
        return;
      }

      const result = createMaterialNode(type as MaterialType, targetPosition);
      if (result.nodes.length === 0) return;
      const addedNodes = result.nodes.map((node) => ({ ...node, selected: true }));
      const applied = applyCanvasInputMutation({
        addNodes: addedNodes,
        nodePatches: nodes
          .filter((node) => node.selected)
          .map((node) => ({ nodeId: node.id, data: {}, node: { selected: false } })),
      });
      if (applied.status !== 'allowed') return;
      nodeCreateCounter.current += 1;
    },
    [nodes, setNodes, applyCanvasInputMutation, importGuard, getViewportSpawnPosition, screenToFlowPosition, getCanvasScreenCenter, reactFlowInstance, t, workspaceId],
  );

  // 删除键：级联删除（经 mutation gateway，自动清 dangling edges）
  const handleDelete = useCallback(
    (deletedElements: { nodes: Node[]; edges: Edge[] }) => {
      if (typeof document !== 'undefined' && document.querySelector('.wf-modal-overlay, [aria-modal="true"]')) {
        return;
      }
      const nodeIds = deletedElements.nodes.map((n) => n.id);
      const edgeIds = deletedElements.edges.map((e) => e.id);
      if (nodeIds.length === 0 && edgeIds.length === 0) return;
      applyCanvasInputMutation({ removeNodeIds: nodeIds, removeEdgeIds: edgeIds }, { undoStep: true });
    },
    [applyCanvasInputMutation],
  );

  const canvasPaste = useCanvasPaste({
    workspaceId,
    canvasContainerRef,
    screenToFlowPosition,
    getCanvasScreenCenter,
    reactFlowInstance,
    clipboard,
    applyCanvasInputMutation,
    setSelectedElement,
    importGuard,
    t,
  });

  const handleRevealNodeFileLocation = useCallback(
    async (nodeId: string) => {
      if (!workspaceId) {
        toast.error(t('nodeFile.revealFailed'));
        return;
      }
      const node = useCanvasStore.getState().nodes.find((item) => item.id === nodeId);
      const info = resolveNodeLocalFileTarget(
        node ? { id: node.id, type: node.type, data: node.data as Record<string, unknown> } : null,
        workspaceId,
      );
      if (!info.supported || !info.target) {
        toast.warning(t('menu.revealFileLocationUnavailable'));
        return;
      }
      const result = await revealCanvasNodeFileLocation(workspaceId, info.target);
      if (!result.ok) {
        toast.error(t(result.errorKey));
      }
    },
    [t, workspaceId],
  );

  const {
    menu,
    handleNodeContextMenu,
    handlePaneContextMenu,
    handleSelectionContextMenu,
    closeMenu,
    handleMenuAction,
    handleAddNodeFromMenu,
  } = useCanvasContextMenu({
    screenToFlowPosition,
    setNodes,
    copySelectedNodes: canvasPaste.copySelectedNodesWithSystemSync,
    pasteNodes: (targetPosition) => {
      void canvasPaste.pasteAtPosition(targetPosition);
    },
    duplicateSelectedNodes: clipboard.duplicateSelectedNodes,
    deleteSelectedNodes: clipboard.deleteSelectedNodes,
    selectAllNodes: clipboard.selectAllNodes,
    clearSelection: clipboard.clearSelection,
    undo,
    redo,
    onExecuteNodeIds,
    onAddNode: handleAddNode,
    onCreateWorkflow: handleCreateWorkflowFromMenu,
    onRevealNodeFileLocation: (nodeId) => {
      void handleRevealNodeFileLocation(nodeId);
    },
    setSelectedElement,
    onConfirmGroupDelete: setPendingDeleteGroup,
  });

  const nodeRevealInfo = useMemo(() => {
    const context = menu.context;
    if (!menu.visible || context.type !== 'node') {
      return { supported: false, target: null };
    }
    const targetNode = nodes.find((item) => item.id === context.nodeId);
    return resolveNodeLocalFileTarget(
      targetNode ? { id: targetNode.id, type: targetNode.type, data: targetNode.data as Record<string, unknown> } : null,
      workspaceId,
    );
  }, [menu.context, menu.visible, nodes, workspaceId]);

  // 项目资产按所属工作区解析相对路径；原生导入仍使用绝对路径。
  const mountImportFromAsset = useCallback(
    (asset: AssetRecord | Record<string, unknown>, position: { x: number; y: number }) => {
      const classified = classifyAssetImport(asset, workspaceId);
      if (!classified.ok) {
        toast.warning(t(classified.reason === 'unsupported' ? 'picker.unsupported' : 'picker.needPath'));
        return false;
      }
      const plan = planStandaloneImportNodes({ files: [classified.draft], origin: position });
      if (!plan.hasWork || !plan.addNodes?.length) {
        toast.warning(t('picker.unsupported'));
        return false;
      }
      const applied = applyCanvasInputMutation({ addNodes: plan.addNodes });
      if (applied.status !== 'allowed') {
        toast.error(t('picker.commitFailed'));
        return false;
      }
      const importedIds = new Set(plan.addNodes.map((node) => node.id));
      setNodes((current) => current.map((node) => {
        if (importedIds.has(node.id)) return node;
        return node.selected ? { ...node, selected: false } : node;
      }));
      nodeCreateCounter.current += plan.addNodes.length;
      const first = plan.addNodes[0];
      if (first) setSelectedElement('node', first.id);
      return true;
    },
    [applyCanvasInputMutation, setNodes, setSelectedElement, t, workspaceId],
  );

  const handleInsertAsset = useCallback(
    (asset: AssetRecord) => {
      const count = nodeCreateCounter.current;
      const position = getViewportSpawnPosition(count, asset.type);
      mountImportFromAsset(asset, position);
    },
    [getViewportSpawnPosition, mountImportFromAsset],
  );

  const handleBatchAddToConversation = useCallback(() => {
    const liveSelected = useCanvasStore.getState().nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const { payloads } = planBatchConversationPayloads(liveSelected as unknown as CanvasNode[]);
    if (payloads.length === 0) {
      toast.warning(t('multiSelect.toast.noChatMaterial'));
      return;
    }
    let attachedCount = 0;
    let quotaHit = false;
    for (const payload of payloads) {
      const res = deliverToConversation(payload, undefined, { silentToast: true });
      if (res.attached) {
        attachedCount += 1;
      } else if (res.receipt?.reason === 'quota-exceeded') {
        quotaHit = true;
        break;
      }
    }
    if (attachedCount > 0) {
      toast.success(t('multiSelect.toast.addedToChat').replace('{count}', String(attachedCount)));
    }
    if (quotaHit) {
      toast.warning(t('multiSelect.toast.chatQuotaLimit'));
    }
  }, [hiddenNodeIds, t]);

  const handleQuickSendToClip = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    const plan = planQuickSendToClip(
      liveSelected as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
    );
    if (!plan.ok) {
      toast.warning(t('multiSelect.toast.noClipMedia'));
      return;
    }
    const applied = applyCanvasInputMutation(
      {
        addNodes: plan.addNodes,
        addEdges: plan.addEdges,
        nodePatches: liveState.nodes
          .filter((n) => n.selected)
          .map((n) => ({ nodeId: n.id, data: {}, node: { selected: false } })),
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('picker.commitFailed'));
      return;
    }
    setSelectedElement('node', plan.newNodeId);
  }, [applyCanvasInputMutation, hiddenNodeIds, setSelectedElement, t]);

  const handleMultiSelectFanIn = useCallback(
    (targetKind: MultiSelectFanInTargetKind, targetPosition?: { x: number; y: number }) => {
      const liveState = useCanvasStore.getState();
      const liveSelected = liveState.nodes.filter(
        (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
      );
      const plan = planMultiSelectFanInMutation({
        selectedNodes: liveSelected as unknown as CanvasNode[],
        targetKind,
        targetPosition,
        allNodes: liveState.nodes as unknown as CanvasNode[],
      });
      if (!plan) {
        toast.warning(t('multiSelect.toast.fanInIncompatible'));
        return;
      }
      const applied = applyCanvasInputMutation(
        {
          addNodes: plan.addNodes,
          addEdges: plan.addEdges,
          nodePatches: liveState.nodes
            .filter((n) => n.selected)
            .map((n) => ({ nodeId: n.id, data: {}, node: { selected: false } })),
        },
        { undoStep: true },
      );
      if (applied.status !== 'allowed') {
        publishStructureReject(t(rejectReasonKey(applied.reasonCode)));
        return;
      }
      setSelectedElement('node', plan.newNodeId);
    },
    [applyCanvasInputMutation, hiddenNodeIds, publishStructureReject, setSelectedElement, t],
  );

  const handleMultiSelectDropOnNode = useCallback(
    (hit: MultiSelectDropTargetHit) => {
      const liveState = useCanvasStore.getState();
      const liveSelected = liveState.nodes.filter(
        (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
      );
      if (liveSelected.length < 2) return;

      const freshPlan = planMultiSelectBatchConnectToTarget({
        selectedNodes: liveSelected as unknown as CanvasNode[],
        targetNodeId: hit.nodeId,
        allNodes: liveState.nodes as unknown as CanvasNode[],
        allEdges: liveState.edges,
      });

      if (freshPlan.compatibility === 'invalid' || freshPlan.addEdges.length === 0) {
        const message = t(rejectReasonKey(freshPlan.reasonCode));
        publishStructureReject(message);
        return;
      }

      const applied = applyCanvasInputMutation(
        {
          addEdges: freshPlan.addEdges,
          nodePatches: liveState.nodes
            .filter((n) => n.selected)
            .map((n) => ({ nodeId: n.id, data: {}, node: { selected: false } }))
            .concat([{ nodeId: hit.nodeId, data: {}, node: { selected: true } }]),
        },
        { undoStep: true },
      );

      if (applied.status !== 'allowed') {
        const message = t(rejectReasonKey(applied.reasonCode));
        publishStructureReject(message);
        return;
      }

      setSelectedElement('node', hit.nodeId);
    },
    [applyCanvasInputMutation, hiddenNodeIds, publishStructureReject, setSelectedElement, t],
  );

  const handleQuickConnect = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const liveSelected = liveState.nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    if (liveSelected.length < 2) {
      toast.warning(t('multiSelect.toast.needTwoToConnect'));
      return;
    }
    const plan = planQuickConnectEdges(
      liveSelected as unknown as CanvasNode[],
      liveState.nodes as unknown as CanvasNode[],
      liveState.edges,
    );
    if (plan.addEdges.length === 0) {
      toast.warning(t('multiSelect.toast.noConnectable'));
      return;
    }
    const applied = applyCanvasInputMutation({ addEdges: plan.addEdges }, { undoStep: true });
    if (applied.status === 'rejected') {
      publishStructureReject(t(rejectReasonKey(applied.reasonCode)));
    }
  }, [applyCanvasInputMutation, hiddenNodeIds, publishStructureReject, t]);

  const handleRunSelectedNode = useCallback(() => {
    const liveSelected = useCanvasStore.getState().nodes.filter(
      (n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id),
    );
    if (liveSelected.length !== 1) return;
    const target = liveSelected[0]!;
    const data = (target.data || {}) as Record<string, unknown>;
    if (target.type !== 'material' || data.nodeKind === 'import') return;
    window.dispatchEvent(new CustomEvent('omnimux:workflow:trigger-generate', { detail: { nodeId: target.id } }));
  }, [hiddenNodeIds]);

  const handleQuickAddAtCursor = useCallback(() => {
    setTabAddMenu((prev) => {
      if (prev) return null;
      const rect = canvasContainerRef.current?.getBoundingClientRect();
      const pointer = lastPointerRef.current;
      const hasPointerInside = Boolean(
        rect && pointer
        && pointer.x >= rect.left && pointer.x <= rect.right
        && pointer.y >= rect.top && pointer.y <= rect.bottom,
      );
      const clientX = hasPointerInside && pointer
        ? pointer.x
        : (rect ? rect.left + rect.width / 2 : 400);
      const clientY = hasPointerInside && pointer
        ? pointer.y
        : (rect ? rect.top + rect.height / 2 : 300);
      const flowPos = typeof screenToFlowPosition === 'function'
        ? screenToFlowPosition({ x: clientX, y: clientY })
        : { x: 240, y: 180 };
      const relX = rect ? clientX - rect.left : clientX;
      const relY = rect ? clientY - rect.top : clientY;
      const maxX = Math.max(16, (rect?.width ?? 800) - 260);
      const maxY = Math.max(64, (rect?.height ?? 600) - 430);
      return {
        screenX: Math.round(Math.min(Math.max(16, relX), maxX)),
        screenY: Math.round(Math.min(Math.max(64, relY), maxY)),
        flowPos,
      };
    });
  }, [screenToFlowPosition]);

  const closeAssetsDrawer = useCallback(() => {
    setIsAssetsOpen(false);
    setOutlineFocusSearchSeq(0);
  }, []);

  const toggleAssetsDrawer = useCallback(() => {
    setIsAssetsOpen((prev) => {
      if (prev) setOutlineFocusSearchSeq(0);
      return !prev;
    });
  }, []);

  const beginCanvasMove = useCallback(() => {
    isMovingCanvasRef.current = true;
    syncCanvasInteracting();
  }, [syncCanvasInteracting]);

  const endCanvasMove = useCallback(() => {
    isMovingCanvasRef.current = false;
    syncCanvasInteracting();
  }, [syncCanvasInteracting]);

  const handleNodeDragStart = useCallback(
    (event: React.MouseEvent | MouseEvent | TouchEvent, draggedNode: Node) => {
      isDraggingNodesRef.current = true;
      sawDraggingNodeRef.current = false;
      syncCanvasInteracting();
      if (!('altKey' in event) || !event.altKey || altDragClonedRef.current) return;
      const liveState = useCanvasStore.getState();
      const sources = draggedNode.selected
        ? liveState.nodes.filter((n) => n.selected && n.type !== 'group' && !hiddenNodeIds.has(n.id))
        : (draggedNode.type !== 'group' ? [draggedNode as CanvasNode] : []);
      if (sources.length === 0) return;

      const clip = copyNodesToClipboard(
        sources.map((n) => ({ ...n, selected: true })) as unknown as CanvasNode[],
        liveState.edges,
      );
      if (clip.nodes.length === 0) return;
      const minX = Math.min(...clip.nodes.map((n) => n.position.x));
      const minY = Math.min(...clip.nodes.map((n) => n.position.y));
      const maxX = Math.max(...clip.nodes.map((n) => n.position.x));
      const maxY = Math.max(...clip.nodes.map((n) => n.position.y));
      const pasted = pasteFromClipboard(clip, { x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
      if (!pasted) return;

      altDragClonedRef.current = true;
      const stationaryClones = pasted.nodes.map((clone, idx) => ({
        ...clone,
        selected: false,
        ...(sources[idx]?.parentId ? { parentId: sources[idx]!.parentId } : {}),
      }));
      applyCanvasInputMutation(
        {
          addNodes: stationaryClones,
          addEdges: pasted.edges,
        },
        { undoStep: false },
      );
    },
    [applyCanvasInputMutation, hiddenNodeIds, syncCanvasInteracting],
  );

  const handleNodeDragStop = useCallback(() => {
    isDraggingNodesRef.current = false;
    sawDraggingNodeRef.current = false;
    syncCanvasInteracting();
    if (altDragClonedRef.current) {
      altDragClonedRef.current = false;
      pushHistory(true);
      return;
    }
    pushHistory();
  }, [pushHistory, syncCanvasInteracting]);

  // 按拓扑连接自动分层整理画布（⌥⇧F / 顶栏按钮，组容器整体平移，孤立节点网格收纳）
  const handleAlignGrid = useCallback(() => {
    const liveState = useCanvasStore.getState();
    const nextNodes = planDagTidyLayout(liveState.nodes as any, liveState.edges);
    const changed = nextNodes.some((next, idx) => {
      const prev = liveState.nodes[idx];
      return !prev || prev.position.x !== next.position.x || prev.position.y !== next.position.y;
    });
    if (!changed) return;
    pushHistory();
    setNodes(() => nextNodes as any);
  }, [pushHistory, setNodes]);

  // 键盘快捷键全集
  useKeyboardShortcuts({
    onCopy: clipboard.copySelectedNodes,
    onPaste: () => clipboard.pasteNodes(),
    delegateClipboardToNative: true,
    onSelectAll: clipboard.selectAllNodes,
    onDeleteSelected: clipboard.deleteSelectedNodes,
    onClearSelection: clipboard.clearSelection,
    onDuplicate: clipboard.duplicateSelectedNodes,
    onGroupSelected: handleGroupSelected,
    onUngroupSelected: () => {
      const selectedGroup = nodes.find((n) => n.selected && n.type === 'group');
      if (selectedGroup) {
        ungroup(selectedGroup.id);
      }
    },
    onUndo: undo,
    onRedo: redo,
    hasSelection,
    hasNodeSelection,
    onToggleAssets: toggleAssetsDrawer,
    onToggleShortcuts: () => setIsShortcutsOpen((prev) => !prev),
    onToggleMinimap: () => setIsMinimapOpen((prev) => !prev),
    onToggleAddMenu: () => setIsAddMenuOpen((prev) => !prev),
    onSetPointerMode: (mode) => setPointerMode(mode),
    onFitView: () => fitView(FIT_VIEW_OPTIONS),
    onResetZoom: () => zoomTo(1),
    onQuickAddAtCursor: handleQuickAddAtCursor,
    onFocusNodeSearch: () => {
      setIsAssetsOpen(true);
      setOutlineFocusSearchSeq((seq) => seq + 1);
    },
    onQuickConnect: handleQuickConnect,
    onRunSelectedNode: handleRunSelectedNode,
    onTidyLayout: handleAlignGrid,
    onCategoryKey: (catIdx) => {
      setIsAssetsOpen(true);
      setAssetsCategoryIndex(catIdx);
    },
  });

  const handleNodeClick = useCallback(
    (event: React.MouseEvent, node: Node) => {
      const activePick = useCanvasStore.getState().refPickSession;
      if (activePick) {
        event.stopPropagation();
        if (!refPickClassification?.eligibleIds.has(node.id)) {
          return;
        }
        const liveState = useCanvasStore.getState();
        const commitPlan = planCanvasRefPickCommit({
          targetNodeId: activePick.targetNodeId,
          sourceNodeId: node.id,
          nodes: liveState.nodes as unknown as CanvasNode[],
          edges: liveState.edges,
          catalog: liveState.catalogRuntime,
          targetSlot: activePick.targetSlot,
        });
        if (commitPlan.status !== 'allowed' || !commitPlan.mutation) {
          publishStructureReject(t(rejectReasonKey(commitPlan.reasonCode)));
          return;
        }
        const applied = applyCanvasInputMutation(commitPlan.mutation, { undoStep: true });
        if (applied.status !== 'allowed') {
          publishStructureReject(t(rejectReasonKey(applied.reasonCode)));
          return;
        }
        recordRefPickNode(node.id);
        return;
      }
      setSelectedElement('node', node.id);
    },
    [applyCanvasInputMutation, publishStructureReject, recordRefPickNode, refPickClassification, setSelectedElement, t],
  );

  const handlePaneClick = useCallback(() => {
    canvasContainerRef.current?.focus?.({ preventScroll: true });
    if (useCanvasStore.getState().refPickSession) {
      setTabAddMenu(null);
      closeMenu();
      return;
    }
    setSelectedElement('none', null);
    setTabAddMenu(null);
    closeMenu();
  }, [setSelectedElement, closeMenu]);

  const handleEditorBackdropClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (useCanvasStore.getState().refPickSession) {
        handlePaneClick();
        return;
      }
      useCanvasStore.getState().clearSelection();
      handlePaneClick();
    },
    [handlePaneClick],
  );

  const handleFocusCanvasNode = useCallback(
    (nodeId: string) => {
      const collapsedAncestors = findCollapsedAncestorGroupIds(useCanvasStore.getState().nodes, nodeId);
      for (const gid of collapsedAncestors) {
        toggleGroupCollapse(gid);
      }
      applyFocusCanvasNode({
        nodes: useCanvasStore.getState().nodes,
        nodeId,
        setCenter,
        setNodes,
      });
    },
    [setCenter, setNodes, toggleGroupCollapse],
  );

  const canvasFileDrop = useCanvasFileDrop({
    workspaceId,
    screenToFlowPosition,
    applyCanvasInputMutation,
    setSelectedElement,
    importGuard,
    onFocusCanvasNode: handleFocusCanvasNode,
    onMountAsset: mountImportFromAsset,
    t,
  });

  // 资产从抽屉/大纲拖入（omnimux-asset / omnimux-canvas-node）与外部文件拖入统一分流
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      canvasFileDrop.handleDrop(e);
    },
    [canvasFileDrop],
  );

  return (
    <div
      ref={canvasContainerRef}
      className="wf-canvas-editor"
      tabIndex={-1}
      data-pointer-mode={pointerMode}
      data-ref-pick-active={refPickSession ? 'true' : undefined}
      style={{ position: 'relative', height: '100%' }}
      onClick={handleEditorBackdropClick}
      onDragOverCapture={canvasFileDrop.handleCaptureDragOver}
      onMouseMove={(e) => {
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
      }}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        isValidConnection={isValidConnection}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onNodeClick={handleNodeClick}
        onNodeMouseEnter={handleNodeMouseEnter}
        onNodeMouseLeave={handleNodeMouseLeave}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        onMoveStart={beginCanvasMove}
        onMoveEnd={endCanvasMove}
        onPaneClick={handlePaneClick}
        onNodeContextMenu={handleNodeContextMenu}
        onPaneContextMenu={handlePaneContextMenu}
        onDragEnter={canvasFileDrop.handleDragEnter}
        onDragOver={canvasFileDrop.handleDragOver}
        onDragLeave={canvasFileDrop.handleDragLeave}
        onDrop={handleDrop}
        onSelectionContextMenu={handleSelectionContextMenu}
        onDelete={handleDelete}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        defaultViewport={DEFAULT_VIEWPORT}
        minZoom={CANVAS_ZOOM_CONFIG.minZoom}
        maxZoom={CANVAS_ZOOM_CONFIG.maxZoom}
        snapToGrid={snapToGrid}
        snapGrid={SNAP_GRID}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode="Meta"
        panOnDrag={pointerMode === 'pan' ? true : PAN_ON_DRAG}
        panOnScroll
        panOnScrollMode={PanOnScrollMode.Free}
        zoomOnScroll
        zoomOnPinch
        selectionOnDrag={pointerMode === 'select'}
        selectionMode={SelectionMode.Partial}
        defaultEdgeOptions={DEFAULT_CANVAS_EDGE_OPTIONS}
        connectOnClick={false}
        connectionRadius={CONNECTION_RADIUS}
        // M5 perf baseline: viewport culling only for large graphs (>80 nodes) so
        // medium-sized canvases don't pay mount/unmount churn during pan.
        onlyRenderVisibleElements={nodes.length > 80}
      >
        <Background color="var(--wb-grid-dot, #C9CBD6)" gap={48} size={3.5} variant={BackgroundVariant.Dots} />
      </ReactFlow>
      {canvasFileDrop.isFileDragOver && (
        <div
          className="wf-canvas-drop-overlay"
          data-testid="wf-canvas-drop-overlay"
          aria-hidden="true"
        >
          <div className="wf-canvas-drop-overlay__badge">
            <Upload size={16} aria-hidden="true" />
            <span>
              {canvasFileDrop.dragFileCount > 1
                ? t('drop.overlayHintCount').replace('{count}', String(canvasFileDrop.dragFileCount))
                : t('drop.overlayHint')}
            </span>
          </div>
        </div>
      )}
      <CanvasZoomSync containerRef={canvasContainerRef} />

      {/* 顶部控制栏：创作页切换与视口工具共享弹性顶栏，窄屏自动折行防重叠 */}
      <div className="wf-canvas-top-bar">
        {/* 顶部左侧创作页切换与管理胶囊 */}
        <CanvasPageHeader
          workspaceId={workspaceId ?? null}
          sessionId={sessionId}
          onSwitchWorkspaceId={onSwitchWorkspaceId}
        />

        {/* 顶部右侧控制栏胶囊 */}
        <HeaderControls
          isMinimapOpen={isMinimapOpen}
          onToggleMinimap={() => setIsMinimapOpen((prev) => !prev)}
          onAlignGrid={handleAlignGrid}
          edgesHidden={edgesHidden}
          onToggleEdgesHidden={toggleEdgesHidden}
          snapToGrid={snapToGrid}
          onToggleSnapToGrid={toggleSnapToGrid}
          isQueueOpen={isQueueOpen}
          onToggleQueue={() => setIsQueueOpen((prev) => !prev)}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
        />
      </div>

      {/* 执行队列面板：纯只读消费调度状态（Issue 3625） */}
      <ExecutionQueuePanel
        open={isQueueOpen}
        onClose={() => setIsQueueOpen(false)}
        onFocusNode={handleFocusCanvasNode}
      />

      {/* 浮动小地图 Popover */}
      {isMinimapOpen && (
        <div className="wf-minimap-popover nodrag nopan">
          <MiniMap pannable zoomable />
        </div>
      )}

      {/* 底部悬浮控制坞 */}
      <Toolbar
        onAddNode={handleAddNode}
        pointerMode={pointerMode}
        onPointerModeChange={setPointerMode}
        onOpenAssets={toggleAssetsDrawer}
        onOpenHelp={() => setIsShortcutsOpen((prev) => !prev)}
        isAssetsOpen={isAssetsOpen}
        isAddMenuOpen={isAddMenuOpen}
        onToggleAddMenu={() => setIsAddMenuOpen((prev) => !prev)}
        templates={workflowTemplates}
        onInsertTemplate={(id) => { void handleInsertTemplate(id); }}
        onCreateWorkflow={() => setCreateWorkflowModalOpen(true)}
      />

      {/* 项目资产抽屉 (带防护隔离，保证画布永远不黑屏) */}
      {isAssetsOpen && (
        <DrawerErrorBoundary onClose={closeAssetsDrawer}>
          <AssetsDrawer
            isOpen={isAssetsOpen}
            onClose={closeAssetsDrawer}
            onInsertAsset={handleInsertAsset}
            workspaceId={workspaceId}
            nodes={flowNodes}
            onFocusNode={handleFocusCanvasNode}
            focusSearchSeq={outlineFocusSearchSeq}
          />
        </DrawerErrorBoundary>
      )}

      {/* 快捷键帮助浮窗 */}
      <ShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />

      {/* 发布为 AI 应用向导弹窗 (精准收敛至模板打组) */}
      <PublishWizardModalV2
        isOpen={isPublishModalOpen}
        onClose={() => {
          setIsPublishModalOpen(false);
          setTargetGroupForPublish(null);
        }}
        nodes={targetGroupForPublish ? targetGroupForPublish.nodes : nodes}
        edges={targetGroupForPublish ? targetGroupForPublish.edges : edges}
        workflowName={targetGroupForPublish?.title}
        groupId={targetGroupForPublish?.id}
        groupVerification={targetGroupForPublish?.verification}
        onRequestGroupRun={() => {
          const groupId = targetGroupForPublish?.id;
          setIsPublishModalOpen(false);
          if (groupId) {
            window.dispatchEvent(new CustomEvent('omnimux:workflow:execute-group', {
              detail: { groupId },
            }));
          }
        }}
        catalog={catalog}
        workspaceId={workspaceId}
      />

      {/* 多选浮动工具栏与右侧聚合输出手柄（隔离视口订阅，仅 >=2 节点选中时挂载） */}
      {selectedRegularNodes.length >= 2 && (
        <MultiSelectOverlay
          containerRef={canvasContainerRef}
          selectedRegularNodes={selectedRegularNodes as unknown as CanvasNode[]}
          allNodes={nodes as unknown as CanvasNode[]}
          allEdges={edges}
          hiddenNodeIds={hiddenNodeIds}
          canAddToConversation={batchChatPlan.payloads.length > 0}
          canSendToClip={clipPlan.ok}
          showMergeVideos={mergeVideosPlan.videoCount >= 2}
          canMergeVideos={mergeVideosPlan.ok}
          showCompareVideos={compareVideosPlan.isPair}
          canCompareVideos={compareVideosPlan.ok}
          showSlideshow={slideshowPlan.show}
          canSlideshow={slideshowPlan.ok}
          showLipSync={lipSyncPlan.isPair}
          canLipSync={lipSyncPlan.ok}
          onGroup={handleGroupSelected}
          onCreateAsset={handleMultiSelectCreateAsset}
          onLayout={(type) => handleAlignLayout(type)}
          onDuplicate={clipboard.duplicateSelectedNodes}
          onAddToConversation={handleBatchAddToConversation}
          onSendToClip={handleQuickSendToClip}
          onMergeVideos={handleOpenMergeVideosModal}
          onCompareVideos={handleOpenCompareVideosModal}
          onSlideshow={handleOpenSlideshowModal}
          onLipSync={handleOpenLipSyncModal}
          onSelectTarget={handleMultiSelectFanIn}
          onDropOnNode={handleMultiSelectDropOnNode}
          onHoverTargetChange={setMultiDropHoverTarget}
        />
      )}

      {/* Tab 光标位置快速添加节点浮层 */}
      {tabAddMenu && (
        <div
          ref={tabAddPopoverRef}
          data-testid="wf-tab-add-popover"
          className="wf-cursor-spawn-popover nodrag nopan"
          style={{ left: `${tabAddMenu.screenX}px`, top: `${tabAddMenu.screenY}px` }}
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
        >
          <AddNodeMenu
            scope="dock"
            autoFocusSearch
            onSelect={(type) => {
              void handleAddNode(type, tabAddMenu.flowPos);
              setTabAddMenu(null);
            }}
          />
        </div>
      )}

      <ContextMenu
        x={menu.x}
        y={menu.y}
        visible={menu.visible}
        context={menu.context}
        onClose={closeMenu}
        onAction={handleMenuAction}
        onAddNode={handleAddNodeFromMenu}
        canUndo={canUndo}
        canRedo={canRedo}
        hasClipboard={clipboard.hasClipboard}
        canPaste
        hasSelection={hasSelection}
        showRevealFileLocation={nodeRevealInfo.supported}
        canRevealFileLocation={Boolean(nodeRevealInfo.target)}
        revealFileLocationDisabledReason={t('menu.revealFileLocationUnavailable')}
      />

      <CanvasNodeActionMenu
        visible={connectionMenuState.visible}
        x={connectionMenuState.x}
        y={connectionMenuState.y}
        title={connectionMenuTitle}
        options={connectionMenuState.options}
        onSelect={handleConnectionMenuSelect}
        onClose={handleConnectionMenuClose}
      />

      {/* 全屏独立电子表格舞台 */}
      <SpreadsheetStage />

      {/* 全屏独立文本/剧本编辑器舞台 */}
      <TextStage />

      {/* 批量保存资产弹窗 */}
      <BatchCreateAssetModal
        isOpen={batchAssetModalOpen}
        onClose={() => setBatchAssetModalOpen(false)}
        items={batchAssetItems}
      />

      {/* 创建可复用模板弹窗 */}
      <CreateWorkflowModal
        isOpen={createWorkflowModalOpen}
        onClose={() => {
          setCreateWorkflowModalOpen(false);
          setTargetGroupForWorkflow(null);
        }}
        groupId={targetGroupForWorkflow?.id}
        defaultTitle={targetGroupForWorkflow?.title}
        nodeCount={targetGroupForWorkflow?.nodeCount ?? canvasTemplateScope.nodeCount}
        onConfirm={async (payload) => {
          // 组右键入口 = 该组范围；入口卡入口 = 整块画布（Issue 3659）。
          const scope = resolveWorkflowTemplateScope(nodes, edges, targetGroupForWorkflow?.id ?? null);
          if (scope.nodeCount === 0) throw new Error(t('template.emptyCanvas'));
          const result = await createTemplate({
            name: payload.name,
            description: payload.description,
            tags: payload.tags,
            // 模板是扁平快照：组容器不在 payload 里，落库前统一丢掉悬空父引用（Issue 3662）。
            nodes: sanitizeNodes(toFlatTemplateSnapshot(scope.nodes)),
            edges: sanitizeEdges(scope.edges),
          });
          if (!result.ok || !result.body.template) {
            throw new Error(result.body.message || result.body.error || t('template.modal.failed'));
          }
          await refreshWorkflowTemplates();
        }}
      />

      {/* 页面顶部统一浮动栈：参考拾取条与通知气泡协同排布，零重叠 */}
      <div className="wf-canvas-top-stack nodrag nopan">
        {refPickSession ? (
          <CanvasRefPickBanner
            targetLabel={refPickSession.targetLabel}
            pickedCount={refPickSession.pickedNodeIds.length}
            onReturnToTarget={() => {
              const targetId = refPickSession.targetNodeId;
              cancelRefPickSession();
              handleFocusCanvasNode(targetId);
            }}
            onCancel={cancelRefPickSession}
          />
        ) : null}
        <CanvasNoticeHost />
      </div>

      <CustomModal
        open={Boolean(pendingDeleteGroup)}
        onCancel={() => setPendingDeleteGroup(null)}
        title={t('group.deleteModalTitle')}
        width={400}
        footer={
          <>
            <button
              type="button"
              className="wf-modal-btn wf-modal-btn--secondary"
              autoFocus
              onClick={() => setPendingDeleteGroup(null)}
            >
              {t('group.deleteModalCancel')}
            </button>
            <button
              type="button"
              className="wf-modal-btn wf-modal-btn--danger"
              onClick={() => {
                if (!pendingDeleteGroup) return;
                const liveNodeIds = new Set<string>([
                  ...pendingDeleteGroup.groupIds,
                  ...pendingDeleteGroup.extraNodeIds,
                ]);
                for (const groupId of pendingDeleteGroup.groupIds) {
                  for (const childId of descendantIdsOfGroup(nodes, groupId)) {
                    liveNodeIds.add(childId);
                  }
                }
                applyCanvasInputMutation(
                  {
                    removeNodeIds: Array.from(liveNodeIds),
                    ...(pendingDeleteGroup.removeEdgeIds.length > 0
                      ? { removeEdgeIds: pendingDeleteGroup.removeEdgeIds }
                      : {}),
                  },
                  { undoStep: true },
                );
                setPendingDeleteGroup(null);
              }}
            >
              {t('group.deleteModalConfirm')}
            </button>
          </>
        }
      >
        <p className="wf-modal-desc">
          {pendingDeleteGroup
            ? formatGroupDeleteConfirmMessage(pendingDeleteGroup, {
                single: t('group.deleteConfirm'),
                multi: t('group.deleteConfirmMulti'),
                extraSuffix: t('group.deleteConfirmExtraSuffix'),
                extraNodes: t('group.deleteConfirmExtraNodes'),
                extraEdges: t('group.deleteConfirmExtraEdges'),
                extraJoiner: t('group.deleteConfirmExtraJoiner'),
              })
            : ''}
        </p>
      </CustomModal>

      <VideoMergeModal
        open={mergeModalClips !== null}
        clips={mergeModalClips ?? []}
        onConfirm={(orderedClips, draft) => {
          const openedWs = mergeModalWorkspaceIdRef.current;
          setMergeModalClips(null);
          mergeModalWorkspaceIdRef.current = null;
          if (!openedWs || openedWs !== workspaceIdRef.current) return;
          void videoMergeAction.runMergeVideos(orderedClips, draft);
        }}
        onClose={() => {
          setMergeModalClips(null);
          mergeModalWorkspaceIdRef.current = null;
        }}
      />

      <VideoCompareModal
        open={compareModalClips !== null}
        clips={compareModalClips ?? []}
        onConfirm={(orderedClips, draft) => {
          const openedWs = compareModalWorkspaceIdRef.current;
          setCompareModalClips(null);
          compareModalWorkspaceIdRef.current = null;
          if (!openedWs || openedWs !== workspaceIdRef.current) return;
          void videoCompareAction.runCompareVideos(orderedClips, draft);
        }}
        onClose={() => {
          setCompareModalClips(null);
          compareModalWorkspaceIdRef.current = null;
        }}
      />

      <ImageSlideshowModal
        open={slideshowModalState !== null}
        images={slideshowModalState?.images ?? []}
        audioCandidates={slideshowModalState?.audios ?? []}
        initialAudioNodeId={slideshowModalState?.initialAudioNodeId}
        onConfirm={(orderedImages, selectedAudio, draft) => {
          const openedWs = slideshowModalWorkspaceIdRef.current;
          setSlideshowModalState(null);
          slideshowModalWorkspaceIdRef.current = null;
          if (!openedWs || openedWs !== workspaceIdRef.current) return;
          void imageSlideshowAction.runSlideshow(orderedImages, selectedAudio, draft);
        }}
        onClose={() => {
          setSlideshowModalState(null);
          slideshowModalWorkspaceIdRef.current = null;
        }}
      />

      <VideoLipSyncModal
        open={lipSyncModalPair !== null}
        workspaceId={workspaceId ?? null}
        lockedImage={lipSyncModalPair?.image ?? null}
        lockedAudio={lipSyncModalPair?.audio ?? null}
        onSubmit={(payload) => {
          const openedWs = lipSyncModalWorkspaceIdRef.current;
          if (!openedWs) {
            toast.error(t('videoLipSync.noWorkspace'));
            return;
          }
          if (openedWs !== workspaceIdRef.current) {
            setLipSyncModalPair(null);
            lipSyncModalWorkspaceIdRef.current = null;
            return;
          }
          const ok = commitLipSyncNode({
            workspaceId: openedWs,
            imageNodeId: payload.imageNodeId,
            audioNodeId: payload.audioNodeId,
            label: t('videoLipSync.nodeLabel'),
            model: payload.model,
            validatedParams: payload.validatedParams,
            noWorkspaceMessage: t('videoLipSync.noWorkspace'),
            createFailedMessage: t('videoLipSync.createFailed'),
          });
          if (ok) {
            setLipSyncModalPair(null);
            lipSyncModalWorkspaceIdRef.current = null;
          }
        }}
        onClose={() => {
          setLipSyncModalPair(null);
          lipSyncModalWorkspaceIdRef.current = null;
        }}
      />
    </div>
  );
};

const CanvasEditor: React.FC<CanvasEditorProps> = (props) => {
  return (
    <ReactFlowProvider>
      <CanvasRuntimeProvider catalog={props.catalog} workspaceId={props.workspaceId ?? null}>
        <CanvasEditorContent {...props} />
      </CanvasRuntimeProvider>
    </ReactFlowProvider>
  );
};

export default CanvasEditor;
