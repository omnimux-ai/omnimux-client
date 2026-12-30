import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, DropdownSelect, EmptyState } from 'dsh-ui-kit';
import {
  STYLE_OPTIONS,
  SUBJECT_OPTIONS,
  distributePromptMasonry,
  fetchPromptManifest,
  fetchPromptZonePage,
  filterPromptItems,
  interleavePromptItems,
  normalizePromptItem,
} from './prompt-catalog-model.js';
import { PromptPreviewModal } from './PromptPreviewModal.jsx';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

const SKELETON_RATIOS = ['3 / 4', '16 / 10', '1 / 1', '4 / 5', '9 / 16', '4 / 3'];
const VISIBLE_BATCH = 24;

export function PromptLibraryView({
  mediaFilter = 'all',
  zoneFilter: controlledZoneFilter,
  onZoneFilterChange,
  styleFilter: controlledStyleFilter,
  onStyleFilterChange,
  subjectFilter: controlledSubjectFilter,
  onSubjectFilterChange,
  searchQuery = '',
  compactLayout = false,
  onResetSearch,
  onMediaFilterChange,
  onUsePrompt,
  t,
}) {
  const scrollRef = useRef(null);
  const loadMoreAbortRef = useRef(null);
  const generationRef = useRef(0);
  const [containerWidth, setContainerWidth] = useState(1120);
  const [manifest, setManifest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  const [localZoneFilter, setLocalZoneFilter] = useState('all');
  const [localStyleFilter, setLocalStyleFilter] = useState('all');
  const [localSubjectFilter, setLocalSubjectFilter] = useState('all');

  const zoneFilter = controlledZoneFilter ?? localZoneFilter;
  const setZoneFilter = onZoneFilterChange ?? setLocalZoneFilter;
  const styleFilter = controlledStyleFilter ?? localStyleFilter;
  const setStyleFilter = onStyleFilterChange ?? setLocalStyleFilter;
  const subjectFilter = controlledSubjectFilter ?? localSubjectFilter;
  const setSubjectFilter = onSubjectFilterChange ?? setLocalSubjectFilter;

  const [zoneItemsMap, setZoneItemsMap] = useState({});
  const [zoneMetaMap, setZoneMetaMap] = useState({});
  const [loadingMore, setLoadingMore] = useState(false);
  const [visibleCount, setVisibleCount] = useState(VISIBLE_BATCH);
  const [brokenUrls, setBrokenUrls] = useState(() => new Set());
  const [previewItemId, setPreviewItemId] = useState('');

  const isEnglish = typeof t === 'function' && t('mediaViewer.filter.all') === 'All';

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return undefined;
    const sync = () => {
      const width = node.getBoundingClientRect?.().width;
      if (Number.isFinite(width) && width > 0) setContainerWidth(width);
    };
    sync();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    const gen = generationRef.current;
    if (loadMoreAbortRef.current) {
      loadMoreAbortRef.current.abort();
      loadMoreAbortRef.current = null;
    }
    const controller = new AbortController();
    let alive = true;
    async function load() {
      setLoading(true);
      setError('');
      setLoadMoreError('');
      setLoadingMore(false);
      if (reloadNonce > 0) {
        setBrokenUrls(new Set());
      }
      try {
        const nextManifest = await fetchPromptManifest({ signal: controller.signal, force: reloadNonce > 0 });
        if (!alive || generationRef.current !== gen) return;
        setManifest(nextManifest);
        const zones = Array.isArray(nextManifest.zones) ? nextManifest.zones : [];
        const pageResults = await Promise.allSettled(
          zones.map((zone) => fetchPromptZonePage(zone.id, 1, { signal: controller.signal, force: reloadNonce > 0 })),
        );
        if (!alive || generationRef.current !== gen) return;
        const nextItemsMap = {};
        const nextMetaMap = {};
        let succeeded = 0;
        zones.forEach((zone, idx) => {
          const result = pageResults[idx];
          if (result.status !== 'fulfilled') return;
          succeeded += 1;
          const rawItems = Array.isArray(result.value?.items) ? result.value.items : [];
          nextItemsMap[zone.id] = rawItems
            .map((raw) => normalizePromptItem(raw, { preferEnglish: isEnglish }))
            .filter(Boolean);
          nextMetaMap[zone.id] = {
            loadedPage: Number(result.value?.page) || 1,
            totalPages: Math.max(1, Number(result.value?.totalPages) || Number(zone.pages) || 1),
          };
        });
        if (zones.length > 0 && succeeded === 0) {
          throw new Error('no prompt catalog zones could be loaded');
        }
        setZoneItemsMap(nextItemsMap);
        setZoneMetaMap(nextMetaMap);
        setLoading(false);
      } catch (err) {
        if (!alive || controller.signal.aborted || generationRef.current !== gen) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }
    void load();
    return () => {
      alive = false;
      controller.abort();
      if (loadMoreAbortRef.current) {
        loadMoreAbortRef.current.abort();
        loadMoreAbortRef.current = null;
      }
    };
  }, [reloadNonce, isEnglish]);

  const visibleZones = useMemo(() => {
    const allZones = Array.isArray(manifest?.zones) ? manifest.zones : [];
    return allZones.filter((zone) => mediaFilter === 'all' || zone.mediaType === mediaFilter);
  }, [manifest, mediaFilter]);

  useEffect(() => {
    if (zoneFilter === 'all') return;
    if (!visibleZones.some((zone) => zone.id === zoneFilter)) {
      setZoneFilter('all');
    }
  }, [visibleZones, zoneFilter]);

  const allLoadedItems = useMemo(() => {
    const lists = visibleZones.map((zone) => zoneItemsMap[zone.id] || []);
    return interleavePromptItems(lists);
  }, [visibleZones, zoneItemsMap]);

  useEffect(() => {
    setVisibleCount(VISIBLE_BATCH);
    setPreviewItemId('');
    setLoadMoreError('');
  }, [mediaFilter, zoneFilter, styleFilter, subjectFilter, searchQuery]);

  const filteredItems = useMemo(() => filterPromptItems(allLoadedItems, {
    mediaType: mediaFilter,
    zone: zoneFilter,
    style: styleFilter,
    subject: subjectFilter,
    query: searchQuery,
  }), [allLoadedItems, mediaFilter, zoneFilter, styleFilter, subjectFilter, searchQuery]);

  const displayItems = useMemo(() => {
    if (zoneFilter !== 'all' || brokenUrls.size === 0) return filteredItems;
    const healthy = filteredItems.filter((item) => !brokenUrls.has(item.coverUrl));
    return healthy.length > 0 ? healthy : filteredItems;
  }, [filteredItems, zoneFilter, brokenUrls]);

  const visibleItems = useMemo(
    () => displayItems.slice(0, visibleCount),
    [displayItems, visibleCount],
  );

  const visibleIndexMap = useMemo(() => {
    const map = new Map();
    visibleItems.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [visibleItems]);

  const hasMore = useMemo(() => {
    const targets = zoneFilter === 'all'
      ? visibleZones
      : visibleZones.filter((zone) => zone.id === zoneFilter);
    return targets.some((zone) => {
      const meta = zoneMetaMap[zone.id];
      return meta && meta.loadedPage < meta.totalPages;
    });
  }, [visibleZones, zoneFilter, zoneMetaMap]);

  const showLoadMore = visibleCount < displayItems.length || hasMore;

  const previewIndex = useMemo(() => {
    if (!previewItemId) return -1;
    return visibleItems.findIndex((item) => item.id === previewItemId);
  }, [previewItemId, visibleItems]);

  const handlePreviewIndexChange = useCallback((nextIdx) => {
    const target = visibleItems[nextIdx];
    setPreviewItemId(target?.id || '');
  }, [visibleItems]);

  const handleLoadMore = useCallback(async () => {
    const nextVisible = visibleCount + VISIBLE_BATCH;
    setVisibleCount(nextVisible);
    setLoadMoreError('');
    if (loadingMore || !hasMore || nextVisible < displayItems.length) return;
    const targets = (zoneFilter === 'all' ? visibleZones : visibleZones.filter((zone) => zone.id === zoneFilter))
      .filter((zone) => {
        const meta = zoneMetaMap[zone.id];
        return meta && meta.loadedPage < meta.totalPages;
      })
      .slice(0, 3);
    if (targets.length === 0) return;
    const gen = generationRef.current;
    if (loadMoreAbortRef.current) loadMoreAbortRef.current.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMore(true);
    try {
      const results = await Promise.allSettled(
        targets.map((zone) => fetchPromptZonePage(
          zone.id,
          (zoneMetaMap[zone.id]?.loadedPage || 1) + 1,
          { signal: controller.signal, force: false },
        )),
      );
      if (controller.signal.aborted || generationRef.current !== gen) return;
      const fulfilledCount = results.filter((result) => result.status === 'fulfilled').length;
      if (fulfilledCount === 0) {
        setLoadMoreError(tr(t, 'mediaViewer.promptLibrary.loadFailed', '云端提示词库加载失败'));
        return;
      }
      setZoneItemsMap((prev) => {
        const next = { ...prev };
        targets.forEach((zone, idx) => {
          const result = results[idx];
          if (result.status !== 'fulfilled') return;
          const incoming = (result.value?.items || [])
            .map((raw) => normalizePromptItem(raw, { preferEnglish: isEnglish }))
            .filter(Boolean);
          const existing = prev[zone.id] || [];
          const seen = new Set(existing.map((item) => item.id));
          next[zone.id] = [...existing, ...incoming.filter((item) => !seen.has(item.id))];
        });
        return next;
      });
      setZoneMetaMap((prev) => {
        const next = { ...prev };
        targets.forEach((zone, idx) => {
          const result = results[idx];
          if (result.status !== 'fulfilled') return;
          const current = prev[zone.id] || { loadedPage: 1, totalPages: zone.pages || 1 };
          next[zone.id] = {
            loadedPage: Number(result.value?.page) || current.loadedPage + 1,
            totalPages: Math.max(current.totalPages, Number(result.value?.totalPages) || current.totalPages),
          };
        });
        return next;
      });
    } finally {
      if (loadMoreAbortRef.current === controller) loadMoreAbortRef.current = null;
      if (generationRef.current === gen) setLoadingMore(false);
    }
  }, [visibleCount, loadingMore, hasMore, displayItems.length, zoneFilter, visibleZones, zoneMetaMap, isEnglish, t]);

  const colCount = compactLayout ? 2 : (containerWidth >= 1060 ? 4 : (containerWidth >= 720 ? 3 : 2));
  const columns = useMemo(
    () => distributePromptMasonry(visibleItems, colCount),
    [visibleItems, colCount],
  );

  const styleOptions = useMemo(
    () => STYLE_OPTIONS.map((opt) => ({ value: opt.value, label: isEnglish ? opt.labelEn : opt.label })),
    [isEnglish],
  );
  const subjectOptions = useMemo(
    () => SUBJECT_OPTIONS.map((opt) => ({ value: opt.value, label: isEnglish ? opt.labelEn : opt.label })),
    [isEnglish],
  );

  const hasActiveFilter = mediaFilter !== 'all'
    || zoneFilter !== 'all'
    || styleFilter !== 'all'
    || subjectFilter !== 'all'
    || Boolean(String(searchQuery || '').trim());

  const handleResetFilters = useCallback(() => {
    setZoneFilter('all');
    setStyleFilter('all');
    setSubjectFilter('all');
    onMediaFilterChange?.('all');
    onResetSearch?.();
  }, [onMediaFilterChange, onResetSearch]);

  const handleImageError = useCallback((url) => {
    setBrokenUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  const handleUseAndClose = useCallback((item) => {
    setPreviewItemId('');
    onUsePrompt?.(item);
  }, [onUsePrompt]);

  const quickFillLabel = tr(t, 'mediaViewer.promptLibrary.quickFill', '填入输入框');
  const previewUnavailable = tr(t, 'mediaViewer.previewUnavailable', '预览不可用');

  return (
    <div className="omx-pl-root" data-omx-prompt-library="true">
      <div className="omx-pl-filter-bar">
        <div className="omx-pl-zone-scroll" role="group" aria-label={tr(t, 'mediaViewer.promptLibrary.previewLabel', '模型分区')}>
          <Button
            variant="tonal"
            size="xs"
            shape="pill"
            className={`omx-pl-zone-pill${zoneFilter === 'all' ? ' is-active' : ''}`}
            data-omx-zone-pill="all"
            aria-pressed={zoneFilter === 'all'}
            onClick={() => setZoneFilter('all')}
          >
            {tr(t, 'mediaViewer.filter.all', '全部')}
          </Button>
          {visibleZones.map((zone) => {
            const active = zoneFilter === zone.id;
            return (
              <Button
                key={zone.id}
                variant="tonal"
                size="xs"
                shape="pill"
                className={`omx-pl-zone-pill${active ? ' is-active' : ''}`}
                data-omx-zone-pill={zone.id}
                aria-pressed={active}
                onClick={() => setZoneFilter(zone.id)}
              >
                {zone.label}
              </Button>
            );
          })}
        </div>

        <div className="omx-pl-dropdowns">
          <DropdownSelect
            className="omx-pl-select"
            value={styleFilter === 'all' ? undefined : styleFilter}
            options={styleOptions}
            onChange={setStyleFilter}
            placeholder={tr(t, 'mediaViewer.promptLibrary.style', '风格')}
            aria-label={tr(t, 'mediaViewer.promptLibrary.style', '风格')}
            align="end"
          />
          <DropdownSelect
            className="omx-pl-select"
            value={subjectFilter === 'all' ? undefined : subjectFilter}
            options={subjectOptions}
            onChange={setSubjectFilter}
            placeholder={tr(t, 'mediaViewer.promptLibrary.subject', '题材')}
            aria-label={tr(t, 'mediaViewer.promptLibrary.subject', '题材')}
            align="end"
          />
          {hasActiveFilter ? (
            <Button
              variant="ghost"
              size="xs"
              shape="pill"
              data-omx-prompt-reset="true"
              onClick={handleResetFilters}
            >
              {tr(t, 'mediaViewer.promptLibrary.reset', '重置')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="omx-pl-scroll" ref={scrollRef}>
        {loading ? (
          <div
            className="omx-pl-masonry"
            aria-busy="true"
            aria-label={tr(t, 'mediaViewer.promptLibrary.loading', '正在加载提示词库')}
            data-omx-prompt-skeleton="true"
          >
            {Array.from({ length: colCount }, (_, colIdx) => (
              <div key={colIdx} className="omx-pl-col">
                {[0, 1, 2].map((rowIdx) => (
                  <div key={rowIdx} className="omx-pl-skeleton-card">
                    <div
                      className="omx-pl-skeleton"
                      style={{ '--omx-pl-aspect-ratio': SKELETON_RATIOS[(colIdx + rowIdx * 2) % SKELETON_RATIOS.length] }}
                    />
                    <div className="omx-pl-skeleton-line omx-pl-skeleton-line--long" />
                    <div className="omx-pl-skeleton-line omx-pl-skeleton-line--short" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="omx-pl-state" data-omx-prompt-error="true">
            <EmptyState
              compact
              title={tr(t, 'mediaViewer.promptLibrary.loadFailed', '云端提示词库加载失败')}
              description={tr(t, 'mediaViewer.promptLibrary.loadFailedDesc', '暂时无法连接云端目录，你仍可在下方输入框直接输入描述提交任务')}
              action={(
                <Button
                  variant="primary"
                  size="sm"
                  data-omx-prompt-retry="true"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  {tr(t, 'mediaViewer.promptLibrary.retry', '重试')}
                </Button>
              )}
            />
          </div>
        ) : displayItems.length === 0 ? (
          <div className="omx-pl-state" data-omx-prompt-empty="true">
            <EmptyState
              compact
              title={tr(t, 'mediaViewer.promptLibrary.empty', '暂无匹配的提示词')}
              description={tr(t, 'mediaViewer.promptLibrary.emptyDesc', '当前筛选条件下没有结果，可以调整条件或重置查看全部内容')}
              action={hasActiveFilter ? (
                <Button variant="secondary" size="sm" onClick={handleResetFilters}>
                  {tr(t, 'mediaViewer.promptLibrary.reset', '重置')}
                </Button>
              ) : null}
            />
          </div>
        ) : (
          <>
            <div className="omx-pl-masonry" data-col-count={colCount}>
              {columns.map((colItems, colIdx) => (
                <div key={colIdx} className="omx-pl-col">
                  {colItems.map((item) => {
                    const isBroken = brokenUrls.has(item.coverUrl);
                    const flatIndex = visibleIndexMap.get(item.id) ?? -1;
                    return (
                      <article
                        key={item.id}
                        className="omx-pl-card"
                        tabIndex={0}
                        data-omx-prompt-card={item.id}
                        aria-label={item.title}
                        onClick={() => setPreviewItemId(item.id)}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setPreviewItemId(item.id);
                          }
                        }}
                      >
                        <div className="omx-pl-card__media" style={{ '--omx-pl-aspect-ratio': item.aspectRatio }}>
                          {isBroken ? (
                            <div className="omx-pl-card__broken">{previewUnavailable}</div>
                          ) : (
                            <img
                              className="omx-pl-card__img"
                              src={item.coverUrl}
                              alt={item.title}
                              loading={flatIndex >= 0 && flatIndex < 8 ? 'eager' : 'lazy'}
                              referrerPolicy="no-referrer"
                              onError={() => handleImageError(item.coverUrl)}
                            />
                          )}
                          {item.mediaType === 'video' ? (
                            <span className="omx-pl-card__play" aria-hidden="true">
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                                <polygon points="6 3 20 12 6 21 6 3" />
                              </svg>
                            </span>
                          ) : null}
                          <div className="omx-pl-card__quick-wrap">
                            <Button
                              variant="primary"
                              size="xs"
                              shape="pill"
                              data-omx-prompt-quick-fill={item.id}
                              onClick={(event) => {
                                event.stopPropagation();
                                onUsePrompt?.(item);
                              }}
                            >
                              {quickFillLabel}
                            </Button>
                          </div>
                        </div>
                        <div className="omx-pl-card__meta">
                          <h3 className="omx-pl-card__title" title={item.title}>{item.title}</h3>
                          <span className="omx-pl-card__model">{item.modelLabel}</span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ))}
            </div>

            {showLoadMore ? (
              <div className="omx-pl-load-more">
                {loadMoreError ? (
                  <p className="omx-pl-load-more-error" role="alert" data-omx-prompt-load-more-error="true">
                    {loadMoreError}
                  </p>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  shape="pill"
                  loading={loadingMore}
                  disabled={loadingMore}
                  data-omx-prompt-load-more="true"
                  onClick={handleLoadMore}
                >
                  {tr(t, 'mediaViewer.promptLibrary.loadMore', '加载更多')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      <PromptPreviewModal
        items={visibleItems}
        index={previewIndex}
        onIndexChange={handlePreviewIndexChange}
        onClose={() => setPreviewItemId('')}
        onUsePrompt={handleUseAndClose}
        t={t}
      />
    </div>
  );
}
