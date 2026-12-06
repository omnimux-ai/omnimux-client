import {
  extensionOf,
  localFileMediaUrl,
  localFilePathFromUrl,
  looksAbsolutePath,
  normalizeSafeRelPath,
  normalizeSha256,
  preserveProjectFileMediaRevision,
  projectFileMediaUrl,
  readLocalTextFile,
} from '../localMedia.ts';
import { resolveNodeOutputType } from './materialNode.ts';
import { normalizeMediaNumber, normalizeMimeType } from '../mediaMetadata.ts';
import { parseJsonDocumentText, type JsonDocumentParseResult } from '../jsonDocument.ts';
import { serializeTableNodeToText } from './tableTextSerializer.ts';

export type InputAvailability = 'ready' | 'waiting' | 'unavailable';

export interface InputMediaAsset {
  type: 'image' | 'video' | 'audio' | 'document';
  url: string;
  path?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
}

/** The current output only; history and the instructions that produced it are excluded. */
export interface NodeInputSource {
  nodeId: string;
  label: string;
  materialType: string;
  outputId?: string;
  metadata?: Pick<InputMediaAsset, 'mimeType' | 'sizeBytes' | 'durationSec'> & { declaredExtension?: string };
  availability: InputAvailability;
  message?: string;
  output: { text?: string; assetId?: string; mediaAssets?: InputMediaAsset[]; documentText?: string };
}

function nonempty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function readCurrentText(data: Record<string, unknown>): string {
  // An explicitly empty current result must not reveal an older content value.
  const current = typeof data.generatedContent === 'string' ? data.generatedContent : data.content;
  return typeof current === 'string' ? current : '';
}

function usableUrl(value: unknown): string | undefined {
  const url = nonempty(value);
  if (!url || url.startsWith('blob:')) return undefined;
  if (/^https?:\/\//i.test(url) || /^data:(image|video|audio)\/[^,]+,.+/s.test(url)) return url;
  if (url.startsWith('/omnimux-workflow/') || url.startsWith('/media/')) return url;
  return undefined;
}

function mediaAsset(
  data: Record<string, unknown>,
  type: InputMediaAsset['type'],
  workspaceId?: string,
): InputMediaAsset | undefined {
  const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : undefined;
  const current = assets?.find((asset) => asset && typeof asset === 'object' && asset.type === type);
  // mediaAssets is the current result list, not a history list. The first matching
  // result is the same output displayed by the existing material-node preview.
  const asset = current as Record<string, unknown> | undefined;
  const fields = asset ?? data;
  const hasExplicitRelPath = Boolean(normalizeSafeRelPath(fields.relPath ?? data.relPath));
  const relativePath = normalizeSafeRelPath(fields.relativePath ?? fields.relPath ?? data.relativePath ?? data.relPath);
  const sha256 = normalizeSha256(fields.sha256 ?? data.sha256);
  let url = usableUrl(asset ? asset.url : data.mediaUrl);
  const localPath = localFilePathFromUrl(url);
  // The persisted graph strips absolute path fields and retains its local media URL.
  const path = nonempty(fields.path) ?? nonempty(fields.realPath) ?? localPath;
  const assetId = nonempty(fields.assetId) ?? nonempty(data.assetId);
  if (relativePath && workspaceId) {
    url = sha256
      ? projectFileMediaUrl(workspaceId, relativePath, sha256)
      : preserveProjectFileMediaRevision(workspaceId, relativePath, url);
  } else if (path && looksAbsolutePath(path) && path !== localPath) {
    url = localFileMediaUrl(path);
  }
  if (!url) return undefined;
  const mimeType = normalizeMimeType(fields.mimeType ?? data.mimeType);
  const sizeBytes = normalizeMediaNumber(fields.sizeBytes ?? data.sizeBytes ?? data.fileSize);
  const durationSec = normalizeMediaNumber(fields.durationSec ?? data.durationSec ?? data.duration);
  return {
    type, url,
    ...(path && looksAbsolutePath(path) ? { path } : {}),
    ...(relativePath ? { relativePath } : {}),
    ...(relativePath && hasExplicitRelPath ? { relPath: relativePath } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(assetId ? { assetId } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(sizeBytes !== null ? { sizeBytes } : {}),
    ...(durationSec !== null ? { durationSec } : {}),
  };
}

/** Pure source projection shared by editor, graph validation and execution entrypoints. */
export function readNodeInputSource(
  node: { id: string; type?: string; data?: Record<string, unknown> },
  workspaceId?: string,
): NodeInputSource {
  const data = node.data ?? {};
  const materialType = node.type === 'material'
    ? resolveNodeOutputType(data)
    : (nonempty(data.materialType) ?? node.type ?? 'text');
  const label = nonempty(data.label) ?? nonempty(data.title) ?? node.id;
  const selected = Array.isArray(data.mediaAssets)
    ? data.mediaAssets.find((asset) => asset && typeof asset === 'object' && asset.type === materialType) as Record<string, unknown> | undefined
    : undefined;
  const fields = selected ?? data;
  const url = nonempty(fields.url ?? data.mediaUrl);
  const declaredFile = nonempty(fields.path ?? fields.relativePath ?? fields.relPath ?? fields.realPath ?? fields.fileName)
    ?? nonempty(data.originalName ?? data.fileName) ?? localFilePathFromUrl(url) ?? url?.split(/[?#]/, 1)[0];
  const declaredExtension = declaredFile && extensionOf(declaredFile);
  const metadata = {
    ...(declaredExtension ? { declaredExtension } : {}),
    mimeType: normalizeMimeType(fields.mimeType ?? data.mimeType) ?? undefined,
    sizeBytes: normalizeMediaNumber(fields.sizeBytes ?? data.sizeBytes ?? data.fileSize) ?? undefined,
    durationSec: normalizeMediaNumber(fields.durationSec ?? data.durationSec ?? data.duration) ?? undefined,
  };
  const base = { nodeId: node.id, label, materialType, metadata };
  const missing = data.isMissing === true || data.fileMissing === true || data.fileCorrupted === true || data.isOffline === true
    || ['missing', 'corrupted', 'offline'].includes(String(data.status))
    || ['missing', 'corrupted', 'error'].includes(String(data.probeStatus));
  if (missing) {
    return { ...base, availability: 'unavailable', message: `“${label}”的素材不可用，请重试、替换或移除引用`, output: {} };
  }

  let text: string | undefined = undefined;
  let documentText: string | undefined;
  let documentParse: JsonDocumentParseResult | undefined;
  if (materialType === 'text') {
    text = readCurrentText(data);
  } else if (materialType === 'table') {
    const raw = serializeTableNodeToText(data, undefined, node.id);
    text = raw.trim() ? raw : undefined;
  } else if (materialType === 'document') {
    documentText = typeof data.documentText === 'string' ? data.documentText : undefined;
    if (documentText === undefined) {
      const realPath = nonempty(data.realPath);
      if (realPath && looksAbsolutePath(realPath) && /\.json$/i.test(realPath)) documentText = readLocalTextFile(realPath);
    }
    if (documentText === undefined) {
      const documentError = nonempty(data.documentError);
      if (documentError) {
        return { ...base, availability: 'unavailable', message: documentError, output: {} };
      }
      // The file may exist while the canvas has not hydrated its text yet.
      if (!nonempty(data.mediaUrl) && !nonempty(data.realPath) && !nonempty(data.relativePath) && !nonempty(data.relPath)) {
        return {
          ...base,
          availability: 'unavailable',
          message: `“${label}”的 JSON 文件不可用，请重新导入或移除引用`,
          output: {},
        };
      }
      return { ...base, availability: 'waiting', message: `正在读取“${label}”的 JSON 文件…`, output: {} };
    }
    documentParse = parseJsonDocumentText(documentText);
    if (!documentParse.ok) {
      return {
        ...base,
        availability: 'unavailable',
        message: documentParse.error ?? 'JSON 文件无法读取',
        output: { documentText },
      };
    }
    text = documentParse.prompt;
  }
  const media = materialType === 'image' || materialType === 'video' || materialType === 'audio' || materialType === 'document'
    ? mediaAsset(data, materialType, workspaceId) : undefined;
  const output = {
    ...(text !== undefined ? { text } : {}),
    ...(media ? { mediaAssets: [media] } : {}),
    ...(documentText !== undefined ? { documentText } : {}),
  };
  if (text?.trim() || media || (documentParse?.ok && documentText !== undefined)) {
    const outputId = media?.assetId ?? media?.relativePath ?? media?.relPath ?? media?.path ?? media?.url
      ?? (materialType === 'table' ? nonempty(data.tableId) ?? `${node.id}:table` : undefined)
      ?? nonempty(data.taskId) ?? `${node.id}:current`;
    return {
      ...base, availability: 'ready', output: text !== undefined && nonempty(data.taskId) ? { ...output, assetId: outputId } : output, outputId,
    };
  }
  const failed = ['error', 'failed'].includes(String(data.status))
    || ['error', 'failed'].includes(String(data.executionStatus));
  return {
    ...base,
    availability: failed ? 'unavailable' : 'waiting',
    message: failed
      ? `“${label}”尚无可用结果，请重试或移除引用`
      : `等待“${label}”的${materialType === 'text' ? '内容' : materialType === 'table' ? '表格记录' : '素材或结果'}`,
    output,
  };
}
