/**
 * Shared client helpers to copy picked local paths or browser/OS File blobs into
 * `<ProjectRoot>/assets/imported/` and convert ledger items into ProjectFileDrafts.
 */
import { importMediaBytes, ingestWorkspaceAssets } from '../../bridge/apiClient.ts';
import {
  materialTypeFromFilename,
  mimeFromFilename,
  normalizeSha256,
  projectFileMediaUrl,
} from '../../../shared/localMedia.ts';
import type { ProjectAssetsItem } from '../../../shared/projectAssets.ts';
import type { MaterialType } from '../../types/materialNode.ts';
import type { ProjectFileDraft } from './resourcePickerPolicy.ts';

const SUPPORTED_IMPORT_TYPES = new Set<MaterialType>(['image', 'video', 'audio', 'document']);

export function projectDraftFromAssetItem(
  workspaceId: string,
  item: ProjectAssetsItem,
  fallback?: { size?: number | null; mime?: string; materialType?: MaterialType; displayName?: string },
): ProjectFileDraft | null {
  if (!workspaceId || !item?.relative_path) return null;
  const name = fallback?.displayName || item.name || item.relative_path.split('/').pop() || item.relative_path;
  const mime = item.mimeType || fallback?.mime || mimeFromFilename(item.name || item.relative_path) || '';
  const detected = fallback?.materialType
    ?? materialTypeFromFilename(item.name || item.relative_path, mime)
    ?? (item.type === 'image' || item.type === 'video' || item.type === 'audio'
      ? item.type
      : item.type === 'doc' && /\.json$/i.test(item.name || item.relative_path)
        ? 'document'
        : null);
  if (!detected || !SUPPORTED_IMPORT_TYPES.has(detected)) return null;
  const sha256 = normalizeSha256(item.sha256) ?? undefined;
  const size = typeof item.size === 'number' && Number.isFinite(item.size)
    ? item.size
    : typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)
      ? item.sizeBytes
      : (fallback?.size ?? null);
  return {
    id: `${workspaceId}:${item.relative_path}`,
    name,
    mime,
    size,
    durationSec: typeof item.durationSec === 'number' && Number.isFinite(item.durationSec) ? item.durationSec : null,
    materialType: detected,
    relativePath: item.relative_path,
    workspaceId,
    assetId: item.id,
    ...(sha256 ? { sha256 } : {}),
    previewUrl: projectFileMediaUrl(workspaceId, item.relative_path, sha256),
  };
}

export interface IngestPickedPathsResult {
  drafts: ProjectFileDraft[];
  items: ProjectAssetsItem[];
  failedCount: number;
  errorCode?: string;
}

export async function ingestPickedPathsToProjectDrafts(
  workspaceId: string,
  paths: readonly string[],
): Promise<IngestPickedPathsResult> {
  if (!workspaceId || paths.length === 0) {
    return { drafts: [], items: [], failedCount: paths.length, errorCode: workspaceId ? undefined : 'project-required' };
  }
  const res = await ingestWorkspaceAssets(workspaceId, { paths: [...paths] });
  if (!res.ok || !res.body?.assets) {
    return {
      drafts: [],
      items: [],
      failedCount: paths.length,
      errorCode: res.body?.error || `HTTP ${res.status}`,
    };
  }
  const ingested = Array.isArray(res.body.ingested) && res.body.ingested.length > 0
    ? res.body.ingested
    : res.body.assets.items.slice(-paths.length);
  const drafts: ProjectFileDraft[] = [];
  const items: ProjectAssetsItem[] = [];
  let failedCount = 0;
  for (const item of ingested) {
    const draft = projectDraftFromAssetItem(workspaceId, item);
    if (!draft) {
      failedCount += 1;
      continue;
    }
    drafts.push(draft);
    items.push(item);
  }
  return {
    drafts,
    items,
    failedCount: failedCount + Math.max(0, paths.length - ingested.length),
  };
}

export async function uploadFileToProjectDraft(
  workspaceId: string,
  file: File,
  opts: { signal: AbortSignal; displayName?: string; materialType?: MaterialType },
): Promise<ProjectFileDraft> {
  const uploaded = await importMediaBytes(workspaceId, file, {
    signal: opts.signal,
    originalName: file.name,
  });
  const draft = projectDraftFromAssetItem(workspaceId, uploaded.item, {
    size: file.size,
    mime: file.type,
    materialType: opts.materialType,
    displayName: opts.displayName,
  });
  if (!draft) {
    throw Object.assign(new Error('unsupported-media'), { code: 'unsupported-media' });
  }
  return draft;
}
