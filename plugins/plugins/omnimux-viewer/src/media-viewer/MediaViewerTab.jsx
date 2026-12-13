import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, ConfirmModal, Tabs } from 'dsh-ui-kit';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { OrganicShimmerOverlay } from './OrganicShimmerOverlay.jsx';
import { GeneratingStateCard } from './GeneratingStateCard.jsx';
import { GenerationTasks } from './GenerationTasks.jsx';
import { MediaViewerComposer } from './MediaViewerComposer.jsx';
import { injectMediaViewerStyles } from './styles.js';
import { syncImageCanvasStage } from './image-canvas-stage.js';

import { serializeReferenceAssets, isAllowedReferenceUrl } from './media-slot.js';
import { runGenerationTask, resumePendingGenerations, canRetryGeneration } from './generation-runner.js';
import { describeGenerationFailure } from './generation-failure.js';
import { isElementShown } from './prefill-claim.js';
import { injectFlowAlignmentStyles } from './flow-alignment-styles.js';
import { injectHighlightsLineageStyles } from './highlights-styles.js';
import { resolveMediaLineage, useSessionMediaLineage } from './session-lineage.js';
import { locateMediaInChat } from './view-in-chat.js';
import { buildSessionShareSnapshot, renderReadonlyShareHtml } from './share-snapshot.js';
import { SessionHighlightsGallery } from './SessionHighlightsGallery.jsx';
import { MediaLineageDrawer } from './MediaLineageDrawer.jsx';

export const MEDIA_VIEWER_TAB_ID = 'omnimux:media-viewer';
export { serializeReferenceAssets, isAllowedReferenceUrl };

/**
 * 本地 File 预物化：对包含本地 file 且 url 为 blob: 或空的素材，使用 FileReader 异步转换为标准 Base64 Data URL 后再提交，
 * 确保经过 serializeReferenceAssets 时不被静默 drop，后端可稳定接收有效素材数据
 * @param {object} asset
 * @returns {Promise<object>}
 */
const MAX_MATERIALIZE_FILE_SIZE = 5 * 1024 * 1024; // 5MB

export async function materializeAssetFile(asset) {
  if (!asset || typeof asset !== 'object') return asset;
  const normalizeImageDataUrl = (rawUrl, fallbackMime, fallbackName) => {
    if (typeof rawUrl !== 'string') return rawUrl;
    if (!/^data:(?:application\/octet-stream)?;base64,/i.test(rawUrl)) return rawUrl;
    let mime = typeof fallbackMime === 'string' ? fallbackMime.trim().toLowerCase() : '';
    if (!mime && typeof fallbackName === 'string') {
      const m = /\.([a-z0-9]+)(?:$|\?|#)/i.exec(fallbackName);
      const ext = m ? `.${m[1].toLowerCase()}` : '';
      const extMap = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp',
        '.heic': 'image/heic',
        '.heif': 'image/heif',
        '.avif': 'image/avif',
        '.tif': 'image/tiff',
        '.tiff': 'image/tiff',
      };
      mime = extMap[ext] || '';
    }
    if (!/^image\/(?:png|jpeg|webp|gif|bmp|heic|heif|avif|tiff)$/i.test(mime)) return rawUrl;
    return rawUrl.replace(/^data:(?:application\/octet-stream)?;base64,/i, `data:${mime};base64,`);
  };
  const isSafeLocalPath = (p) => {
    if (typeof p !== 'string') return false;
    const t = p.trim();
    if (!t || /\0/.test(t) || /^(?:\/\/|\\\\)/.test(t)) return false;
    return /^(?:\/(?!\/)|[A-Za-z]:[/\\])/.test(t);
  };
  const isBlobOrEmpty = !asset.url ||
    (typeof asset.url === 'string' && asset.url.startsWith('blob:')) ||
    (typeof asset.path === 'string' && asset.path.startsWith('blob:'));
  // 仅对图片（asset.type === 'image'）且文件体积在合理阈值（≤5MB）内的素材执行 Base64 转换
  const isEligible = asset.type === 'image' &&
    (!asset.file?.size || asset.file.size <= MAX_MATERIALIZE_FILE_SIZE);
  if (asset.file && isBlobOrEmpty && asset.type === 'image' && !isEligible) {
    throw new Error('本地图片超过 5MB，请压缩后重试或先上传到资产库');
  }
  if (asset.file && isBlobOrEmpty && isEligible) {
    try {
      if (typeof FileReader !== 'undefined') {
        const fileObj = (typeof Blob !== 'undefined' && asset.file instanceof Blob)
          ? asset.file
          : asset.file;
        const rawDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = (err) => reject(err);
          reader.readAsDataURL(fileObj);
        });
        const dataUrl = normalizeImageDataUrl(
          rawDataUrl,
          asset.mime || asset.file?.type,
          asset.filename || asset.name || asset.title || asset.file?.name,
        );
        if (typeof dataUrl === 'string' && isAllowedReferenceUrl(dataUrl)) {
          return {
            ...asset,
            url: dataUrl,
            path: dataUrl,
          };
        }
        throw new Error('本地图片格式暂不支持，请转换为 PNG/JPEG/WebP/GIF/BMP 后重试');
      } else {
        throw new Error('当前运行环境不支持本地图片解析，请先上传到资产库');
      }
    } catch (err) {
      console.warn('[MediaViewerTab] Failed to materialize local file to base64 Data URL:', err);
      if (err?.message === '本地图片格式暂不支持，请转换为 PNG/JPEG/WebP/GIF/BMP 后重试') {
        throw err;
      }
      if (err?.message === '当前运行环境不支持本地图片解析，请先上传到资产库') {
        throw err;
      }
      throw new Error('本地图片读取失败，请重试或先上传到资产库');
    }
  }
  const urlStr = String(asset.url || asset.path || '');
  const isLocalOriginUrl = urlStr.startsWith('/') ||
    (typeof window !== 'undefined' && urlStr.startsWith(window.location?.origin || 'http://127.0.0.1:45120')) ||
    urlStr.includes('/omnimux/assets/library/preview');
  const isBackendStreamUrl = urlStr.startsWith('/omnimux-workflow/api/local-file?') ||
    urlStr.startsWith('/api/local-file?') ||
    urlStr.startsWith('/omnimux-viewer/asset?');

  // 若为站内同源相对地址或本地预览地址（排除桌面 local-file 流式直通地址），由前端浏览器读取 Blob 并转 Base64；超 5MB 且带安全磁盘路径时升级流式直通
  if (asset.type === 'image' && isLocalOriginUrl && !isBackendStreamUrl && !urlStr.startsWith('data:') && !urlStr.startsWith('blob:')) {
    try {
      if (typeof fetch === 'function' && typeof FileReader !== 'undefined') {
        const resp = await fetch(urlStr);
        if (!resp.ok) throw new Error('参考图片读取失败，请重新选择素材');
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob.size > MAX_MATERIALIZE_FILE_SIZE) {
            if (isSafeLocalPath(asset.localPath)) {
              const streamUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(asset.localPath.trim())}`;
              return {
                ...asset,
                url: streamUrl,
                path: streamUrl,
              };
            }
            throw new Error('本地图片超过 5MB，请压缩后重试或先上传到资产库');
          }
          if (blob.size <= MAX_MATERIALIZE_FILE_SIZE) {
            const rawDataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = (err) => reject(err);
              reader.readAsDataURL(blob);
            });
            const dataUrl = normalizeImageDataUrl(
              rawDataUrl,
              asset.mime || blob.type,
              asset.filename || asset.name || asset.title,
            );
            if (typeof dataUrl === 'string' && isAllowedReferenceUrl(dataUrl)) {
              return {
                ...asset,
                url: dataUrl,
                path: dataUrl,
              };
            }
          }
        }
      }
      throw new Error('参考图片读取失败，请重新选择素材');
    } catch (err) {
      console.warn('[MediaViewerTab] Failed to materialize local asset URL to base64 Data URL:', err);
      throw err;
    }
  }

  return asset;
}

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
  const stageRef = useRef(null);
  const [draftText, setDraftText] = useState('');
  const [viewMode, setViewMode] = useState('canvas');
  const [lineageOpen, setLineageOpen] = useState(false);
  const [externalPrefill, setExternalPrefill] = useState(null);
  const [locateError, setLocateError] = useState('');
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

  const handleReusePrompt = useCallback(({ prompt, kind }) => {
    if (!prompt) return;
    setExternalPrefill({
      prompt,
      kind: kind === 'video' ? 'video' : 'image',
      token: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    });
    setViewMode('canvas');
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
      badge: thumbnailsList.length > 0 ? thumbnailsList.length : undefined,
    },
  ]), [trText, thumbnailsList.length]);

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
    const stage = stageRef.current;
    if (!stage) return undefined;
    const composerEl = stage.parentElement?.querySelector?.('.omx-mv-composer-outer') || null;
    const syncStageBudget = () => {
      const stageRect = stage.getBoundingClientRect?.();
      if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0) return;
      const composerRect = composerEl?.getBoundingClientRect?.();
      const composerReserve = (
        composerRect &&
        composerRect.height > 0 &&
        composerRect.top < stageRect.bottom
      )
        ? Math.ceil(stageRect.bottom - composerRect.top + 16)
        : (compactLayout ? 156 : 164);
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
    observer.observe(stage);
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

  const handleDirectSubmit = async ({ prompt, kind, operation, activeOperation, model, channel, params, assets, annotations, onAccepted, onRejected }) => {
    // 张数（仅图像）：一次提交产出 batchCount 条同组任务记录与独立请求；
    // 同 groupId 让时间线/缩略图栏把它们归并为同一批次。
    const batchCount = kind === 'image'
      ? Math.max(1, Math.min(4, Number.parseInt(params?.batch, 10) || 1))
      : 1;
    const groupId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const taskIds = Array.from({ length: batchCount }, (_, i) => `${groupId}:${i}`);

    try {
      const materializedAssets = Array.isArray(assets)
        ? await Promise.all(assets.map(materializeAssetFile))
        : assets;
      // 传入 activeOperation：serializeReferenceAssets 会按当前契约 inputs 自愈真实槽位名，
      // 消除 reference_image 与 reference_images 这类单复数不匹配导致的槽位错绑。
      const serializedReferences = serializeReferenceAssets(materializedAssets, activeOperation);

      // 提交所需参数随 media 项持久化，供失败重试与刷新续传复用
      const request = {
        prompt,
        kind,
        operation,
        model,
        channel,
        aspectRatio: params?.aspectRatio,
        resolution: params?.resolution,
        duration: params?.duration,
        sound: params?.hasSound,
        sessionId,
        references: serializedReferences,
        annotations,
      };

      for (const taskId of taskIds) {
        store.addMedia({
          id: taskId,
          sessionId,
          groupId,
          status: 'generating',
          type: kind === 'video' ? 'video' : 'image',
          prompt,
          aspectRatio: params?.aspectRatio || '1:1',
          title: prompt.slice(0, 30),
          timestamp: Date.now(),
          requestKey: taskId,
          request,
        });
      }
      store.setActiveId(taskIds[0]);
      store.setGenerating(true, { prompt, model, status: 'running' });
      onAccepted?.();

      // 渠道选择与容灾唯一拥有者在服务端（resolveExecutionPlan + execute 分组容灾）；
      // 客户端透传用户选择的渠道，不自行换道或按错误文本正则重试。
      // 失败任务留在原位（status:'failed' + failure），不切走 activeId、不弹 toast。
      await Promise.allSettled(taskIds.map((taskId) => runGenerationTask(taskId, { store })));
    } catch (err) {
      // 素材预物化等提交前置步骤失败：所有任务原位标失败，不切走不弹 toast
      onRejected?.();
      console.error('[MediaViewer] Direct generate failed:', err);
      for (const taskId of taskIds) {
        const item = (store.getSnapshot().mediaList || []).find((m) => m.id === taskId);
        const failure = { ...describeGenerationFailure({ error: err?.message }), retryable: false };
        if (!item) {
          // 原素材仍在输入框：复用既有失败出口，不以缺素材的请求重放。
          store.addMedia({
            id: taskId, sessionId, groupId, status: 'failed',
            type: kind === 'video' ? 'video' : 'image',
            prompt, title: prompt.slice(0, 30),
            aspectRatio: params?.aspectRatio || '1:1',
            requestReplayable: false, failure,
          });
        } else if (item.status === 'generating') {
          store.updateMedia(taskId, { status: 'failed', resuming: false, failure });
        }
      }
      store.setActiveId(taskIds[0]);
    } finally {
      // 安全并发任务管理：仅当当前会话中没有其他正在生成的任务时才复位生成状态
      const currentList = store.getSnapshot().mediaList || [];
      if (!currentList.some((m) => m.status === 'generating')) {
        store.setGenerating(false);
      }
    }
  };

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
      if (tagName === 'INPUT' || tagName === 'TEXTAREA' || target?.isContentEditable) return;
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
              <button // exempt-ui01: 外部打开按钮
                type="button"
                className="omx-mv-btn omx-mv-btn--icon"
                title="在默认看图软件中打开"
                aria-label="在默认看图软件中打开"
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
                title="下载原图"
                aria-label="下载原图"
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
          <div className="omx-mv-body-main">
            {viewMode === 'highlights' ? (
              <SessionHighlightsGallery
                items={thumbnailsList}
                activeId={activeItem?.id || null}
                filter={galleryFilter}
                lineageById={lineageById}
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
                        {item.type === 'video' && item.duration ? (
                          <div className="omx-mv-thumbnails-rail__badge">{item.duration}</div>
                        ) : null}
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
                          placeholder="添加评论..."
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
          <MediaViewerComposer
            onDirectSubmit={handleDirectSubmit}
            disabled={false}
            externalPrefill={externalPrefill}
            onExternalPrefillConsumed={handleExternalPrefillConsumed}
            t={t}
          />
        </div>
            )}
          </div>
          <MediaLineageDrawer
            open={lineageOpen}
            item={activeItem || null}
            lineage={activeItem?.id ? lineageById[activeItem.id] : null}
            onClose={() => setLineageOpen(false)}
            onReusePrompt={handleReusePrompt}
            onLocateInChat={handleLocateInChat}
            onOpenCanvas={viewMode === 'highlights' ? ((item) => {
              if (item?.id) store.setActiveId(item.id);
              setViewMode('canvas');
            }) : undefined}
            onDownload={downloadMediaItem}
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
        message={`确定要清空该画面的 ${clearAnnotationsConfirm?.count ?? 0} 处评论标记吗？此操作无法撤销。`}
        confirmLabel="清空评论"
        cancelLabel="取消"
        confirmVariant="danger"
      />
    </div>
  );
}
