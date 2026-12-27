/**
 * Build LocalFileDraft from an absolute disk path provided by the desktop host.
 * Canvas-island safe: no node:path.
 */
import {
  localFileMediaUrl,
  looksAbsolutePath,
  materialTypeFromFilename,
  mimeFromFilename,
} from '../../../shared/localMedia.ts';
import type { LocalFileDraft } from './resourcePickerPolicy.ts';

const host = globalThis as typeof globalThis & { __DSH_HOST_PATHS__?: { pathFor(file: File): string } };

export function hasDesktopFilePaths(): boolean {
  return typeof host.__DSH_HOST_PATHS__?.pathFor === 'function';
}

export function nativePathOf(file: File): string {
  const hostPath = host.__DSH_HOST_PATHS__?.pathFor(file);
  if (hostPath) return hostPath;
  const path = (file as File & { path?: string }).path;
  return typeof path === 'string' ? path : '';
}

function baseName(realPath: string): string {
  const trimmed = realPath.replace(/[/\\]+$/, '');
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || realPath;
}

export function draftFromRealPath(
  realPath: string,
  extras: { name?: string; mime?: string; size?: number } = {},
): LocalFileDraft | null {
  if (!looksAbsolutePath(realPath)) return null;
  const name = extras.name || baseName(realPath);
  const mime = extras.mime || mimeFromFilename(name) || mimeFromFilename(realPath) || '';
  const materialType = materialTypeFromFilename(name, mime);
  if (!materialType) return null;
  return {
    id: `${realPath}-${extras.size ?? 0}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    mime,
    size: extras.size ?? 0,
    realPath,
    materialType,
    previewUrl: localFileMediaUrl(realPath),
  };
}

export function draftsFromPickedPaths(paths: string[]): LocalFileDraft[] {
  const drafts: LocalFileDraft[] = [];
  for (const path of paths) {
    const draft = draftFromRealPath(path);
    if (draft) drafts.push(draft);
  }
  return drafts;
}

/**
 * Slot-fill sessions only accept the slot's media types; any other draft is
 * intercepted at ingest. An undefined or empty whitelist accepts everything.
 */
export function filterDraftsByTypes<T extends { materialType: string }>(
  drafts: T[],
  acceptedTypes?: readonly string[],
): T[] {
  if (!acceptedTypes?.length) return drafts;
  return drafts.filter((draft) => acceptedTypes.includes(draft.materialType));
}
