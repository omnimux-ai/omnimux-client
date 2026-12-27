import {
  normalizeBreakdownDimensions,
  type VideoBreakdownDimension,
} from '../../shared/videoTools/breakdownContract.ts';
import type { CanvasWorkspaceSnapshot } from '../../shared/canvasTypes.ts';
import { VideoBreakdownError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoBreakdownError('invalid-request', message, 400);
}

const MAX_TITLE_LEN = 120;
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

function sanitizeTitle(raw: string): string {
  const cleaned = toWellFormedString(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return clampUtf16Safe(cleaned, MAX_TITLE_LEN);
}

export interface BreakdownVideoRequest {
  nodeId: string;
  videoPath: string;
  dimensions: VideoBreakdownDimension[];
  title?: string;
  targetNodeId?: string;
  locale?: string;
}

export interface ParsedBreakdownVideoRequest {
  nodeId: string;
  videoPath: string;
  dimensions: VideoBreakdownDimension[];
  title: string;
  targetNodeId?: string;
  locale: 'zh' | 'en';
}

export interface BreakdownVideoResult {
  tableId: string;
  tablePath: string;
  title: string;
  columnCount: number;
  rowCount: number;
  previewRows: string[];
  shotCount: number;
  dimensions: VideoBreakdownDimension[];
  hasAudio?: boolean;
  model: string;
  workspace?: CanvasWorkspaceSnapshot;
}

export interface BreakdownVideoResponse {
  ok: boolean;
  code: number;
  data: BreakdownVideoResult | null;
  error?: string;
  message: string;
}

export function parseBreakdownVideoRequest(raw: unknown): ParsedBreakdownVideoRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或地址');
  }
  const videoPath = body.videoPath.trim();
  if (/^blob:/i.test(videoPath)) {
    invalid('不支持直接拉片临时 blob 地址，请先保存视频素材');
  }

  const dimensions = normalizeBreakdownDimensions(body.dimensions);
  if (dimensions.length === 0) {
    invalid('dimensions 至少需要包含一个有效维度（shots、motion、music）');
  }

  let title = '逐帧拉片';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  let targetNodeId: string | undefined;
  if (body.targetNodeId !== undefined) {
    if (typeof body.targetNodeId !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(body.targetNodeId)) {
      invalid('targetNodeId 必须是有效字符串');
    }
    const trimmed = body.targetNodeId.trim();
    if (trimmed) targetNodeId = trimmed;
  }

  const locale: 'zh' | 'en' = body.locale === 'en' ? 'en' : 'zh';
  return {
    nodeId: body.nodeId.trim(),
    videoPath,
    dimensions,
    title,
    ...(targetNodeId ? { targetNodeId } : {}),
    locale,
  };
}
