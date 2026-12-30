import React, { memo, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import type { NodeProps } from '@xyflow/react';
import {
  Table,
  Plus,
  Maximize2,
  FileSpreadsheet,
  MessageSquarePlus,
  Download,
} from 'lucide-react';
import { useTableStore, useTableSession } from '../../store/tableStore.ts';
import { useIsMultiSelected, useCanvasStore } from '../../store/canvasStore.ts';
import { tableDocumentCache } from '../../store/tableDocumentCache.ts';
import { formatRowPreview } from '../../../shared/types/htable.ts';
import NodeHeader from '../../editor/components/MaterialNode/NodeHeader.tsx';
import CanvasNodeHandle from '../../editor/components/CanvasNodeHandle.tsx';
import FloatingTopPill, { type FloatingPillAction } from '../../editor/components/FloatingTopPill.tsx';
import GenerationStateContainer from '../../editor/components/GenerationStateContainer.tsx';
import { readNodeExecutionProgress } from '../../editor/components/intermediateFrame.ts';
import { shouldSelfHealDerivedTaskNode } from '../../editor/utils/derivedTaskActivity.ts';
import { retryDerivedTableNode } from '../../editor/components/MaterialNode/nodeMediaOperations.ts';
import { retryVideoBreakdownTableNode } from '../../editor/hooks/useVideoBreakdownAction.ts';
import { VIDEO_FRAME_BREAKDOWN_ORIGIN } from '../../editor/utils/planVideoBreakdownDownstream.ts';
import { VideoBreakdownDraftCard } from '../../editor/components/VideoTools/VideoBreakdownDraftCard.tsx';
import {
  VIDEO_BREAKDOWN_DIMENSIONS,
  normalizeBreakdownDimensions,
  type VideoBreakdownDimension,
} from '../../../shared/videoTools/breakdownContract.ts';
import { useCanvasRuntime } from '../../editor/CanvasRuntimeContext.tsx';
import type { GenerationStatus } from '../../editor/utils/nodeVisualMath.ts';
import type { NodeExecutionApiStatus, ApiUpstream } from '../../../shared/api.ts';
import { useAddToConversation } from '../../hooks/useAddToConversation';
import { useT } from '../../i18n';
import { toast } from '../../ui';
import {
  buildConversationPayloadFromNode,
  hasNodeMaterial,
  pillMaxWidthForNode,
  shouldShowNodeToolbar,
} from '../../editor/utils/nodeToolbarLogic.ts';
import { saveTableToLocal } from '../../editor/utils/nodeFileActions.ts';

const DEFAULT_TABLE_NODE_WIDTH = 380;
const DEFAULT_TABLE_NODE_HEIGHT = 280;

/**
 * 视频工具栏派生表格节点的 origin（内容拆解 / 分镜表）。
 *
 * 这三类节点由视频节点工具栏点击后立即预建并隔离执行：生成中/失败态落在
 * 本节点，源视频节点保持可用。普通表格节点没有 origin，不进入状态机。
 */
const DERIVED_TABLE_ORIGINS = new Set(['video_deconstruct', 'video_storyboard', VIDEO_FRAME_BREAKDOWN_ORIGIN]);

export const TableNode: React.FC<NodeProps> = memo(({ id, data, selected }) => {
  const effectiveTableId = (data as any)?.tableId || id;
  const nodeTitle = (data as any)?.label || (data as any)?.title || '表格';
  const tableRelPath = (data as any)?.tablePath || (data as any)?.path || `.omnimux/tables/${effectiveTableId}.htable`;
  const l1RowCount = typeof (data as any)?.rowCount === 'number' ? (data as any)?.rowCount : 0;
  const l1PreviewRows = (data as any)?.previewRows as string[] | undefined;

  const { workspaceId: runtimeWorkspaceId, getLiveWorkspaceId } = useCanvasRuntime();
  const workspaceId =
    runtimeWorkspaceId ||
    (typeof (data as any)?.__workspaceId === 'string' && (data as any).__workspaceId) ||
    (typeof (data as any)?.workspaceId === 'string' && (data as any).workspaceId) ||
    (useCanvasStore.getState().nodes.find((n) => n.id === id)?.data as any)?.__workspaceId ||
    '';
  const workspaceIdRef = useRef<string | null>(workspaceId || null);
  workspaceIdRef.current = workspaceId || null;
  useEffect(() => () => {
    workspaceIdRef.current = null;
  }, []);

  const { openStage } = useTableStore();
  const session = useTableSession(effectiveTableId, {
    title: nodeTitle,
    contentRev: (data as any)?.contentRev ?? 0,
  });
  const { document, addRow } = session;

  // 视频工具栏派生表格（内容拆解 / 分镜表 / 逐帧拉片）：
  // 逐帧拉片草稿态（empty / idle 且未进入运行或错误）由卡内维度选择接管，不预拉取不存在的表格文档。
  const derivedOrigin = (data as any)?.origin as string | undefined;
  const isDerivedTable = typeof derivedOrigin === 'string' && DERIVED_TABLE_ORIGINS.has(derivedOrigin);
  const derivedExecutionStatus = ((data as any)?.executionStatus ?? undefined) as
    | NodeExecutionApiStatus
    | undefined;
  const derivedLocalStatus = (data as any)?.status as string | undefined;
  const derivedExecutionError =
    typeof (data as any)?.executionError === 'string' ? ((data as any).executionError as string) : undefined;
  const rawExecutionStatus = (data as any)?.executionStatus as string | undefined;
  const isBreakdownDraft =
    derivedOrigin === VIDEO_FRAME_BREAKDOWN_ORIGIN
    && (derivedLocalStatus === 'empty' || rawExecutionStatus === 'idle')
    && !derivedExecutionError
    && derivedExecutionStatus !== 'running'
    && derivedExecutionStatus !== 'pending'
    && derivedLocalStatus !== 'generating';

  useEffect(() => {
    if (isBreakdownDraft) return;
    if (effectiveTableId && workspaceId) {
      void tableDocumentCache.ensure(workspaceId, effectiveTableId, { forceReload: false });
    }
  }, [effectiveTableId, isBreakdownDraft, workspaceId]);

  const [isHovered, setIsHovered] = useState(false);
  const [isSavingFile, setIsSavingFile] = useState(false);
  const savingFileRef = useRef(false);

  const rows = document.rows || [];
  const effectiveRowCount = rows.length > 0 ? rows.length : l1RowCount;

  const generationStatus: GenerationStatus | null = useMemo(() => {
    if (!isDerivedTable || isBreakdownDraft) return null;
    if (derivedExecutionStatus === 'running' || derivedExecutionStatus === 'pending') return 'generating';
    if (derivedExecutionStatus === 'error') return 'failed';
    if (derivedLocalStatus === 'generating') return 'generating';
    if (derivedLocalStatus === 'failed') return 'failed';
    if (derivedExecutionStatus === 'completed') return 'completed';
    return 'completed';
  }, [derivedExecutionStatus, derivedLocalStatus, isBreakdownDraft, isDerivedTable]);
  const isDerivedReady = generationStatus === null || generationStatus === 'completed';
  const derivedExecutionUpstream = (data as any)?.executionUpstream as ApiUpstream | undefined;
  const derivedTaskId = typeof (data as any)?.taskId === 'string' ? ((data as any).taskId as string) : undefined;
  const liveProgress = readNodeExecutionProgress(data as Record<string, unknown>);
  const applyCanvasInputMutation = useCanvasStore((state) => state.applyCanvasInputMutation);

  const isMultiSelected = useIsMultiSelected();
  const t = useT();

  useEffect(() => {
    const staleOrigin = shouldSelfHealDerivedTaskNode(data as Record<string, unknown>, id);
    if (staleOrigin !== 'video_deconstruct' && staleOrigin !== 'video_storyboard' && staleOrigin !== VIDEO_FRAME_BREAKDOWN_ORIGIN) return;
    applyCanvasInputMutation({
      nodePatches: [
        {
          nodeId: id,
          data: {
            executionStatus: 'error',
            executionError: t(
              staleOrigin === VIDEO_FRAME_BREAKDOWN_ORIGIN
                ? 'breakdownVideo.toast.interrupted'
                : staleOrigin === 'video_storyboard'
                  ? 'storyboardVideo.toast.interrupted'
                  : 'deconstructVideo.toast.interrupted',
            ),
            executionProgress: undefined,
            executionProgressMessage: undefined,
            status: 'failed',
          },
        },
      ],
    });
  }, [applyCanvasInputMutation, data, id, t]);
  const hasMaterial = hasNodeMaterial({ nodeType: 'table', tableRowCount: effectiveRowCount });
  const showFloatingPill = shouldShowNodeToolbar({
    hasMaterial,
    hovered: isHovered,
    selected,
    isMultiSelected,
  });

  const { addToConversation } = useAddToConversation();

  const handleOpenFullscreen = useCallback(async () => {
    if (!isDerivedReady || isBreakdownDraft) return;
    if (effectiveTableId && workspaceId && session.loadState !== 'ready') {
      try {
        await tableDocumentCache.ensure(workspaceId, effectiveTableId, { forceReload: false });
      } catch (err) {
        console.warn('[TableNode] ensure table document error:', err);
      }
    }
    const latestDoc = tableDocumentCache.getSession(effectiveTableId)?.document || session.document;
    openStage(effectiveTableId, latestDoc || session.document);
  }, [effectiveTableId, isBreakdownDraft, isDerivedReady, openStage, session.document, session.loadState, workspaceId]);

  const draftDimensions: VideoBreakdownDimension[] = useMemo(() => {
    const raw = (data as any)?.breakdownDimensions;
    if (raw === undefined) return [...VIDEO_BREAKDOWN_DIMENSIONS];
    return normalizeBreakdownDimensions(raw);
  }, [data]);

  const handleToggleBreakdownDimension = useCallback((dim: VideoBreakdownDimension) => {
    const next = draftDimensions.includes(dim)
      ? draftDimensions.filter((item) => item !== dim)
      : VIDEO_BREAKDOWN_DIMENSIONS.filter((item) => item === dim || draftDimensions.includes(item));
    applyCanvasInputMutation({
      nodePatches: [
        {
          nodeId: id,
          data: { breakdownDimensions: next },
        },
      ],
    });
  }, [applyCanvasInputMutation, draftDimensions, id]);

  const handleRetryDerived = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      if ((data as any)?.origin === VIDEO_FRAME_BREAKDOWN_ORIGIN) {
        retryVideoBreakdownTableNode(id, t, workspaceId, getLiveWorkspaceId);
        return;
      }
      retryDerivedTableNode(id, t, workspaceId, () => workspaceIdRef.current);
    },
    [data, getLiveWorkspaceId, id, t, workspaceId],
  );

  const handleAddToConversation = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const payload = buildConversationPayloadFromNode({
      nodeType: 'table',
      nodeId: id,
      label: nodeTitle,
      tablePath: tableRelPath,
    });
    if (payload) addToConversation(payload);
  }, [addToConversation, id, nodeTitle, tableRelPath]);

  const handleSaveFile = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isDerivedReady || savingFileRef.current) return;
    savingFileRef.current = true;
    setIsSavingFile(true);
    try {
      if (effectiveTableId && workspaceId && session.loadState !== 'ready') {
        await tableDocumentCache.ensure(workspaceId, effectiveTableId, { forceReload: false });
      }
      const latestDoc = tableDocumentCache.getSession(effectiveTableId)?.document || session.document;
      if (!latestDoc || !latestDoc.columns?.length) {
        toast.warning(t('nodeFile.noContent'));
        return;
      }
      const result = await saveTableToLocal({
        columns: latestDoc.columns,
        rows: latestDoc.rows || [],
        rawName: latestDoc.title || nodeTitle,
        fallbackStem: nodeTitle || 'table',
      });
      if (result.status === 'saved') {
        toast.success(t('nodeFile.saved'));
      }
    } catch {
      toast.error(t('nodeFile.saveFailed'));
    } finally {
      savingFileRef.current = false;
      setIsSavingFile(false);
    }
  }, [effectiveTableId, isDerivedReady, nodeTitle, session.document, session.loadState, t, workspaceId]);

  const pillActions: FloatingPillAction[] = useMemo(() => [
    {
      key: 'fullscreen-edit',
      label: t('pill.fullscreen'),
      icon: Maximize2,
      section: 'primary',
      title: t('pill.fullscreen'),
      onClick: (e) => {
        e.stopPropagation();
        handleOpenFullscreen();
      },
    },
    {
      key: 'save-file',
      icon: Download,
      section: 'secondary',
      disabled: isSavingFile || !isDerivedReady,
      title: isSavingFile ? t('pill.saving') : t('pill.save'),
      onClick: (e) => {
        void handleSaveFile(e);
      },
    },
    {
      key: 'add-to-conversation',
      icon: MessageSquarePlus,
      section: 'secondary',
      title: t('pill.addToConversation'),
      onClick: handleAddToConversation,
    },
  ], [handleAddToConversation, handleOpenFullscreen, handleSaveFile, isDerivedReady, isSavingFile, t]);

  // 构建预览记录列表：优先从内存 rows 智能格式化，次选 L1 previewRows
  const previewItems: string[] = useMemo(() => {
    if (rows.length > 0) {
      return rows.slice(0, 3).map((r) => formatRowPreview(r, document.columns));
    }
    if (l1PreviewRows && l1PreviewRows.length > 0) {
      return l1PreviewRows.slice(0, 3);
    }
    return [];
  }, [document.columns, l1PreviewRows, rows]);

  // 查找代表列标题用于卡片表头展示
  const displayColumnTitle = useMemo(() => {
    if (!document.columns || document.columns.length === 0) return '文本';
    const descKeywordRegex = /描述|画面|视觉|动作|脚本|台词|旁白|内容|镜头语言|Prompt/i;
    const descCol = document.columns.find((c) => descKeywordRegex.test(c.title));
    if (descCol) return descCol.title;
    return document.columns[0]?.title || '文本';
  }, [document.columns]);

  // 卡片主体：空态或表格预览。派生表格节点在生成中/失败时由
  // GenerationStateContainer 接管展示（骨架 / 失败卡片 + 重试），
  // 完成态原样渲染既有内容，保持普通表格节点行为不变。
  const renderCardContent = () => (isBreakdownDraft ? (
    <VideoBreakdownDraftCard
      dimensions={draftDimensions}
      onToggleDimension={handleToggleBreakdownDimension}
      onStart={() => { retryVideoBreakdownTableNode(id, t, workspaceId, getLiveWorkspaceId); }}
    />
  ) : effectiveRowCount === 0 ? (
    <div className="wf-node-empty wf-node-empty--text" style={{ padding: '24px 16px', height: '100%', boxSizing: 'border-box' }}>
      <div className="wf-node-empty__icon-box">
        <Table size={32} strokeWidth={1.75} className="wf-node-empty__icon" />
      </div>
      <div className="wf-node-empty__try-label">试试:</div>
      <div
        className="wf-node-empty__actions nodrag"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="wf-node-empty__pill-btn"
          onClick={() => addRow()}
        >
          <Plus size={14} className="wf-node-empty__pill-icon" />
          <span>添加首行数据</span>
        </button>
        <button
          type="button"
          className="wf-node-empty__pill-btn"
          onClick={handleOpenFullscreen}
        >
          <Maximize2 size={13} className="wf-node-empty__pill-icon" />
          <span>双击全屏编辑表格</span>
        </button>
      </div>
    </div>
  ) : (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        borderTopLeftRadius: 'calc(var(--wb-node-radius, 18px) - 1px)',
        borderTopRightRadius: 'calc(var(--wb-node-radius, 18px) - 1px)',
        overflow: 'hidden',
      }}
    >
      {/* 卡片表头 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          borderBottom: '1px solid var(--wb-border)',
          borderTopLeftRadius: 'calc(var(--wb-node-radius, 18px) - 1px)',
          borderTopRightRadius: 'calc(var(--wb-node-radius, 18px) - 1px)',
          background: 'transparent',
          fontSize: 12,
          fontWeight: 500,
          color: 'var(--wb-text-secondary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <FileSpreadsheet size={14} />
          <span>{displayColumnTitle}</span>
        </div>
        <span style={{ fontSize: 11, color: 'var(--wb-text-muted)', fontFamily: 'monospace' }}>
          共 {effectiveRowCount} 行
        </span>
      </div>

      {/* 记录预览列表 */}
      <div style={{ flex: 1, padding: 12, display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
        {previewItems.map((previewText, idx) => (
          <div
            key={idx}
            style={{
              padding: '8px 12px',
              background: 'color-mix(in srgb, var(--wb-surface) 40%, transparent)',
              border: '1px solid var(--wb-border)',
              borderRadius: 8,
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              color: 'var(--wb-text-primary)',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 280 }}>
              {previewText}
            </span>
            <span style={{ color: 'var(--wb-text-muted)', fontFamily: 'monospace', fontSize: 11 }}>
              #{idx + 1}
            </span>
          </div>
        ))}

        {effectiveRowCount > 3 && (
          <div style={{ fontSize: 11, color: 'var(--wb-text-muted)', textAlign: 'center', marginTop: 2 }}>
            ... 更多记录双击卡片查看
          </div>
        )}
      </div>
    </div>
  ));

  return (
    <div
      className={`wf-material-node ${selected ? 'wf-material-node--selected' : ''}`}
      style={{ width: DEFAULT_TABLE_NODE_WIDTH }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* 顶部悬浮胶囊栏 (100% 复用全仓通用 FloatingTopPill 标准组件) */}
      {showFloatingPill && (
        <FloatingTopPill actions={pillActions} maxWidth={pillMaxWidthForNode(DEFAULT_TABLE_NODE_WIDTH)} />
      )}

      {/* 左侧输入 Handle */}
      <CanvasNodeHandle side="left" nodeHovered={isHovered} />

      {/* 统一节点标题栏 */}
      <NodeHeader
        label={nodeTitle}
        materialType="table"
      />

      {/* 统一材质主卡片 */}
      <div
        className="wf-material-node__card"
        style={{
          width: DEFAULT_TABLE_NODE_WIDTH,
          height: DEFAULT_TABLE_NODE_HEIGHT,
        }}
        onDoubleClick={handleOpenFullscreen}
      >
        {/* 四角缩放定位点 (统一风格) */}
        {selected && (
          <>
            <span className="wf-node-corner wf-node-corner--tl" />
            <span className="wf-node-corner wf-node-corner--tr" />
            <span className="wf-node-corner wf-node-corner--bl" />
            <span className="wf-node-corner wf-node-corner--br" />
          </>
        )}

        {/* 空态或内容展示：派生表格节点显示生成中/失败态，完成后展示表格 */}
        {generationStatus !== null ? (
          <div className="wf-table-node__state">
            <GenerationStateContainer
              status={generationStatus}
              loadingAspectRatio="auto"
              errorMessage={derivedExecutionError}
              errorUpstream={derivedExecutionUpstream}
              taskId={derivedTaskId}
              progress={liveProgress.progress}
              progressMessage={liveProgress.progressMessage}
              onRetry={generationStatus === 'failed' ? handleRetryDerived : undefined}
            >
              {renderCardContent()}
            </GenerationStateContainer>
          </div>
        ) : (
          renderCardContent()
        )}
      </div>

      {/* 右侧输出 Handle (统一端口，支持 DAG 批处理衍生) */}
      <CanvasNodeHandle side="right" nodeHovered={isHovered} />
    </div>
  );
});
