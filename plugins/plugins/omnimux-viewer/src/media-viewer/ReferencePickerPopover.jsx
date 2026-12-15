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
  ensureReferenceTab,
  peekReferenceTab,
  subscribeReferenceAssets,
} from './reference-asset-cache.js';


/** 首次加载骨架卡数量：铺满两行可视格 */
const SKELETON_COUNT = 8;
const VARIANT_LABELS = { front: '正面', back: '背面', side: '侧面', left: '左侧', right: '右侧' };

async function fetchCloudReferences(query = '', signal) {
  const search = new URLSearchParams({
    limit: '24',
    usage: [...CREATIVE_USAGES, 'share'].join(','),
    ...(query ? { q: query } : {}),
  });
  const res = await fetch(`/omnimux/assets/cloud/search?${search}`, { signal });
  if (!res.ok) throw new Error('Unable to load public references');
  const data = await res.json();
  return (data.items || []).map(mapCloudAsset).filter((item) => item.url);
}

function formatDurationBadge(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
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
 * 加载完成前保留骨架底色，加载完成后约 200ms 淡入。
 */
function ReferenceAssetThumb({ url, square, mediaType = 'image', hasImageCover = true, durationSec }) {
  const [loadedUrl, setLoadedUrl] = useState('');
  const loaded = loadedUrl === url;
  const showVideoElement = mediaType === 'video' && !hasImageCover;
  const showAudioFallback = mediaType === 'audio' && !hasImageCover;
  const durationLabel = formatDurationBadge(durationSec);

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
      ) : showVideoElement ? (
        <video
          src={url}
          muted
          playsInline
          preload="metadata"
          ref={(video) => {
            if (video && video.readyState >= 2 && !loaded) setLoadedUrl(url);
          }}
          className={loaded ? 'is-loaded' : ''}
          onLoadedData={() => setLoadedUrl(url)}
        />
      ) : url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          ref={(img) => {
            if (img && img.complete && !loaded) setLoadedUrl(url);
          }}
          className={loaded ? 'is-loaded' : ''}
          onLoad={() => setLoadedUrl(url)}
        />
      ) : null}
      {mediaType === 'video' ? (
        <span className="omx-ref-picker-media-badge" aria-hidden="true">
          <svg width="8" height="8" viewBox="0 0 12 12" fill="currentColor">
            <polygon points="2,1 11,6 2,11" />
          </svg>
          {durationLabel ? <span>{durationLabel}</span> : null}
        </span>
      ) : null}
    </div>
  );
}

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
  const [, setCacheTick] = useState(0);
  const fileInputRef = useRef(null);
  const panelRef = useRef(null);
  const gridRef = useRef(null);
  const pendingBlobUrlRef = useRef(null);
  const pendingBlobUrlsRef = useRef(new Set());
  const selectingRef = useRef(false);
  const selectedEntriesRef = useRef([]);
  const uploadGenerationRef = useRef(0);
  const activeContextRef = useRef({ open, slotKey: targetSlot?.key || '' });
  activeContextRef.current = { open, slotKey: targetSlot?.key || '' };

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
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [activeTab]);

  // 动态加载对应分类的资产库真实数据
  const fetchTabAssets = async (tab) => {
    try {
      if (tab === 'local') {
        const res = await fetch('/omnimux/assets/state');
        if (res.ok) {
          const data = await res.json();
          const items = (data.assets || []).map(mapLocalAsset).filter((item) => item.url);
          return items;
        }
        return null;
      }
      if (tab === 'cloud') return await fetchCloudReferences();
      if (tab === 'product') {
        const res = await fetch('/omnimux/products/state');
        if (res.ok) {
          const data = await res.json();
          const items = (data.products || []).map(mapProductAsset).filter((item) => item.url);
          return items;
        }
        return null;
      }
      if (tab === 'generations') {
        const res = await fetch('/omnimux/assets/artifacts');
        if (res.ok) {
          const data = await res.json();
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
  const displayList = useMemo(() => {
    if (!targetSlot || rawList.length <= 1) return rawList;
    const compatible = [];
    const incompatible = [];
    for (const item of rawList) {
      if (isAssetCompatibleWithSlot(item, targetSlot)) compatible.push(item);
      else incompatible.push(item);
    }
    return incompatible.length > 0 && compatible.length > 0 ? [...compatible, ...incompatible] : rawList;
  }, [rawList, targetSlot]);
  const isSquareRatio = activeTab === 'local' || activeTab === 'generations';
  const contractSummary = useMemo(() => formatSlotFormatSummary(targetSlot), [targetSlot]);
  const selectedIndexByKey = useMemo(() => {
    const map = new Map();
    selectedEntries.forEach((entry, idx) => {
      map.set(entry.key, idx + 1);
    });
    return map;
  }, [selectedEntries]);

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
      onError?.(slotMax === Infinity ? '卡槽已满，无法再添加素材' : `最多添加 ${slotMax} 个`);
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
      onError?.('素材入槽失败，请重试');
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
      onError?.('素材入槽失败，请重试');
      console.warn?.('[ReferencePickerPopover] preset asset selection failed:', err);
    } finally {
      selectingRef.current = false;
    }
  };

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
            title="关闭面板 (Esc)"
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

        <div className="omx-ref-picker-grid" ref={gridRef}>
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
              : displayList.map((asset) => {
                  const selectionKey = `${activeTab}:${asset.id}`;
                  const selectedOrder = selectedIndexByKey.get(selectionKey);
                  const isSelected = Number.isFinite(selectedOrder);
                  const compatible = isAssetCompatibleWithSlot(asset, targetSlot);
                  const previewAsset = assetForSlot(asset, targetSlot?.type);
                  return (
                    <div
                      key={asset.id}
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
                        url={previewAsset.thumbUrl || (previewAsset.catalogRef && previewAsset.type === 'image' ? undefined : previewAsset.url)}
                        square={isSquareRatio}
                        mediaType={previewAsset.type || asset.type}
                        hasImageCover={previewAsset.hasImageCover ?? true}
                        durationSec={previewAsset.durationSec ?? asset.durationSec}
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
                })}

          {!showSkeleton && !isError && displayList.length === 0 && (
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
