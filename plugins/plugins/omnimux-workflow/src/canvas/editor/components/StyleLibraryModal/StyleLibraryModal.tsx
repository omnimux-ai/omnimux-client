/**
 * StyleLibraryModal — 1:1 LibTV Style Library layout built on CustomModal and backed by omnimux-assets.
 * Tabs: My Styles (`我的风格库`) | Official Styles (`官方风格库`) | Recent (`最近使用`).
 * Supports subcategory pills, search, pack filter, cloud-to-local save, detail preview, and direct apply.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Maximize2, RefreshCw, Search, Wand2, X } from 'lucide-react';
import { CustomModal } from '../../../ui/CustomModal.tsx';
import { getLocale, useT } from '../../../i18n';
import type { NodeStyleRef } from '../../../../shared/graph/styleContext.ts';
import {
  styleLibraryClient,
  toNodeStyleRef,
  type StyleCategoryOption,
  type StyleLibraryItem,
} from '../../../bridge/styleLibraryClient.ts';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer.ts';
import { readRecentStyles, recordRecentStyle } from '../../utils/styleRecentStore.ts';

type StyleTab = 'my' | 'official' | 'recent';

export interface StyleLibraryModalProps {
  open: boolean;
  activeStyleIds: string[];
  onSelect: (style: NodeStyleRef) => void;
  onClose: () => void;
  client?: typeof styleLibraryClient;
}

function StarGlyph({ filled }: { filled: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

function recentToLibraryItem(ref: NodeStyleRef): StyleLibraryItem {
  return {
    id: ref.id,
    source: ref.source,
    name: ref.name,
    promptText: ref.promptText,
    description: ref.promptText,
    coverUrl: ref.coverUrl ?? '',
    subCategory: ref.subCategory ?? '',
    subCategoryLabel: ref.subCategoryLabel ?? '',
    subCategories: ref.subCategory ? [ref.subCategory] : [],
    pack: ref.pack ?? '',
    tags: ref.tags ?? [],
    cloudSourceId: ref.source === 'cloud' ? ref.id : null,
    revision: ref.revision,
    variant: ref.variant,
    textFileId: null,
  };
}

function cloudStyleKey(item: StyleLibraryItem): string {
  const id = item.cloudSourceId || item.id;
  return item.revision ? `${id}:${item.revision}:${item.variant ?? ''}` : id;
}

export const StyleLibraryModal: React.FC<StyleLibraryModalProps> = ({
  open,
  activeStyleIds,
  onSelect,
  onClose,
  client = styleLibraryClient,
}) => {
  const t = useT();
  const locale = getLocale();
  const [tab, setTab] = useState<StyleTab>('official');
  const [categories, setCategories] = useState<StyleCategoryOption[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [selectedPack, setSelectedPack] = useState<string>('all');
  const [packMenuOpen, setPackMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [officialItems, setOfficialItems] = useState<StyleLibraryItem[]>([]);
  const [officialPage, setOfficialPage] = useState(0);
  const [officialHasMore, setOfficialHasMore] = useState(false);
  const [officialLoading, setOfficialLoading] = useState(false);
  const [officialError, setOfficialError] = useState<string | null>(null);

  const [myItems, setMyItems] = useState<StyleLibraryItem[]>([]);
  const [myLoading, setMyLoading] = useState(false);
  const [myError, setMyError] = useState<string | null>(null);

  const [recentItems, setRecentItems] = useState<StyleLibraryItem[]>([]);
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [saveFeedbackError, setSaveFeedbackError] = useState<string | null>(null);
  const [brokenCovers, setBrokenCovers] = useState<Set<string>>(() => new Set());
  const [detailItem, setDetailItem] = useState<StyleLibraryItem | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const packWrapRef = useRef<HTMLDivElement>(null);
  const packTriggerRef = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const requestEpochRef = useRef(0);

  const officialCatalog = useRef({ version: '', labels: new Map<string, string>() });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Reset transient overlays whenever modal closes or reopens cleanly.
  useEffect(() => {
    if (!open) {
      setPackMenuOpen(false);
      setDetailItem(null);
      setSaveFeedbackError(null);
      return;
    }
    setTab('official');
    setRecentItems(readRecentStyles().map(recentToLibraryItem));
  }, [open]);

  // Keep detail preview and pack menu ESC/outside-pointer strictly LIFO ahead of CustomModal.
  useCanvasDismissLayer({
    open: open && packMenuOpen,
    containsTarget: (node) => Boolean(packWrapRef.current?.contains(node)),
    onDismiss: () => setPackMenuOpen(false),
    returnFocusRef: packTriggerRef,
  });

  useCanvasDismissLayer({
    open: open && detailItem !== null,
    containsTarget: (node) => Boolean(detailRef.current?.contains(node)),
    dismissOnOutsidePointerDown: false,
    onDismiss: () => setDetailItem(null),
  });

  const refreshMyStyles = useCallback(async (q?: string, signal?: AbortSignal) => {
    setMyLoading(true);
    setMyError(null);
    const res = await client.listMyStyles({ q }, signal);
    if (signal?.aborted) return;
    setMyLoading(false);
    if (!res.ok) {
      setMyError(res.error ?? t('styleLib.loadError'));
      return;
    }
    setMyItems(res.items);
  }, [client, t]);

  // Load categories + initial saved library IDs on open so star badges reflect reality immediately.
  useEffect(() => {
    if (!open) return undefined;
    const ac = new AbortController();
    void refreshMyStyles(undefined, ac.signal);
    return () => ac.abort();
  }, [client, open, refreshMyStyles]);

  const loadOfficial = useCallback(async (pageToLoad: number, append: boolean, signal?: AbortSignal) => {
    const epoch = ++requestEpochRef.current;
    setOfficialLoading(true);
    setOfficialError(null);
    const obsolete = () => signal?.aborted || epoch !== requestEpochRef.current;
    const fetchPage = (page: number, category: string, catalog: typeof officialCatalog.current) => {
      const subCategory = category === 'all' ? undefined : category;
      const params = { subCategory, version: catalog.version, categoryLabels: catalog.labels };
      return debouncedQuery
        ? client.searchOfficialStyles({ ...params, q: debouncedQuery, limit: 60, offset: 0 }, signal)
        : client.listOfficialStyles({ ...params, page }, signal);
    };
    const refreshManifest = async () => {
      const res = await client.getStyleCategories(signal);
      if (!res.ok || obsolete()) return null;
      const labels = new Map(res.categories.map((cat) => [cat.id, locale === 'en' ? cat.labelEn : cat.label]));
      const catalog = { version: res.version ?? '', labels };
      setCategories(res.categories);
      officialCatalog.current = catalog;
      return catalog;
    };
    let catalog = append ? officialCatalog.current : await refreshManifest();
    if (obsolete()) return;
    if (!catalog) {
      setOfficialLoading(false);
      setOfficialError(t('styleLib.loadError'));
      return;
    }

    let res = await fetchPage(pageToLoad, activeCategory, catalog);
    if (res.versionConflict && !obsolete()) {
      append = false;
      catalog = await refreshManifest();
      if (catalog) {
        const category = catalog.labels.has(activeCategory) ? activeCategory : 'all';
        if (category !== activeCategory) {
          setActiveCategory(category);
          return;
        }
        res = await fetchPage(0, category, catalog);
      }
    }
    if (obsolete()) return;
    setOfficialLoading(false);
    if (!res.ok) {
      setOfficialError(res.versionConflict ? t('styleLib.loadError') : res.error ?? t('styleLib.loadError'));
      return;
    }
    setOfficialPage(res.page);
    setOfficialHasMore(res.hasMore);
    setOfficialItems((prev) => {
      if (!append) return res.items;
      const seen = new Set(prev.map((row) => row.id));
      return [...prev, ...res.items.filter((row) => !seen.has(row.id))];
    });
  }, [activeCategory, client, debouncedQuery, locale, t]);

  useEffect(() => {
    if (!open) return undefined;
    const ac = new AbortController();
    if (tab === 'official') {
      void loadOfficial(0, false, ac.signal);
    } else if (tab === 'my') {
      void refreshMyStyles(debouncedQuery || undefined, ac.signal);
    } else {
      setRecentItems(readRecentStyles().map(recentToLibraryItem));
    }
    return () => ac.abort();
  }, [open, tab, activeCategory, debouncedQuery, loadOfficial, refreshMyStyles]);

  const savedCloudIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of myItems) {
      if (item.cloudSourceId) set.add(cloudStyleKey(item));
    }
    return set;
  }, [myItems]);

  const availablePacks = useMemo(() => {
    const packs = new Set<string>();
    const pool = tab === 'official' ? officialItems : tab === 'my' ? myItems : recentItems;
    for (const item of pool) {
      if (item.pack) packs.add(item.pack);
    }
    return [...packs];
  }, [myItems, officialItems, recentItems, tab]);

  const effectivePack = selectedPack !== 'all' && availablePacks.includes(selectedPack) ? selectedPack : 'all';

  const visibleItems = useMemo(() => {
    let list: StyleLibraryItem[];
    if (tab === 'official') {
      list = officialItems;
    } else if (tab === 'my') {
      list = myItems;
    } else {
      const q = debouncedQuery.toLowerCase();
      list = q
        ? recentItems.filter((item) =>
            item.name.toLowerCase().includes(q)
            || item.promptText.toLowerCase().includes(q)
            || item.tags.some((tag) => tag.toLowerCase().includes(q)))
        : recentItems;
    }
    if (effectivePack !== 'all') {
      list = list.filter((item) => item.pack === effectivePack);
    }
    return list;
  }, [debouncedQuery, effectivePack, myItems, officialItems, recentItems, tab]);

  const resolvePromptText = useCallback(async (item: StyleLibraryItem): Promise<string> => {
    if (item.source === 'local' && !item.description && item.textFileId) {
      const fileText = await client.readLocalStyleText(item.id, item.textFileId);
      if (fileText) return fileText;
    }
    return item.promptText;
  }, [client]);

  const handleSelectItem = useCallback(async (item: StyleLibraryItem) => {
    if (selectingId) return;
    setSelectingId(item.id);
    try {
      setSaveFeedbackError(null);
      const promptText = item.source === 'cloud'
        ? await client.readOfficialStylePrompt(item)
        : await resolvePromptText(item);
      if (promptText === null) {
        setSaveFeedbackError(t('styleLib.applyFailed'));
        return;
      }
      const ref = toNodeStyleRef(item, promptText);
      recordRecentStyle(ref);
      setRecentItems(readRecentStyles().map(recentToLibraryItem));
      setDetailItem(null);
      onSelect(ref);
    } finally {
      setSelectingId(null);
    }
  }, [client, onSelect, resolvePromptText, selectingId, t]);

  const handleOpenDetail = useCallback(async (item: StyleLibraryItem, event?: React.MouseEvent) => {
    event?.stopPropagation();
    setDetailItem(item);
    if (item.source === 'local' && !item.description && item.textFileId) {
      const fileText = await client.readLocalStyleText(item.id, item.textFileId);
      if (fileText) {
        setDetailItem((curr) => (curr && curr.id === item.id ? { ...curr, promptText: fileText } : curr));
      }
    }
  }, [client]);

  const handleSaveCloud = useCallback(async (item: StyleLibraryItem, event?: React.MouseEvent) => {
    event?.stopPropagation();
    const key = cloudStyleKey(item);
    if (item.source !== 'cloud' || item.canSave === false || savedCloudIds.has(key) || savingIds.has(key)) return;
    setSaveFeedbackError(null);
    setSavingIds((prev) => new Set([...prev, key]));
    const res = await client.saveCloudStyleToLocal(item);
    setSavingIds((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    if (!res.ok) {
      setSaveFeedbackError(t('styleLib.saveFailed'));
      return;
    }
    await refreshMyStyles(tab === 'my' && debouncedQuery ? debouncedQuery : undefined);
  }, [client, debouncedQuery, refreshMyStyles, savedCloudIds, savingIds, t, tab]);

  const handleMarkCoverBroken = useCallback((id: string) => {
    setBrokenCovers((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const activeSet = useMemo(() => new Set(activeStyleIds), [activeStyleIds]);

  const headerTabs = (
    <div className="wf-style-modal__tabs" role="tablist" aria-label={t('styleLib.tabOfficial')}>
      {([
        ['my', t('styleLib.tabMy'), 'wf-style-tab-my'],
        ['official', t('styleLib.tabOfficial'), 'wf-style-tab-official'],
        ['recent', t('styleLib.tabRecent'), 'wf-style-tab-recent'],
      ] as const).map(([key, label, testId]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={tab === key}
          className={`wf-style-tab${tab === key ? ' wf-style-tab--active' : ''}`}
          data-testid={testId}
          onClick={() => {
            setTab(key);
            setSelectedPack('all');
            setDetailItem(null);
            setPackMenuOpen(false);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const isLoading = tab === 'official' ? officialLoading : tab === 'my' ? myLoading : false;
  const activeError = tab === 'official' ? officialError : tab === 'my' ? myError : null;
  const packLabel = effectivePack === 'all' ? t('styleLib.packAll') : effectivePack;

  return (
    <CustomModal
      open={open}
      onCancel={onClose}
      width="min(92vw, 1200px)"
      className="wf-style-modal"
      bodyClassName="wf-style-modal__body"
      title={headerTabs}
    >
      <div className="wf-style-modal__shell" data-testid="wf-style-modal">
        <div className="wf-style-toolbar">
          {tab === 'official' ? (
            <div className="wf-style-cats" role="group" aria-label={t('styleLib.tabOfficial')}>
              <button
                type="button"
                className="wf-style-cat"
                data-style-cat="all"
                aria-pressed={activeCategory === 'all'}
                onClick={() => setActiveCategory('all')}
              >
                {t('styleLib.catAll')}
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className="wf-style-cat"
                  data-style-cat={cat.id}
                  aria-pressed={activeCategory === cat.id}
                  onClick={() => setActiveCategory(cat.id)}
                >
                  {locale === 'en' ? cat.labelEn : cat.label}
                </button>
              ))}
            </div>
          ) : (
            <div />
          )}

          <div className="wf-style-tools">
            {searchOpen ? (
              <div className="wf-style-search-box">
                <Search size={13} className="wf-style-search-box__icon" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="wf-style-search-input"
                  data-testid="wf-style-search-input"
                  value={searchQuery}
                  placeholder={t('styleLib.searchPlaceholder')}
                  aria-label={t('styleLib.searchPlaceholder')}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="wf-style-search-clear"
                    data-testid="wf-style-search-clear"
                    aria-label={t('styleLib.searchClear')}
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : (
              <button
                type="button"
                className="wf-style-search-toggle"
                data-testid="wf-style-search-toggle"
                aria-label={t('styleLib.searchOpen')}
                title={t('styleLib.searchOpen')}
                onClick={() => {
                  setSearchOpen(true);
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                }}
              >
                <Search size={14} aria-hidden="true" />
              </button>
            )}

            <div ref={packWrapRef} className="wf-style-pack-wrap">
              <button
                ref={packTriggerRef}
                type="button"
                className="wf-style-pack-trigger"
                data-testid="wf-style-pack-filter"
                aria-haspopup="menu"
                aria-expanded={packMenuOpen}
                onClick={() => setPackMenuOpen((prev) => !prev)}
              >
                <span>{packLabel}</span>
                <ChevronDown size={13} aria-hidden="true" />
              </button>
              {packMenuOpen ? (
                <div className="wf-style-pack-menu" role="menu" data-testid="wf-style-pack-menu">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={effectivePack === 'all'}
                    className={`wf-style-pack-item${effectivePack === 'all' ? ' wf-style-pack-item--active' : ''}`}
                    data-style-pack="all"
                    onClick={() => {
                      setSelectedPack('all');
                      setPackMenuOpen(false);
                    }}
                  >
                    {t('styleLib.packAll')}
                  </button>
                  {availablePacks.map((pack) => (
                    <button
                      key={pack}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectivePack === pack}
                      className={`wf-style-pack-item${effectivePack === pack ? ' wf-style-pack-item--active' : ''}`}
                      data-style-pack={pack}
                      onClick={() => {
                        setSelectedPack(pack);
                        setPackMenuOpen(false);
                      }}
                    >
                      {pack}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {saveFeedbackError ? (
          <div className="wf-style-alert" role="alert" data-testid="wf-style-save-error">
            <span>{saveFeedbackError}</span>
            <button
              type="button"
              className="wf-style-alert__close"
              aria-label={t('styleLib.close')}
              onClick={() => setSaveFeedbackError(null)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="wf-style-scroll">
          {activeError ? (
            <div className="wf-style-empty" data-testid="wf-style-error">
              <p>{activeError}</p>
              <button
                type="button"
                className="wf-style-retry-btn"
                onClick={() => {
                  if (tab === 'official') void loadOfficial(0, false);
                  else if (tab === 'my') void refreshMyStyles(debouncedQuery || undefined);
                }}
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>{t('styleLib.retry')}</span>
              </button>
            </div>
          ) : isLoading && visibleItems.length === 0 ? (
            <div className="wf-style-grid" data-testid="wf-style-loading" aria-label={t('styleLib.loading')}>
              {Array.from({ length: 12 }, (_, idx) => (
                <div key={idx} className="wf-style-skeleton">
                  <div className="wf-style-skeleton__poster" />
                  <div className="wf-style-skeleton__line" />
                  <div className="wf-style-skeleton__sub" />
                </div>
              ))}
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="wf-style-empty" data-testid="wf-style-empty">
              <p>
                {tab === 'my'
                  ? t('styleLib.emptyMy')
                  : tab === 'recent'
                    ? t('styleLib.emptyRecent')
                    : t('styleLib.emptyOfficial')}
              </p>
              {tab !== 'official' ? (
                <button
                  type="button"
                  className="wf-style-retry-btn"
                  onClick={() => setTab('official')}
                >
                  <span>{t('styleLib.goOfficial')}</span>
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="wf-style-grid" data-testid="wf-style-grid">
                {visibleItems.map((item) => {
                  const isApplied = activeSet.has(item.id);
                  const isSaved = item.source === 'local' || savedCloudIds.has(cloudStyleKey(item));
                  const hasCover = Boolean(item.coverUrl) && !brokenCovers.has(cloudStyleKey(item));
                  const badgeText = item.source === 'local'
                    ? t('styleLib.localBadge')
                    : item.subCategoryLabel || item.subCategory;
                  const metaText = item.pack || item.subCategoryLabel || item.tags[0] || '';
                  return (
                    <div
                      key={item.id}
                      className={`wf-style-card${isApplied ? ' wf-style-card--active' : ''}`}
                      data-testid="wf-style-card"
                      data-style-id={item.id}
                      data-style-source={item.source}
                      data-style-sub={item.subCategory}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleSelectItem(item)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          void handleSelectItem(item);
                        }
                      }}
                    >
                      <div className="wf-style-card__poster">
                        {hasCover ? (
                          <img
                            className="wf-style-card__poster-img"
                            src={item.coverUrl}
                            alt={item.name}
                            loading="lazy"
                            onError={() => handleMarkCoverBroken(cloudStyleKey(item))}
                          />
                        ) : (
                          <div className="wf-style-card__fallback" data-testid="wf-style-fallback-cover">
                            <span className="wf-style-card__fallback-icon" aria-hidden="true">
                              <Wand2 size={18} />
                            </span>
                            <span className="wf-style-card__fallback-excerpt">{item.promptText}</span>
                          </div>
                        )}

                        {badgeText ? (
                          <span className="wf-style-card__badge">{badgeText}</span>
                        ) : null}

                        <button
                          type="button"
                          className="wf-style-card__star"
                          data-testid="wf-style-save-btn"
                          aria-pressed={isSaved}
                          aria-label={isSaved ? t('styleLib.saved') : t('styleLib.saveToMy')}
                          title={isSaved ? t('styleLib.saved') : t('styleLib.saveToMy')}
                          disabled={item.source === 'local' || item.canSave === false || savingIds.has(cloudStyleKey(item))}
                          onClick={(e) => void handleSaveCloud(item, e)}
                        >
                          <StarGlyph filled={isSaved} />
                        </button>

                        <button
                          type="button"
                          className="wf-style-card__expand"
                          data-testid="wf-style-expand-btn"
                          aria-label={t('styleLib.preview')}
                          title={t('styleLib.preview')}
                          onClick={(e) => void handleOpenDetail(item, e)}
                        >
                          <Maximize2 size={13} aria-hidden="true" />
                        </button>
                      </div>

                      <div className="wf-style-card__name-row">
                        <span className="wf-style-card__title" title={item.name}>{item.name}</span>
                        {isApplied ? (
                          <span className="wf-style-card__applied" data-testid="wf-style-applied-badge">
                            {t('styleLib.applied')}
                          </span>
                        ) : null}
                      </div>
                      {metaText ? (
                        <div className="wf-style-card__meta">{metaText}</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {tab === 'official' && !debouncedQuery && officialHasMore ? (
                <div className="wf-style-more-wrap">
                  <button
                    type="button"
                    className="wf-style-load-more"
                    data-testid="wf-style-load-more"
                    disabled={officialLoading}
                    onClick={() => void loadOfficial(officialPage + 1, true)}
                  >
                    {officialLoading ? t('styleLib.loading') : t('styleLib.loadMore')}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>

        {detailItem ? (
          <div
            ref={detailRef}
            className="wf-style-detail"
            data-testid="wf-style-detail-preview"
            onClick={(e) => {
              if (e.target === e.currentTarget) setDetailItem(null);
            }}
          >
            <div className="wf-style-detail__card">
              <div className="wf-style-detail__poster">
                {detailItem.coverUrl && !brokenCovers.has(cloudStyleKey(detailItem)) ? (
                  <img
                    className="wf-style-detail__poster-img"
                    src={detailItem.coverUrl}
                    alt={detailItem.name}
                    onError={() => handleMarkCoverBroken(cloudStyleKey(detailItem))}
                  />
                ) : (
                  <div className="wf-style-detail__fallback">
                    <Wand2 size={28} aria-hidden="true" />
                    <span>{detailItem.name}</span>
                  </div>
                )}
              </div>

              <div className="wf-style-detail__info">
                <div className="wf-style-detail__head">
                  <h3 className="wf-style-detail__title">{detailItem.name}</h3>
                  <button
                    type="button"
                    className="wf-modal-close"
                    data-testid="wf-style-detail-close"
                    aria-label={t('styleLib.detailClose')}
                    onClick={() => setDetailItem(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                <div className="wf-style-detail__chips">
                  {Array.from(
                    new Set(
                      [
                        detailItem.source === 'local' ? t('styleLib.localBadge') : detailItem.subCategoryLabel,
                        detailItem.pack,
                        ...detailItem.tags.slice(0, 4),
                      ]
                        .map((label) => (typeof label === 'string' ? label.trim() : ''))
                        .filter(Boolean),
                    ),
                  ).map((chip) => (
                    <span key={chip} className="wf-style-detail__chip">{chip}</span>
                  ))}
                </div>

                <div className="wf-style-detail__label">{t('styleLib.promptHeading')}</div>
                <div className="wf-style-detail__prompt" data-testid="wf-style-detail-prompt">
                  {detailItem.promptText}
                </div>

                <div className="wf-style-detail__actions">
                  {detailItem.source === 'cloud' ? (
                    <button
                      type="button"
                      className="wf-modal-btn wf-modal-btn--secondary wf-style-detail__save"
                      data-testid="wf-style-detail-save"
                      disabled={detailItem.canSave === false || savedCloudIds.has(cloudStyleKey(detailItem)) || savingIds.has(cloudStyleKey(detailItem))}
                      onClick={(e) => void handleSaveCloud(detailItem, e)}
                    >
                      <StarGlyph filled={savedCloudIds.has(cloudStyleKey(detailItem))} />
                      <span>{savedCloudIds.has(cloudStyleKey(detailItem)) ? t('styleLib.saved') : t('styleLib.saveToMy')}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="wf-modal-btn wf-modal-btn--primary wf-style-detail__apply"
                    data-testid="wf-style-detail-apply"
                    onClick={() => void handleSelectItem(detailItem)}
                  >
                    {t('styleLib.applyAction')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </CustomModal>
  );
};

export default StyleLibraryModal;
