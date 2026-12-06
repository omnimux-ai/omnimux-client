/**
 * Canvas external & in-island unified clipboard hook.
 *
 * Handles native `copy` and `paste` events so Finder/Explorer files, screenshots,
 * copied media bytes, `.txt`/`.md` files, and plain text paste directly as ready
 * material nodes, while preserving in-canvas node copy/paste priority.
 */
import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { toast } from '../../ui';
import { importMediaBytes } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import type { CanvasInputMutation, CanvasInputMutationPlan, CanvasNode } from '../utils/canvasInputMutationGateway';
import { nativePathOf } from '../utils/localFileDraft.ts';
import type { ProjectFileDraft } from '../utils/resourcePickerPolicy.ts';
import { projectFileMediaUrl } from '../../../shared/localMedia.ts';
import type { useAsyncInstanceGuard } from './useAsyncInstanceGuard.ts';
import type { CanvasClipboard } from './useCanvasClipboard.ts';
import {
  buildPastedCanvasNodes,
  CANVAS_CLIPBOARD_MIME,
  classifyClipboardSnapshot,
  extractClipboardSnapshot,
  MAX_PASTED_TEXT_CHARS,
  shouldHandleCanvasClipboardEvent,
  type ClassifiedPasteEntry,
  type PasteMediaKind,
  type ResolvedPasteItem,
} from '../utils/canvasPastePolicy.ts';

export interface UseCanvasPasteOptions {
  workspaceId?: string | null;
  canvasContainerRef: RefObject<HTMLDivElement | null>;
  screenToFlowPosition: (pos: { x: number; y: number }) => { x: number; y: number };
  getCanvasScreenCenter: () => { x: number; y: number };
  reactFlowInstance: Pick<ReactFlowInstance, 'getViewport'>;
  clipboard: CanvasClipboard;
  applyCanvasInputMutation: (
    mutation: CanvasInputMutation,
    opts?: { undoStep?: boolean },
  ) => CanvasInputMutationPlan;
  setSelectedElement: (type: 'none' | 'node', id: string | null) => void;
  importGuard: ReturnType<typeof useAsyncInstanceGuard>;
  t: (key: string) => string;
}

export interface CanvasPasteController {
  copySelectedNodesWithSystemSync: () => boolean;
  pasteAtPosition: (targetPosition?: { x: number; y: number }) => Promise<void>;
}

const MIME_TO_DEFAULT_NAME: Record<string, string> = {
  'image/png': 'image.png',
  'image/jpeg': 'image.jpg',
  'image/webp': 'image.webp',
  'image/gif': 'image.gif',
  'image/bmp': 'image.bmp',
  'image/tiff': 'image.tiff',
  'image/avif': 'image.avif',
  'image/heic': 'image.heic',
  'video/mp4': 'video.mp4',
  'video/webm': 'video.webm',
  'video/quicktime': 'video.mov',
  'video/x-matroska': 'video.mkv',
  'video/x-msvideo': 'video.avi',
  'audio/wav': 'audio.wav',
  'audio/mpeg': 'audio.mp3',
  'audio/mp4': 'audio.m4a',
  'audio/ogg': 'audio.ogg',
  'audio/opus': 'audio.opus',
  'audio/flac': 'audio.flac',
  'audio/aac': 'audio.aac',
};

function isAllowedNavigatorMediaMime(mime: string): boolean {
  const clean = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (!clean || clean === 'image/svg+xml') return false;
  return clean.startsWith('image/') || clean.startsWith('video/') || clean.startsWith('audio/');
}

function readErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return String((error as { code: string }).code);
  }
  if (error instanceof Error) return error.message;
  return '';
}

function createProjectMediaDraft(
  workspaceId: string,
  item: import('../../../shared/projectAssets.ts').ProjectAssetsItem,
  materialType: PasteMediaKind,
  fallbackSize: number,
  fallbackMime: string,
): ProjectFileDraft {
  const sha256 = typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(item.sha256)
    ? item.sha256
    : undefined;
  return {
    id: `${workspaceId}:${item.relative_path}`,
    name: item.name,
    mime: item.mimeType || fallbackMime,
    size: typeof item.size === 'number' ? item.size : fallbackSize,
    durationSec: item.durationSec ?? null,
    materialType,
    relativePath: item.relative_path,
    workspaceId,
    assetId: item.id,
    ...(sha256 ? { sha256 } : {}),
    previewUrl: projectFileMediaUrl(workspaceId, item.relative_path, sha256),
  };
}

export function useCanvasPaste(options: UseCanvasPasteOptions): CanvasPasteController {
  const latestRef: MutableRefObject<UseCanvasPasteOptions> = useRef(options);
  latestRef.current = options;

  const activeUploadsRef = useRef<Set<AbortController>>(new Set());
  const pendingMenuCopyTokenRef = useRef<string | null>(null);

  // Cancel any in-flight clipboard media uploads when workspaceId changes or unmounts.
  useEffect(() => {
    return () => {
      for (const controller of activeUploadsRef.current) {
        controller.abort();
      }
      activeUploadsRef.current.clear();
    };
  }, [options.workspaceId]);

  const isCanvasVisible = useCallback((): boolean => {
    const el = latestRef.current.canvasContainerRef.current;
    if (!el || typeof el.getBoundingClientRect !== 'function') return true;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }, []);

  const commitResolvedItems = useCallback(
    (items: readonly ResolvedPasteItem[], explicitPosition?: { x: number; y: number }): boolean => {
      if (items.length === 0) return false;
      const {
        screenToFlowPosition,
        getCanvasScreenCenter,
        reactFlowInstance,
        applyCanvasInputMutation,
        setSelectedElement,
        t,
      } = latestRef.current;
      const state = useCanvasStore.getState();
      const zoom = typeof reactFlowInstance?.getViewport === 'function'
        ? reactFlowInstance.getViewport().zoom
        : 1;
      const anchorCenter = typeof screenToFlowPosition === 'function'
        ? screenToFlowPosition(getCanvasScreenCenter())
        : { x: 400, y: 300 };

      const createdNodes: CanvasNode[] = buildPastedCanvasNodes(items, {
        explicitPosition,
        anchorCenter,
        existingNodes: state.nodes,
        zoom,
      });
      if (createdNodes.length === 0) return false;

      const applied = applyCanvasInputMutation(
        {
          addNodes: createdNodes,
          nodePatches: state.nodes
            .filter((node) => node.selected)
            .map((node) => ({ nodeId: node.id, data: {}, node: { selected: false } })),
        },
        { undoStep: true },
      );

      if (applied.status !== 'allowed') {
        toast.error(t('picker.commitFailed'));
        return false;
      }

      const first = createdNodes[0];
      if (first) {
        setSelectedElement('node', first.id);
      }
      return true;
    },
    [],
  );

  const processClassifiedEntries = useCallback(
    async (
      entries: readonly ClassifiedPasteEntry[],
      counts: { unsupportedCount: number; textTooLargeCount: number; mediaTooLargeCount: number },
      explicitPosition?: { x: number; y: number },
    ): Promise<void> => {
      const { workspaceId, importGuard, t } = latestRef.current;
      const ticket = importGuard.capture();
      const controller = new AbortController();
      activeUploadsRef.current.add(controller);

      const resolvedItems: ResolvedPasteItem[] = [];
      let unsupportedCount = counts.unsupportedCount;
      let textTooLargeCount = counts.textTooLargeCount;
      let mediaTooLargeCount = counts.mediaTooLargeCount;
      let missingWorkspace = false;
      let uploadFailedCount = 0;

      try {
        for (const entry of entries) {
          if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;

          if (entry.kind === 'local-media') {
            resolvedItems.push({ kind: 'media', draft: entry.draft });
            continue;
          }

          if (entry.kind === 'text-file') {
            try {
              const text = await entry.file.text();
              if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
              if (text.length > MAX_PASTED_TEXT_CHARS) {
                textTooLargeCount += 1;
                continue;
              }
              if (text.trim().length > 0) {
                resolvedItems.push({
                  kind: 'text',
                  content: text,
                  ...(entry.label ? { label: entry.label } : {}),
                });
              }
            } catch (error) {
              console.warn('[useCanvasPaste] Failed reading pasted text file:', error);
              uploadFailedCount += 1;
            }
            continue;
          }

          if (entry.kind === 'upload-media') {
            if (!workspaceId) {
              missingWorkspace = true;
              continue;
            }
            try {
              const uploaded = await importMediaBytes(workspaceId, entry.file, {
                signal: controller.signal,
                originalName: entry.file.name,
              });
              if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
              const draft = createProjectMediaDraft(
                workspaceId,
                uploaded.item,
                entry.materialType,
                entry.file.size,
                entry.file.type,
              );
              resolvedItems.push({
                kind: 'media',
                draft,
                labelOverride: entry.displayLabel,
              });
            } catch (error) {
              if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
                return;
              }
              const code = readErrorCode(error);
              if (code === 'media-save-budget' || code === 'disk-space-insufficient') {
                mediaTooLargeCount += 1;
              } else if (code === 'unsupported-media') {
                unsupportedCount += 1;
              } else if (code === 'project-required' || code === 'workspace-not-found') {
                missingWorkspace = true;
              } else {
                console.warn('[useCanvasPaste] Failed to upload pasted media bytes:', error);
                uploadFailedCount += 1;
              }
            }
          }
        }
      } finally {
        activeUploadsRef.current.delete(controller);
      }

      if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;

      if (resolvedItems.length > 0) {
        commitResolvedItems(resolvedItems, explicitPosition);
        if (uploadFailedCount > 0) {
          toast.warning(t('paste.uploadFailed'));
        } else if (mediaTooLargeCount > 0) {
          toast.warning(t('paste.mediaTooLarge'));
        } else if (textTooLargeCount > 0) {
          toast.warning(t('paste.textTooLarge'));
        } else if (unsupportedCount > 0) {
          toast.warning(t('paste.partialUnsupported'));
        }
        return;
      }

      if (missingWorkspace) {
        toast.warning(t('paste.noWorkspace'));
      } else if (uploadFailedCount > 0) {
        toast.error(t('paste.uploadFailed'));
      } else if (mediaTooLargeCount > 0) {
        toast.warning(t('paste.mediaTooLarge'));
      } else if (textTooLargeCount > 0) {
        toast.warning(t('paste.textTooLarge'));
      } else if (unsupportedCount > 0) {
        toast.warning(t('paste.unsupported'));
      }
    },
    [commitResolvedItems],
  );

  useEffect(() => {
    const handleCopy = (e: ClipboardEvent) => {
      const pendingToken = pendingMenuCopyTokenRef.current;
      if (pendingToken) {
        pendingMenuCopyTokenRef.current = null;
        if (e.clipboardData) {
          e.clipboardData.setData(CANVAS_CLIPBOARD_MIME, pendingToken);
          e.preventDefault();
        }
        return;
      }

      if (!shouldHandleCanvasClipboardEvent({
        defaultPrevented: e.defaultPrevented,
        target: e.target,
        isCanvasVisible: isCanvasVisible(),
        requireNoTextSelection: true,
      })) {
        return;
      }

      const { clipboard } = latestRef.current;
      if (!clipboard.copySelectedNodes()) return;
      const token = clipboard.clipboardTokenRef.current;
      if (token && e.clipboardData) {
        e.clipboardData.setData(CANVAS_CLIPBOARD_MIME, token);
      }
      e.preventDefault();
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (!shouldHandleCanvasClipboardEvent({
        defaultPrevented: e.defaultPrevented,
        target: e.target,
        isCanvasVisible: isCanvasVisible(),
      })) {
        return;
      }

      const { clipboard, t } = latestRef.current;
      const snapshot = extractClipboardSnapshot(e.clipboardData);
      const decision = classifyClipboardSnapshot(snapshot, {
        activeCanvasToken: clipboard.clipboardTokenRef.current,
        hasInIslandNodes: clipboard.clipboardRef.current.nodes.length > 0,
        getNativePath: nativePathOf,
      });

      if (decision.kind === 'empty') return;
      e.preventDefault();

      if (decision.kind === 'canvas-nodes') {
        clipboard.pasteNodes();
        return;
      }

      if (decision.kind === 'rejected') {
        toast.warning(t('paste.textTooLarge'));
        return;
      }

      if (decision.kind === 'plain-text') {
        commitResolvedItems([{ kind: 'text', content: decision.text }]);
        return;
      }

      void processClassifiedEntries(decision.entries, {
        unsupportedCount: decision.unsupportedCount,
        textTooLargeCount: decision.textTooLargeCount,
        mediaTooLargeCount: decision.mediaTooLargeCount,
      });
    };

    window.addEventListener('copy', handleCopy);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('copy', handleCopy);
      window.removeEventListener('paste', handlePaste);
    };
  }, [commitResolvedItems, isCanvasVisible, processClassifiedEntries]);

  const copySelectedNodesWithSystemSync = useCallback((): boolean => {
    const { clipboard } = latestRef.current;
    const copied = clipboard.copySelectedNodes();
    if (!copied) return false;
    const token = clipboard.clipboardTokenRef.current;
    if (token && typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      pendingMenuCopyTokenRef.current = token;
      try {
        document.execCommand('copy');
        if (
          pendingMenuCopyTokenRef.current === token &&
          document.body &&
          typeof document.createRange === 'function' &&
          typeof window !== 'undefined' &&
          typeof window.getSelection === 'function'
        ) {
          const selection = window.getSelection();
          if (selection) {
            const savedRanges: Range[] = [];
            for (let i = 0; i < selection.rangeCount; i += 1) {
              savedRanges.push(selection.getRangeAt(i).cloneRange());
            }
            const probe = document.createElement('span');
            probe.textContent = ' ';
            probe.setAttribute('aria-hidden', 'true');
            probe.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none;';
            document.body.appendChild(probe);
            try {
              const probeRange = document.createRange();
              probeRange.selectNodeContents(probe);
              selection.removeAllRanges();
              selection.addRange(probeRange);
              document.execCommand('copy');
            } finally {
              probe.remove();
              selection.removeAllRanges();
              for (const range of savedRanges) {
                selection.addRange(range);
              }
            }
          }
        }
      } catch (error) {
        console.debug?.('[useCanvasPaste] execCommand copy fallback failed:', (error as Error)?.message ?? String(error));
      } finally {
        if (pendingMenuCopyTokenRef.current === token) {
          pendingMenuCopyTokenRef.current = null;
        }
      }
    }
    return true;
  }, []);

  const pasteAtPosition = useCallback(async (targetPosition?: { x: number; y: number }): Promise<void> => {
    const { clipboard, t } = latestRef.current;
    const navClipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;

    if (navClipboard && typeof navClipboard.read === 'function') {
      try {
        const clipboardItems = await navClipboard.read();
        const files: File[] = [];
        let plainText = '';
        let hasCanvasMime = false;

        for (const item of clipboardItems) {
          if (item.types.includes(CANVAS_CLIPBOARD_MIME)) {
            hasCanvasMime = true;
          }
          const mediaType = item.types.find((type) => isAllowedNavigatorMediaMime(type));
          if (mediaType) {
            const blob = await item.getType(mediaType);
            const cleanMime = mediaType.toLowerCase().split(';')[0]?.trim() ?? mediaType;
            const fallbackName = MIME_TO_DEFAULT_NAME[cleanMime] ?? 'clipboard';
            files.push(new File([blob], fallbackName, { type: cleanMime }));
            continue;
          }
          if (!plainText && item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            plainText = await blob.text();
          }
        }

        if (hasCanvasMime && clipboard.clipboardRef.current.nodes.length > 0) {
          clipboard.pasteNodes(targetPosition);
          return;
        }

        if (files.length > 0) {
          const decision = classifyClipboardSnapshot(
            { canvasToken: '', files, skippedDirectoryCount: 0, plainText: '' },
            {
              activeCanvasToken: clipboard.clipboardTokenRef.current,
              hasInIslandNodes: clipboard.clipboardRef.current.nodes.length > 0,
              getNativePath: nativePathOf,
            },
          );
          if (decision.kind === 'entries') {
            await processClassifiedEntries(
              decision.entries,
              {
                unsupportedCount: decision.unsupportedCount,
                textTooLargeCount: decision.textTooLargeCount,
                mediaTooLargeCount: decision.mediaTooLargeCount,
              },
              targetPosition,
            );
          }
          return;
        }

        if (plainText.trim().length > 0) {
          if (plainText.length > MAX_PASTED_TEXT_CHARS) {
            toast.warning(t('paste.textTooLarge'));
            return;
          }
          commitResolvedItems([{ kind: 'text', content: plainText }], targetPosition);
          return;
        }

        if (clipboard.clipboardRef.current.nodes.length > 0) {
          clipboard.pasteNodes(targetPosition);
          return;
        }
      } catch (error) {
        console.debug?.('[useCanvasPaste] navigator.clipboard.read unavailable:', (error as Error)?.message ?? String(error));
      }
    }

    if (clipboard.clipboardRef.current.nodes.length > 0) {
      clipboard.pasteNodes(targetPosition);
      return;
    }

    if (navClipboard && typeof navClipboard.readText === 'function') {
      try {
        const text = await navClipboard.readText();
        if (text.trim().length > 0) {
          if (text.length > MAX_PASTED_TEXT_CHARS) {
            toast.warning(t('paste.textTooLarge'));
            return;
          }
          commitResolvedItems([{ kind: 'text', content: text }], targetPosition);
          return;
        }
      } catch (error) {
        console.debug?.('[useCanvasPaste] navigator.clipboard.readText unavailable:', (error as Error)?.message ?? String(error));
      }
    }

    toast.warning(t('paste.useShortcut'));
  }, [commitResolvedItems, processClassifiedEntries]);

  return {
    copySelectedNodesWithSystemSync,
    pasteAtPosition,
  };
}
