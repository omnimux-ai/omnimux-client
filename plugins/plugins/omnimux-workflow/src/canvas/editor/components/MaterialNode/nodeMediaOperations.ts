/**
 * nodeMediaOperations — 多模态下游派生操作执行中枢（语音转写、视频内容拆解、视频分镜表生成）
 *
 * 统一工具栏派生规范：
 * - 工具栏点击后立即在源节点右侧新建独立下游节点（running + generating + out->in 连线 + 任务进度文案）；
 * - 源节点全程不写入 running / error，保持原样且按钮不被禁用；
 * - 失败或中断后从下游卡片内重试，就地重跑目标节点（传入 existingNodeId），绝不重复建卡；
 * - 结算前核对目标节点与当前工作区，避免切换工作区时串写。
 */

import type { MaterialNodeData } from '../../../types/materialNode';
import type { ApiUpstream } from '../../../../shared/api.ts';
import { toast } from '../../../ui';
import { useCanvasStore } from '../../../store/canvasStore';
import { tableDocumentCache } from '../../../store/tableDocumentCache.ts';
import { deconstructVideo, storyboardVideo, transcribeAudio } from '../../../bridge/apiClient.ts';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../../utils/derivedTaskActivity.ts';
import {
  planSpeechToTextProvisioning,
  planSpeechToTextSettlement,
  STT_NODE_ORIGIN,
  type SttDerivedFormat,
} from '../../utils/planSpeechToTextDownstream.ts';
import { formatVerboseTranscriptCard } from '../../../../shared/audioTools/audioTranslateContract.ts';
import {
  planVideoDeconstructProvisioning,
  planVideoDeconstructSettlement,
  VIDEO_DECONSTRUCT_ORIGIN,
} from '../../utils/planVideoDeconstructDownstream.ts';
import {
  planVideoStoryboardProvisioning,
  planVideoStoryboardSettlement,
  VIDEO_STORYBOARD_ORIGIN,
} from '../../utils/planVideoStoryboardDownstream.ts';
import {
  resolveSpeechToTextAudioPath,
  resolveVideoDeconstructPath,
  resolveVideoStoryboardPath,
} from '../../utils/nodeToolbarLogic';

interface ApiMessageBody {
  message?: string;
  error?: string;
  /** 上游归因（仅失败且上游给出真因时存在）。 */
  upstream?: ApiUpstream;
}

interface MediaPathQuery {
  realPath?: string;
  relativePath?: string;
  mediaUrl?: string;
  previewUrl?: string;
  workspaceId?: string;
}

type SetNodes = (updater: (nodes: any[]) => any[]) => void;

function selectTargetNode(nodeId: string, setNodes: SetNodes): void {
  setNodes((nodes: any[]) => nodes.map((n: any) => ({ ...n, selected: n.id === nodeId })));
  useCanvasStore.getState().setSelectedElement('node', nodeId);
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function getApiErrorMessage(body: ApiMessageBody | undefined, fallback: string): string {
  if (body) {
    if (body.message) return body.message;
    if (body.error) return body.error;
  }
  return fallback;
}

function getApiUpstream(body: ApiMessageBody | undefined): ApiUpstream | undefined {
  const raw = body?.upstream;
  if (!raw || typeof raw.code !== 'string') return undefined;
  const code = raw.code.trim();
  if (!code) return undefined;
  return { code, detail: typeof raw.detail === 'string' ? raw.detail.trim() : '' };
}

function upstreamText(upstream: ApiUpstream | undefined): string | undefined {
  if (!upstream) return undefined;
  return upstream.detail ? `${upstream.code}: ${upstream.detail}` : upstream.code;
}

function refreshTableCache(workspaceId: string, tableId?: string): void {
  if (!tableId) return;
  tableDocumentCache.ensure(workspaceId, tableId, { forceReload: true }).catch((err: unknown) => {
    console.warn('[MaterialNode] failed to force reload tableDocumentCache:', err);
  });
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function isWorkspaceStillActive(workspaceId: string, targetNodeId: string, getCurrentWorkspaceId?: () => string | null): boolean {
  return isDerivedTargetStillActive({
    workspaceId,
    targetNodeId,
    currentWorkspaceId: getCurrentWorkspaceId ? getCurrentWorkspaceId() : undefined,
    currentNodes: useCanvasStore.getState().nodes as any,
  });
}

function attachWorkspaceToNodes(items: any[] | undefined, workspaceId: string): any[] {
  if (!items?.length) return [];
  return items.map((item) => {
    if (item.nodeId) {
      return item;
    }
    return {
      ...item,
      data: {
        ...item.data,
        __workspaceId: workspaceId,
      },
    };
  });
}

function getAudioPath(query: MediaPathQuery): string | null {
  const baseUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
  return resolveSpeechToTextAudioPath(query, { baseUrl });
}

function getVideoDeconstructPath(query: MediaPathQuery): string | null {
  const baseUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
  return resolveVideoDeconstructPath(query, { baseUrl });
}

function getVideoStoryboardPath(query: MediaPathQuery): string | null {
  const baseUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
  return resolveVideoStoryboardPath(query, { baseUrl });
}

/** 媒体素材节点可能只把地址存在 mediaAssets，重试路径从这里兜底取第一个可用地址。 */
function firstMediaAssetUrl(data: Record<string, unknown>): string | undefined {
  const assets = data.mediaAssets;
  if (!Array.isArray(assets)) return undefined;
  for (const asset of assets) {
    if (!asset || typeof asset !== 'object') continue;
    const url = asTrimmedString((asset as Record<string, unknown>).url);
    if (url) return url;
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* 语音转写（音频节点 → 立即新建独立下游 SRT 字幕节点）                          */
/* -------------------------------------------------------------------------- */

export interface SpeechToTextParams {
  workspaceId: string;
  id: string;
  nodeData: MaterialNodeData;
  mediaUrl?: string;
  previewUrl?: string;
  nodeWidth: number;
  responseFormat?: SttDerivedFormat;
  locale?: 'zh' | 'en';
  labelOverride?: string;
  t: (key: string) => string;
  applyCanvasInputMutation: (mutation: any, options?: { undoStep?: boolean }) => any;
  setNodes: SetNodes;
  retryTargetNodeId?: string;
  getCurrentWorkspaceId?: () => string | null;
}

export async function executeSpeechToText(params: SpeechToTextParams): Promise<void> {
  const { workspaceId, id, nodeData, mediaUrl, previewUrl, nodeWidth, t, applyCanvasInputMutation, setNodes } = params;
  const responseFormat: SttDerivedFormat = params.responseFormat ?? 'srt';
  const nodeLabel = params.labelOverride ?? (
    responseFormat === 'text'
      ? t('audioTool.stt.textNodeLabel')
      : responseFormat === 'verbose_json'
        ? t('audioTool.stt.langNodeLabel')
        : t('stt.nodeLabel')
  );
  if (!workspaceId) {
    toast.error(t('stt.noWorkspace'));
    return;
  }
  const sourceAssetUrl = firstMediaAssetUrl(nodeData as unknown as Record<string, unknown>);
  const audioPath = getAudioPath({
    realPath: asTrimmedString(nodeData.realPath),
    relativePath: asTrimmedString(nodeData.relativePath),
    mediaUrl: mediaUrl ?? asTrimmedString(nodeData.mediaUrl) ?? sourceAssetUrl,
    previewUrl: previewUrl ?? asTrimmedString(nodeData.previewUrl) ?? sourceAssetUrl,
    workspaceId,
  }) || (params.retryTargetNodeId
    ? asTrimmedString((useCanvasStore.getState().nodes.find((n: any) => n.id === params.retryTargetNodeId)?.data as Record<string, unknown> | undefined)?.sourceAudioPath) ?? null
    : null);
  if (!audioPath) {
    toast.error(t('stt.noAudio'));
    return;
  }

  const store = useCanvasStore.getState();
  const audioNode = store.nodes.find((n: any) => n.id === id);
  const audioPosition =
    audioNode?.position && typeof audioNode.position.x === 'number' && typeof audioNode.position.y === 'number'
      ? { x: audioNode.position.x, y: audioNode.position.y }
      : { x: 0, y: 0 };

  const provision = planSpeechToTextProvisioning({
    audioNodeId: id,
    audioPosition,
    audioNodeWidth: nodeWidth,
    parentGroupId: audioNode?.parentId,
    sourceAudioPath: audioPath,
    responseFormat,
    label: nodeLabel,
    runningMessage: t('stt.running'),
    ...(params.retryTargetNodeId ? { existingNodeId: params.retryTargetNodeId } : {}),
    currentNodes: store.nodes as any,
    currentEdges: store.edges as any,
    isNodeActive: (nodeId) => isDerivedTaskActive(STT_NODE_ORIGIN, nodeId),
  });

  if (provision.mode === 'noop') return;

  const targetNodeId = provision.targetNodeId;
  registerDerivedTask(STT_NODE_ORIGIN, targetNodeId);
  try {
    applyCanvasInputMutation(
      {
        addNodes: attachWorkspaceToNodes(provision.addNodes, workspaceId),
        addEdges: provision.addEdges,
        nodePatches: provision.nodePatches,
      },
      { undoStep: provision.mode === 'create' },
    );
    selectTargetNode(targetNodeId, setNodes);

    const result = await transcribeAudio(workspaceId, {
      nodeId: id,
      audioPath,
      responseFormat,
    });
    if (!isWorkspaceStillActive(workspaceId, targetNodeId, params.getCurrentWorkspaceId)) return;

    const payload = result.body?.data ?? result.body;
    const rawText = payload?.text;
    if (!result.ok || !rawText || !rawText.trim()) {
      const message = getApiErrorMessage(result.body, t('stt.toast.failed'));
      const settlement = planSpeechToTextSettlement({ targetNodeId, responseFormat, error: message });
      useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
      return;
    }

    const detectedLanguage = typeof payload?.language === 'string' && payload.language.trim()
      ? payload.language.trim()
      : undefined;
    const duration = typeof payload?.duration === 'number' && Number.isFinite(payload.duration) && payload.duration >= 0
      ? payload.duration
      : undefined;
    const displayContent = responseFormat === 'verbose_json'
      ? formatVerboseTranscriptCard(
          { text: rawText, language: detectedLanguage, duration },
          params.locale ?? 'zh',
        )
      : rawText;

    const settlement = planSpeechToTextSettlement({
      targetNodeId,
      srtText: displayContent,
      responseFormat,
      detectedLanguage,
      duration,
      label: nodeLabel,
    });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
  } catch (error) {
    if (!isWorkspaceStillActive(workspaceId, targetNodeId, params.getCurrentWorkspaceId)) return;
    const message = resolveErrorMessage(error, t('stt.toast.failed'));
    const settlement = planSpeechToTextSettlement({ targetNodeId, responseFormat, error: message });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    toast.error(message);
  } finally {
    releaseDerivedTask(STT_NODE_ORIGIN, targetNodeId);
  }
}

export function retrySpeechToTextNode(
  nodeId: string,
  t: (key: string) => string,
  fallbackWorkspaceId?: string | null,
  getCurrentWorkspaceId?: () => string | null,
  locale?: 'zh' | 'en',
): void {
  const store = useCanvasStore.getState();
  const node = store.nodes.find((n: any) => n.id === nodeId);
  if (!node) return;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const sourceAudioNodeId = asTrimmedString(data.sourceAudioNodeId) ?? nodeId;
  const workspaceId =
    asTrimmedString(fallbackWorkspaceId) ??
    asTrimmedString(data.__workspaceId) ??
    asTrimmedString(data.workspaceId);
  if (!workspaceId) {
    toast.error(t('stt.noWorkspace'));
    return;
  }
  const sourceNode = store.nodes.find((n: any) => n.id === sourceAudioNodeId);
  const sourceData = (sourceNode?.data ?? {}) as MaterialNodeData;
  const rawWidth = typeof sourceData.nodeWidth === 'number' ? sourceData.nodeWidth : 350;
  const savedFormat = data.sttResponseFormat;
  const responseFormat: SttDerivedFormat =
    savedFormat === 'text' || savedFormat === 'verbose_json' ? savedFormat : 'srt';

  void executeSpeechToText({
    workspaceId,
    id: sourceAudioNodeId,
    nodeData: sourceData,
    nodeWidth: rawWidth > 0 ? rawWidth : 350,
    responseFormat,
    locale,
    labelOverride: asTrimmedString(data.label),
    t,
    applyCanvasInputMutation: store.applyCanvasInputMutation,
    setNodes: store.setNodes,
    retryTargetNodeId: nodeId,
    getCurrentWorkspaceId,
  });
}

/* -------------------------------------------------------------------------- */
/* 视频工具栏派生表格（内容拆解 / 分镜表）：每次新建下游节点、隔离执行              */
/* -------------------------------------------------------------------------- */

export type DerivedTableKind = 'deconstruct' | 'storyboard';

interface DerivedTableKindConfig {
  origin: 'video_deconstruct' | 'video_storyboard';
  noWorkspaceKey: string;
  noVideoKey: string;
  nodeLabelKey: string;
  runningKey: string;
  failToastKey: string;
  titleSuffix: string;
}

const DERIVED_TABLE_KIND_CONFIG: Record<DerivedTableKind, DerivedTableKindConfig> = {
  deconstruct: {
    origin: VIDEO_DECONSTRUCT_ORIGIN,
    noWorkspaceKey: 'deconstructVideo.noWorkspace',
    noVideoKey: 'deconstructVideo.noVideo',
    nodeLabelKey: 'deconstructVideo.nodeLabel',
    runningKey: 'deconstructVideo.running',
    failToastKey: 'deconstructVideo.toast.failed',
    titleSuffix: '内容拆解表',
  },
  storyboard: {
    origin: VIDEO_STORYBOARD_ORIGIN,
    noWorkspaceKey: 'storyboardVideo.noWorkspace',
    noVideoKey: 'storyboardVideo.noVideo',
    nodeLabelKey: 'storyboardVideo.nodeLabel',
    runningKey: 'storyboardVideo.running',
    failToastKey: 'storyboardVideo.toast.failed',
    titleSuffix: '分镜表',
  },
};

export interface DeriveVideoTableParams {
  kind: DerivedTableKind;
  workspaceId: string;
  /** 源视频节点 id（任务归属 + 后端请求的 nodeId）。 */
  sourceVideoNodeId: string;
  /** 显式传入时就地重试该下游表格节点；省略时新建独立表格节点。 */
  retryTargetNodeId?: string;
  /** 源视频节点标题；用于派生节点默认标题，缺省走 i18n 文案。 */
  label?: string;
  /** 组件侧解析后的媒体地址（可选覆盖节点 data 内的字段）。 */
  mediaUrl?: string;
  previewUrl?: string;
  nodeWidth?: number;
  t: (key: string) => string;
  setNodes: SetNodes;
  getCurrentWorkspaceId?: () => string | null;
}

interface DerivedTableOutputData {
  tableId: string;
  tablePath: string;
  title: string;
  rowCount: number;
  columnCount: number;
  previewRows: string[];
}

function buildDerivedTableResult(returnedTableId: string, resultBody: any, defaultLabel: string): DerivedTableOutputData {
  return {
    tableId: returnedTableId,
    tablePath:
      typeof resultBody?.tablePath === 'string' && resultBody.tablePath.trim()
        ? resultBody.tablePath.trim()
        : `.omnimux/tables/${returnedTableId}.htable`,
    title:
      typeof resultBody?.title === 'string' && resultBody.title.trim() ? resultBody.title.trim() : defaultLabel,
    rowCount: typeof resultBody?.rowCount === 'number' ? resultBody.rowCount : 0,
    columnCount: typeof resultBody?.columnCount === 'number' ? resultBody.columnCount : 0,
    previewRows: Array.isArray(resultBody?.previewRows) ? resultBody.previewRows : [],
  };
}

interface SettlementInput {
  targetNodeId: string;
  origin: string;
  sourceVideoNodeId: string;
  label?: string;
  tableResult?: DerivedTableOutputData;
  error?: string;
  upstream?: string;
}

function applyDerivedTableSettlement(kind: DerivedTableKind, input: SettlementInput): void {
  const settlement =
    kind === 'deconstruct'
      ? planVideoDeconstructSettlement({
          targetNodeId: input.targetNodeId,
          origin: input.origin,
          sourceVideoNodeId: input.sourceVideoNodeId,
          label: input.label,
          tableResult: input.tableResult,
          error: input.error,
          upstream: input.upstream,
        })
      : planVideoStoryboardSettlement({
          targetNodeId: input.targetNodeId,
          origin: input.origin,
          sourceVideoNodeId: input.sourceVideoNodeId,
          label: input.label,
          tableResult: input.tableResult,
          error: input.error,
          upstream: input.upstream,
        });

  useCanvasStore.getState().applyCanvasInputMutation({
    nodePatches: settlement.nodePatches as any,
  });
}

async function requestDerivedTable(
  kind: DerivedTableKind,
  workspaceId: string,
  payload: { nodeId: string; videoPath: string; title: string; targetNodeId: string },
): Promise<{ ok: boolean; body: any }> {
  const result =
    kind === 'deconstruct'
      ? await deconstructVideo(workspaceId, payload)
      : await storyboardVideo(workspaceId, payload);
  return { ok: result.ok, body: result.body as any };
}

/**
 * 视频工具栏「内容拆解 / 分镜表」统一执行入口。
 *
 * 工具栏点击不传 retryTargetNodeId（每次新建独立表格节点）；
 * 表格节点失败态重试传 retryTargetNodeId（就地重跑）。
 * 源视频节点全程不写入 executionStatus / executionError。
 */
export async function deriveVideoTable(params: DeriveVideoTableParams): Promise<void> {
  const { kind, workspaceId, sourceVideoNodeId, retryTargetNodeId, label, t, setNodes } = params;
  const config = DERIVED_TABLE_KIND_CONFIG[kind];
  if (!workspaceId) {
    toast.error(t(config.noWorkspaceKey));
    return;
  }

  const store = useCanvasStore.getState();
  const sourceNode = store.nodes.find((n: any) => n.id === sourceVideoNodeId);
  const sourceData = (sourceNode?.data ?? {}) as Record<string, unknown>;
  const assetUrl = firstMediaAssetUrl(sourceData);
  const videoPath = (kind === 'deconstruct' ? getVideoDeconstructPath : getVideoStoryboardPath)({
    realPath: asTrimmedString(sourceData.realPath),
    relativePath: asTrimmedString(sourceData.relativePath),
    mediaUrl: params.mediaUrl ?? asTrimmedString(sourceData.mediaUrl) ?? assetUrl,
    previewUrl: params.previewUrl ?? asTrimmedString(sourceData.previewUrl) ?? assetUrl,
    workspaceId,
  });
  if (!videoPath) {
    toast.error(t(config.noVideoKey));
    return;
  }

  const title = label ? `${label} ${config.titleSuffix}` : t(config.nodeLabelKey);
  const runningMessage = t(config.runningKey);
  const videoPosition =
    sourceNode?.position && typeof sourceNode.position.x === 'number' && typeof sourceNode.position.y === 'number'
      ? { x: sourceNode.position.x, y: sourceNode.position.y }
      : { x: 0, y: 0 };
  const rawWidth = typeof sourceData.nodeWidth === 'number' ? sourceData.nodeWidth : undefined;
  const videoNodeWidth =
    typeof params.nodeWidth === 'number' && params.nodeWidth > 0
      ? params.nodeWidth
      : rawWidth && rawWidth > 0
        ? rawWidth
        : 350;

  const provisioning =
    kind === 'deconstruct'
      ? planVideoDeconstructProvisioning({
          videoNodeId: sourceVideoNodeId,
          videoPosition,
          videoNodeWidth,
          parentGroupId: sourceNode?.parentId,
          label: title,
          runningMessage,
          ...(retryTargetNodeId ? { existingNodeId: retryTargetNodeId } : {}),
          currentNodes: store.nodes as any,
          currentEdges: store.edges as any,
          isNodeActive: (nodeId) => isDerivedTaskActive(config.origin, nodeId),
        })
      : planVideoStoryboardProvisioning({
          videoNodeId: sourceVideoNodeId,
          videoPosition,
          videoNodeWidth,
          parentGroupId: sourceNode?.parentId,
          label: title,
          runningMessage,
          ...(retryTargetNodeId ? { existingNodeId: retryTargetNodeId } : {}),
          currentNodes: store.nodes as any,
          currentEdges: store.edges as any,
          isNodeActive: (nodeId) => isDerivedTaskActive(config.origin, nodeId),
        });

  if (provisioning.mode === 'noop') return;

  const targetNodeId = provisioning.targetNodeId;
  registerDerivedTask(config.origin, targetNodeId);
  try {
    store.applyCanvasInputMutation(
      {
        addNodes: attachWorkspaceToNodes(provisioning.addNodes as any, workspaceId),
        addEdges: provisioning.addEdges as any,
        nodePatches: provisioning.nodePatches as any,
      },
      { undoStep: provisioning.mode === 'create' },
    );
    selectTargetNode(targetNodeId, setNodes);

    const { ok, body } = await requestDerivedTable(kind, workspaceId, {
      nodeId: sourceVideoNodeId,
      videoPath,
      title,
      targetNodeId,
    });
    if (!isWorkspaceStillActive(workspaceId, targetNodeId, params.getCurrentWorkspaceId)) return;

    if (!ok || typeof body?.tableId !== 'string' || !body.tableId) {
      const message = getApiErrorMessage(body, t(config.failToastKey));
      applyDerivedTableSettlement(kind, {
        targetNodeId,
        origin: config.origin,
        sourceVideoNodeId,
        error: message,
        upstream: upstreamText(getApiUpstream(body)),
      });
      toast.error(message);
      return;
    }

    const tableResult = buildDerivedTableResult(body.tableId, body, title);
    refreshTableCache(workspaceId, tableResult.tableId);

    // 成功路径只结算目标节点，避免整图 hydrate 把节点刷回旧快照。
    applyDerivedTableSettlement(kind, {
      targetNodeId,
      origin: config.origin,
      sourceVideoNodeId,
      label: tableResult.title,
      tableResult,
    });
  } catch (error) {
    if (!isWorkspaceStillActive(workspaceId, targetNodeId, params.getCurrentWorkspaceId)) return;
    const message = resolveErrorMessage(error, t(config.failToastKey));
    applyDerivedTableSettlement(kind, {
      targetNodeId,
      origin: config.origin,
      sourceVideoNodeId,
      error: message,
    });
    toast.error(message);
  } finally {
    releaseDerivedTask(config.origin, targetNodeId);
  }
}

export function retryDerivedTableNode(
  nodeId: string,
  t: (key: string) => string,
  fallbackWorkspaceId?: string | null,
  getCurrentWorkspaceId?: () => string | null,
): void {
  const store = useCanvasStore.getState();
  const node = store.nodes.find((n: any) => n.id === nodeId);
  if (!node) return;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const origin = asTrimmedString(data.origin);
  const kind: DerivedTableKind | undefined =
    origin === VIDEO_DECONSTRUCT_ORIGIN ? 'deconstruct' : origin === VIDEO_STORYBOARD_ORIGIN ? 'storyboard' : undefined;
  if (!kind) return;

  const sourceVideoNodeId = asTrimmedString(data.sourceVideoNodeId);
  const workspaceId =
    asTrimmedString(fallbackWorkspaceId) ??
    asTrimmedString(data.__workspaceId) ??
    asTrimmedString(data.workspaceId);
  if (!sourceVideoNodeId || !workspaceId) {
    toast.error(t(DERIVED_TABLE_KIND_CONFIG[kind].noWorkspaceKey));
    return;
  }

  const sourceNode = store.nodes.find((n: any) => n.id === sourceVideoNodeId);
  const sourceLabel = asTrimmedString((sourceNode?.data as Record<string, unknown> | undefined)?.label);

  void deriveVideoTable({
    kind,
    workspaceId,
    sourceVideoNodeId,
    retryTargetNodeId: nodeId,
    label: sourceLabel,
    t,
    setNodes: store.setNodes,
    getCurrentWorkspaceId,
  });
}
