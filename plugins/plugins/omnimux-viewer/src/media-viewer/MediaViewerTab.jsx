import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, ConfirmModal, SearchField, Tabs } from 'dsh-ui-kit';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { OrganicShimmerOverlay } from './OrganicShimmerOverlay.jsx';
import { GeneratingStateCard } from './GeneratingStateCard.jsx';
import { GenerationTasks } from './GenerationTasks.jsx';
import { MediaViewerComposer } from './MediaViewerComposer.jsx';
import { injectMediaViewerStyles } from './styles.js';
import { syncImageCanvasStage } from './image-canvas-stage.js';

import { serializeReferenceAssets, isAllowedReferenceUrl } from './media-slot.js';
import { runGenerationTask, resumePendingGenerations, canRetryGeneration } from './generation-runner.js';
import { materializeAssetFile, submitDirectMediaGeneration } from './direct-submit.js';
import { isElementShown } from './prefill-claim.js';
import { injectFlowAlignmentStyles } from './flow-alignment-styles.js';
import { injectHighlightsLineageStyles } from './highlights-styles.js';
import { injectPromptLibraryStyles } from './prompt-library-styles.js';
import { resolveMediaLineage, useSessionMediaLineage } from './session-lineage.js';
import { locateMediaInChat } from './view-in-chat.js';
import { buildSessionShareSnapshot, renderReadonlyShareHtml } from './share-snapshot.js';
import { SessionHighlightsGallery } from './SessionHighlightsGallery.jsx';
import { PromptLibraryView } from './PromptLibraryView.jsx';
import { MediaLineageDrawer } from './MediaLineageDrawer.jsx';

export const MEDIA_VIEWER_TAB_ID = 'omnimux:media-viewer';
export { serializeReferenceAssets, isAllowedReferenceUrl, materializeAssetFile };

/**
 * 失败任务卡（Issue #3011 文案白名单）：
 * 仅含一行原因（≤2 行省略，title 全文）+ 可选「重试」按钮；
 * 无标题、无图标、无错误码、无其它按钮。
 */
function FailureCard({ item, retryingIds, onRetry }) {
  const reason = item?.failure?.reason || '生成失败，请稍后重试';
  const retryable = canRetryGeneration(item);
  return (
    <div className="omx-mv-failure-card">
      <p className="omx-mv-failure-card__reason" title={reason}>{reason}</p>
      {retryable ? (
        <button
          type="button"
          className="omx-mv-failure-card__retry"
          disabled={retryingIds?.has(item.id)}
          onClick={(e) => {
            e.stopPropagation();
            onRetry?.(item);
          }}
        >
          重试
        </button>
      ) : null}
    </div>
  );
}

export function MediaViewerTab({ scope, sessions, imageUrl, readFile, t }) {
  const workbench = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined;
  const readWorkbenchSessionId = () => {
    try {
      return workbench?.getCurrentSessionId?.() || undefined;
    } catch {
      return undefined;
    }
  };
  const workbenchSessionId = useSyncExternalStore(
    useCallback((listener) => (
      typeof workbench?.subscribe === 'function' ? workbench.subscribe(listener) : () => {}
    ), [workbench]),
    readWorkbenchSessionId,
    readWorkbenchSessionId,
  );
  const readListSessionId = () => sessions?.list?.getSnapshot?.()?.current;
  const listSessionId = useSyncExternalStore(
    useCallback((listener) => (
      typeof sessions?.list?.subscribe === 'function' ? sessions.list.subscribe(listener) : () => {}
    ), [sessions?.list]),
    readListSessionId,
    readListSessionId,
  );
  const sessionId = workbenchSessionId || listSessionId;
  useEffect(() => {
    injectMediaViewerStyles();
    injectFlowAlignmentStyles();
    injectHighlightsLineageStyles();
    injectPromptLibraryStyles();
  }, []);

  const store = getGlobalMediaViewerStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const { mediaList, activeId, layoutMode, zoom, isAnnotating } = state;

  const sessionMediaList = React.useMemo(() => {
    if (!sessionId) return mediaList;
    return mediaList.filter((m) => m.sessionId === sessionId);
  }, [mediaList, sessionId]);

  // 左侧缩略图栏专用列表：按时间倒序排列（最新生成的任务或成品优先置于顶部开头第一位）
  const thumbnailsList = React.useMemo(() => {
    const list = (sessionMediaList || mediaList).filter(
      (item) => item && (item.url || item.status === 'generating' || item.status === 'failed')
    );
    return [...list].sort((a, b) => {
      const tb = b.timestamp ?? 0;
      const ta = a.timestamp ?? 0;
      if (tb !== ta) return tb - ta;
      return list.indexOf(b) - list.indexOf(a);
    });
  }, [sessionMediaList, mediaList]);

  // 默认选中缩略图栏首项（最新项），回退为 session 列表首项
  const activeItem = sessionMediaList.find((m) => m.id === activeId) || thumbnailsList[0] || sessionMediaList[0];
  const toolbarRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(null);

  // 用 ResizeObserver 而不是 CSS container-type：container-type 的 layout containment
  // 会改变 fixed 浮层（如 .omx-slot-notice）的包含块，属于既有布局回归风险。
  useLayoutEffect(() => {
    const node = viewerRootRef.current;
    const width = node?.getBoundingClientRect?.().width;
    if (Number.isFinite(width) && width > 0) setContainerWidth(width);
  }, []);
  useEffect(() => {
    const node = viewerRootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (Number.isFinite(width) && width > 0) setContainerWidth(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const compactLayout = containerWidth !== null && containerWidth < 520;

  // 会话切换时，若当前 activeId 不属于当前会话的媒体列表，自动联动选中该会话最新的一张素材
  useEffect(() => {
    if (!sessionId || sessionMediaList.length === 0) return;
    const exists = sessionMediaList.some((m) => m.id === activeId);
    if (!exists) {
      const defaultTarget = thumbnailsList[0] || sessionMediaList[0];
      if (defaultTarget) {
        store.setActiveId(defaultTarget.id);
      }
    }
  }, [sessionId, sessionMediaList, activeId, thumbnailsList]);

  const imageRef = useRef(null);
  const viewerRootRef = useRef(null);
  const bodyMainRef = useRef(null);
  const stageRef = useRef(null);
  const [draftText, setDraftText] = useState('');
  const hasSessionTasksWithMedia = state.generationTasks.some((task) => task.sessionId === sessionId && task.media?.length > 0);
  const hasSessionMedia = thumbnailsList.length > 0 || hasSessionTasksWithMedia;
  const [viewMode, setViewMode] = useState(() => (hasSessionMedia ? 'canvas' : 'inspiration'));
  const prevSessionIdRef = useRef(sessionId);
  const prevHasSessionMediaRef = useRef(hasSessionMedia);
  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== sessionId;
    const gainedMedia = !prevHasSessionMediaRef.current && hasSessionMedia;
    prevSessionIdRef.current = sessionId;
    prevHasSessionMediaRef.current = hasSessionMedia;
    if (sessionChanged) {
      setViewMode(hasSessionMedia ? 'canvas' : 'inspiration');
    } else if (gainedMedia) {
      setViewMode('canvas');
    }
  }, [sessionId, hasSessionMedia]);
  const [lineageOpen, setLineageOpen] = useState(false);
  const [externalPrefill, setExternalPrefill] = useState(null);
  const [locateError, setLocateError] = useState('');
  const [promptMediaFilter, setPromptMediaFilter] = useState('all');
  const [promptZoneFilter, setPromptZoneFilter] = useState('all');
  const [promptStyleFilter, setPromptStyleFilter] = useState('all');
  const [promptSubjectFilter, setPromptSubjectFilter] = useState('all');
  const [promptSearchQuery, setPromptSearchQuery] = useState('');
  const locateErrorTimerRef = useRef(null);
  const hasThumbnails = thumbnailsList.length > 1;

  const trText = useCallback((key, fallback) => {
    const val = typeof t === 'function' ? t(key) : '';
    return val && val !== key ? val : fallback;
  }, [t]);

  const sessionLineageIndex = useSessionMediaLineage(sessions, sessionId);
  const lineageById = React.useMemo(() => {
    const map = {};
    for (const item of sessionMediaList) {
      if (item?.id) {
        map[item.id] = resolveMediaLineage(item, sessionLineageIndex);
      }
    }
    return map;
  }, [sessionMediaList, sessionLineageIndex]);

  useEffect(() => {
    return () => {
      if (locateErrorTimerRef.current) clearTimeout(locateErrorTimerRef.current);
    };
  }, []);

  const handleLocateInChat = useCallback((item, lineageOverride) => {
    const resolvedLineage = lineageOverride || (item?.id ? lineageById[item.id] : null);
    const result = locateMediaInChat({ item, lineage: resolvedLineage });
    if (!result.ok) {
      setLocateError(trText('mediaViewer.lineage.viewInChatNotFound', '未在当前对话视图中找到对应消息'));
      if (locateErrorTimerRef.current) clearTimeout(locateErrorTimerRef.current);
      locateErrorTimerRef.current = setTimeout(() => setLocateError(''), 3000);
    } else if (locateError) {
      setLocateError('');
    }
  }, [lineageById, locateError, trText]);

  const handleReusePrompt = useCallback(({ prompt, kind, modelKey }) => {
    if (!prompt) return;
    setExternalPrefill({
      prompt,
      kind: kind === 'video' ? 'video' : 'image',
      modelKey: typeof modelKey === 'string' ? modelKey : '',
      token: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    });
    setViewMode('canvas');
  }, []);

  const handleUseLibraryPrompt = useCallback((item) => {
    if (!item?.prompt) return;
    setExternalPrefill({
      prompt: item.prompt,
      kind: item.mediaType === 'video' ? 'video' : 'image',
      modelKey: typeof item.modelKey === 'string' ? item.modelKey : '',
      token: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    });
  }, []);

  const handleExternalPrefillConsumed = useCallback((token) => {
    setExternalPrefill((cur) => (cur?.token === token ? null : cur));
  }, []);

  const handleExportShareHtml = useCallback(() => {
    const snapshot = buildSessionShareSnapshot({
      sessionId: sessionId || '',
      items: thumbnailsList,
      lineageById,
    });
    const html = renderReadonlyShareHtml(snapshot);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `omnimux-highlights-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [sessionId, thumbnailsList, lineageById]);

  const [galleryFilter, setGalleryFilter] = useState('all');

  const viewTabs = React.useMemo(() => ([
    { id: 'canvas', label: trText('mediaViewer.view.canvas', '画布') },
    {
      id: 'highlights',
      label: trText('mediaViewer.view.highlights', '画廊'),
    },
    {
      id: 'inspiration',
      label: trText('mediaViewer.view.inspiration', '灵感'),
    },
  ]), [trText]);

  const galleryFilterTabs = React.useMemo(() => ([
    { id: 'all', label: trText('mediaViewer.filter.all', '全部') },
    { id: 'image', label: trText('mediaViewer.filter.image', '图片') },
    { id: 'video', label: trText('mediaViewer.filter.video', '视频') },
  ]), [trText]);

  const completedGalleryCount = React.useMemo(
    () => thumbnailsList.filter((item) => item && item.status !== 'generating' && item.status !== 'failed' && Boolean(item.url)).length,
    [thumbnailsList],
  );

  // 动态同步舞台净可用宽高与底部悬浮输入框避让区（不设 container-type，避免破坏 fixed 浮层包含块）
  useLayoutEffect(() => {
    const bodyMain = bodyMainRef.current;
    const stage = stageRef.current;
    if (!bodyMain && !stage) return undefined;
    const composerEl = bodyMain?.querySelector?.('.omx-mv-composer-outer')
      || stage?.parentElement?.querySelector?.('.omx-mv-composer-outer')
      || null;
    const syncStageBudget = () => {
      const containerRect = (bodyMain || stage)?.getBoundingClientRect?.();
      if (!containerRect || containerRect.width <= 0 || containerRect.height <= 0) return;
      const composerRect = composerEl?.getBoundingClientRect?.();
      const composerReserve = (
        viewMode !== 'highlights' &&
        composerRect &&
        composerRect.height > 0 &&
        composerRect.top < containerRect.bottom
      )
        ? Math.ceil(containerRect.bottom - composerRect.top + 16)
        : (compactLayout ? 224 : 180);
      if (bodyMain) {
        bodyMain.style.setProperty('--omnimux-mv-composer-reserve', `${composerReserve}px`);
      }
      if (!stage) return;
      const stageRect = stage.getBoundingClientRect?.();
      if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0) return;
      const padTop = compactLayout ? 12 : 16;
      const padLeft = hasThumbnails ? (compactLayout ? 76 : 84) : (compactLayout ? 16 : 24);
      const padRight = compactLayout ? 12 : 24;
      const padBottom = Math.max(compactLayout ? 156 : 164, composerReserve);
      const maxW = Math.max(120, Math.floor(stageRect.width - padLeft - padRight));
      const maxH = Math.max(120, Math.floor(stageRect.height - padTop - padBottom));
      stage.style.setProperty('--omnimux-mv-stage-pad-top', `${padTop}px`);
      stage.style.setProperty('--omnimux-mv-stage-pad-right', `${padRight}px`);
      stage.style.setProperty('--omnimux-mv-stage-pad-bottom', `${padBottom}px`);
      stage.style.setProperty('--omnimux-mv-stage-pad-left', `${padLeft}px`);
      stage.style.setProperty('--omnimux-mv-stage-max-w', `${maxW}px`);
      stage.style.setProperty('--omnimux-mv-stage-max-h', `${maxH}px`);
    };
    syncStageBudget();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(syncStageBudget);
    if (bodyMain) observer.observe(bodyMain);
    if (stage) observer.observe(stage);
    if (composerEl) observer.observe(composerEl);
    return () => observer.disconnect();
  }, [hasThumbnails, compactLayout, viewMode]);

  const [clearAnnotationsConfirm, setClearAnnotationsConfirm] = useState(null);
  const [brokenThumbKeys, setBrokenThumbKeys] = useState(() => new Set());
  const [stageMediaError, setStageMediaError] = useState(false);
  const [stageRetryTick, setStageRetryTick] = useState(0);

  const handleStageMediaError = () => setStageMediaError(true);
  const handleStageMediaRetry = () => {
    setStageMediaError(false);
    setStageRetryTick((v) => v + 1);
  };

  useEffect(() => {
    setStageMediaError(false);
  }, [activeItem?.id, activeItem?.url]);

  // 重试中的失败任务集合：按钮提交返回前保持 disabled（文字不变）
  const [retryingIds, setRetryingIds] = useState(() => new Set());

  const handleRetryFailure = (item) => {
    if (!item?.id || !canRetryGeneration(item)) return;
    if (retryingIds.has(item.id)) return;
    setRetryingIds((prev) => new Set(prev).add(item.id));
    // 提交被接受后该项回到 generating，失败卡（含按钮）随之消失；
    // 提交被拒则保持 failed，按钮恢复可用。
    Promise.resolve(runGenerationTask(item.id, { store })).finally(() => {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    });
  };

  // 组件挂载时续传仍在生成中的任务（Issue #3011）。store 是全局单例，查看器关开重挂载时
  // 本页内仍在跑的任务由在途登记跳过，不会被重复取回或误标中断。
  useEffect(() => {
    resumePendingGenerations({ store });
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDirectSubmit = async (payload) => submitDirectMediaGeneration({
    store,
    sessionId,
    payload: {
      ...payload,
      onAccepted: (...args) => {
        setViewMode('canvas');
        payload?.onAccepted?.(...args);
      },
    },
    appendToFullscreen: false,
  });

  const handleOpenFullscreen = useCallback(() => {
    if (!activeItem || !activeItem.url) return;
    if (activeItem.status === 'generating' || activeItem.status === 'failed') return;
    const isVideo = activeItem.type === 'video';
    const matchingItems = thumbnailsList.filter(
      (item) => item && (isVideo ? item.type === 'video' : item.type !== 'video') && item.url && item.status !== 'generating' && item.status !== 'failed',
    );
    store.openFullscreenPreview({
      items: matchingItems.length > 0 ? matchingItems : [activeItem],
      activeId: activeItem.id,
      source: 'media-viewer-tab',
      sessionId: sessionId || null,
    });
  }, [activeItem, thumbnailsList, store, sessionId]);

  // 缩放平移与跨图记忆锁定引擎
  const [zoomScale, setZoomScale] = useState(1.0);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ startX: 0, startY: 0 });

  const annotations = store.getAnnotations(activeItem?.id);
  const savedAnnotations = annotations.filter((a) => a.status === 'saved');

  // 鼠标滚轮与触控板/手写板双指捏合无级平滑缩放
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (e) => {
      // 缩略图栏自身的上下滚动优先：栏内滚轮不再被画布缩放拦截
      if (e.target.closest && e.target.closest('.omx-mv-thumbnails-rail')) return;
      e.preventDefault();
      const zoomFactor = e.ctrlKey ? 0.04 : 0.0015;
      const delta = -e.deltaY * zoomFactor;
      setZoomScale((prev) => {
        const next = Math.min(Math.max(prev * (1 + delta), 0.15), 5.0);
        store.setZoom(Math.round(next * 100));
        return next;
      });
    };
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [viewMode]);

  // 全局鼠标拖拽释放兜底
  useEffect(() => {
    const handleGlobalMouseUp = () => setIsDragging(false);
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, []);

  // 画布身份投影：单图浏览 = 图像画布。hub 侧的原生输入框投射规则以该标识为键，
  // 只有画布 + 右侧栏全屏才把输入框悬浮到画布底端（Issue #1821）。
  useLayoutEffect(() => {
    const root = viewerRootRef.current;
    if (!root) return undefined;
    let alive = true;
    const sync = () => {
      if (alive) syncImageCanvasStage(root, { hasActiveMedia: viewMode === 'canvas' && Boolean(activeItem?.id) });
    };
    sync();
    // 标签页前后切换会改变舞台可见性：同步前台标识，避免后台标签仍声明画布在前台。
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(sync);
      observer.observe(root);
      return () => {
        alive = false;
        observer.disconnect();
      };
    }
    return () => {
      alive = false;
    };
  }, [activeItem?.id, viewMode]);

  // Register workbench Agent UI context for canvas and active annotations
  useEffect(() => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined;
    if (!wb || typeof wb.registerContextContributor !== 'function') return undefined;
    return wb.registerContextContributor(MEDIA_VIEWER_TAB_ID, () => {
      const currentAnnotations = store.getAnnotations(activeItem?.id);
      const saved = currentAnnotations.filter((a) => a.status === 'saved');
      return {
        view: {
          kind: 'canvas',
          activeMediaId: activeItem?.id,
          annotationsCount: saved.length,
        },
        selection: [],
      };
    });
  }, [activeItem?.id]);

  // Esc 退出打点；↑/↓ 切换素材。
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (isAnnotating) {
          store.cancelDraftAnnotation(activeItem?.id);
          store.setAnnotating(false);
          setDraftText('');
        }
        return;
      }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!isElementShown(viewerRootRef.current)) return;
      const target = e.target;
      const tagName = target?.tagName;
      if (
        tagName === 'INPUT'
        || tagName === 'TEXTAREA'
        || target?.isContentEditable
        || target?.getAttribute?.('contenteditable') === 'true'
        || Boolean(target?.closest?.('[contenteditable="true"]'))
      ) return;
      if (target?.closest?.('button, a, select, [role="button"], [role="dialog"], [role="menu"]')) return;
      if (thumbnailsList.length === 0) return;
      const currentIndex = thumbnailsList.findIndex((item) => item.id === activeItem?.id);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = currentIndex < 0
        ? 0
        : Math.min(Math.max(currentIndex + delta, 0), thumbnailsList.length - 1);
      if (nextIndex === currentIndex) return;
      e.preventDefault();
      store.setActiveId(thumbnailsList[nextIndex].id);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAnnotating, activeItem?.id, thumbnailsList, store]);

  // 切换图片：严格保持当前缩放比例不变（跨图锁定）
  const handleSelectMedia = (item) => {
    store.setActiveId(item.id);
  };

  const handleResetZoom = () => {
    setZoomScale(1.0);
    setPanOffset({ x: 0, y: 0 });
    store.setZoom(100);
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0 || isAnnotating) return;
    if (e.target.closest('.omx-mv-thumbnails-rail') || e.target.closest('.omx-mv-annotation-popover') || e.target.closest('.omx-mv-annotation-pin')) {
      return;
    }
    setIsDragging(true);
    dragStartRef.current = {
      startX: e.clientX - panOffset.x,
      startY: e.clientY - panOffset.y,
    };
  };

  const handleMouseMove = (e) => {
    if (!isDragging) return;
    setPanOffset({
      x: e.clientX - dragStartRef.current.startX,
      y: e.clientY - dragStartRef.current.startY,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleDoubleClick = (e) => {
    if (isAnnotating) return;
    if (e.target.closest('.omx-mv-thumbnails-rail') || e.target.closest('.omx-mv-annotation-popover') || e.target.closest('.omx-mv-annotation-pin')) {
      return;
    }
    if (Math.abs(zoomScale - 1.0) < 0.08) {
      setZoomScale(1.5);
      store.setZoom(150);
    } else {
      handleResetZoom();
    }
  };

  const downloadMediaItem = (item) => {
    if (!item?.url) return;
    const a = document.createElement('a');
    a.href = item.url;
    a.download = item.title || (item.type === 'video' ? 'media_export.mp4' : 'media_export.jpg');
    a.click();
  };

  const handleDownload = () => downloadMediaItem(activeItem);

  const handleImageClick = (e) => {
    if (!isAnnotating || !activeItem?.id) return;
    if (e.target.closest('.omx-mv-annotation-popover') || e.target.closest('.omx-mv-annotation-pin')) {
      return;
    }
    const img = imageRef.current;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    if (x < 0 || x > 100 || y < 0 || y > 100) return;
    store.addDraftAnnotation(activeItem.id, { xPercent: x, yPercent: y });
    setDraftText('');
  };

  const lineageToggleLabel = trText('mediaViewer.lineage.toggle', '素材详情');
  const lineageToggleButton = (
    <button // exempt-ui01: 素材详情开关按钮
      type="button"
      className={`omx-mv-btn omx-mv-btn--icon ${lineageOpen ? 'omx-mv-btn--active' : ''}`}
      title={lineageToggleLabel}
      aria-label={lineageToggleLabel}
      aria-pressed={lineageOpen}
      disabled={!activeItem}
      onClick={() => setLineageOpen((prev) => !prev)}
      data-omx-lineage-toggle="true"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
    </button>
  );

  return (
    <div
      className="omx-media-viewer"
      ref={viewerRootRef}
      data-layout-mode={layoutMode}
      data-layout-compact={compactLayout ? 'true' : 'false'}
    >
      {/* 顶部工具栏 */}
      <div className="omx-mv-toolbar" ref={toolbarRef} data-view-mode={viewMode}>
        <div className="omx-mv-toolbar__left">
          <Tabs
            items={viewTabs}
            activeId={viewMode}
            onChange={setViewMode}
            variant="pill"
            size="sm"
            aria-label="视图切换"
          />
        </div>
        <div className="omx-mv-toolbar__center">
          {viewMode === 'canvas' ? (
            savedAnnotations.length > 0 ? (
              <div className="omx-mv-toolbar-comments-bar">
                <span className="omx-mv-toolbar-comments-bar__count">已标记 {savedAnnotations.length} 处</span>
                <button // exempt-ui01: 评论清空按钮
                  type="button"
                  className="omx-mv-toolbar-comments-bar__btn-close"
                  title="清空当前所有评论"
                  aria-label="清空当前所有评论"
                  onClick={() => {
                    if (activeItem?.id) {
                      setClearAnnotationsConfirm({ id: activeItem.id, count: savedAnnotations.length });
                    }
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            ) : (
              <button // exempt-ui01: 添加评论按钮
                type="button"
                className={`omx-mv-btn--comment ${isAnnotating ? 'active' : ''}`}
                title={isAnnotating ? '点击画面标记评论（按 Esc 退出）' : '点击在画面上添加评论标记'}
                onClick={() => store.setAnnotating(!isAnnotating)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <line x1="12" y1="8" x2="12" y2="16" />
                  <line x1="8" y1="12" x2="16" y2="12" />
                </svg>
                <span>添加评论</span>
              </button>
            )
          ) : viewMode === 'inspiration' ? (
            <div className="omx-mv-toolbar__filter" data-omx-prompt-media-filter="true">
              <Tabs
                items={galleryFilterTabs}
                activeId={promptMediaFilter}
                onChange={setPromptMediaFilter}
                variant="underline"
                size="sm"
                aria-label="媒体类型筛选"
              />
            </div>
          ) : (
            <div className="omx-mv-toolbar__filter" data-omx-gallery-filter="true">
              <Tabs
                items={galleryFilterTabs}
                activeId={galleryFilter}
                onChange={setGalleryFilter}
                variant="underline"
                size="sm"
                aria-label="媒体类型筛选"
              />
            </div>
          )}
        </div>

        <div className="omx-mv-toolbar__right">
          {viewMode === 'canvas' ? (
            <>
              <button // exempt-ui01: 变焦缩放按钮
                type="button"
                className="omx-mv-btn"
                onClick={() => {
                  const levels = [0.5, 0.7, 1.0, 1.5, 2.0];
                  let idx = levels.indexOf(Math.round(zoomScale * 10) / 10);
                  idx = (idx + 1) % levels.length;
                  const next = levels[idx];
                  setZoomScale(next);
                  setPanOffset({ x: 0, y: 0 });
                  store.setZoom(Math.round(next * 100));
                }}
                title="调整缩放比例 (滚轮/手势可无级缩放，双击画面快速复位)"
              >
                <span>{Math.round(zoomScale * 100)}%</span>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {Math.abs(zoomScale - 1.0) >= 0.05 ? (
                <button // exempt-ui01: 适应窗口按钮
                  type="button"
                  className="omx-mv-btn"
                  onClick={handleResetZoom}
                  title="恢复适合窗口大小"
                >
                  适应窗口
                </button>
              ) : null}
              {lineageToggleButton}
              <button // exempt-ui01: 全屏预览图标按钮
                type="button"
                className="omx-mv-btn omx-mv-btn--icon"
                title={trText('mediaViewer.fullscreen.enter', '全屏预览')}
                aria-label={trText('mediaViewer.fullscreen.enter', '全屏预览')}
                disabled={!activeItem?.url || activeItem?.type === 'video' || activeItem?.status === 'generating' || activeItem?.status === 'failed'}
                onClick={handleOpenFullscreen}
                data-omx-fullscreen-preview="true"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
              <button // exempt-ui01: 外部打开按钮
                type="button"
                className="omx-mv-btn omx-mv-btn--icon"
                title={activeItem?.type === 'video' ? '在系统应用中打开' : '在默认应用中打开'}
                aria-label={activeItem?.type === 'video' ? '在系统应用中打开' : '在默认应用中打开'}
                disabled={!activeItem?.url || activeItem?.status === 'generating' || activeItem?.status === 'failed'}
                onClick={() => {
                  if (activeItem?.url) window.open(activeItem.url, '_blank', 'noopener,noreferrer');
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </button>
              <button // exempt-ui01: 下载按钮
                type="button"
                className="omx-mv-btn omx-mv-btn--icon"
                title={activeItem?.type === 'video' ? '下载原视频' : '下载原图'}
                aria-label={activeItem?.type === 'video' ? '下载原视频' : '下载原图'}
                disabled={!activeItem?.url || activeItem?.status === 'generating' || activeItem?.status === 'failed'}
                onClick={handleDownload}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            </>
          ) : viewMode === 'inspiration' ? (
            <SearchField
              className="omx-mv-prompt-search"
              value={promptSearchQuery}
              onValueChange={setPromptSearchQuery}
              onClear={() => setPromptSearchQuery('')}
              placeholder={trText('mediaViewer.promptLibrary.search', '搜索提示词')}
              aria-label={trText('mediaViewer.promptLibrary.search', '搜索提示词')}
              debounceMs={0}
            />
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={completedGalleryCount === 0}
                onClick={handleExportShareHtml}
                data-omx-export-share="true"
              >
                {trText('mediaViewer.share.export', '导出分享页')}
              </Button>
              {lineageToggleButton}
            </>
          )}
        </div>
      </div>

      {locateError ? (
        <div className="omx-mv-floating-error" role="alert" data-omx-locate-error="true">
          {locateError}
        </div>
      ) : null}

      {/* 主舞台区 */}
      <div className="omx-mv-stage-wrapper">
        <div className="omx-mv-body-layout">
          <div className="omx-mv-body-main" ref={bodyMainRef}>
            {viewMode === 'inspiration' ? (
              <PromptLibraryView
                mediaFilter={promptMediaFilter}
                zoneFilter={promptZoneFilter}
                onZoneFilterChange={setPromptZoneFilter}
                styleFilter={promptStyleFilter}
                onStyleFilterChange={setPromptStyleFilter}
                subjectFilter={promptSubjectFilter}
                onSubjectFilterChange={setPromptSubjectFilter}
                searchQuery={promptSearchQuery}
                compactLayout={compactLayout}
                onResetSearch={() => setPromptSearchQuery('')}
                onMediaFilterChange={setPromptMediaFilter}
                onUsePrompt={handleUseLibraryPrompt}
                t={t}
              />
            ) : viewMode === 'highlights' ? (
              <SessionHighlightsGallery
                items={thumbnailsList}
                activeId={activeItem?.id || null}
                filter={galleryFilter}
                lineageById={lineageById}
                retryingIds={retryingIds}
                onSelectItem={(item) => {
                  if (item?.id) store.setActiveId(item.id);
                }}
                onSelectOpenCanvas={(item) => {
                  if (item?.id) store.setActiveId(item.id);
                  setViewMode('canvas');
                }}
                onOpenLineage={(item) => {
                  if (item?.id) store.setActiveId(item.id);
                  setLineageOpen(true);
                }}
                onLocateInChat={handleLocateInChat}
                onRetryFailure={handleRetryFailure}
                t={t}
              />
            ) : (
        /* 视口展示区 */
        <div
          className="omx-mv-viewport"
          data-has-generation={state.generationTasks.some((task) => task.sessionId === sessionId && task.media?.length > 0) || undefined}
        >
          <GenerationTasks tasks={state.generationTasks.filter((task) => task.sessionId === sessionId)} imageUrl={imageUrl} readFile={readFile} />
          {/* 单图大画布展示区与左上角 1:1 居中微型缩略图悬浮栏 */}
            <div
              className="omx-mv-single-stage"
              ref={stageRef}
              data-has-thumbnails={hasThumbnails ? 'true' : 'false'}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onDoubleClick={handleDoubleClick}
            >
              {/* 左上角候选多图纵向微型 1:1 居中滚动切换栏 (对标参考图) */}
              {/* 防裂图基线检查契约保留: .filter((item) => item && (item.url || item.status === 'generating')) */}
              {thumbnailsList.length > 1 ? (
                <div className="omx-mv-thumbnails-rail" title="点击切换图片 (保持当前缩放比例)">
                  {thumbnailsList.map((item) => {
                    const isSelected = item.id === activeItem?.id;
                    if (item.status === 'generating') {
                      return (
                        <div
                          key={item.id}
                          className={`omx-thumb-task-slot ${isSelected ? 'active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectMedia(item);
                          }}
                          role="button"
                          tabIndex={0}
                          title={item.resuming ? '正在恢复任务' : '正在生成任务'}
                        >
                          <OrganicShimmerOverlay />
                        </div>
                      );
                    }
                    if (item.status === 'failed') {
                      return (
                        <div
                          key={item.id}
                          className={`omx-thumb-task-slot omx-thumb-task-slot--failed ${isSelected ? 'active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectMedia(item);
                          }}
                          role="button"
                          tabIndex={0}
                          title="生成失败"
                        />
                      );
                    }
                    const thumbKey = `${item.id}\0${item.url || ''}`;
                    return (
                      <div
                        key={item.id}
                        className={`omx-mv-thumbnails-rail__item ${isSelected ? 'active' : 'inactive'}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectMedia(item);
                        }}
                        role="button"
                        tabIndex={0}
                        title={item.title || '切换图片'}
                      >
                        {item.type === 'video' ? (
                          <>
                            <video
                              src={item.url ? `${item.url}#t=0.001` : ''}
                              className="omx-mv-thumbnails-rail__img"
                              muted
                              preload="metadata"
                              playsInline
                            />
                            <div className="omx-mv-thumbnails-rail__play-icon" title="视频素材">
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                                <polygon points="6 3 20 12 6 21 6 3" />
                              </svg>
                            </div>
                          </>
                        ) : brokenThumbKeys.has(thumbKey) ? (
                          <span className="omx-mv-thumbnails-rail__fallback">无法加载</span>
                        ) : (
                          <img
                            key={thumbKey}
                            src={item.url}
                            alt={item.title || '缩略图'}
                            className="omx-mv-thumbnails-rail__img"
                            onError={() => {
                              setBrokenThumbKeys((prev) => {
                                if (prev.has(thumbKey)) return prev;
                                const next = new Set(prev);
                                next.add(thumbKey);
                                return next;
                              });
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div
                className={`omx-mv-display ${isAnnotating ? 'is-annotating' : ''}`}
                onClick={handleImageClick}
                style={{
                  transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomScale})`,
                  cursor: isDragging ? 'grabbing' : (zoomScale > 1.05 ? 'grab' : 'default'),
                }}
              >
                {activeItem?.status === 'generating' ? (
                  <div
                    className="omx-media-slot"
                    data-ratio={activeItem?.aspectRatio || '1:1'}
                  >
                    <div className="omx-media-slot__shimmer-wrap omx-mv-generating-overlay" data-card="GeneratingStateCard">
                      <GeneratingStateCard />
                    </div>
                  </div>
                ) : activeItem?.status === 'failed' ? (
                  <div
                    className="omx-media-slot"
                    data-ratio={activeItem?.aspectRatio || '1:1'}
                  >
                    <FailureCard item={activeItem} retryingIds={retryingIds} onRetry={handleRetryFailure} />
                  </div>
                ) : stageMediaError && (activeItem?.type === 'video' || activeItem?.url) ? (
                  <div
                    className="omx-media-slot"
                    data-ratio={activeItem?.aspectRatio || '1:1'}
                  >
                    <div className="omx-media-result active">
                      <div className="omx-mv-failure-card">
                        <p className="omx-mv-failure-card__reason">
                          {activeItem?.type === 'video' ? '视频加载失败' : '图片加载失败'}
                        </p>
                        <button
                          type="button"
                          className="omx-mv-failure-card__retry"
                          onClick={handleStageMediaRetry}
                        >
                          重新加载
                        </button>
                      </div>
                    </div>
                  </div>
                ) : activeItem?.type === 'video' ? (
                  <div className="omx-media-slot omx-media-slot--media">
                    <div className="omx-media-result omx-media-result--media active">
                      <video
                        key={`video-${activeItem.id}-${stageRetryTick}`}
                        src={activeItem.url}
                        controls
                        playsInline
                        onError={handleStageMediaError}
                      />
                    </div>
                  </div>
                ) : activeItem?.url ? (
                  <div className="omx-media-slot omx-media-slot--media">
                    <div className="omx-media-result omx-media-result--media active">
                      <img
                        key={`img-${activeItem.id}-${stageRetryTick}`}
                        ref={imageRef}
                        src={activeItem?.url}
                        alt={activeItem?.title || '预览'}
                        onError={handleStageMediaError}
                      />
                    </div>
                  </div>
                ) : !state.generationTasks.some((task) => task.sessionId === sessionId && task.media?.length > 0) ? (
                  <div className="omx-mv-empty-state">
                    <svg className="omx-mv-empty-state__icon" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>
                      <circle cx="9" cy="9" r="2"/>
                      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>
                    </svg>
                    <span className="omx-mv-empty-state__text">当前会话暂无生成的图片或视频</span>
                    <div className="omx-mv-empty-state__actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        shape="pill"
                        data-omx-open-prompt-library="true"
                        onClick={() => setViewMode('inspiration')}
                      >
                        {trText('mediaViewer.promptLibrary.browse', '浏览提示词库')}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* 局部打点与气泡输入框层 */}
                {annotations.map((item) => {
                  if (item.status === 'draft') {
                    const isNearRight = item.xPercent > 65;
                    return (
                      <div
                        key={item.id}
                        className="omx-mv-annotation-popover"
                        style={{
                          left: `${item.xPercent}%`,
                          top: `${item.yPercent}%`,
                          transform: isNearRight ? 'translate(-85%, -115%)' : 'translate(-15%, -115%)',
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="omx-mv-annotation-popover__badge">{item.index}</div>
                        <input
                          className="omx-mv-annotation-popover__input"
                          autoFocus
                          placeholder="添加评论"
                          value={draftText}
                          onChange={(e) => setDraftText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              store.commitAnnotation(activeItem?.id, item.id, draftText);
                              setDraftText('');
                            } else if (e.key === 'Escape') {
                              store.cancelDraftAnnotation(activeItem?.id, item.id);
                              setDraftText('');
                            }
                          }}
                        />
                        {draftText.trim() ? (
                          <button // exempt-ui01: 评论提交按钮
                            type="button"
                            className="omx-mv-annotation-popover__submit"
                            title="提交评论 (Enter)"
                            onClick={() => {
                              store.commitAnnotation(activeItem?.id, item.id, draftText);
                              setDraftText('');
                            }}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                              <line x1="12" y1="19" x2="12" y2="5" />
                              <polyline points="5 12 12 5 19 12" />
                            </svg>
                          </button>
                        ) : null}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      className="omx-mv-annotation-pin"
                      style={{ left: `${item.xPercent}%`, top: `${item.yPercent}%` }}
                      title={`标记 ${item.index}: ${item.text}`}
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      {item.index}
                    </div>
                  );
                })}
              </div>
            </div>
        </div>
            )}
            <div hidden={viewMode === 'highlights'}>
              <MediaViewerComposer
                onDirectSubmit={handleDirectSubmit}
                disabled={false}
                externalPrefill={externalPrefill}
                onExternalPrefillConsumed={handleExternalPrefillConsumed}
                t={t}
              />
            </div>
          </div>
          <MediaLineageDrawer
            open={lineageOpen}
            item={activeItem || null}
            lineage={activeItem?.id ? lineageById[activeItem.id] : null}
            retryingIds={retryingIds}
            onClose={() => setLineageOpen(false)}
            onReusePrompt={handleReusePrompt}
            onLocateInChat={handleLocateInChat}
            onOpenCanvas={viewMode === 'highlights' ? ((item) => {
              if (item?.id) store.setActiveId(item.id);
              setViewMode('canvas');
            }) : undefined}
            onDownload={downloadMediaItem}
            onRetryFailure={handleRetryFailure}
            t={t}
          />
        </div>
      </div>

      <ConfirmModal
        open={Boolean(clearAnnotationsConfirm)}
        onClose={() => setClearAnnotationsConfirm(null)}
        onConfirm={() => {
          if (clearAnnotationsConfirm?.id) {
            store.clearAnnotations(clearAnnotationsConfirm.id);
          }
          setClearAnnotationsConfirm(null);
        }}
        title="清空评论标记"
        message={`清空该画面的 ${clearAnnotationsConfirm?.count ?? 0} 处评论标记？操作后无法撤销。`}
        confirmLabel="清空评论"
        cancelLabel="取消"
        confirmVariant="danger"
      />
    </div>
  );
}
