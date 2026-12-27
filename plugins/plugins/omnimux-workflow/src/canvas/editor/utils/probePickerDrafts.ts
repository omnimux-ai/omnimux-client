import { LOCAL_FILE_PROBE_LIMIT, localFileMediaUrl, materialTypeFromFilename, normalizeSha256, projectFileMediaUrl } from '../../../shared/localMedia.ts';
import { parseJsonDocumentText } from '../../../shared/jsonDocument.ts';
import { probeLocalFiles } from '../../bridge/apiClient.ts';
import type { ImportFileDraft, LocalFileDraft, ProjectFileDraft } from './resourcePickerPolicy.ts';

function isProjectDraft(file: ImportFileDraft): file is ProjectFileDraft {
  return 'relativePath' in file;
}

/** Refresh metadata from selected files (project drafts only fetch document text or AV duration when needed). */
export async function probePickerDrafts(drafts: ImportFileDraft[], shouldReadDuration = false, signal?: AbortSignal): Promise<ImportFileDraft[]> {
  if (!drafts.length) return [];
  const localDrafts = drafts.filter((file): file is LocalFileDraft => !isProjectDraft(file));
  const probes = new Map<string, import('../../../shared/localMedia.ts').LocalMediaProbeItem>();
  if (localDrafts.length > 0) {
    const paths = [...new Set(localDrafts.map(file => file.realPath))];
    const batches = Array.from({ length: Math.ceil(paths.length / LOCAL_FILE_PROBE_LIMIT) }, (_, index) =>
      paths.slice(index * LOCAL_FILE_PROBE_LIMIT, (index + 1) * LOCAL_FILE_PROBE_LIMIT));
    const results = await Promise.all(batches.map(batch => probeLocalFiles(batch, true, signal, { includeDigest: true })));
    if (results.some(result => !result.ok || !Array.isArray(result.body.items))) throw new Error('Could not read selected local files');
    for (const result of results) {
      for (const item of result.body.items) {
        probes.set(item.path, item);
      }
    }
  }

  const refreshed = await Promise.all(drafts.map(async (file): Promise<ImportFileDraft | undefined> => {
    if (isProjectDraft(file)) {
      const next: ProjectFileDraft = { ...file };
      const url = file.previewUrl || projectFileMediaUrl(file.workspaceId, file.relativePath, normalizeSha256(file.sha256) ?? undefined);
      if (next.materialType === 'document' && !next.documentText) {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
        if (!response.ok) return undefined;
        const text = await response.text();
        if (!parseJsonDocumentText(text).ok) return undefined;
        next.documentText = text;
      }
      if (shouldReadDuration && next.durationSec == null) {
        next.durationSec = await readMediaDurationFromUrl(next.materialType, url, signal);
      }
      return next;
    }

    const probe = probes.get(file.realPath);
    if (!probe?.exists || !probe.size || file.fileRevision && probe.revision !== file.fileRevision) return undefined;
    const mime = probe.mime ?? '';
    const materialType = materialTypeFromFilename(probe.name ?? file.name, mime);
    if (!materialType) return undefined;
    const sha256 = normalizeSha256(probe.sha256) ?? file.sha256;
    const next: LocalFileDraft = {
      ...file,
      mime,
      materialType,
      size: probe.size,
      fileRevision: probe.revision,
      ...(sha256 ? { sha256 } : {}),
    };
    const unchanged = file.fileRevision !== undefined && file.fileRevision === probe.revision;
    if (materialType === 'document' && !unchanged) {
      const response = await fetch(localFileMediaUrl(next.realPath), { credentials: 'same-origin', cache: 'no-store', signal });
      if (!response.ok) return undefined;
      const text = await response.text();
      if (!parseJsonDocumentText(text).ok) return undefined;
      next.documentText = text;
    }
    if (shouldReadDuration && (!unchanged || next.durationSec == null)) {
      const url = localFileMediaUrl(next.realPath);
      const src = next.fileRevision ? `${url}&probe=${encodeURIComponent(next.fileRevision)}` : url;
      next.durationSec = await readMediaDurationFromUrl(next.materialType, src, signal);
    }
    return next;
  }));
  return refreshed.filter((file): file is ImportFileDraft => file !== undefined);
}

function readMediaDurationFromUrl(materialType: string, url: string, signal?: AbortSignal): Promise<number | null> {
  if (materialType !== 'audio' && materialType !== 'video') return Promise.resolve(null);
  if (signal?.aborted) return Promise.resolve(null);
  const media = document.createElement(materialType as 'audio' | 'video');
  media.preload = 'metadata';
  return new Promise(resolve => {
    const abort = () => finish(null);
    const finish = (value: number | null) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute('src');
      media.load();
      resolve(value);
    };
    const timeout = setTimeout(() => finish(null), 3000);
    signal?.addEventListener('abort', abort, { once: true });
    media.onloadedmetadata = () => finish(Number.isFinite(media.duration) ? media.duration : null);
    media.onerror = () => finish(null);
    media.src = url;
  });
}
