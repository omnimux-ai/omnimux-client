import { cloudCatalogLabel } from './cloud-feed-helpers.js'
import { cloudSaveKey, isCloudAssetSaved } from './cloud-save-flight.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, EmptyState } from 'dsh-ui-kit'
import { ChevronRightIcon } from './icons.jsx'
import { activeDimensionCount, dimensionLabelOf, optionLabelOf } from './character-dimensions.js'
import { CLOUD_ALL_CATEGORY } from './cloud-feed-helpers.js'
import { useCloudAssetsFeed } from './use-cloud-assets-feed.js'
import { useGridColumns } from './use-grid-columns.js'
import { MasonryGrid } from './masonry-grid.jsx'
import { pageSizeFor } from './page-size.js'
import { CloudCategoryRow } from './CloudCategoryRow.jsx'
import { CloudAssetCard } from './CloudAssetCard.jsx'

export {
  HOVER_AUDITION_DELAY_MS,
  BARE_CLIP_FIRST_FRAME_SECONDS,
  BARE_CLIP_QUEUE_TIMEOUT_MS,
  CloudTileMedia,
  CloudAssetCard,
} from './CloudAssetCard.jsx'

/**
 * 缺省读面：没有控制器注入时（例如只渲染骨架的场合）两张卡都按「未保存」渲染。
 * 逐文件声明而不跨文件共享，避免在两个互相 import 的文件之间多出一个导出。
 */
const NO_IDS = new Set()

/** manifest 到达前的首屏占位分类行（消除空白闪屏）。 */
const INITIAL_SKELETON_ROWS = ['character', 'scene']

/**
 * 首次加载骨架卡张数随列数自适应（3 行，见 pageSizeFor），不再固定 12 张。
 */

/**
 * One dimension of the 角色 filter bar: a pill that opens its own option list.
 *
 * The pill reads as its own title until a value is picked, then as
 * `标题：值`, so a filtered tab says what it is filtered by without the list
 * being open. Every option carries the number of rows on it, counted by the
 * catalog rather than by the client, and 全部 leads the list as the way back out
 * of that one dimension.
 * @param {{
 *   t: (key: string) => string,
 *   dimension: any,
 *   value: string,
 *   onSelect: (value: string) => void,
 * }} props
 */
function CloudDimensionFilter(props) {
  const { t, dimension, value, onSelect } = props
  const [open, setOpen] = useState(false)
  const rootRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const label = dimensionLabelOf({ t, dimension, value })

  // One listener for the whole bar: a pointer landing anywhere outside this pill
  // closes it, which is what keeps two pills from being open at once without
  // lifting the open state into every parent.
  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      const node = rootRef.current
      if (node && !node.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => { document.removeEventListener('mousedown', onPointerDown) }
  }, [open])

  /** @param {string} next */
  const pick = (next) => {
    onSelect(next)
    setOpen(false)
  }

  /** @param {{ value: string, total: number }} option */
  const renderOption = (option) => (
    <Button
      key={option.value || 'all'}
      variant="ghost"
      size="xs"
      className="omnimux-assets-cloud-dimension-option"
      aria-pressed={option.value === value ? 'true' : 'false'}
      onClick={() => { pick(option.value) }}
    >
      <span className="omnimux-assets-cloud-dimension-option-label">
        {optionLabelOf({ t, dimension, value: option.value })}
      </span>
      <span className="omnimux-assets-cloud-count">{option.total}</span>
    </Button>
  )

  return (
    <div className="omnimux-assets-cloud-dimension" ref={rootRef}>
      <Button
        variant="ghost"
        size="sm"
        className="omnimux-assets-cloud-dimension-btn"
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        aria-pressed={value === '' ? 'false' : 'true'}
        aria-label={label}
        onClick={() => { setOpen((prev) => !prev) }}
      >
        <span className="omnimux-assets-cloud-dimension-label">{label}</span>
        <ChevronRightIcon size={12} className="omnimux-assets-cloud-dimension-caret" />
      </Button>
      {open ? (
        <div className="omnimux-assets-cloud-dimension-menu" role="listbox" aria-label={t(`dim.${dimension.id}`)}>
          {renderOption({ value: '', total: dimension.total })}
          {dimension.options.map((option) => renderOption(option))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The 角色 filter bar: eight dimension pills, plus the one control that clears
 * them all.
 *
 * It replaces the sub-category chip row for 角色 only, because that category's
 * shelves (女性 / 男性 / 生活居家 / 职场商务) were the first two axes of a job that
 * genuinely has eight. The bar is data-driven: it renders whatever the catalog's
 * `dimensions` table holds, in the order the scope key is built from, so a
 * catalog that publishes fewer dimensions simply shows fewer pills.
 * @param {{
 *   t: (key: string) => string,
 *   dimensions: any[],
 *   filters: Record<string, string>,
 *   active: number,
 *   onSelect: (dimensionId: string, value: string) => void,
 *   onReset: () => void,
 * }} props
 */
function CloudDimensionBar(props) {
  const { t, dimensions, filters, active, onSelect, onReset } = props
  if (dimensions.length === 0) return null

  return (
    <div className="omnimux-assets-cloud-dimensions" role="group" aria-label={t('dim.label')}>
      {dimensions.map((dimension) => (
        <CloudDimensionFilter
          key={dimension.id}
          t={t}
          dimension={dimension}
          value={filters[dimension.id] ?? ''}
          onSelect={(value) => { onSelect(dimension.id, value) }}
        />
      ))}
      {/* One reset control, and only while there is something to reset: an
          always-visible button that usually does nothing is noise. */}
      {active > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="omnimux-assets-cloud-dimension-reset"
          onClick={onReset}
        >
          {t('dim.reset')}
        </Button>
      ) : null}
    </div>
  )
}

/**
 * Category navigation with its optional second level.
 *
 * The second level belongs to the data: a category shows its sub-categories
 * whenever the feed reports them (声音, 素材), and 场景 and the empty 道具 report
 * none. The first chip is always a plain 全部 rather than a category-specific label,
 * so no category can inherit another one's wording. Both levels share one chip treatment: neutral until selected, then
 * inked with the label colour instead of a brand accent, so the tab row carries
 * no colour of its own in either theme.
 *
 * 角色 is the one category whose second level is the filter bar instead: its
 * eight professional dimensions replace the four shelves, which were only ever
 * two of those axes.
 * @param {{
 *   t: (key: string) => string,
 *   categories: any[],
 *   category: string,
 *   subCategory: string,
 *   tabs: any[],
 *   hasSecondLevel: boolean,
 *   characterFilters: { dimensions: any[], filters: Record<string, string>, active: number },
 *   onCategory: (id: string) => void,
 *   onSubCategory: (id: string) => void,
 *   onDimension: (dimensionId: string, value: string) => void,
 *   onResetDimensions: () => void,
 * }} props
 */
function CloudCategoryNav(props) {
  const {
    t, categories, category, subCategory, tabs, hasSecondLevel, characterFilters,
    onCategory, onSubCategory, onDimension, onResetDimensions,
  } = props
  const filterBarOwnsSecondLevel = characterFilters.dimensions.length > 0

  return (
    <div className="omnimux-assets-cloud-nav omx-stage-sticky">
      <div className="omnimux-assets-cloud-nav-row" role="group" aria-label={t('cloud.nav.label')}>
        {categories.map((row) => (
          <Button
            key={row.id}
            variant="ghost"
            size="sm"
            className="omnimux-assets-cloud-chip"
            aria-pressed={row.id === category ? 'true' : 'false'}
            onClick={() => onCategory(row.id)}
          >
            {cloudCatalogLabel(row, `cloud.category.${row.id}`, t)}
          </Button>
        ))}
      </div>
      <CloudDimensionBar
        t={t}
        dimensions={characterFilters.dimensions}
        filters={characterFilters.filters}
        active={characterFilters.active}
        onSelect={onDimension}
        onReset={onResetDimensions}
      />
      {hasSecondLevel && !filterBarOwnsSecondLevel ? (
        <div className="omnimux-assets-cloud-subnav" role="group" aria-label={t('cloud.subnav.label')}>
          {tabs.map((row) => (
            <Button
              key={row.id || 'all'}
              variant="ghost"
              size="xs"
              className="omnimux-assets-cloud-chip"
              aria-pressed={row.id === subCategory ? 'true' : 'false'}
              onClick={() => onSubCategory(row.id)}
            >
              {row.id === '' ? t('cloud.subnav.all') : cloudCatalogLabel(row, `cloud.subcategory.${row.id}`, t)}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Cloud source tab body: category navigation, a card grid with a fixed tile
 * ratio, and paging driven by a bottom sentinel.
 *
 * The save trio is injected by the stage's controller — read-only sets plus the
 * one callback — so the cards and the preview modal report the same saved state
 * for the same row. A caller that passes none of it simply gets no save entry.
 * @param {{
 *   t: (key: string) => string,
 *   open?: boolean,
 *   onPreview?: (asset: any) => void,
 *   query?: string,
 *   savedIds?: Set<string>,
 *   savingIds?: Set<string>,
 *   onSave?: (asset: any) => void,
 * }} props
 */
export function CloudAssetsView(props) {
  const { t, open = true, onPreview, savedIds = NO_IDS, savingIds = NO_IDS, onSave } = props
  const { saveProgressByKey = null, onCancelSave } = props
  const query = props.query ?? ''
  const sentinelRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  // 网格列数由容器宽度决定并封顶 5 列，写在容器的 data-columns 上（见 grid-columns.js）。
  const [gridRef, gridColumns] = useGridColumns()
  // 每批加载/展示条数按当前列数推导（3 行），随视口自适应，首屏更快（见 page-size.js）。
  const pageSize = pageSizeFor(gridColumns)
  const feed = useCloudAssetsFeed({ t, open, pageSize, query })
  const { loadMore, hasMore, loadingMore, items, audition } = feed

  // IntersectionObserver, not a scroll listener: paging costs one request per
  // page, and an observer fires once per crossing instead of per pixel.
  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !hasMore) return undefined
    if (typeof IntersectionObserver !== 'function') return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore()
    }, { rootMargin: '320px' })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [hasMore, loadMore])

  const onTogglePlay = useCallback((asset, explicit = false) => { audition.toggle(asset, explicit) }, [audition])
  // 打开详情前先停卡片试听，避免卡片与详情音频并行发声（Issue #3058 A6）。
  const handleOpenPreview = useCallback((asset) => {
    audition.stop()
    onPreview?.(asset)
  }, [audition, onPreview])
  const searchActive = feed.query.trim() !== ''
  const filtered = feed.characterFilters.active > 0
  const isAllCategory = feed.category === CLOUD_ALL_CATEGORY
  const showRowLayout = isAllCategory && !searchActive && !filtered

  const rowCategories = useMemo(() => {
    return feed.categories.filter((cat) => cat.id !== CLOUD_ALL_CATEGORY)
  }, [feed.categories])

  const emptyState = useMemo(() => {
    // A dimension combination that the catalog holds no rows for is the one
    // empty case the user caused themselves, so it is the one that names the
    // filter rather than the search.
    if (filtered) {
      return { title: t('dim.empty.title'), description: t('dim.empty.desc') }
    }
    if (searchActive) {
      return { title: t('cloud.empty.search'), description: t('cloud.empty.searchDesc') }
    }
    return { title: t('cloud.empty.title'), description: t('cloud.empty.desc') }
  }, [filtered, searchActive, t])

  // 封面只按视口加载（Issue #3875）：这里曾经把列表尾部的一整批封面无条件预解码，
  // 与 img loading="lazy" 的视口策略互相抵消——首屏还没画完，末尾十几张几兆的大图
  // 已经挤进网络管道。现在整批预取已删除，加载顺序完全交给浏览器按可见性决定。

  let body = null
  if (showRowLayout && rowCategories.length === 0 && feed.loading) {
    // manifest 到达前先铺 2 行首屏骨架，消除切入「公共 → 全部」时的空白闪屏。
    body = (
      <div
        className="omnimux-assets-cloud-scroll omnimux-assets-cloud-rows-scroll"
        data-skeleton="true"
        aria-busy="true"
        aria-label={t('cloud.loading')}
      >
        {INITIAL_SKELETON_ROWS.map((catId) => (
          <section key={catId} className="omnimux-assets-cloud-row-section" data-category={catId}>
            <div className="omnimux-assets-cloud-row-wrapper">
              <div className="omnimux-assets-cloud-row-cards">
                {Array.from({ length: 6 }, (_unused, index) => (
                  <div
                    key={`${catId}-skeleton-${index}`}
                    className="omnimux-assets-card omnimux-assets-cloud-card omnimux-assets-cloud-skeleton omnimux-assets-cloud-row-skeleton"
                  >
                    <div className="omnimux-assets-cloud-skeleton-thumb" />
                    <div className="omnimux-assets-cloud-skeleton-line" />
                  </div>
                ))}
              </div>
            </div>
          </section>
        ))}
      </div>
    )
  } else if (showRowLayout) {
    body = (
      <div className="omnimux-assets-cloud-scroll omnimux-assets-cloud-rows-scroll">
        {rowCategories.map((cat, index) => (
          <CloudCategoryRow
            key={`${feed.manifest?.version ?? ''}:${feed.shuffleSeed}:${cat.id}`}
            version={feed.manifest?.version}
            category={cat}
            rowIndex={index}
            eager={index < 2}
            open={open}
            t={t}
            onSelectCategory={feed.selectCategory}
            onTogglePlay={onTogglePlay}
            onPreview={handleOpenPreview}
            playingId={audition.playingId}
            suppressedIds={audition.suppressedIds}
            refreshKey={feed.refreshKey}
            shuffleSeed={feed.shuffleSeed}
            savedIds={savedIds}
            savingIds={savingIds}
            saveProgressByKey={saveProgressByKey}
            onSave={onSave}
            onCancelSave={onCancelSave}
          />
        ))}
      </div>
    )
  } else if (feed.loading) {
    // 首次加载铺骨架网格而不是一句「正在加载」：卡片位置先占住，数据到达时在原位
    // 换成真卡片，不做二次布局，观感上是从模糊到清晰而不是从空白到出现。
    body = (
      <div className="omnimux-assets-cloud-scroll">
        <MasonryGrid
          gridRef={gridRef}
          columns={gridColumns}
          items={Array.from({ length: pageSize }, (_unused, index) => ({ id: `skeleton-${index}` }))}
          className="omnimux-assets-grid omnimux-assets-cloud-grid"
          data-skeleton="true"
          aria-busy="true"
          aria-label={t('cloud.loading')}
          renderItem={(row) => (
            <div className="omnimux-assets-card omnimux-assets-cloud-skeleton" key={row.id}>
              <div className="omnimux-assets-cloud-skeleton-thumb" />
              <div className="omnimux-assets-cloud-skeleton-line" />
            </div>
          )}
        />
      </div>
    )
  } else if (items.length === 0) {
    body = <EmptyState title={emptyState.title} description={emptyState.description} />
  } else {
    body = (
      <div className="omnimux-assets-cloud-scroll">
        <MasonryGrid
          gridRef={gridRef}
          columns={gridColumns}
          items={items}
          className="omnimux-assets-grid omnimux-assets-cloud-grid"
          renderItem={(asset, rowIndex) => (
            <CloudAssetCard
              key={asset.id}
              asset={asset}
              t={t}
              priority={rowIndex < 2 ? 'high' : 'auto'}
              playing={audition.playingId === asset.id}
              autoplaySuppressed={audition.suppressedIds.has(asset.id)}
              onTogglePlay={onTogglePlay}
              onPreview={handleOpenPreview}
              saved={isCloudAssetSaved(savedIds, asset)}
              saving={savingIds.has(cloudSaveKey(asset))}
              saveProgress={saveProgressByKey?.[cloudSaveKey(asset)] ?? null}
              onSave={onSave}
              onCancelSave={onCancelSave}
            />
          )}
        />
        <div ref={sentinelRef} className="omnimux-assets-cloud-sentinel" aria-hidden="true" />
        {hasMore ? (
          <div className="omnimux-assets-cloud-more">
            <Button variant="ghost" size="sm" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? t('cloud.loadingMore') : t('cloud.loadMore')}
            </Button>
          </div>
        ) : (
          <p className="omnimux-assets-cloud-end">{t('cloud.end')}</p>
        )}
      </div>
    )
  }

  return (
    <div className="omnimux-assets-cloud">
      <CloudCategoryNav
        t={t}
        categories={feed.categories}
        category={feed.category}
        subCategory={feed.subCategory}
        tabs={feed.tabs.items}
        hasSecondLevel={feed.hasSecondLevel}
        characterFilters={feed.characterFilters}
        onCategory={feed.selectCategory}
        onSubCategory={feed.selectSubCategory}
        onDimension={feed.selectDimension}
        onResetDimensions={feed.resetDimensions}
      />
      {feed.error !== '' ? (
        <div className="omnimux-assets-error" role="status">
          {feed.error}{' '}
          <Button variant="ghost" size="sm" onClick={feed.refresh}>{t('cloud.catalog.retry')}</Button>
        </div>
      ) : null}
      {/* 官方试听失败一次核定提示：复用既有 notice 载体，不新造组件（Issue 3058） */}
      {audition.notice !== '' ? <p className="omnimux-assets-cloud-notice">{audition.notice}</p> : null}
      {body}
    </div>
  )
}
