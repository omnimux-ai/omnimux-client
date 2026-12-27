/**
 * 视频节点「片段截图」新建独立图片节点规划纯函数。
 *
 * 契约：
 * 1. 每次截图均创建一个全新的 `origin === 'video_frame_capture'` 导入图片节点
 *    （`materialType: 'image'`，`nodeKind: 'import'`），绝不覆盖历史截图节点，
 *    也绝不写入源视频节点的 running / error 状态。
 * 2. 返回从源视频节点到新建截图节点的 `out -> in` 连线（仅针对
 *    `origin === 'video_frame_capture'` 放行类型契约，普通 `video -> image` 仍拒绝），
 *    并在运行态写入 `executionProgressMessage`，结算成功或失败后清空进度字段。
 * 3. 在源视频节点右侧列按纵向步长查找无重叠空槽；若源视频位于 GroupNode 内，
 *    同步继承 `parentId` / `extent: 'parent'` 并扩展父分组包围盒。
 */

import { buildParentGroupExpansionPatch } from './planVideoExtractionDownstream.ts';

export const VIDEO_FRAME_CAPTURE_ORIGIN = 'video_frame_capture';
export const VIDEO_FRAME_CAPTURE_SOURCE_HANDLE = 'out';
export const VIDEO_FRAME_CAPTURE_TARGET_HANDLE = 'in';
export const VIDEO_FRAME_CAPTURE_DOWNSTREAM_GAP = 120;
export const VIDEO_FRAME_CAPTURE_NODE_WIDTH = 350;
export const MAX_CAPTURE_FRAME_LABEL_LEN = 200;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

function clampUtf16Safe(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  const lastCode = value.charCodeAt(maxLen - 1);
  const end = lastCode >= 0xd800 && lastCode <= 0xdbff ? maxLen - 1 : maxLen;
  return value.slice(0, end).trimEnd();
}

function toWellFormedString(value: string): string {
  const candidate = value as string & { toWellFormed?: () => string };
  if (typeof candidate.toWellFormed === 'function') return candidate.toWellFormed();
  return value.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
}

export function sanitizeCaptureFrameLabel(
  raw?: string,
  maxLen: number = MAX_CAPTURE_FRAME_LABEL_LEN,
): string {
  if (typeof raw !== 'string') return '';
  const cleaned = toWellFormedString(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return clampUtf16Safe(cleaned, maxLen);
}

export type VideoFrameCaptureMode = 'current' | 'first' | 'last';

export interface VideoFrameCaptureGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  data?: Record<string, unknown>;
  position?: { x: number; y: number };
  selected?: boolean;
}

export interface VideoFrameCaptureOutputData {
  imagePath?: string;
  mediaUrl: string;
  previewUrl?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: 'image/png';
  sizeBytes?: number;
  width?: number;
  height?: number;
  mode?: VideoFrameCaptureMode;
  timeSeconds?: number;
  title?: string;
}

export interface VideoFrameCaptureGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
}

export interface VideoFrameCaptureNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface VideoFrameCaptureCreatedNode {
  id: string;
  type: 'material';
  position: { x: number; y: number };
  selected: boolean;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface PlanVideoFrameCaptureProvisioningInput {
  videoNodeId: string;
  videoPosition: { x: number; y: number };
  videoNodeWidth: number;
  parentGroupId?: string;
  mode: VideoFrameCaptureMode;
  timeSeconds?: number;
  label: string;
  runningMessage?: string;
  sourceVideoPath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  currentNodes: VideoFrameCaptureGraphNode[];
  createNodeId?: () => string;
}

export interface VideoFrameCaptureProvisionPlan {
  mode: 'create';
  targetNodeId: string;
  addNodes: VideoFrameCaptureCreatedNode[];
  addEdges: VideoFrameCaptureGraphEdge[];
  nodePatches: VideoFrameCaptureNodePatch[];
}

export interface PlanVideoFrameCaptureSettlementInput {
  targetNodeId: string;
  label?: string;
  captureResult?: VideoFrameCaptureOutputData;
  error?: string;
}

export interface VideoFrameCaptureSettlementPlan {
  targetNodeId: string;
  nodePatches: VideoFrameCaptureNodePatch[];
}

export function formatCaptureTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function buildCaptureFrameNodeLabel(input: {
  videoLabel?: string;
  mode: VideoFrameCaptureMode;
  timeSeconds?: number;
  labels: {
    current: string;
    first: string;
    last: string;
  };
}): string {
  const rawSuffix = input.mode === 'first'
    ? input.labels.first
    : input.mode === 'last'
      ? input.labels.last
      : `${input.labels.current} ${formatCaptureTimestamp(input.timeSeconds ?? 0)}`;
  const suffix = sanitizeCaptureFrameLabel(rawSuffix, MAX_CAPTURE_FRAME_LABEL_LEN);
  const maxBaseLen = suffix
    ? Math.max(0, MAX_CAPTURE_FRAME_LABEL_LEN - suffix.length - 1)
    : MAX_CAPTURE_FRAME_LABEL_LEN;
  const base = maxBaseLen > 0 ? sanitizeCaptureFrameLabel(input.videoLabel, maxBaseLen) : '';
  if (!suffix) return base;
  return base ? `${base} ${suffix}` : suffix;
}

export function estimateCaptureNodeHeight(
  nodeWidth: number,
  width?: number,
  height?: number,
): number {
  const targetWidth = Number.isFinite(nodeWidth) && nodeWidth > 0 ? nodeWidth : VIDEO_FRAME_CAPTURE_NODE_WIDTH;
  if (Number.isFinite(width) && Number.isFinite(height) && (width as number) > 0 && (height as number) > 0) {
    return Math.max(80, Math.min(800, Math.round(targetWidth / ((width as number) / (height as number)))));
  }
  return 220;
}

export function planVideoFrameCaptureProvisioning(
  input: PlanVideoFrameCaptureProvisioningInput,
): VideoFrameCaptureProvisionPlan {
  const newNodeId =
    input.createNodeId?.() ??
    `node_frame_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const videoWidth =
    Number.isFinite(input.videoNodeWidth) && input.videoNodeWidth > 0
      ? input.videoNodeWidth
      : VIDEO_FRAME_CAPTURE_NODE_WIDTH;
  const nodeWidth = VIDEO_FRAME_CAPTURE_NODE_WIDTH;
  const estimatedHeight = estimateCaptureNodeHeight(nodeWidth, input.aspectWidth, input.aspectHeight);
  const targetX = input.videoPosition.x + videoWidth + VIDEO_FRAME_CAPTURE_DOWNSTREAM_GAP;
  const rowStep = Math.max(estimatedHeight + 48, 360);
  const verticalOverlap = Math.max(estimatedHeight, 260);

  const overlapsAnyNode = (y: number) =>
    input.currentNodes.some((node) => {
      if (!node.position || node.id === input.videoNodeId) return false;
      if (input.parentGroupId && node.parentId !== input.parentGroupId) return false;
      if (!input.parentGroupId && node.parentId) return false;
      return Math.abs(node.position.x - targetX) < 420 && Math.abs(node.position.y - y) < verticalOverlap;
    });

  let targetY = input.videoPosition.y;
  for (let step = 0; step < 50 && overlapsAnyNode(targetY); step += 1) {
    targetY += rowStep;
  }

  const runningMessage = sanitizeCaptureFrameLabel(input.runningMessage);

  const newNode: VideoFrameCaptureCreatedNode = {
    id: newNodeId,
    type: 'material',
    position: { x: targetX, y: targetY },
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: sanitizeCaptureFrameLabel(input.label),
      materialType: 'image',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      origin: VIDEO_FRAME_CAPTURE_ORIGIN,
      sourceVideoNodeId: input.videoNodeId,
      ...(input.sourceVideoPath ? { sourceVideoPath: input.sourceVideoPath } : {}),
      captureMode: input.mode,
      ...(input.timeSeconds !== undefined ? { captureTimeSeconds: input.timeSeconds } : {}),
      nodeWidth,
      nodeHeight: estimatedHeight,
      params: {},
    },
  };

  const linkingEdge: VideoFrameCaptureGraphEdge = {
    id: `edge_${input.videoNodeId}_${newNodeId}`,
    source: input.videoNodeId,
    target: newNodeId,
    sourceHandle: VIDEO_FRAME_CAPTURE_SOURCE_HANDLE,
    targetHandle: VIDEO_FRAME_CAPTURE_TARGET_HANDLE,
  };

  const nodePatches: VideoFrameCaptureNodePatch[] = [];
  if (input.parentGroupId) {
    const groupPatch = buildParentGroupExpansionPatch(
      input.currentNodes,
      input.parentGroupId,
      [newNode],
      [],
    );
    if (groupPatch) nodePatches.push(groupPatch);
  }

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [linkingEdge],
    nodePatches,
  };
}

export function planVideoFrameCaptureSettlement(
  input: PlanVideoFrameCaptureSettlementInput,
): VideoFrameCaptureSettlementPlan {
  if (input.error || !input.captureResult?.mediaUrl) {
    return {
      targetNodeId: input.targetNodeId,
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            executionStatus: 'error',
            executionError: input.error || '片段截图失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            status: 'failed',
            mediaUrl: undefined,
            previewUrl: undefined,
            mediaAssets: undefined,
          },
        },
      ],
    };
  }

  const res = input.captureResult;
  const mediaUrl = res.mediaUrl;
  const previewUrl = res.previewUrl || mediaUrl;
  const mimeType = res.mimeType ?? 'image/png';
  const sizeBytes = typeof res.sizeBytes === 'number' && Number.isFinite(res.sizeBytes) && res.sizeBytes > 0
    ? res.sizeBytes
    : undefined;
  const hasDims = Number.isFinite(res.width) && Number.isFinite(res.height) && (res.width as number) > 0 && (res.height as number) > 0;
  const nodeHeight = hasDims
    ? estimateCaptureNodeHeight(VIDEO_FRAME_CAPTURE_NODE_WIDTH, res.width, res.height)
    : undefined;

  const nextLabel = sanitizeCaptureFrameLabel(res.title) || sanitizeCaptureFrameLabel(input.label);
  const rel = res.relativePath || res.relPath;

  return {
    targetNodeId: input.targetNodeId,
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          ...(nextLabel ? { label: nextLabel } : {}),
          materialType: 'image',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          isMissing: false,
          fileMissing: undefined,
          isOffline: undefined,
          probeStatus: undefined,
          realPath: undefined,
          real_path: undefined,
          ...(rel
            ? {
                relativePath: rel,
                relPath: rel,
                ...(res.sha256 ? { sha256: res.sha256 } : { sha256: undefined }),
                ...(res.assetId ? { assetId: res.assetId } : { assetId: undefined }),
              }
            : {}),
          mediaUrl,
          previewUrl,
          mimeType,
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
          ...(hasDims ? { dimensions: { width: res.width as number, height: res.height as number } } : {}),
          ...(nodeHeight !== undefined ? { nodeHeight } : {}),
          mediaAssets: [
            {
              type: 'image',
              url: mediaUrl,
              ...(rel ? { relativePath: rel, relPath: rel } : {}),
              ...(res.sha256 ? { sha256: res.sha256 } : {}),
              ...(res.assetId ? { assetId: res.assetId } : {}),
              mimeType,
              ...(sizeBytes !== undefined ? { sizeBytes } : {}),
            },
          ],
          params: {},
        },
      },
    ],
  };
}
