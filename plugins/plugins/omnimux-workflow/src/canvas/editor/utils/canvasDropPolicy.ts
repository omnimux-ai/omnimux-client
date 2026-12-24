/**
 * Pure policy for infinite-canvas external file drag-and-drop:
 * drag classification, blocking-surface guard, synchronous DataTransfer snapshot,
 * full format routing (image/video/audio/text/srt/document/table), and grid spawn layout.
 *
 * Zero React / Zustand store dependencies so node:test verifies every branch directly.
 */
import type { CanvasNode } from '../../../shared/graph/canvasInputMutationGateway.ts';
import { createImportNode, createMaterialNode } from '../../../shared/graph/nodeFactory.ts';
import {
  extensionOf,
  extensionsForMaterialType,
  looksAbsolutePath,
  materialTypeFromFilename,
} from '../../../shared/localMedia.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../../shared/projectAssets.ts';
import { formatTablePreviewRows, type HTableDocument } from '../../../shared/types/htable.ts';
import {
  detectBlockingCanvasOverlay,
  MAX_PASTED_TEXT_BYTES,
  stemOfFilename,
  type DataTransferLike,
  type DomElementLike,
  type PasteMediaKind,
} from './canvasPastePolicy.ts';
import { draftFromRealPath } from './localFileDraft.ts';
import { resolveNodeDimensions } from './nodeVisualMath.ts';
import { planStandaloneImportNodes } from './resourcePickerImport.ts';
import type { ImportFileDraft, LocalFileDraft } from './resourcePickerShared.ts';
import { MAX_DROPPED_TABLE_BYTES } from './tableFileParser.ts';

export const DROP_GRID_MAX_COLS = 3;
export const DROP_GRID_GAP_X = 40;
export const DROP_GRID_GAP_Y = 40;

const SUPPORTED_MEDIA_TYPES = new Set<PasteMediaKind>(['image', 'video', 'audio']);
const TABLE_EXTENSIONS = new Set(['htable', 'csv', 'tsv']);
const TABLE_MIMES = new Set(['text/csv', 'text/tab-separated-values', 'application/csv']);
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'srt']);
const TEXT_MIMES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'application/x-subrip']);
const EXTRA_IMAGE_EXTENSIONS = new Set(['tif', 'tiff', 'heif']);
const BLOCKING_DROP_SELECTOR = [
  '.wf-modal-overlay',
  '[aria-modal="true"]',
  '.wf-stage-overlay[data-visible="true"]',
  '.wf-text-stage-overlay[data-visible="true"]',
  '.wf-shortcuts-overlay',
  '.wf-director-panel',
  '.wf-assets-drawer-root',
  '.wf-picker-dropzone',
  '[data-accepts-file-drop="true"]',
].join(', ');

export interface DragLike {
  types?: ArrayLike<string>;
  items?: ArrayLike<{ kind?: string }>;
}

/** True only when the drag carries OS/external file entries (never internal asset/outline JSON drags). */
export function isExternalFileDrag(dataTransfer: DragLike | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = dataTransfer.types ? Array.from(dataTransfer.types) : [];
  if (!types.includes('Files')) return false;
  if (types.includes('application/json')) {
    const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
    return items.some((item) => item?.kind === 'file');
  }
  return true;
}

/** Count file-kind entries visible during dragover (returns 0 when browser hides item metadata). */
export function countDraggedFileItems(dataTransfer: DragLike | null | undefined): number {
  if (!dataTransfer?.items?.length) return 0;
  let count = 0;
  for (let i = 0; i < dataTransfer.items.length; i += 1) {
    if (dataTransfer.items[i]?.kind === 'file') count += 1;
  }
  return count;
}

/** True when a drop/dragover target belongs to a modal, side drawer, or node that handles its own file drop. */
export function isDropTargetBlocked(target: unknown, hasOpenModal?: boolean): boolean {
  if (hasOpenModal ?? detectBlockingCanvasOverlay()) return true;
  if (!target || typeof target !== 'object') return false;
  const el = target as DomElementLike;
  if (typeof el.closest !== 'function') return false;
  return Boolean(el.closest(BLOCKING_DROP_SELECTOR));
}

export interface DroppedFilesSnapshot {
  files: File[];
  skippedDirectoryCount: number;
}

/**
 * Synchronously capture dropped File references before async microtasks clear DataTransfer.
 * Uses `webkitGetAsEntry()?.isDirectory` to reject folders explicitly.
 */
export function extractDroppedFilesSnapshot(
  dataTransfer: DataTransferLike | null | undefined,
): DroppedFilesSnapshot {
  if (!dataTransfer) return { files: [], skippedDirectoryCount: 0 };

  const files: File[] = [];
  let skippedDirectoryCount = 0;

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (!item || item.kind !== 'file') continue;
      if (typeof item.webkitGetAsEntry === 'function') {
        try {
          const entry = item.webkitGetAsEntry();
          if (entry?.isDirectory) {
            skippedDirectoryCount += 1;
            continue;
          }
        } catch (error) {
          console.debug?.('[canvasDropPolicy] webkitGetAsEntry inspection failed:', (error as Error)?.message ?? String(error));
        }
      }
      const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      if (file) files.push(file);
    }
  }

  if (files.length === 0 && skippedDirectoryCount === 0 && dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i += 1) {
      const file = dataTransfer.files[i];
      if (file) files.push(file);
    }
  }

  return { files, skippedDirectoryCount };
}

export type ClassifiedDropEntry =
  | { kind: 'local-media'; draft: LocalFileDraft; file: File }
  | { kind: 'upload-media'; file: File; materialType: PasteMediaKind; displayLabel: string }
  | { kind: 'text-file'; file: File; label: string; contentFormat?: 'srt' }
  | { kind: 'document-file'; file: File; label: string; localDraft?: LocalFileDraft }
  | { kind: 'table-file'; file: File; label: string };

export interface DropClassificationResult {
  entries: ClassifiedDropEntry[];
  unsupportedCount: number;
  textTooLargeCount: number;
  mediaTooLargeCount: number;
  tableTooLargeCount: number;
}

function normalizedMime(file: File): string {
  return (file.type || '').toLowerCase().split(';')[0]?.trim() ?? '';
}

function canStreamNativeMediaPath(nativePath: string, materialType: PasteMediaKind): boolean {
  if (!looksAbsolutePath(nativePath)) return false;
  const ext = extensionOf(nativePath);
  if (!ext || ext === 'svg') return false;
  return extensionsForMaterialType(materialType).includes(ext);
}

function detectDroppedMediaKind(file: File, ext: string, mime: string): PasteMediaKind | null {
  if (mime === 'image/svg+xml' || ext === 'svg') return null;
  if (EXTRA_IMAGE_EXTENSIONS.has(ext)) return 'image';
  const detected = materialTypeFromFilename(file.name || '', mime);
  if (detected === 'image' || detected === 'video' || detected === 'audio') return detected;
  return null;
}

export function classifyDroppedFiles(
  snapshot: DroppedFilesSnapshot,
  opts: { getNativePath?: (file: File) => string } = {},
): DropClassificationResult {
  const entries: ClassifiedDropEntry[] = [];
  let unsupportedCount = snapshot.skippedDirectoryCount;
  let textTooLargeCount = 0;
  let mediaTooLargeCount = 0;
  let tableTooLargeCount = 0;

  for (const file of snapshot.files) {
    const mime = normalizedMime(file);
    const ext = extensionOf(file.name || '');

    // Explicitly refuse SVG active content regardless of disguised filename or MIME.
    if (mime === 'image/svg+xml' || ext === 'svg') {
      unsupportedCount += 1;
      continue;
    }

    // Check table extensions before application/json so .htable is never downgraded to document.
    if (TABLE_EXTENSIONS.has(ext) || TABLE_MIMES.has(mime)) {
      if (file.size > MAX_DROPPED_TABLE_BYTES) {
        tableTooLargeCount += 1;
      } else {
        entries.push({ kind: 'table-file', file, label: stemOfFilename(file.name) });
      }
      continue;
    }

    if (TEXT_EXTENSIONS.has(ext) || TEXT_MIMES.has(mime)) {
      if (file.size > MAX_PASTED_TEXT_BYTES) {
        textTooLargeCount += 1;
      } else {
        entries.push({
          kind: 'text-file',
          file,
          label: stemOfFilename(file.name),
          ...(ext === 'srt' ? { contentFormat: 'srt' as const } : {}),
        });
      }
      continue;
    }

    if (ext === 'json' || mime === 'application/json') {
      const nativePath = opts.getNativePath ? opts.getNativePath(file) : '';
      const localDraft = nativePath && looksAbsolutePath(nativePath) && extensionOf(nativePath) === 'json'
        ? draftFromRealPath(nativePath, { name: file.name, mime: file.type, size: file.size })
        : null;
      if (localDraft && localDraft.materialType === 'document') {
        entries.push({ kind: 'document-file', file, label: stemOfFilename(file.name), localDraft });
        continue;
      }
      if (file.size > MAX_PASTED_TEXT_BYTES) {
        textTooLargeCount += 1;
      } else {
        entries.push({ kind: 'document-file', file, label: stemOfFilename(file.name) });
      }
      continue;
    }

    const mediaKind = detectDroppedMediaKind(file, ext, mime);
    if (mediaKind) {
      const nativePath = opts.getNativePath ? opts.getNativePath(file) : '';
      if (nativePath && canStreamNativeMediaPath(nativePath, mediaKind)) {
        const draft = draftFromRealPath(nativePath, {
          name: file.name,
          mime: file.type,
          size: file.size,
        });
        if (draft && SUPPORTED_MEDIA_TYPES.has(draft.materialType as PasteMediaKind)) {
          entries.push({ kind: 'local-media', draft, file });
          continue;
        }
      }
      if (file.size > MEDIA_BYTES_SAVE_LIMITS.bytes) {
        mediaTooLargeCount += 1;
        continue;
      }
      entries.push({
        kind: 'upload-media',
        file,
        materialType: mediaKind,
        displayLabel: stemOfFilename(file.name),
      });
      continue;
    }

    unsupportedCount += 1;
  }

  return {
    entries,
    unsupportedCount,
    textTooLargeCount,
    mediaTooLargeCount,
    tableTooLargeCount,
  };
}

export type ResolvedDropItem =
  | { kind: 'text'; content: string; label: string; contentFormat?: 'srt' }
  | { kind: 'media'; draft: ImportFileDraft; labelOverride?: string; documentText?: string }
  | { kind: 'document-inline'; name: string; label: string; documentText: string; size: number }
  | { kind: 'table'; tableId: string; tablePath: string; document: HTableDocument; contentRev: number };

function buildNodeForResolvedItem(item: ResolvedDropItem): CanvasNode | undefined {
  if (item.kind === 'text') {
    return createMaterialNode('text', { x: 0, y: 0 }, {
      label: item.label,
      content: item.content,
      status: 'ready',
      nodeKind: 'import',
      selectedTool: 'text-editor',
      prompt: undefined,
      generatedContent: undefined,
      charCount: item.content.length,
      ...(item.contentFormat ? { contentFormat: item.contentFormat } : {}),
    });
  }
  if (item.kind === 'media') {
    const planned = planStandaloneImportNodes({ files: [item.draft], origin: { x: 0, y: 0 } });
    const created = planned.addNodes?.[0];
    if (!created) return undefined;
    return {
      ...created,
      data: {
        ...created.data,
        ...(item.labelOverride !== undefined ? { label: item.labelOverride } : {}),
        ...(item.documentText !== undefined ? { documentText: item.documentText } : {}),
      },
    };
  }
  if (item.kind === 'document-inline') {
    return createImportNode('document', { x: 0, y: 0 }, {
      label: item.label,
      originalName: item.name,
      content: item.name,
      documentText: item.documentText,
      mimeType: 'application/json',
      sizeBytes: item.size,
      fileSize: item.size,
      status: 'ready',
      isMissing: false,
    });
  }
  return {
    id: item.tableId,
    type: 'table',
    position: { x: 0, y: 0 },
    selected: true,
    data: {
      label: item.document.title,
      title: item.document.title,
      materialType: 'table',
      tableId: item.tableId,
      tablePath: item.tablePath,
      columnCount: item.document.columns.length,
      rowCount: item.document.rows.length,
      contentRev: item.contentRev,
      previewRows: formatTablePreviewRows(item.document, 3),
      status: 'ready',
    },
  };
}

/**
 * Place resolved drop items around the pointer's flow coordinate:
 * - Single item: geometric center aligns with `dropPosition`.
 * - Multiple items: compact grid (max 3 columns) with zero overlap across bodies and headers.
 */
export function buildDroppedCanvasNodes(
  items: readonly ResolvedDropItem[],
  opts: { dropPosition: { x: number; y: number } },
): CanvasNode[] {
  if (items.length === 0) return [];

  const entries: Array<{ node: CanvasNode; dims: { width: number; height: number; headerOffset: number } }> = [];
  for (const item of items) {
    const node = buildNodeForResolvedItem(item);
    if (!node) continue;
    entries.push({ node, dims: resolveNodeDimensions(node) });
  }
  if (entries.length === 0) return [];

  const first = entries[0]!;
  const originX = Math.round(opts.dropPosition.x - first.dims.width / 2);
  const originY = Math.round(opts.dropPosition.y - first.dims.height / 2);

  if (entries.length === 1) {
    return [{
      ...first.node,
      position: { x: originX, y: originY },
      selected: true,
    }];
  }

  const placed: CanvasNode[] = [];
  let prevRowBottomY = 0;

  for (let rowStart = 0; rowStart < entries.length; rowStart += DROP_GRID_MAX_COLS) {
    const rowItems = entries.slice(rowStart, rowStart + DROP_GRID_MAX_COLS);
    const rowMaxHeader = rowItems.reduce((max, entry) => Math.max(max, entry.dims.headerOffset), 0);
    const rowTopY = rowStart === 0 ? 0 : prevRowBottomY + DROP_GRID_GAP_Y + rowMaxHeader;
    let colX = 0;
    let rowMaxHeight = 0;

    for (const entry of rowItems) {
      placed.push({
        ...entry.node,
        position: { x: originX + colX, y: originY + rowTopY },
        selected: true,
      });
      colX += entry.dims.width + DROP_GRID_GAP_X;
      if (entry.dims.height > rowMaxHeight) rowMaxHeight = entry.dims.height;
    }

    prevRowBottomY = rowTopY + rowMaxHeight;
  }

  return placed;
}
