import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, SearchField } from 'dsh-ui-kit';
import { REFERENCE_TABS } from './reference-constants.js';
import { readDuration } from './MediaSlotGroup.jsx';
import {
  MAX_INLINE_IMAGE_BYTES,
  acceptForSlot,
  formatSlotFormatSummary,
  inferMimeType,
  resolveDesktopFilePath,
  sizeOf,
} from './media-slot.js';
import { CREATIVE_USAGES, assetForSlot, mapArtifactAsset, mapCloudAsset, mapLocalAsset, mapProductAsset, withCatalogVariant } from './picker-asset-mime.js';
import {
  REFERENCE_CACHE_UNCHANGED,
  ensureReferenceTab,
  getReferenceTabMeta,
  isReferenceThumbLoaded,
  markReferenceThumbLoaded,
  peekReferenceTab,
  setReferenceTabMeta,
  subscribeReferenceAssets,
} from './reference-asset-cache.js';
import { toPickerThumbUrl } from './picker-thumb-url.js';


/** 首次加载骨架卡数量：铺满两行可视格 */
const SKELETON_COUNT = 8;
const INITIAL_RENDER_BATCH = 24;
const RENDER_BATCH_STEP = 24;
const EAGER_THUMB_COUNT = 12;
const SCROLL_LOAD_THRESHOLD_PX = 220;
const MAX_CONCURRENT_VIDEO_LOADS = 2;
const VARIANT_LABELS = { front: '正面', back: '背面', side: '侧面', left: '左侧', right: '右侧' };

function createVideoLoadLimiter(maxConcurrent = MAX_CONCURRENT_VIDEO_LOADS) {
  let active = 0;
  const waiters = [];
  const releaseNext = () => {
    while (active < maxConcurrent && waiters.length > 0) {
      const grant = waiters.shift();
      if (grant) grant();
    }
  };
  return {
    acquire(onGrant) {
      let released = false;
      let granted = false;
      let cancelled = false;
      const grant = () => {
        if (cancelled || granted) return;
        granted = true;
        active += 1;
        onGrant();
      };
      if (active < maxConcurrent) {
        grant();
      } else {
        waiters.push(grant);
      }
      return () => {
        if (released) return;
        released = true;
        cancelled = true;
        if (granted) {
          active = Math.max(0, active - 1);
          releaseNext();
        } else {
          const idx = waiters.indexOf(grant);
          if (idx >= 0) waiters.splice(idx, 1);
        }
      };
    },
  };
}

async function fetchCloudReferences(query = '', signal) {
  const search = new URLSearchParams({
    limit: '24',
    usage: [...CREATIVE_USAGES].join(','),
    ...(query ? { q: query } : {}),
  });
  const res = await fetch(`/omnimux/assets/cloud/search?${search}`, { signal });
  if (!res.ok) throw new Error('Unable to load public references');
  const data = await res.json();
  return (data.items || []).map(mapCloudAsset).filter((item) => item.url);
}

function isAssetCompatibleWithSlot(asset, slot) {
  if (!slot || !asset) return true;
  const candidate = assetForSlot(asset, slot.type);
  const mime = inferMimeType(candidate);
  if (!mime) return false;
  const mediaKind = mime.split('/')[0];
  if (mediaKind !== slot.type) return false;
  if (Array.isArray(slot.allowedMimes) && slot.allowedMimes.length > 0 && !slot.allowedMimes.includes(mime)) {
    return false;
  }
  const sizeBytes = sizeOf(candidate);
  if (Number.isFinite(slot.maxSizeMb) && Number.isFinite(sizeBytes) && sizeBytes > slot.maxSizeMb * 1024 * 1024) {
    return false;
  }
  return true;
}

/**
 * 素材缩略图：图片与封面图走 img，无封面的视频走 video 首帧预览；
 * 加载完成前保留骨架底色，已解码 URL 重开时直接显示免闪烁。
 */
const ReferenceAssetThumb = React.memo(function ReferenceAssetThumb({
  url,
  square,
  mediaType = 'image',
  hasImageCover = true,
  active = true,
  eager = false,
  videoLimiter = null,
}) {
  const [loadedUrl, setLoadedUrl] = useState(() => (isReferenceThumbLoaded(url) ? url : ''));
  const [failedUrl, setFailedUrl] = useState('');
  const [videoPermitUrl, setVideoPermitUrl] = useState('');
  const imgRef = useRef(null);
  const videoRef = useRef(null);
  const videoReleaseRef = useRef(null);

  const showVideoElement = mediaType === 'video' && !hasImageCover;
  const showAudioFallback = mediaType === 'audio' && !hasImageCover;
  const isCached = isReferenceThumbLoaded(url);
  const loaded = Boolean(url) && (loadedUrl === url || isCached);
  const failed = Boolean(url) && failedUrl === url;

  useEffect(() => {
    if (!active || !url || showVideoElement || showAudioFallback) return;
    if (isReferenceThumbLoaded(url)) {
      if (loadedUrl !== url) setLoadedUrl(url);
      return;
    }
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      markReferenceThumbLoaded(url);
      setLoadedUrl(url);
    }
  }, [active, url, showVideoElement, showAudioFallback, loadedUrl]);

  useEffect(() => {
    if (!showVideoElement || !active || !url) {
      if (videoReleaseRef.current) {
        videoReleaseRef.current();
        videoReleaseRef.current = null;
      }
      return undefined;
    }
    if (!videoLimiter) {
      setVideoPermitUrl(url);
      return undefined;
    }
    const release = videoLimiter.acquire(() => {
      setVideoPermitUrl(url);
    });
    videoReleaseRef.current = release;
    return () => {
      release();
      if (videoReleaseRef.current === release) videoReleaseRef.current = null;
    };
  }, [showVideoElement, active, url, videoLimiter]);

  const releaseVideoSlot = useCallback(() => {
    if (videoReleaseRef.current) {
      videoReleaseRef.current();
      videoReleaseRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!showVideoElement || videoPermitUrl !== url) return;
    const video = videoRef.current;
    if (video && video.readyState >= 2) {
      markReferenceThumbLoaded(url);
      setLoadedUrl(url);
      releaseVideoSlot();
    }
  }, [showVideoElement, videoPermitUrl, url, releaseVideoSlot]);

  return (
    <div className={`omx-ref-picker-asset-thumb ${square ? 'is-ratio-square' : 'is-ratio-natural'}`}>
      {showAudioFallback ? (
        <span className="omx-ref-picker-audio-thumb" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        </span>
      ) : failed ? (
        <span className="omx-ref-picker-thumb-fallback" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="m21 15-5-5L5 21" />
          </svg>
        </span>
      ) : showVideoElement ? (
        active && url && videoPermitUrl === url ? (
          <video
            ref={videoRef}
            src={url}
            muted
            playsInline
            preload="metadata"
            className={loaded ? 'is-loaded' : ''}
            onLoadedData={() => {
              markReferenceThumbLoaded(url);
              setLoadedUrl(url);
              releaseVideoSlot();
            }}
            onError={() => {
              setFailedUrl(url);
              releaseVideoSlot();
            }}
          />
        ) : null
      ) : active && url ? (
        <img
          ref={imgRef}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          fetchPriority={eager ? 'high' : 'low'}
          className={loaded ? 'is-loaded' : ''}
          onLoad={() => {
            markReferenceThumbLoaded(url);
            setLoadedUrl(url);
          }}
          onError={() => setFailedUrl(url)}
        />
      ) : null}
    </div>
  );
});

const ReferenceAssetCard = React.memo(function ReferenceAssetCard({
  entry,
  square,
  selectedOrder,
  canMultiSelect,
  eager,
  observerRegistry,
  videoLimiter,
  onSelect: handlePresetSelect,
}) {
  const cardRef = useRef(null);
  const [inView, setInView] = useState(() => eager || typeof IntersectionObserver !== 'function');
  const shouldLoad = eager || inView;

  useEffect(() => {
    if (shouldLoad) return undefined;
    const node = cardRef.current;
    if (!node || !observerRegistry) return undefined;
    return observerRegistry.observe(node, () => {
      setInView(true);
    });
  }, [shouldLoad, observerRegistry]);

  const { asset, compatible, previewAsset, thumbUrl } = entry;
  const isSelected = Number.isFinite(selectedOrder);

  return (
    <div
      ref={cardRef}
      className={`omx-ref-picker-asset-card${isSelected ? ' is-selected' : ''}${compatible ? '' : ' is-incompatible'}`}
      role="button"
      tabIndex={0}
      aria-label={asset.title}
      title={asset.title}
      onClick={() => handlePresetSelect(asset)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handlePresetSelect(asset);
        }
      }}
    >
      <ReferenceAssetThumb
        url={thumbUrl}
        square={square}
        mediaType={previewAsset.type || asset.type}
        hasImageCover={previewAsset.hasImageCover ?? true}
        active={shouldLoad}
        eager={eager}
        videoLimiter={videoLimiter}
      />
      {canMultiSelect ? (
        <button // exempt-ui01: 卡片右上角多选勾选圆点
          type="button"
          className={`omx-ref-picker-check-btn${isSelected ? ' is-checked' : ''}`}
          aria-label={isSelected ? '取消选择' : '加入多选'}
          aria-pressed={isSelected}
          onClick={(e) => {
            e.stopPropagation();
            void handlePresetSelect(asset, true);
          }}
        >
          {isSelected ? selectedOrder : ''}
        </button>
      ) : null}
    </div>
  );
});

/**
 * 图 3「选择参考面板」
 * 位于输入框正上方 8px 弹出，包含 4 个 Tab（上传资产、AI 生成、数字人、商品）与「只看我的」，
 * 首格固定「从本地上传」并依据目标卡槽模型契约配置 accept 与多选，
 * 支持单点直入以及勾选多个资产批量添加到目标卡槽。
 */
export function ReferencePickerPopover({
  open = false,
  onClose,
  onSelectAsset,
  onSelectAssets,
  onValidateAsset,
  targetSlot,
  currentItems = [],
  onError,
}) {
  const [activeTab, setActiveTab] = useState('local');
  const [onlyMine, setOnlyMine] = useState(false);
  const [cloudQuery, setCloudQuery] = useState('');
  const [cloudSearch, setCloudSearch] = useState(null);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [variantAsset, setVariantAsset] = useState(null);
  const handleCloudQuery = useCallback((value) => {
    setCloudQuery(value);
    setVariantAsset(null);
  }, []);
  const [multiMode, setMultiMode] = useState(false);
  const [selectedEntries, setSelectedEntries] = useState([]);
  const [renderLimit, setRenderLimit] = useState(INITIAL_RENDER_BATCH);
  const [, setCacheTick] = useState(0);
  const fileInputRef = useRef(null);
  const panelRef = useRef(null);
  const gridRef = useRef(null);
  const pendingBlobUrlRef = useRef(null);
  const pendingBlobUrlsRef = useRef(new Set());
  const selectingRef = useRef(false);
  const selectedEntriesRef = useRef([]);
  const uploadGenerationRef = useRef(0);
  const handlePresetSelectRef = useRef(null);
  const onCardSelect = useCallback((asset, forMulti = false) => {
    void handlePresetSelectRef.current?.(asset, forMulti);
  }, []);
  const activeContextRef = useRef({ open, slotKey: targetSlot?.key || '' });
  activeContextRef.current = { open, slotKey: targetSlot?.key || '' };
  const videoLimiterRef = useRef(null);
  if (!videoLimiterRef.current) videoLimiterRef.current = createVideoLoadLimiter(MAX_CONCURRENT_VIDEO_LOADS);
  const observerCallbacksRef = useRef(new Map());
  const observerInstanceRef = useRef(null);
  const observerRootRef = useRef(null);
  const observerRegistryRef = useRef(null);
  if (!observerRegistryRef.current) {
    observerRegistryRef.current = {
      observe(node, callback) {
        if (!node || typeof IntersectionObserver !== 'function') {
          callback();
          return () => {};
        }
        observerCallbacksRef.current.set(node, callback);
        observerInstanceRef.current?.observe(node);
        return () => {
          observerCallbacksRef.current.delete(node);
          observerInstanceRef.current?.unobserve(node);
        };
      },
    };
  }

  const setSelectedEntriesSynced = (next) => {
    selectedEntriesRef.current = next;
    setSelectedEntries(next);
  };

  const currentCount = Array.isArray(currentItems) ? currentItems.length : 0;
  const slotMax = targetSlot?.max == null ? Infinity : targetSlot.max;
  const remaining = Number.isFinite(slotMax) ? Math.max(0, slotMax - currentCount) : Infinity;
  const canMultiSelect = remaining > 1;
  const isMultiSelecting = canMultiSelect && (multiMode || selectedEntries.length > 0);

  useEffect(() => {
    return () => {
      uploadGenerationRef.current += 1;
      if (pendingBlobUrlRef.current) {
        URL.revokeObjectURL(pendingBlobUrlRef.current);
        pendingBlobUrlRef.current = null;
      }
      for (const blobUrl of pendingBlobUrlsRef.current) {
        URL.revokeObjectURL(blobUrl);
      }
      pendingBlobUrlsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    uploadGenerationRef.current += 1;
    setSelectedEntriesSynced([]);
    setVariantAsset(null);
    if (!open) setCloudQuery('');
    if (!open || !canMultiSelect) {
      setMultiMode(false);
    }
  }, [open, targetSlot?.key, canMultiSelect]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      if (variantAsset) setVariantAsset(null);
      else onClose?.();
    };
    const handlePointerDown = (e) => {
      if (!panelRef.current || panelRef.current.contains(e.target)) return;
      onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open, onClose, variantAsset]);

  // 缓存数据变化时触发重渲染（数据未变的静默刷新不会通知）
  useEffect(() => subscribeReferenceAssets(() => {
    setCacheTick((t) => t + 1);
  }), []);

  // 切换 Tab 时网格滚动位置回到顶部；同一 Tab 的静默刷新不重置滚动
  useEffect(() => {
    setRenderLimit(INITIAL_RENDER_BATCH);
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [open, activeTab, cloudQuery]);

  useEffect(() => {
    if (!open || typeof IntersectionObserver !== 'function') return undefined;
    const root = gridRef.current;
    if (!root) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = observerCallbacksRef.current.get(entry.target);
          if (callback) {
            observerCallbacksRef.current.delete(entry.target);
            observer.unobserve(entry.target);
            callback();
          }
        }
      },
      { root, rootMargin: '90px 0px', threshold: 0.01 },
    );
    observerInstanceRef.current = observer;
    observerRootRef.current = root;
    for (const node of observerCallbacksRef.current.keys()) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
      if (observerInstanceRef.current === observer) {
        observerInstanceRef.current = null;
        observerRootRef.current = null;
      }
    };
  }, [open, activeTab]);

  // 动态加载对应分类的资产库真实数据（带版本号增量校验，未变更直接短路）
  const fetchTabAssets = async (tab) => {
    const meta = getReferenceTabMeta(tab);
    const hasCached = peekReferenceTab(tab).items !== null;
    try {
      if (tab === 'local') {
        const useRevs = hasCached && Number.isFinite(meta?.lrev) && Number.isFinite(meta?.arev);
        const url = useRevs
          ? `/omnimux/assets/state?lrev=${encodeURIComponent(meta.lrev)}&arev=${encodeURIComponent(meta.arev)}`
          : '/omnimux/assets/state';
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (useRevs && data.unchanged === true) return REFERENCE_CACHE_UNCHANGED;
          if (Number.isFinite(data.lrev) && Number.isFinite(data.arev)) {
            setReferenceTabMeta('local', { lrev: data.lrev, arev: data.arev });
          }
          const items = (data.assets || []).map(mapLocalAsset).filter((item) => item.url);
          return items;
        }
        return null;
      }
      if (tab === 'cloud') return await fetchCloudReferences();
      if (tab === 'product') {
        const usePrev = hasCached && Number.isFinite(meta?.prev);
        const url = usePrev
          ? `/omnimux/products/state?prev=${encodeURIComponent(meta.prev)}`
          : '/omnimux/products/state';
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (usePrev && data.unchanged === true) return REFERENCE_CACHE_UNCHANGED;
          if (Number.isFinite(data.revision)) {
            setReferenceTabMeta('product', { prev: data.revision });
          }
          const items = (data.products || []).map(mapProductAsset).filter((item) => item.url);
          return items;
        }
        return null;
      }
      if (tab === 'generations') {
        const useRevs = hasCached && Number.isFinite(meta?.arev) && Number.isFinite(meta?.lrev);
        const url = useRevs
          ? `/omnimux/assets/artifacts?arev=${encodeURIComponent(meta.arev)}&lrev=${encodeURIComponent(meta.lrev)}`
          : '/omnimux/assets/artifacts';
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (useRevs && data.unchanged === true) return REFERENCE_CACHE_UNCHANGED;
          if (Number.isFinite(data.arev) && Number.isFinite(data.lrev)) {
            setReferenceTabMeta('generations', { arev: data.arev, lrev: data.lrev });
          }
          const items = (data.artifacts || []).map(mapArtifactAsset).filter((item) => item.url);
          return items;
        }
        return null;
      }
      return null;
    } catch (err) {
      console.warn?.('[ReferencePickerPopover] loadData failed:', tab, err);
      return null;
    }
  };

  // 首次加载走 loading；已有缓存的 Tab 在后台静默刷新（stale-while-revalidate）
  useEffect(() => {
    if (!open) return undefined;
    ensureReferenceTab(activeTab, fetchTabAssets);
    return undefined;
  }, [open, activeTab]);

  const activeQuery = activeTab === 'cloud' ? cloudQuery.trim() : '';
  useEffect(() => {
    if (!open || !activeQuery) return undefined;
    const controller = new AbortController();
    setCloudSearch({ query: activeQuery, items: null, status: 'loading' });
    fetchCloudReferences(activeQuery, controller.signal).then((items) => {
      if (!controller.signal.aborted) setCloudSearch({ query: activeQuery, items, status: 'ready' });
    }).catch(() => {
      if (!controller.signal.aborted) setCloudSearch({ query: activeQuery, items: null, status: 'error' });
    });
    return () => controller.abort();
  }, [open, activeQuery, searchAttempt]);

  const tabSnapshot = activeQuery
    ? (cloudSearch?.query === activeQuery ? cloudSearch : { items: null, status: 'loading' })
    : peekReferenceTab(activeTab);
  const hasItems = tabSnapshot.items !== null && tabSnapshot.items !== undefined;
  const isError = !hasItems && tabSnapshot.status === 'error';
  const showSkeleton = !hasItems && !isError;
  const currentList = hasItems ? tabSnapshot.items : [];
  const showOnlyMineToggle = activeTab === 'product';
  const rawList = showOnlyMineToggle && onlyMine ? currentList.filter((item) => item.isMine ?? true) : currentList;
  const displayEntries = useMemo(() => {
    if (!open || rawList.length === 0) return [];
    const targetType = targetSlot?.type;
    const compatible = [];
    const incompatible = [];
    for (const asset of rawList) {
      const isCompatible = targetSlot ? isAssetCompatibleWithSlot(asset, targetSlot) : true;
      const previewAsset = assetForSlot(asset, targetType);
      const rawThumbUrl = previewAsset.thumbUrl || (previewAsset.catalogRef && previewAsset.type === 'image' ? undefined : previewAsset.url);
      const mediaType = previewAsset.type || asset.type;
      const hasImageCover = previewAsset.hasImageCover ?? true;
      const entry = {
        asset,
        selectionKey: `${activeTab}:${asset.id}`,
        compatible: isCompatible,
        previewAsset,
        thumbUrl: toPickerThumbUrl(rawThumbUrl, { mediaType, hasImageCover }),
      };
      if (isCompatible) compatible.push(entry);
      else incompatible.push(entry);
    }
    return [...compatible, ...incompatible];
  }, [open, rawList, targetSlot, activeTab]);
  const visibleEntries = useMemo(
    () => (displayEntries.length > renderLimit ? displayEntries.slice(0, renderLimit) : displayEntries),
    [displayEntries, renderLimit],
  );
  const isSquareRatio = activeTab === 'local' || activeTab === 'generations';
  const contractSummary = useMemo(() => (open ? formatSlotFormatSummary(targetSlot) : { formatsText: '', formatsTitle: '', sizeText: '', durationText: '' }), [open, targetSlot]);
  const selectedIndexByKey = useMemo(() => {
    const map = new Map();
    selectedEntries.forEach((entry, idx) => {
      map.set(entry.key, idx + 1);
    });
    return map;
  }, [selectedEntries]);

  const handleGridScroll = useCallback((event) => {
    const el = event.currentTarget;
    if (!el || renderLimit >= displayEntries.length) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_LOAD_THRESHOLD_PX) {
      setRenderLimit((prev) => Math.min(displayEntries.length, prev + RENDER_BATCH_STEP));
    }
  }, [renderLimit, displayEntries.length]);

  if (!open) return null;

  const revokeUrlSafe = (url) => {
    if (!url || !url.startsWith('blob:')) return;
    URL.revokeObjectURL(url);
    pendingBlobUrlsRef.current.delete(url);
    if (pendingBlobUrlRef.current === url) pendingBlobUrlRef.current = null;
  };

  const handleLocalUpload = async (e) => {
    if (selectingRef.current) return;
    selectingRef.current = true;
    const generation = ++uploadGenerationRef.current;
    const slotKeyAtStart = targetSlot?.key || '';
    const isStaleUpload = () => (
      uploadGenerationRef.current !== generation ||
      !activeContextRef.current.open ||
      activeContextRef.current.slotKey !== slotKeyAtStart
    );
    let blobUrl = null;
    let accepted = false;
    const batchBlobUrls = [];
    try {
      const files = e.target?.files;
      const pickedFiles = files ? Array.from(files).filter(Boolean) : [];
      if (pickedFiles.length === 1) {
        const file = pickedFiles[0];
        const inferred = inferMimeType({ file, name: file.name }) || file.type || '';
        const isVideo = inferred.startsWith('video/');
        const isAudio = inferred.startsWith('audio/');
        const mediaType = isVideo ? 'video' : (isAudio ? 'audio' : 'image');
        let duration;
        if (isVideo || isAudio) {
          duration = await readDuration(file);
          if (isStaleUpload()) return;
        }

        const desktopPath = (isVideo || isAudio || (mediaType === 'image' && (file.size || 0) > MAX_INLINE_IMAGE_BYTES))
          ? resolveDesktopFilePath(file)
          : '';
        let assetUrl;
        if (desktopPath) {
          assetUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(desktopPath)}`;
        } else {
          blobUrl = URL.createObjectURL(file);
          pendingBlobUrlRef.current = blobUrl;
          pendingBlobUrlsRef.current.add(blobUrl);
          assetUrl = blobUrl;
        }
        if (isStaleUpload()) {
          revokeUrlSafe(blobUrl);
          blobUrl = null;
          return;
        }

        const localId = `local_${Date.now()}`;
        const asset = {
          id: localId,
          name: file.name,
          title: file.name,
          url: assetUrl,
          ...(desktopPath ? { localPath: desktopPath, size: file.size, sizeBytes: file.size } : { file }),
          ...(inferred ? { mime: inferred } : {}),
          type: mediaType,
          duration: Number.isFinite(duration) ? duration : undefined,
          ...(Number.isFinite(duration) ? { durationSec: duration } : {}),
          isMine: true,
        };
        const result = onSelectAsset ? onSelectAsset(asset, targetSlot) : false;
        accepted = result instanceof Promise ? await result : result;
        if (accepted === true) {
          // 本地上传 Object URL 所有权完全移交给卡槽状态机托管，本地清除引用
          if (blobUrl) pendingBlobUrlsRef.current.delete(blobUrl);
          blobUrl = null;
          pendingBlobUrlRef.current = null;
          onClose?.();
        } else {
          // 明确拒绝或入槽失败时由本地释放
          revokeUrlSafe(blobUrl);
          blobUrl = null;
        }
      } else if (pickedFiles.length > 1) {
        const candidates = [];
        for (let idx = 0; idx < pickedFiles.length; idx += 1) {
          const file = pickedFiles[idx];
          const inferred = inferMimeType({ file, name: file.name }) || file.type || '';
          const isVideo = inferred.startsWith('video/');
          const isAudio = inferred.startsWith('audio/');
          const mediaType = isVideo ? 'video' : (isAudio ? 'audio' : 'image');
          let duration;
          if (isVideo || isAudio) {
            duration = await readDuration(file);
            if (isStaleUpload()) return;
          }

          const desktopPath = (isVideo || isAudio || (mediaType === 'image' && (file.size || 0) > MAX_INLINE_IMAGE_BYTES))
            ? resolveDesktopFilePath(file)
            : '';
          let itemBlobUrl = null;
          let assetUrl;
          if (desktopPath) {
            assetUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(desktopPath)}`;
          } else {
            itemBlobUrl = URL.createObjectURL(file);
            batchBlobUrls.push(itemBlobUrl);
            pendingBlobUrlsRef.current.add(itemBlobUrl);
            assetUrl = itemBlobUrl;
          }

          candidates.push({
            id: `local_${Date.now()}_${idx}`,
            name: file.name,
            title: file.name,
            url: assetUrl,
            ...(desktopPath ? { localPath: desktopPath, size: file.size, sizeBytes: file.size } : { file }),
            ...(inferred ? { mime: inferred } : {}),
            type: mediaType,
            duration: Number.isFinite(duration) ? duration : undefined,
            ...(Number.isFinite(duration) ? { durationSec: duration } : {}),
            isMine: true,
          });
        }
        if (isStaleUpload()) return;

        if (onSelectAssets) {
          const batchResult = await onSelectAssets(candidates, targetSlot);
          const acceptedUrls = new Set((batchResult?.acceptedItems || []).map((item) => item?.url));
          for (const url of batchBlobUrls) {
            if (acceptedUrls.has(url)) {
              pendingBlobUrlsRef.current.delete(url);
            } else {
              revokeUrlSafe(url);
            }
          }
          if ((batchResult?.acceptedCount ?? 0) > 0) {
            accepted = true;
            onClose?.();
          }
        } else {
          let acceptedCount = 0;
          for (const candidate of candidates) {
            const res = onSelectAsset ? onSelectAsset(candidate, targetSlot) : false;
            const itemAccepted = res instanceof Promise ? await res : res;
            if (itemAccepted === true) {
              pendingBlobUrlsRef.current.delete(candidate.url);
              acceptedCount += 1;
            } else {
              revokeUrlSafe(candidate.url);
            }
          }
          if (acceptedCount > 0) {
            accepted = true;
            onClose?.();
          }
        }
      }
    } catch (err) {
      if (blobUrl) {
        revokeUrlSafe(blobUrl);
        blobUrl = null;
      }
      for (const url of batchBlobUrls) revokeUrlSafe(url);
      onError?.('本地素材上传失败，请重试或选择其他文件');
      console.warn?.('[ReferencePickerPopover] handleLocalUpload failed:', err);
    } finally {
      selectingRef.current = false;
      if (accepted !== true && blobUrl) {
        revokeUrlSafe(blobUrl);
        blobUrl = null;
      }
      for (const url of [...pendingBlobUrlsRef.current]) {
        revokeUrlSafe(url);
      }
      if (e?.target) {
        e.target.value = '';
      }
    }
  };

  const toggleSelectedAsset = (asset, selectionKey, { enableMulti = false } = {}) => {
    const selected = assetForSlot(asset, targetSlot?.type);
    if (enableMulti && !multiMode) setMultiMode(true);
    const currentEntries = selectedEntriesRef.current;
    const existingIndex = currentEntries.findIndex((entry) => entry.key === selectionKey);
    if (existingIndex >= 0) {
      setSelectedEntriesSynced(currentEntries.filter((entry) => entry.key !== selectionKey));
      return;
    }
    const stagedAssets = currentEntries.map((entry) => entry.asset);
    if (onValidateAsset && onValidateAsset(selected, targetSlot, stagedAssets) !== true) {
      return;
    }
    if (Number.isFinite(remaining) && stagedAssets.length >= remaining) {
      onError?.(slotMax === Infinity ? '参考素材已满，无法再添加' : `最多添加 ${slotMax} 个`);
      return;
    }
    setSelectedEntriesSynced([...currentEntries, { key: selectionKey, asset: selected }]);
  };

  const handleCommitMultiSelect = async () => {
    const snapshot = selectedEntriesRef.current;
    if (selectingRef.current || snapshot.length === 0) return;
    selectingRef.current = true;
    try {
      const assetsToAdd = snapshot.map((entry) => entry.asset);
      if (onSelectAssets) {
        const result = await onSelectAssets(assetsToAdd, targetSlot);
        if ((result?.acceptedCount ?? 0) > 0) {
          setSelectedEntriesSynced([]);
          setMultiMode(false);
          onClose?.();
        }
      } else {
        let acceptedCount = 0;
        for (const item of assetsToAdd) {
          const result = onSelectAsset ? onSelectAsset(item, targetSlot) : false;
          const ok = result instanceof Promise ? await result : result;
          if (ok === true) acceptedCount += 1;
        }
        if (acceptedCount > 0) {
          setSelectedEntriesSynced([]);
          setMultiMode(false);
          onClose?.();
        }
      }
    } catch (err) {
      onError?.('添加素材失败，请重试');
      console.warn?.('[ReferencePickerPopover] preset asset selection failed:', err);
    } finally {
      selectingRef.current = false;
    }
  };

  const handlePresetSelect = async (asset, forMulti = false, variant) => {
    if (selectingRef.current) return;
    const selectionKey = `${activeTab}:${asset.id}`;
    const selected = selectedEntriesRef.current.some((entry) => entry.key === selectionKey);
    if (!variant && !selected && asset.variants?.length > 1 && isAssetCompatibleWithSlot(asset, targetSlot)) {
      setVariantAsset({ asset, forMulti });
      return;
    }
    if (variant) {
      setVariantAsset(null);
      asset = withCatalogVariant(asset, variant);
    }
    if (isMultiSelecting || forMulti) {
      toggleSelectedAsset(asset, selectionKey, { enableMulti: forMulti });
      return;
    }
    selectingRef.current = true;
    try {
      const selected = assetForSlot(asset, targetSlot?.type);
      const result = onSelectAsset ? onSelectAsset(selected, targetSlot) : false;
      const accepted = result instanceof Promise ? await result : result;
      if (accepted === true) {
        onClose?.();
      }
    } catch (err) {
      onError?.('添加素材失败，请重试');
      console.warn?.('[ReferencePickerPopover] preset asset selection failed:', err);
    } finally {
      selectingRef.current = false;
    }
  };
  handlePresetSelectRef.current = handlePresetSelect;

  return (
    <div className="omx-ref-picker-popover" ref={panelRef} role="dialog" aria-label="选择参考素材" tabIndex={-1}>
      {/* 顶栏：Tab 选项卡 + 右侧「只看我的」与关闭按钮 */}
      <div className="omx-ref-picker-header">
        <div className="omx-ref-picker-tabs" role="tablist">
          {REFERENCE_TABS.map((tab) => (
            <button // exempt-ui01: 浮层内的分类 Tab
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`omx-ref-picker-tab${activeTab === tab.id ? ' is-active' : ''}`}
              onClick={() => {
                setActiveTab(tab.id);
                setRenderLimit(INITIAL_RENDER_BATCH);
                setVariantAsset(null);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="omx-ref-picker-actions">
          {showOnlyMineToggle ? (
            <div className="omx-ref-picker-filter-mine">
              <span
                id="omx-ref-picker-filter-mine-label"
                className="omx-ref-picker-filter-text"
              >
                只看我的
              </span>
              <button // exempt-ui01: 极简开关组件
                type="button"
                role="switch"
                aria-checked={onlyMine}
                aria-labelledby="omx-ref-picker-filter-mine-label"
                className={`omx-ref-picker-switch${onlyMine ? ' is-checked' : ''}`}
                onClick={() => setOnlyMine(!onlyMine)}
              >
                <span className="omx-ref-picker-switch-thumb" />
              </button>
            </div>
          ) : null}

          <button // exempt-ui01: 浮层关闭按钮
            type="button"
            className="omx-ref-picker-close-btn"
            title="关闭 (Esc)"
            aria-label="关闭"
            onClick={onClose}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {activeTab === 'cloud' ? (
        <div className="omx-ref-picker-cloud-search">
          <SearchField
            placeholder="搜索公共素材"
            aria-label="搜索公共素材"
            defaultValue={cloudQuery}
            onValueChange={handleCloudQuery}
          />
        </div>
      ) : null}

      {variantAsset ? (
        <div className="omx-ref-picker-cloud-search" role="group" aria-label="选择素材视图">
          {variantAsset.asset.variants.map((variant) => (
            <Button
              key={variant.key}
              variant="outline"
              size="sm"
              onClick={() => void handlePresetSelect(variantAsset.asset, variantAsset.forMulti, variant)}
            >
              {VARIANT_LABELS[variant.angle || variant.key] || variant.label || variant.key}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setVariantAsset(null)}>取消</Button>
        </div>
      ) : null}

      {/* 内容区：本地 Tab 左侧固定「从本地上传」，右侧网格独立纵向滚动（两行可视高度） */}
      <div className="omx-ref-picker-body">
        {/* 左侧固定：从本地上传（仅本地 Tab 呈现，脱离网格不随其滚动） */}
        {activeTab === 'local' ? (
          <button // exempt-ui01: 上传素材触发卡片
            type="button"
            className="omx-ref-picker-upload-card"
            onClick={() => fileInputRef.current?.click()}
          >
            <div className="omx-ref-picker-upload-icon">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <span className="omx-ref-picker-upload-text">从本地上传</span>
          </button>
        ) : null}

        <div className="omx-ref-picker-grid" ref={gridRef} onScroll={handleGridScroll}>
          {/* 首次加载且无缓存：骨架卡铺满两行可视格 */}
          {showSkeleton
            ? Array.from({ length: SKELETON_COUNT }, (_, i) => (
              <div key={`skeleton-${i}`} className="omx-ref-picker-asset-card" aria-hidden="true">
                <div className="omx-ref-picker-asset-thumb is-skeleton" />
              </div>
            ))
            : isError
              ? (
                <div className="omx-ref-picker-empty-tip" role="alert">
                  <span>素材加载失败，请重试</span>
                  <button
                    type="button"
                    className="omx-ref-picker-retry-btn"
                    onClick={() => activeQuery ? setSearchAttempt((n) => n + 1) : ensureReferenceTab(activeTab, fetchTabAssets)}
                  >
                    重试
                  </button>
                </div>
              )
              : visibleEntries.map((entry, idx) => (
                  <ReferenceAssetCard
                    key={entry.selectionKey}
                    entry={entry}
                    square={isSquareRatio}
                    selectedOrder={selectedIndexByKey.get(entry.selectionKey)}
                    canMultiSelect={canMultiSelect}
                    eager={idx < EAGER_THUMB_COUNT}
                    observerRegistry={observerRegistryRef.current}
                    videoLimiter={videoLimiterRef.current}
                    onSelect={onCardSelect}
                  />
                ))}

          {!showSkeleton && !isError && displayEntries.length === 0 && (
            <div className="omx-ref-picker-empty-tip">
              {activeTab === 'local' ? '暂无本地素材，点击左侧上传' : '暂无可用素材'}
            </div>
          )}
        </div>
      </div>

      {/* 底栏：契约摘要与多选批量添加 */}
      {targetSlot ? (
        <div className="omx-ref-picker-footer">
          <div className="omx-ref-picker-contract-meta">
            <span className="omx-ref-picker-contract-chip" title={contractSummary.formatsTitle}>
              {contractSummary.formatsText}
            </span>
            {contractSummary.sizeText ? (
              <span className="omx-ref-picker-contract-chip">{contractSummary.sizeText}</span>
            ) : null}
            {contractSummary.durationText ? (
              <span className="omx-ref-picker-contract-chip">{contractSummary.durationText}</span>
            ) : null}
            {Number.isFinite(slotMax) ? (
              <span className="omx-ref-picker-contract-chip">{currentCount}/{slotMax}</span>
            ) : null}
          </div>

          {canMultiSelect ? (
            <div className="omx-ref-picker-footer-actions">
              {isMultiSelecting ? (
                <>
                  <span className="omx-ref-picker-selected-count">
                    {Number.isFinite(remaining) ? `已选 ${selectedEntries.length}/${remaining}` : `已选 ${selectedEntries.length}`}
                  </span>
                  <button // exempt-ui01: 清空或退出多选按钮
                    type="button"
                    className="omx-ref-picker-mode-btn"
                    onClick={() => {
                      if (selectedEntriesRef.current.length > 0) {
                        setSelectedEntriesSynced([]);
                      } else {
                        setMultiMode(false);
                      }
                    }}
                  >
                    {selectedEntries.length > 0 ? '清空' : '退出多选'}
                  </button>
                  <button // exempt-ui01: 批量确认添加按钮
                    type="button"
                    className="omx-ref-picker-confirm-btn"
                    disabled={selectedEntries.length === 0}
                    onClick={handleCommitMultiSelect}
                  >
                    {`添加 ${selectedEntries.length} 项`}
                  </button>
                </>
              ) : (
                <button // exempt-ui01: 切换资产库多选按钮
                  type="button"
                  className="omx-ref-picker-mode-btn"
                  onClick={() => setMultiMode(true)}
                >
                  多选
                </button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 隐藏的本地文件上传 input */}
      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        accept={acceptForSlot(targetSlot)}
        multiple={canMultiSelect}
        onChange={handleLocalUpload}
      />
    </div>
  );
}

export default ReferencePickerPopover;
