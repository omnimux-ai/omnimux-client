/**
 * Pure canvas paste policy: focus/modal guard, clipboard classification,
 * priority between in-canvas nodes and OS clipboard items, and batch node creation.
 *
 * Zero React / Zustand store dependencies so node:test can verify every branch directly.
 */
import type { CanvasNode } from '../../../shared/graph/canvasInputMutationGateway.ts';
import { createMaterialNode } from '../../../shared/graph/nodeFactory.ts';
import {
  extensionOf,
  looksAbsolutePath,
  materialTypeFromFilename,
} from '../../../shared/localMedia.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../../shared/projectAssets.ts';
import { draftFromRealPath } from './localFileDraft.ts';
import {
  planViewportSpawnPosition,
  resolveNodeDimensions,
  type NodeSpatialInfo,
} from './nodeVisualMath.ts';
import {
  planStandaloneImportNodes,
  type ImportFileDraft,
  type LocalFileDraft,
} from './resourcePickerPolicy.ts';

export const CANVAS_CLIPBOARD_MIME = 'application/x-omnimux-canvas';
export const MAX_PASTED_TEXT_CHARS = 200_000;
export const MAX_PASTED_TEXT_BYTES = 256 * 1024;
export const PASTE_STACK_GAP_Y = 40;

const SUPPORTED_MEDIA_TYPES = new Set(['image', 'video', 'audio'] as const);
const GENERIC_CLIPBOARD_NAMES = new Set([
  'image.png',
  'image.jpg',
  'image.jpeg',
  'image.webp',
  'image.gif',
  'image.bmp',
  'image.tiff',
  'video.mp4',
  'video.webm',
  'audio.wav',
  'audio.mp3',
  'blob',
  'clipboard',
  'untitled',
]);

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
const BLOCKING_MODAL_SELECTOR = [
  '.wf-modal-overlay',
  '[aria-modal="true"]',
  '.wf-stage-overlay[data-visible="true"]',
  '.wf-text-stage-overlay[data-visible="true"]',
  '.wf-shortcuts-overlay',
  '.wf-director-panel',
].join(', ');

export interface DomElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  contentEditable?: string;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export interface CanvasClipboardGuardParams {
  defaultPrevented?: boolean;
  target?: unknown;
  activeElement?: unknown;
  hasOpenModal?: boolean;
  isCanvasVisible?: boolean;
  requireNoTextSelection?: boolean;
  selectedText?: string;
}

function isEditableElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as DomElementLike;
  if (el.isContentEditable) return true;
  const ce = typeof el.getAttribute === 'function' ? el.getAttribute('contenteditable') : el.contentEditable;
  if (typeof ce === 'string' && ce !== '' && ce.toLowerCase() !== 'false') return true;
  if (typeof el.tagName === 'string' && EDITABLE_TAGS.has(el.tagName.toUpperCase())) return true;
  if (typeof el.closest === 'function') {
    if (el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .cm-editor')) {
      return true;
    }
  }
  return false;
}

function isOutsideCanvasElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as DomElementLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BODY' || tag === 'HTML' || !tag) return false;
  if (typeof el.closest !== 'function') return false;
  return !el.closest('.wf-canvas-root, .wf-canvas-editor');
}

export function detectBlockingCanvasOverlay(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
  return Boolean(document.querySelector(BLOCKING_MODAL_SELECTOR));
}

export function shouldHandleCanvasClipboardEvent(params: CanvasClipboardGuardParams): boolean {
  if (params.defaultPrevented) return false;
  if (params.isCanvasVisible === false) return false;
  if (params.hasOpenModal ?? detectBlockingCanvasOverlay()) return false;

  const active = params.activeElement
    ?? (typeof document !== 'undefined' ? document.activeElement : null);

  if (isEditableElement(params.target) || isEditableElement(active)) return false;
  if (isOutsideCanvasElement(params.target) || isOutsideCanvasElement(active)) return false;

  if (params.requireNoTextSelection) {
    const selectedText = params.selectedText
      ?? (typeof window !== 'undefined' && typeof window.getSelection === 'function'
        ? String(window.getSelection() ?? '')
        : '');
    if (selectedText.trim().length > 0) return false;
  }

  return true;
}

export interface ClipboardItemLike {
  kind?: string;
  type?: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
}

export interface DataTransferLike {
  getData?: (format: string) => string;
  items?: ArrayLike<ClipboardItemLike>;
  files?: ArrayLike<File>;
}

export interface ExtractedClipboardSnapshot {
  canvasToken: string;
  files: File[];
  skippedDirectoryCount: number;
  plainText: string;
}

/** Synchronously snapshot DataTransfer fields before async microtasks clear them. */
export function extractClipboardSnapshot(
  clipboardData: DataTransferLike | null | undefined,
): ExtractedClipboardSnapshot {
  if (!clipboardData) {
    return { canvasToken: '', files: [], skippedDirectoryCount: 0, plainText: '' };
  }

  let canvasToken = '';
  let plainText = '';
  if (typeof clipboardData.getData === 'function') {
    try {
      canvasToken = clipboardData.getData(CANVAS_CLIPBOARD_MIME) || '';
    } catch (error) {
      console.debug?.('[canvasPastePolicy] Failed to read custom clipboard token:', (error as Error)?.message ?? String(error));
    }
    try {
      plainText = clipboardData.getData('text/plain') || '';
    } catch (error) {
      console.debug?.('[canvasPastePolicy] Failed to read plain text clipboard:', (error as Error)?.message ?? String(error));
    }
  }

  const files: File[] = [];
  let skippedDirectoryCount = 0;

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (!item || item.kind !== 'file') continue;
      if (typeof item.webkitGetAsEntry === 'function') {
        try {
          const entry = item.webkitGetAsEntry();
          if (entry?.isDirectory) {
            skippedDirectoryCount += 1;
            continue;
          }
        } catch (error) {
          console.debug?.('[canvasPastePolicy] webkitGetAsEntry inspection failed:', (error as Error)?.message ?? String(error));
        }
      }
      const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      if (file) files.push(file);
    }
  }

  if (files.length === 0 && skippedDirectoryCount === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (file) files.push(file);
    }
  }

  return { canvasToken, files, skippedDirectoryCount, plainText };
}

export type PasteMediaKind = 'image' | 'video' | 'audio';

export type ClassifiedPasteEntry =
  | { kind: 'local-media'; draft: LocalFileDraft }
  | { kind: 'upload-media'; file: File; materialType: PasteMediaKind; displayLabel: string }
  | { kind: 'text-file'; file: File; label: string };

export type PasteDecision =
  | { kind: 'canvas-nodes' }
  | {
      kind: 'entries';
      entries: ClassifiedPasteEntry[];
      unsupportedCount: number;
      textTooLargeCount: number;
      mediaTooLargeCount: number;
    }
  | { kind: 'plain-text'; text: string }
  | { kind: 'rejected'; reason: 'textTooLarge' }
  | { kind: 'empty' };

export function stemOfFilename(name: string): string {
  const base = (name || '').replace(/\\/g, '/').split('/').pop() ?? '';
  return base.replace(/\.[^.]+$/, '') || base;
}

export function isGenericClipboardFilename(name: string): boolean {
  const normalized = (name || '').trim().toLowerCase();
  return !normalized || GENERIC_CLIPBOARD_NAMES.has(normalized);
}

function classifyClipboardFileMaterial(file: File): 'image' | 'video' | 'audio' | 'text' | null {
  const mime = (file.type || '').toLowerCase().split(';')[0]?.trim() ?? '';
  if (mime === 'image/svg+xml' || extensionOf(file.name) === 'svg') return null;
  if (mime === 'text/plain' || mime === 'text/markdown' || mime === 'text/x-markdown') return 'text';
  const detected = materialTypeFromFilename(file.name || '', mime);
  if (detected === 'image' || detected === 'video' || detected === 'audio' || detected === 'text') {
    return detected;
  }
  return null;
}

export function classifyClipboardSnapshot(
  snapshot: ExtractedClipboardSnapshot,
  opts: {
    activeCanvasToken: string | null;
    hasInIslandNodes: boolean;
    getNativePath?: (file: File) => string;
  },
): PasteDecision {
  // 1. In-canvas copy token matches active session and clipboard still has nodes.
  if (
    snapshot.canvasToken
    && opts.activeCanvasToken
    && snapshot.canvasToken === opts.activeCanvasToken
    && opts.hasInIslandNodes
  ) {
    return { kind: 'canvas-nodes' };
  }

  // 2. Files / media blobs take priority over plainText (Finder copies often include filename in text/plain).
  if (snapshot.files.length > 0 || snapshot.skippedDirectoryCount > 0) {
    const entries: ClassifiedPasteEntry[] = [];
    let unsupportedCount = snapshot.skippedDirectoryCount;
    let textTooLargeCount = 0;
    let mediaTooLargeCount = 0;

    for (const file of snapshot.files) {
      const material = classifyClipboardFileMaterial(file);
      if (material === 'text') {
        if (file.size > MAX_PASTED_TEXT_BYTES) {
          textTooLargeCount += 1;
        } else {
          entries.push({
            kind: 'text-file',
            file,
            label: isGenericClipboardFilename(file.name) ? '' : stemOfFilename(file.name),
          });
        }
        continue;
      }

      if (material && SUPPORTED_MEDIA_TYPES.has(material)) {
        const nativePath = opts.getNativePath ? opts.getNativePath(file) : '';
        if (nativePath && looksAbsolutePath(nativePath)) {
          const draft = draftFromRealPath(nativePath, {
            name: file.name,
            mime: file.type,
            size: file.size,
          });
          if (draft && SUPPORTED_MEDIA_TYPES.has(draft.materialType as PasteMediaKind)) {
            entries.push({ kind: 'local-media', draft });
          } else {
            unsupportedCount += 1;
          }
          continue;
        }

        if (file.size > MEDIA_BYTES_SAVE_LIMITS.bytes) {
          mediaTooLargeCount += 1;
          continue;
        }

        entries.push({
          kind: 'upload-media',
          file,
          materialType: material,
          displayLabel: isGenericClipboardFilename(file.name) ? '' : stemOfFilename(file.name),
        });
        continue;
      }

      unsupportedCount += 1;
    }

    return {
      kind: 'entries',
      entries,
      unsupportedCount,
      textTooLargeCount,
      mediaTooLargeCount,
    };
  }

  // 3. Plain text paste.
  if (snapshot.plainText.trim().length > 0) {
    if (snapshot.plainText.length > MAX_PASTED_TEXT_CHARS) {
      return { kind: 'rejected', reason: 'textTooLarge' };
    }
    return { kind: 'plain-text', text: snapshot.plainText };
  }

  // 4. Empty OS clipboard fallback (e.g. menu paste after copy or environment strips custom MIME).
  if (opts.hasInIslandNodes) {
    return { kind: 'canvas-nodes' };
  }

  return { kind: 'empty' };
}

export type ResolvedPasteItem =
  | { kind: 'text'; content: string; label?: string }
  | { kind: 'media'; draft: ImportFileDraft; labelOverride?: string };

export function buildPastedCanvasNodes(
  items: readonly ResolvedPasteItem[],
  opts: {
    anchorCenter?: { x: number; y: number };
    explicitPosition?: { x: number; y: number };
    existingNodes: ReadonlyArray<NodeSpatialInfo & { parentId?: string; hidden?: boolean; selected?: boolean }>;
    zoom?: number;
  },
): CanvasNode[] {
  if (items.length === 0) return [];

  const relativeNodes: CanvasNode[] = [];
  let currentY = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    let node: CanvasNode | undefined;

    if (item.kind === 'text') {
      node = createMaterialNode(
        'text',
        { x: 0, y: 0 },
        {
          label: item.label ?? '',
          content: item.content,
          status: 'ready',
          nodeKind: 'import',
          selectedTool: 'text-editor',
          prompt: undefined,
          generatedContent: undefined,
          charCount: item.content.length,
        },
      );
    } else {
      const planned = planStandaloneImportNodes({ files: [item.draft], origin: { x: 0, y: 0 } });
      const created = planned.addNodes?.[0];
      if (created) {
        node = item.labelOverride !== undefined
          ? { ...created, data: { ...created.data, label: item.labelOverride } }
          : created;
      }
    }

    if (!node) continue;

    const dims = resolveNodeDimensions(node);
    const y = i === 0 ? 0 : currentY + dims.headerOffset;
    relativeNodes.push({
      ...node,
      position: { x: 0, y },
      selected: true,
    });
    currentY = y + dims.height + PASTE_STACK_GAP_Y;
  }

  if (relativeNodes.length === 0) return [];

  const origin = opts.explicitPosition
    ? opts.explicitPosition
    : planViewportSpawnPosition({
        center: opts.anchorCenter ?? { x: 400, y: 300 },
        existingNodes: opts.existingNodes,
        batchNodes: relativeNodes,
        zoom: opts.zoom,
      });

  return relativeNodes.map((node) => ({
    ...node,
    position: {
      x: node.position.x + origin.x,
      y: node.position.y + origin.y,
    },
    selected: true,
  }));
}
