/**
 * Unified local save ("Save as" on Desktop, Blob download on Web) and
 * file-location reveal helpers for workflow canvas nodes.
 */

import {
  extensionOf,
  localFilePathFromUrl,
  normalizeSafeRelPath,
  projectRelativePathFromUrl,
} from '../../../shared/localMedia.ts';
import type { HTableColumn, HTableRow } from '../../../shared/types/htable.ts';
import { normalizeWorkflowMediaUrl } from './nodeToolbarLogic.ts';

export type NodeFileSaveResult =
  | { status: 'saved'; path: string }
  | { status: 'cancelled' }
  | { status: 'requested' };

export interface DesktopFileSaveRequest {
  url: string;
  name?: string;
  mediaType?: string;
  mode: 'download' | 'saveAs';
}

export type DesktopFileSaveFn = (request: DesktopFileSaveRequest) => Promise<NodeFileSaveResult>;

export interface NodeFileSaveDeps {
  desktopSave?: DesktopFileSaveFn | null;
  fetchImpl?: typeof fetch;
  origin?: string;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  triggerAnchorDownload?: (href: string, filename: string, openExternalFallback?: boolean) => void;
}

export interface RevealTargetPayload {
  nodeId?: string;
  tableId?: string;
  relativePath?: string;
  mediaPath?: string;
}

export interface NodeRevealTargetInfo {
  supported: boolean;
  target: RevealTargetPayload | null;
}

const DEFAULT_EXT_BY_TYPE: Record<string, string> = {
  image: 'png',
  video: 'mp4',
  audio: 'mp3',
  document: 'json',
  text: 'md',
  table: 'csv',
  video_composition: 'mp4',
};

const EXT_BY_RESPONSE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'application/json': 'json',
  'text/csv': 'csv',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/x-subrip': 'srt',
};

const KNOWN_DOWNLOAD_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'heic', 'heif', 'tif', 'tiff',
  'mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus',
  'json', 'md', 'txt', 'srt', 'csv', 'tsv', 'htable',
]);

const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const DISALLOWED_SAVE_SCHEMES_RE = /^(?:javascript|vbscript|file):/i;
const FILE_NODE_TYPES = new Set(['material', 'video_composition', 'table']);
const DEFAULT_REVOKE_DELAY_MS = 10_000;

function readDesktopSave(): DesktopFileSaveFn | undefined {
  if (typeof window === 'undefined') return undefined;
  const candidate = (window as unknown as {
    dshDesktop?: { fileActions?: { save?: DesktopFileSaveFn } };
  }).dshDesktop?.fileActions?.save;
  return typeof candidate === 'function' ? candidate : undefined;
}

function defaultTriggerAnchorDownload(
  href: string,
  filename: string,
  openExternalFallback = false,
): void {
  if (typeof document === 'undefined') {
    throw new Error('save-unavailable');
  }
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener';
  if (openExternalFallback) anchor.target = '_blank';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function resolveOrigin(deps?: NodeFileSaveDeps): string | undefined {
  if (deps?.origin) return deps.origin;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return undefined;
}

function stripMimeParams(mime: string | undefined | null): string {
  if (!mime) return '';
  return mime.split(';')[0]?.trim().toLowerCase() ?? '';
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const MAX_FILENAME_STEM_LEN = 160;

function sanitizeStem(raw: string): string {
  const cleaned = raw
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return '';
  const guarded = WINDOWS_RESERVED_NAME_RE.test(cleaned) ? `_${cleaned}` : cleaned;
  return guarded.slice(0, MAX_FILENAME_STEM_LEN);
}

/**
 * Produce a safe local filename preserving any known source extension and
 * falling back to MIME / node-type defaults only when missing.
 */
export function sanitizeDownloadFilename(
  rawName: string | undefined | null,
  fallbackStem: string,
  fallbackExt?: string,
  mimeType?: string | null,
): string {
  const safeFallbackStem = sanitizeStem(fallbackStem) || 'file';
  const rawTrimmed = typeof rawName === 'string' ? rawName.trim() : '';
  const cleaned = rawTrimmed
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(/\s+/g, ' ')
    .trim();

  const candidate = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : safeFallbackStem;
  const existingExt = extensionOf(candidate);
  if (existingExt && KNOWN_DOWNLOAD_EXTS.has(existingExt)) {
    const rawStem = candidate.slice(0, -(existingExt.length + 1));
    const stem = sanitizeStem(rawStem) || safeFallbackStem;
    return `${stem}.${existingExt}`;
  }

  const fromMime = EXT_BY_RESPONSE_MIME[stripMimeParams(mimeType)];
  const ext = (fromMime || fallbackExt || '').replace(/^\./, '').trim().toLowerCase();
  const stem = sanitizeStem(candidate) || safeFallbackStem;
  return ext ? `${stem}.${ext}` : stem;
}

export function defaultExtensionForNode(materialType?: string, contentFormat?: string): string {
  if (materialType === 'text' && contentFormat === 'srt') return 'srt';
  if (materialType && DEFAULT_EXT_BY_TYPE[materialType]) {
    return DEFAULT_EXT_BY_TYPE[materialType]!;
  }
  return 'bin';
}

function formatCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (Array.isArray(raw)) {
    return raw.map((item) => formatCsvCell(item)).filter(Boolean).join('; ');
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name;
    if (typeof obj.title === 'string' && obj.title.trim()) return obj.title;
    if (typeof obj.url === 'string' && obj.url.trim()) return obj.url;
    try {
      return JSON.stringify(raw);
    } catch {
      return '';
    }
  }
  return String(raw);
}

function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serialize a TableNode document into UTF-8 BOM CSV (RFC 4180) so spreadsheet
 * apps open CJK text without mojibake.
 */
export function serializeTableToCsv(
  columns: ReadonlyArray<Pick<HTableColumn, 'id' | 'title'>>,
  rows: ReadonlyArray<Pick<HTableRow, 'cells'>>,
): string {
  const headerLine = columns.map((col) => escapeCsvField(col.title ?? col.id)).join(',');
  const dataLines = rows.map((row) =>
    columns
      .map((col) => escapeCsvField(formatCsvCell(row.cells?.[col.id])))
      .join(','),
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

export async function saveBlobToLocal(
  blob: Blob,
  filename: string,
  mediaType?: string,
  deps?: NodeFileSaveDeps,
): Promise<NodeFileSaveResult> {
  const desktopSave = deps?.desktopSave === null ? undefined : (deps?.desktopSave ?? readDesktopSave());
  const createObjectURL = deps?.createObjectURL ?? ((input: Blob) => URL.createObjectURL(input));
  const revokeObjectURL = deps?.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const triggerAnchorDownload = deps?.triggerAnchorDownload ?? defaultTriggerAnchorDownload;
  const resolvedType = mediaType || blob.type || undefined;

  if (desktopSave) {
    const objectUrl = createObjectURL(blob);
    try {
      return await desktopSave({
        url: objectUrl,
        name: filename,
        ...(resolvedType ? { mediaType: resolvedType } : {}),
        mode: 'saveAs',
      });
    } finally {
      revokeObjectURL(objectUrl);
    }
  }

  const objectUrl = createObjectURL(blob);
  try {
    triggerAnchorDownload(objectUrl, filename, false);
    return { status: 'requested' };
  } finally {
    if (typeof setTimeout === 'function') {
      setTimeout(() => {
        try {
          revokeObjectURL(objectUrl);
        } catch (err) {
          console.debug('[omnimux-workflow] revokeObjectURL failed:', err);
        }
      }, DEFAULT_REVOKE_DELAY_MS);
    }
  }
}

export async function saveUrlToLocal(
  input: {
    url: string;
    filename: string;
    fallbackStem?: string;
    fallbackExt?: string;
    mediaType?: string;
  },
  deps?: NodeFileSaveDeps,
): Promise<NodeFileSaveResult> {
  const normalizedUrl = normalizeWorkflowMediaUrl(input.url);
  if (!normalizedUrl || DISALLOWED_SAVE_SCHEMES_RE.test(normalizedUrl)) {
    throw new Error('nodeFile.saveFailed');
  }

  const origin = resolveOrigin(deps);
  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl, origin ?? 'http://127.0.0.1');
  } catch {
    throw new Error('nodeFile.saveFailed');
  }
  if (!['http:', 'https:', 'blob:', 'data:', 'dsh-app:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('nodeFile.saveFailed');
  }

  const isExternalHttp =
    (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    && Boolean(origin)
    && parsed.origin !== origin;

  const cleanInputFilename = sanitizeDownloadFilename(
    input.filename,
    input.fallbackStem ?? input.filename,
    input.fallbackExt,
    input.mediaType,
  );

  const desktopSave = deps?.desktopSave === null ? undefined : (deps?.desktopSave ?? readDesktopSave());
  if (desktopSave && isExternalHttp) {
    return desktopSave({
      url: parsed.href,
      name: cleanInputFilename,
      ...(input.mediaType ? { mediaType: input.mediaType } : {}),
      mode: 'saveAs',
    });
  }

  const fetchImpl = deps?.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  const triggerAnchorDownload = deps?.triggerAnchorDownload ?? defaultTriggerAnchorDownload;
  if (!fetchImpl) {
    throw new Error('nodeFile.saveFailed');
  }

  let response: Response;
  try {
    response = await fetchImpl(parsed.href, {
      credentials: isExternalHttp ? 'omit' : 'same-origin',
      referrerPolicy: 'no-referrer',
    });
  } catch (error) {
    // Browser CORS block on cross-origin media falls back to direct anchor download.
    if (!desktopSave && isExternalHttp) {
      triggerAnchorDownload(parsed.href, cleanInputFilename, true);
      return { status: 'requested' };
    }
    throw error;
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const blob = await response.blob();
  const responseMime = stripMimeParams(response.headers?.get?.('content-type') || blob.type || input.mediaType);
  const finalName = sanitizeDownloadFilename(
    input.filename,
    input.fallbackStem ?? input.filename,
    input.fallbackExt,
    responseMime || input.mediaType,
  );
  return saveBlobToLocal(blob, finalName, responseMime || input.mediaType || undefined, deps);
}

export async function saveTextToLocal(
  text: string,
  input: { rawName?: string; fallbackStem: string; fallbackExt?: string; mimeType?: string },
  deps?: NodeFileSaveDeps,
): Promise<NodeFileSaveResult> {
  const mimeType = input.mimeType || (input.fallbackExt === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8');
  const filename = sanitizeDownloadFilename(
    input.rawName,
    input.fallbackStem,
    input.fallbackExt ?? 'md',
    mimeType,
  );
  const blob = new Blob([text], { type: mimeType });
  return saveBlobToLocal(blob, filename, stripMimeParams(mimeType), deps);
}

export async function saveTableToLocal(
  input: {
    columns: ReadonlyArray<Pick<HTableColumn, 'id' | 'title'>>;
    rows: ReadonlyArray<Pick<HTableRow, 'cells'>>;
    rawName?: string;
    fallbackStem?: string;
  },
  deps?: NodeFileSaveDeps,
): Promise<NodeFileSaveResult> {
  const csv = serializeTableToCsv(input.columns, input.rows);
  const filename = sanitizeDownloadFilename(input.rawName, input.fallbackStem ?? 'table', 'csv', 'text/csv');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  return saveBlobToLocal(blob, filename, 'text/csv', deps);
}

function asTrimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function extractUrlExtension(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url, 'https://workflow.invalid');
    const rel = parsed.searchParams.get('rel') || parsed.searchParams.get('path');
    const candidate = rel || parsed.pathname;
    const ext = extensionOf(candidate);
    return ext && /^[a-z0-9]{1,10}$/i.test(ext) ? ext : undefined;
  } catch {
    return undefined;
  }
}

function baseNameOf(value: unknown): string | undefined {
  const trimmed = asTrimmed(value);
  if (!trimmed) return undefined;
  return trimmed.split(/[/\\]/).pop() || undefined;
}

export function buildMaterialNodeSaveSpec(input: {
  materialType: string;
  contentFormat?: string;
  label?: string;
  originalName?: string;
  previewUrl?: string;
  mediaUrl?: string;
  relativePath?: string;
  realPath?: string;
  textContent?: string;
  documentText?: string;
  mimeType?: string | null;
}):
  | { kind: 'url'; url: string; filename: string; fallbackStem: string; fallbackExt: string; mediaType?: string }
  | { kind: 'text'; text: string; filename: string; fallbackStem: string; fallbackExt: string; mediaType: string }
  | null {
  const fallbackExt = defaultExtensionForNode(input.materialType, input.contentFormat);
  const fallbackStem = asTrimmed(input.label) || input.materialType || 'file';

  if (input.materialType === 'text') {
    const text = typeof input.textContent === 'string' ? input.textContent : '';
    if (!text.trim()) return null;
    const mediaType = input.contentFormat === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/plain;charset=utf-8';
    const rawName = asTrimmed(input.originalName) || asTrimmed(input.label);
    return {
      kind: 'text',
      text,
      filename: sanitizeDownloadFilename(rawName, fallbackStem, fallbackExt, mediaType),
      fallbackStem,
      fallbackExt,
      mediaType,
    };
  }

  if (input.materialType === 'document') {
    const rawName = asTrimmed(input.originalName) || baseNameOf(input.relativePath) || baseNameOf(input.realPath) || asTrimmed(input.label);
    const url = asTrimmed(input.previewUrl) || asTrimmed(input.mediaUrl);
    if (url) {
      return {
        kind: 'url',
        url,
        filename: sanitizeDownloadFilename(rawName, fallbackStem, 'json', input.mimeType ?? 'application/json'),
        fallbackStem,
        fallbackExt: 'json',
        mediaType: stripMimeParams(input.mimeType) || 'application/json',
      };
    }
    if (typeof input.documentText === 'string' && input.documentText.trim()) {
      return {
        kind: 'text',
        text: input.documentText,
        filename: sanitizeDownloadFilename(rawName, fallbackStem, 'json', 'application/json'),
        fallbackStem,
        fallbackExt: 'json',
        mediaType: 'application/json',
      };
    }
    return null;
  }

  const url = asTrimmed(input.previewUrl) || asTrimmed(input.mediaUrl);
  if (!url) return null;
  const rawName =
    asTrimmed(input.originalName)
    || asTrimmed(input.label)
    || baseNameOf(input.relativePath)
    || baseNameOf(input.realPath);
  const urlExt = extractUrlExtension(url);
  const resolvedExt = urlExt || fallbackExt;
  return {
    kind: 'url',
    url,
    filename: sanitizeDownloadFilename(rawName, fallbackStem, resolvedExt, input.mimeType),
    fallbackStem,
    fallbackExt: resolvedExt,
    ...(input.mimeType ? { mediaType: stripMimeParams(input.mimeType) } : {}),
  };
}

function extractLocalTargetFromUrl(
  rawUrl: unknown,
  workspaceId: string | undefined,
  nodeId: string,
): RevealTargetPayload | null {
  const url = asTrimmed(rawUrl);
  if (!url) return null;
  const rel = projectRelativePathFromUrl(url, workspaceId);
  if (rel) return { nodeId, relativePath: rel };
  const local = localFilePathFromUrl(url);
  if (local) return { nodeId };
  if (/^\/?(?:omnimux-workflow|dsh-workflow)\/media\//.test(url)) {
    return { nodeId, mediaPath: url.split(/[?#]/)[0] };
  }
  try {
    const parsed = new URL(url, 'https://workflow.invalid');
    if (/^\/(?:omnimux-workflow|dsh-workflow)\/media\//.test(parsed.pathname)) {
      return { nodeId, mediaPath: parsed.pathname };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Determine whether the node type supports "Show in Folder" and resolve the
 * reveal target payload (null disables the menu item).
 */
export function resolveNodeLocalFileTarget(
  node: { id?: string; type?: string; data?: Record<string, unknown> } | null | undefined,
  workspaceId?: string | null,
): NodeRevealTargetInfo {
  if (!node || typeof node.id !== 'string' || !node.id || !node.type || !FILE_NODE_TYPES.has(node.type)) {
    return { supported: false, target: null };
  }
  const wsId = asTrimmed(workspaceId);
  const data = (node.data && typeof node.data === 'object' ? node.data : {}) as Record<string, unknown>;

  if (node.type === 'table') {
    const tableId = asTrimmed(data.tableId) || node.id;
    const rowCount = typeof data.rowCount === 'number' ? data.rowCount : 0;
    const tablePath = asTrimmed(data.tablePath ?? data.path);
    const busy = data.executionStatus === 'running' || data.executionStatus === 'pending' || data.status === 'generating';
    if (!wsId || busy || (rowCount <= 0 && !tablePath)) {
      return { supported: true, target: null };
    }
    return { supported: true, target: { nodeId: node.id, tableId } };
  }

  if (node.type === 'video_composition') {
    const target = wsId ? extractLocalTargetFromUrl(data.outputVideoUrl, wsId, node.id) : null;
    return { supported: true, target };
  }

  // material node
  if (
    !wsId
    || data.status === 'offline'
    || data.isMissing === true
    || data.executionStatus === 'running'
    || data.executionStatus === 'pending'
    || data.status === 'generating'
  ) {
    return { supported: true, target: null };
  }

  const rel = normalizeSafeRelPath(data.relativePath ?? data.relPath);
  if (rel) return { supported: true, target: { nodeId: node.id, relativePath: rel } };

  const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
  const firstAsset = assets.find((item) => item && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown> | undefined;
  const assetRel = normalizeSafeRelPath(firstAsset?.relativePath ?? firstAsset?.relPath);
  if (assetRel) return { supported: true, target: { nodeId: node.id, relativePath: assetRel } };

  for (const url of [data.mediaUrl, firstAsset?.url, data.previewUrl]) {
    const target = extractLocalTargetFromUrl(url, wsId, node.id);
    if (target) return { supported: true, target };
  }

  for (const localCandidate of [data.realPath, data.audioPath, data.filePath, firstAsset?.path]) {
    const localPath = asTrimmed(localCandidate);
    if (localPath && (localPath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(localPath))) {
      // Never send raw localPath in HTTP request body; backend resolves it from the persisted node snapshot.
      return { supported: true, target: { nodeId: node.id } };
    }
  }

  return { supported: true, target: null };
}

export type RevealErrorKey =
  | 'nodeFile.revealNotFound'
  | 'nodeFile.revealUnsupported'
  | 'nodeFile.revealBusy'
  | 'nodeFile.revealFailed';

export function mapRevealErrorCodeToKey(code?: string): RevealErrorKey {
  if (code === 'not-found') return 'nodeFile.revealNotFound';
  if (code === 'reveal-unsupported') return 'nodeFile.revealUnsupported';
  if (code === 'reveal-busy') return 'nodeFile.revealBusy';
  return 'nodeFile.revealFailed';
}

export async function revealCanvasNodeFileLocation(
  workspaceId: string,
  target: RevealTargetPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; errorCode?: string; errorKey: RevealErrorKey }> {
  try {
    const response = await fetchImpl(
      `/omnimux-workflow/api/workspaces/${encodeURIComponent(workspaceId)}/node-file-reveal`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      },
    );
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    const errorCode = typeof body.error === 'string' ? body.error : undefined;
    return { ok: false, errorCode, errorKey: mapRevealErrorCodeToKey(errorCode) };
  } catch {
    return { ok: false, errorKey: 'nodeFile.revealFailed' };
  }
}
