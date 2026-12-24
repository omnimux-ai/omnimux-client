/**
 * Infinite-canvas external file drag-and-drop hook.
 *
 * Scoped strictly to ReactFlow / `.wf-canvas-editor` (never registers global
 * window `drop` or `dragover`) so split-screen Chat, modals, and side drawers
 * keep their own drop handling. Preserves existing internal `application/json`
 * drags (`omnimux-asset` and `omnimux-canvas-node`).
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { importMediaBytes, saveWorkspaceTable } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { tableDocumentCache } from '../../store/tableDocumentCache.ts';
import { toast } from '../../ui';
import { projectFileMediaUrl } from '../../../shared/localMedia.ts';
import type { ProjectAssetsItem } from '../../../shared/projectAssets.ts';
import type { CanvasInputMutation, CanvasInputMutationPlan, CanvasNode } from '../utils/canvasInputMutationGateway';
import { MAX_PASTED_TEXT_BYTES, MAX_PASTED_TEXT_CHARS, type PasteMediaKind } from '../utils/canvasPastePolicy.ts';
import {
  buildDroppedCanvasNodes,
  classifyDroppedFiles,
  countDraggedFileItems,
  extractDroppedFilesSnapshot,
  isDropTargetBlocked,
  isExternalFileDrag,
  type ClassifiedDropEntry,
  type ResolvedDropItem,
} from '../utils/canvasDropPolicy.ts';
import { nativePathOf } from '../utils/localFileDraft.ts';
import type { ProjectFileDraft } from '../utils/resourcePickerPolicy.ts';
import { parseTableFileContent } from '../utils/tableFileParser.ts';
import type { useAsyncInstanceGuard } from './useAsyncInstanceGuard.ts';

export interface UseCanvasFileDropOptions {
  workspaceId?: string | null;
  screenToFlowPosition: (pos: { x: number; y: number }) => { x: number; y: number };
  applyCanvasInputMutation: (
    mutation: CanvasInputMutation,
    opts?: { undoStep?: boolean },
  ) => CanvasInputMutationPlan;
  setSelectedElement: (type: 'none' | 'node', id: string | null) => void;
  importGuard: ReturnType<typeof useAsyncInstanceGuard>;
  onFocusCanvasNode: (nodeId: string) => void;
  onMountAsset: (asset: Record<string, unknown>, position: { x: number; y: number }) => boolean;
  t: (key: string) => string;
}

export interface CanvasFileDropController {
  isFileDragOver: boolean;
  dragFileCount: number;
  handleCaptureDragOver: (e: React.DragEvent) => void;
  handleDragEnter: (e: React.DragEvent) => void;
  handleDragOver: (e: React.DragEvent) => void;
  handleDragLeave: (e: React.DragEvent) => void;
  handleDrop: (e: React.DragEvent) => void;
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
  item: ProjectAssetsItem,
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

function createGeneratedTableId(): string {
  const raw = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return `tbl_${raw}`;
}

export function useCanvasFileDrop(options: UseCanvasFileDropOptions): CanvasFileDropController {
  const latestRef: MutableRefObject<UseCanvasFileDropOptions> = useRef(options);
  latestRef.current = options;

  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [dragFileCount, setDragFileCount] = useState(0);
  const dragDepthRef = useRef(0);
  const activeControllersRef = useRef<Set<AbortController>>(new Set());

  const resetDragState = useCallback(() => {
    dragDepthRef.current = 0;
    setIsFileDragOver(false);
    setDragFileCount(0);
  }, []);

  // Abort any in-flight media uploads or table saves when switching workspaces or unmounting.
  useEffect(() => {
    return () => {
      for (const controller of activeControllersRef.current) {
        controller.abort();
      }
      activeControllersRef.current.clear();
    };
  }, [options.workspaceId]);

  // Safety net resets only (never intercepts global drop or dragover).
  useEffect(() => {
    const onEndOrBlur = () => resetDragState();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resetDragState();
    };
    window.addEventListener('dragend', onEndOrBlur);
    window.addEventListener('blur', onEndOrBlur);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('dragend', onEndOrBlur);
      window.removeEventListener('blur', onEndOrBlur);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [resetDragState]);

  const commitResolvedItems = useCallback(
    (items: readonly ResolvedDropItem[], dropPosition: { x: number; y: number }): boolean => {
      if (items.length === 0) return false;
      const { applyCanvasInputMutation, setSelectedElement, t } = latestRef.current;
      const state = useCanvasStore.getState();
      const createdNodes: CanvasNode[] = buildDroppedCanvasNodes(items, { dropPosition });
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

      for (const item of items) {
        if (item.kind === 'table') {
          tableDocumentCache.seedSaved(item.tableId, item.tablePath, item.contentRev, item.document);
        }
      }

      const first = createdNodes[0];
      if (first) {
        setSelectedElement('node', first.id);
      }
      return true;
    },
    [],
  );

  const reportIssues = useCallback(
    (
      hasCreated: boolean,
      counters: {
        missingWorkspace: boolean;
        uploadFailedCount: number;
        mediaTooLargeCount: number;
        tableTooLargeCount: number;
        tableInvalidCount: number;
        textTooLargeCount: number;
        emptyFileCount: number;
        unsupportedCount: number;
      },
    ) => {
      const { t } = latestRef.current;
      if (hasCreated) {
        if (counters.uploadFailedCount > 0) toast.warning(t('drop.uploadFailed'));
        else if (counters.missingWorkspace) toast.warning(t('drop.noWorkspace'));
        else if (counters.mediaTooLargeCount > 0) toast.warning(t('drop.mediaTooLarge'));
        else if (counters.tableTooLargeCount > 0) toast.warning(t('drop.tableTooLarge'));
        else if (counters.tableInvalidCount > 0) toast.warning(t('drop.tableInvalid'));
        else if (counters.textTooLargeCount > 0) toast.warning(t('drop.textTooLarge'));
        else if (counters.emptyFileCount > 0) toast.warning(t('drop.emptyFile'));
        else if (counters.unsupportedCount > 0) toast.warning(t('drop.partialUnsupported'));
        return;
      }

      if (counters.missingWorkspace) toast.warning(t('drop.noWorkspace'));
      else if (counters.uploadFailedCount > 0) toast.error(t('drop.uploadFailed'));
      else if (counters.mediaTooLargeCount > 0) toast.warning(t('drop.mediaTooLarge'));
      else if (counters.tableTooLargeCount > 0) toast.warning(t('drop.tableTooLarge'));
      else if (counters.tableInvalidCount > 0) toast.warning(t('drop.tableInvalid'));
      else if (counters.textTooLargeCount > 0) toast.warning(t('drop.textTooLarge'));
      else if (counters.emptyFileCount > 0) toast.warning(t('drop.emptyFile'));
      else if (counters.unsupportedCount > 0) toast.warning(t('drop.unsupported'));
    },
    [],
  );

  const processClassifiedEntries = useCallback(
    async (
      entries: readonly ClassifiedDropEntry[],
      initialCounts: {
        unsupportedCount: number;
        textTooLargeCount: number;
        mediaTooLargeCount: number;
        tableTooLargeCount: number;
      },
      dropPosition: { x: number; y: number },
    ): Promise<void> => {
      const { workspaceId, importGuard } = latestRef.current;
      const ticket = importGuard.capture();
      const controller = new AbortController();
      activeControllersRef.current.add(controller);

      const resolvedItems: ResolvedDropItem[] = [];
      const counters = {
        missingWorkspace: false,
        uploadFailedCount: 0,
        mediaTooLargeCount: initialCounts.mediaTooLargeCount,
        tableTooLargeCount: initialCounts.tableTooLargeCount,
        tableInvalidCount: 0,
        textTooLargeCount: initialCounts.textTooLargeCount,
        emptyFileCount: 0,
        unsupportedCount: initialCounts.unsupportedCount,
      };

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
                counters.textTooLargeCount += 1;
                continue;
              }
              if (text.trim().length === 0) {
                counters.emptyFileCount += 1;
                continue;
              }
              resolvedItems.push({
                kind: 'text',
                content: text,
                label: entry.label,
                ...(entry.contentFormat ? { contentFormat: entry.contentFormat } : {}),
              });
            } catch (error) {
              console.warn('[useCanvasFileDrop] Failed reading dropped text file:', error);
              counters.uploadFailedCount += 1;
            }
            continue;
          }

          if (entry.kind === 'document-file') {
            if (entry.localDraft) {
              let documentText: string | undefined;
              if (entry.file.size <= MAX_PASTED_TEXT_BYTES) {
                try {
                  const text = await entry.file.text();
                  if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
                  if (text.length <= MAX_PASTED_TEXT_CHARS) {
                    documentText = text;
                  }
                } catch (error) {
                  console.debug?.('[useCanvasFileDrop] Deferring local JSON hydration:', (error as Error)?.message ?? String(error));
                }
              }
              resolvedItems.push({
                kind: 'media',
                draft: entry.localDraft,
                labelOverride: entry.label,
                ...(documentText !== undefined ? { documentText } : {}),
              });
              continue;
            }

            try {
              const text = await entry.file.text();
              if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
              if (text.length > MAX_PASTED_TEXT_CHARS) {
                counters.textTooLargeCount += 1;
                continue;
              }
              if (text.trim().length === 0) {
                counters.emptyFileCount += 1;
                continue;
              }
              resolvedItems.push({
                kind: 'document-inline',
                name: entry.file.name,
                label: entry.label,
                documentText: text,
                size: entry.file.size,
              });
            } catch (error) {
              console.warn('[useCanvasFileDrop] Failed reading dropped JSON document:', error);
              counters.uploadFailedCount += 1;
            }
            continue;
          }

          if (entry.kind === 'table-file') {
            if (!workspaceId) {
              counters.missingWorkspace = true;
              continue;
            }
            try {
              const text = await entry.file.text();
              if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
              const parsed = parseTableFileContent(text, entry.file.name);
              if (!parsed.ok) {
                if (parsed.reason === 'empty') counters.emptyFileCount += 1;
                else if (parsed.reason === 'tooLarge') counters.tableTooLargeCount += 1;
                else counters.tableInvalidCount += 1;
                continue;
              }
              const tableId = createGeneratedTableId();
              const res = await saveWorkspaceTable(
                workspaceId,
                tableId,
                { expectedRev: 0, document: parsed.document },
                controller.signal,
              );
              if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;
              if (!res.ok || !res.body.table) {
                console.warn('[useCanvasFileDrop] Failed saving dropped table:', res.body?.error || res.status);
                counters.uploadFailedCount += 1;
                continue;
              }
              const savedTable = res.body.table;
              resolvedItems.push({
                kind: 'table',
                tableId: savedTable.tableId,
                tablePath: savedTable.tablePath,
                document: savedTable.document,
                contentRev: savedTable.contentRev,
              });
            } catch (error) {
              if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
                return;
              }
              console.warn('[useCanvasFileDrop] Failed importing dropped table file:', error);
              counters.uploadFailedCount += 1;
            }
            continue;
          }

          if (entry.kind === 'upload-media') {
            if (!workspaceId) {
              counters.missingWorkspace = true;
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
                counters.mediaTooLargeCount += 1;
              } else if (code === 'unsupported-media') {
                counters.unsupportedCount += 1;
              } else if (code === 'project-required' || code === 'workspace-not-found') {
                counters.missingWorkspace = true;
              } else {
                console.warn('[useCanvasFileDrop] Failed uploading dropped media bytes:', error);
                counters.uploadFailedCount += 1;
              }
            }
          }
        }
      } finally {
        activeControllersRef.current.delete(controller);
      }

      if (controller.signal.aborted || !importGuard.isCurrent(ticket)) return;

      const created = resolvedItems.length > 0 && commitResolvedItems(resolvedItems, dropPosition);
      reportIssues(created, counters);
    },
    [commitResolvedItems, reportIssues],
  );

  const handleCaptureDragOver = useCallback((e: React.DragEvent) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    if (isDropTargetBlocked(e.target)) {
      resetDragState();
    }
  }, [resetDragState]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!isExternalFileDrag(e.dataTransfer) || isDropTargetBlocked(e.target)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsFileDragOver(true);
    setDragFileCount(countDraggedFileItems(e.dataTransfer));
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    // Always accept drags on the canvas pane so internal AssetsDrawer / outline drops keep working.
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    if (!isExternalFileDrag(e.dataTransfer) || isDropTargetBlocked(e.target)) return;
    if (dragDepthRef.current === 0) dragDepthRef.current = 1;
    setIsFileDragOver(true);
    setDragFileCount(countDraggedFileItems(e.dataTransfer));
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    const related = e.relatedTarget as Node | null;
    if (dragDepthRef.current <= 0 || !related || !e.currentTarget.contains(related)) {
      resetDragState();
    }
  }, [resetDragState]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    resetDragState();
    const { screenToFlowPosition, onFocusCanvasNode, onMountAsset } = latestRef.current;

    // 1. Preserve internal JSON drags (`omnimux-canvas-node` / `omnimux-asset`).
    try {
      const raw = e.dataTransfer?.getData?.('application/json');
      if (raw) {
        e.preventDefault();
        const payload = JSON.parse(raw);
        if (payload?.type === 'omnimux-canvas-node' && typeof payload.nodeId === 'string') {
          onFocusCanvasNode(payload.nodeId);
          return;
        }
        if (payload?.type === 'omnimux-asset' && payload.asset) {
          const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          onMountAsset(payload.asset, pos);
          return;
        }
      }
    } catch (error) {
      console.error('Failed to parse dropped asset', error);
      if (!isExternalFileDrag(e.dataTransfer)) return;
    }

    // 2. Yield to modals, side drawers, and nodes that own their own file drop.
    if (isDropTargetBlocked(e.target)) return;

    // 3. Snapshot OS files synchronously before async reads clear DataTransfer.
    const snapshot = extractDroppedFilesSnapshot(e.dataTransfer);
    if (snapshot.files.length === 0 && snapshot.skippedDirectoryCount === 0) return;

    e.preventDefault();
    e.stopPropagation();

    const dropPosition = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const classified = classifyDroppedFiles(snapshot, { getNativePath: nativePathOf });
    void processClassifiedEntries(
      classified.entries,
      {
        unsupportedCount: classified.unsupportedCount,
        textTooLargeCount: classified.textTooLargeCount,
        mediaTooLargeCount: classified.mediaTooLargeCount,
        tableTooLargeCount: classified.tableTooLargeCount,
      },
      dropPosition,
    );
  }, [processClassifiedEntries, resetDragState]);

  return {
    isFileDragOver,
    dragFileCount,
    handleCaptureDragOver,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}
