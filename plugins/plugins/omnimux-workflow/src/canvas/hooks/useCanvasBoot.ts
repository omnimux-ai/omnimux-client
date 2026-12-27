/**
 * Island boot: ensure a workspace exists, hydrate canvasStore, load the
 * capability catalog. Extracted from App so chrome stays presentational.
 */
import { useEffect, useRef, useState } from 'react';
import { useCanvasStore } from '../store/canvasStore';
import { UNAVAILABLE_CATALOG } from '../store/catalogAvailability';
import { loadGenerationPreferences } from '../store/generationPreferencesStore';
import { t } from '../i18n';
import {
  createWorkspace,
  getWorkspace,
  fetchCapabilities,
  probeLocalFiles,
  relinkWorkspaceMedia,
} from '../bridge/apiClient';
import {
  applyLegacyWorkflowMediaProbe,
  applyLocalMediaProbe,
  applyWorkspaceMediaRelink,
  collectLegacyWorkflowMediaUrls,
  collectRealPaths,
  collectRelinkableMediaTargets,
  LOCAL_FILE_PROBE_LIMIT,
} from '../../shared/localMedia.ts';
import type { CapabilityCatalog } from '../../shared/api';
import type { CanvasWorkspaceSnapshot } from '../../shared/canvasTypes';
import {
  getCachedCatalog,
  getCachedFingerprint,
  invalidateCachedCatalog,
  setCachedCatalog,
  shouldReplaceCatalogCache,
} from '../editor/hooks/useModelParameterSchema';
import { sortCatalogRows } from '../../shared/sortCatalog';
import { tableDocumentCache } from '../store/tableDocumentCache';

export type BootState =
  | { phase: 'loading' }
  | { phase: 'ready'; workspace: CanvasWorkspaceSnapshot }
  | { phase: 'error'; message: string };

export interface UseCanvasBootOptions {
  /** 指定要加载的目标工作区/画布 ID（会话或创作页专属） */
  workspaceId?: string;
  /** A Clip handoff may open a persisted page even if the graph is not mounted yet. */
  existingWorkspaceOnly?: boolean;
  /**
   * 卸载硬闸：必须同步读 canvas store（capture），再交给 persist PUT。
   * 调用发生在 `resetStore()` 之前；inline 回调用 ref 承接，避免进 effect deps。
   */
  beforeReset?: () => void;
}

export function useCanvasBoot(opts: UseCanvasBootOptions = {}) {
  const targetWorkspaceId = opts.workspaceId;
  const [boot, setBoot] = useState<BootState>({ phase: 'loading' });
  const [catalog, setCatalog] = useState<CapabilityCatalog | null>(UNAVAILABLE_CATALOG);
  const hydrateGraph = useCanvasStore((state) => state.hydrateGraph);
  const resetStore = useCanvasStore((state) => state.resetStore);
  const nodeCount = useCanvasStore((state) => state.nodes.length);
  const beforeResetRef = useRef(opts.beforeReset);
  beforeResetRef.current = opts.beforeReset;
  const existingOnlyRef = useRef(opts.existingWorkspaceOnly);
  existingOnlyRef.current = opts.existingWorkspaceOnly;

  useEffect(() => {
    const existingOnly = existingOnlyRef.current;
    let cancelled = false;
    // 重跑时先退出 ready，persistence enabled=false，避免 resetStore 空图被 autosave
    setBoot({ phase: 'loading' });

    function normalizeCatalog(body: CapabilityCatalog): CapabilityCatalog {
      return {
        ...body,
        text: sortCatalogRows(body.text ?? []),
        image: sortCatalogRows(body.image ?? []),
        video: sortCatalogRows(body.video ?? []),
        audio: sortCatalogRows(body.audio ?? []),
      };
    }

    let catalogRequest: { controller?: AbortController } | undefined;
    const legacyProbeController = typeof AbortController === 'function' ? new AbortController() : undefined;
    async function refreshCatalog(force = false): Promise<void> {
      catalogRequest?.controller?.abort();
      const request = { controller: typeof AbortController === 'function' ? new AbortController() : undefined };
      catalogRequest = request;
      setCatalog(UNAVAILABLE_CATALOG);
      useCanvasStore.getState().setCatalogRuntime(UNAVAILABLE_CATALOG);
      try {
        const result = await fetchCapabilities(request.controller?.signal);
        if (cancelled || request !== catalogRequest) return;
        if (!result.ok) {
          invalidateCachedCatalog();
          return;
        }
        const next = normalizeCatalog(result.body);
        const cachedCatalog = getCachedCatalog();
        if (shouldReplaceCatalogCache({
          cachedFingerprint: getCachedFingerprint(),
          nextFingerprint: next.fingerprint,
          cachedPresentationFingerprint: cachedCatalog?.presentationFingerprint,
          nextPresentationFingerprint: next.presentationFingerprint,
          force,
        })) {
          setCachedCatalog(next);
        }
        setCatalog(next);
        useCanvasStore.getState().setCatalogRuntime(next);
      } catch {
        if (cancelled || request !== catalogRequest) return;
        invalidateCachedCatalog();
      } finally {
        if (catalogRequest === request) catalogRequest = undefined;
      }
    }

    async function probeAndPatchImportedMedia(): Promise<void> {
      const store = useCanvasStore.getState();
      const paths = collectRealPaths(store.nodes);
      if (paths.length > 0) {
        const externalItems: import('../../shared/localMedia.ts').LocalMediaProbeItem[] = [];
        for (let i = 0; i < paths.length; i += LOCAL_FILE_PROBE_LIMIT) {
          const batch = paths.slice(i, i + LOCAL_FILE_PROBE_LIMIT);
          const probed = await probeLocalFiles(batch);
          if (cancelled) return;
          if (probed.ok && Array.isArray(probed.body.items)) {
            externalItems.push(...probed.body.items);
          }
        }
        if (externalItems.length > 0) {
          const live = useCanvasStore.getState();
          const patchedExternal = applyLocalMediaProbe(live.nodes, externalItems);
          const externalChanged = patchedExternal.some((node, index) => node !== live.nodes[index]);
          if (externalChanged && !cancelled) {
            live.setNodes(patchedExternal);
          }
        }
      }

      if (!targetWorkspaceId || cancelled) return;
      const currentState = useCanvasStore.getState();
      const relinkTargets = collectRelinkableMediaTargets(currentState.nodes, {
        workspaceId: targetWorkspaceId,
        includeMissingExternal: true,
      });
      if (relinkTargets.length > 0) {
        const relinkItems: import('../../shared/localMedia.ts').WorkspaceMediaRelinkItem[] = [];
        for (let i = 0; i < relinkTargets.length; i += LOCAL_FILE_PROBE_LIMIT) {
          const batch = relinkTargets.slice(i, i + LOCAL_FILE_PROBE_LIMIT);
          const relinked = await relinkWorkspaceMedia(targetWorkspaceId, {
            targets: batch,
            apply: false,
          });
          if (cancelled) return;
          if (relinked.ok && Array.isArray(relinked.body.items)) {
            relinkItems.push(...relinked.body.items);
          }
        }
        if (relinkItems.length > 0 && !cancelled) {
          const latest = useCanvasStore.getState();
          const repaired = applyWorkspaceMediaRelink(latest.nodes, relinkItems, targetWorkspaceId);
          const changed = repaired.some((node, index) => node !== latest.nodes[index]);
          if (changed && !cancelled) {
            latest.setNodes(repaired);
          }
        }
      }

      if (cancelled) return;
      const legacyTargets = collectLegacyWorkflowMediaUrls(useCanvasStore.getState().nodes);
      const uniqueLegacyUrls = [...new Set(legacyTargets.map((entry) => entry.url))];
      if (uniqueLegacyUrls.length > 0) {
        const missingUrls = new Set<string>();
        let cursor = 0;
        const workerCount = Math.min(4, uniqueLegacyUrls.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!cancelled) {
              const index = cursor;
              cursor += 1;
              if (index >= uniqueLegacyUrls.length) break;
              const url = uniqueLegacyUrls[index]!;
              try {
                const res = await fetch(url, {
                  method: 'HEAD',
                  credentials: 'same-origin',
                  cache: 'no-store',
                  ...(legacyProbeController ? { signal: legacyProbeController.signal } : {}),
                });
                if (res.status === 404) {
                  missingUrls.add(url);
                }
              } catch (err) {
                console.debug?.('[useCanvasBoot] legacy media HEAD probe skipped:', err instanceof Error ? err.message : String(err));
              }
            }
          }),
        );
        if (missingUrls.size > 0 && !cancelled) {
          const live = useCanvasStore.getState();
          const patchedLegacy = applyLegacyWorkflowMediaProbe(live.nodes, missingUrls);
          const legacyChanged = patchedLegacy.some((node, index) => node !== live.nodes[index]);
          if (legacyChanged && !cancelled) {
            live.setNodes(patchedLegacy);
          }
        }
      }
    }

    const onCatalogUpdated = () => {
      invalidateCachedCatalog();
      void refreshCatalog(true);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('omnimux:model-catalog-updated', onCatalogUpdated);
    }

    (async () => {
      try {
        void refreshCatalog(false);

        // 会话画布必须带 workspaceId。sessionId 空窗时不得 fallback 到
        // list()[0]（会打开别人的最新图，cleanup flush 再和自己 409）。
        if (!targetWorkspaceId) return;

        // 偏好与工作区快照互不依赖：并行发起，缩短首屏阻塞。
        // 任一失败仍由外层 catch 走 error 分支，不吞加载错误。
        const [, loaded] = await Promise.all([
          loadGenerationPreferences(),
          getWorkspace(targetWorkspaceId),
        ]);
        if (cancelled) return;
        if (loaded.ok && loaded.body.workspace) {
          hydrateGraph(loaded.body.workspace.nodes, loaded.body.workspace.edges);
          setBoot({ phase: 'ready', workspace: loaded.body.workspace });
          // 本地文件探测只是导入媒体的路径补丁：ready 之后再补，
          // 不阻塞首屏；失败也不回退已就绪的画布。
          void probeAndPatchImportedMedia().catch((err) => {
            console.warn('[useCanvasBoot] imported media probe failed:', err instanceof Error ? err.message : String(err));
          });
          return;
        }
        if (existingOnly || existingOnlyRef.current) {
          throw new Error(t('error.loadWorkspaceFailed'));
        }
        // 专属工作区尚不存在，创建属于该 ID 的纯净新工作区
        const created = await createWorkspace('模板', targetWorkspaceId);
        if (cancelled) return;
        if (!created.ok || !created.body.workspace) {
          throw new Error(created.body.message ?? t('error.createWorkspaceFailed'));
        }
        hydrateGraph(created.body.workspace.nodes, created.body.workspace.edges);
        setBoot({ phase: 'ready', workspace: created.body.workspace });
      } catch (error) {
        if (!cancelled) {
          setBoot({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();
    return () => {
      cancelled = true;
      catalogRequest?.controller?.abort();
      legacyProbeController?.abort();
      if (typeof window !== 'undefined') {
        window.removeEventListener('omnimux:model-catalog-updated', onCatalogUpdated);
      }
      // 先 capture/flush 再清空，避免未 PUT 的新节点被 reset 吃掉
      beforeResetRef.current?.();
      tableDocumentCache.resetAll();
      resetStore();
    };
  }, [targetWorkspaceId, hydrateGraph, resetStore]);

  return { boot, setBoot, catalog, nodeCount };
}
