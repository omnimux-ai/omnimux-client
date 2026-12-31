import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, ModalDialog } from 'dsh-ui-kit'
import { MediaPickerDialogBase } from 'dsh-ui-kit/picker-primitives'
import {
  ASSET_LIBRARY_CATEGORIES,
  CLOUD_ASSET_CATEGORIES,
  CLOUD_ASSET_PAGE_SIZE,
  collectLibraryTagPills,
  fetchAssetLibraryWithCategories,
  fetchCloudAssetLibrary,
  projectCloudMediaItems,
  projectLibraryMediaItems,
} from './publish-asset-library.js'

const CLOUD_SEARCH_DEBOUNCE_MS = 220

function buildCloudSubLabelMap(t) {
  return {
    female: t('pubCloudSubFemale'),
    male: t('pubCloudSubMale'),
    lifestyle: t('pubCloudSubLifestyle'),
    business: t('pubCloudSubBusiness'),
    city: t('pubCloudSubCity'),
    indoor: t('pubCloudSubIndoor'),
    leisure: t('pubCloudSubLeisure'),
    nature: t('pubCloudSubNature'),
    travel: t('pubCloudSubTravel'),
    workplace: t('pubCloudSubWorkplace'),
    'digital-3c': t('pubCloudSubDigital3c'),
    'beauty-care': t('pubCloudSubBeautyCare'),
    'food-drink': t('pubCloudSubFoodDrink'),
    'books-stationery': t('pubCloudSubBooksStationery'),
    instruments: t('pubCloudSubInstruments'),
    hook: t('pubCloudSubHook'),
    'green-screen': t('pubCloudSubGreenScreen'),
    'video-tone': t('pubCloudSubVideoTone'),
  }
}

/**
 * Reuses OmniMux's shared Asset Library modal structure (`MediaPickerDialogBase`)
 * with explicit Local (`/omnimux/assets/library`) and Cloud (`/omnimux/assets/cloud/search`) scopes.
 */
export function PublishAssetLibraryModal({
  open,
  mediaKind = 'image',
  purpose = 'media',
  initialLibraryScope = 'local',
  alreadyKeys = [],
  onClose,
  onConfirmItems,
  fetchAssets = fetchAssetLibraryWithCategories,
  fetchCloudAssets = fetchCloudAssetLibrary,
  t,
}) {
  const normalizedInitialScope = initialLibraryScope === 'cloud' ? 'cloud' : 'local'
  const [prevOpen, setPrevOpen] = useState(Boolean(open))
  const [libraryScope, setLibraryScope] = useState(normalizedInitialScope)
  const [activeTab, setActiveTab] = useState('all')
  const [activePill, setActivePill] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')

  const [localAssets, setLocalAssets] = useState([])
  const [localCategories, setLocalCategories] = useState([])
  const [cloudRows, setCloudRows] = useState([])
  const [cloudVersion, setCloudVersion] = useState('')
  const [catalogRetry, setCatalogRetry] = useState(0)
  const [cloudTotal, setCloudTotal] = useState(0)
  const [cloudFacets, setCloudFacets] = useState({ categories: [], subCategories: [] })
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const requestRevRef = useRef(0)
  const abortRef = useRef(null)

  if (Boolean(open) !== prevOpen) {
    setPrevOpen(Boolean(open))
    if (open) {
      setLibraryScope(normalizedInitialScope)
      setActiveTab('all')
      setActivePill('all')
      setSearchQuery('')
      setDebouncedSearchQuery('')
      setCloudRows([])
      setCloudTotal(0)
      setLoadError('')
      setLoading(true)
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (!open || libraryScope !== 'cloud') return undefined
    if (searchQuery === '') {
      setDebouncedSearchQuery('')
      return undefined
    }
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, CLOUD_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, libraryScope, searchQuery])

  useEffect(() => {
    if (!open) {
      requestRevRef.current += 1
      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
      }
      setLoading(false)
      setLoadingMore(false)
      return undefined
    }
    if (libraryScope !== 'local') return undefined

    const rev = requestRevRef.current + 1
    requestRevRef.current = rev
    setLoadError('')
    setLoading(true)
    Promise.resolve()
      .then(() => fetchAssets())
      .then((res) => {
        if (requestRevRef.current !== rev) return
        if (Array.isArray(res)) {
          setLocalAssets(res)
          setLocalCategories([])
        } else {
          setLocalAssets(Array.isArray(res?.assets) ? res.assets : [])
          setLocalCategories(Array.isArray(res?.categories) ? res.categories : [])
        }
      })
      .catch((err) => {
        if (requestRevRef.current === rev) {
          setLocalAssets([])
          setLocalCategories([])
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (requestRevRef.current === rev) {
          setLoading(false)
        }
      })
    return () => {
      if (requestRevRef.current === rev) {
        requestRevRef.current += 1
      }
    }
  }, [open, libraryScope, fetchAssets])

  useEffect(() => {
    if (!open || libraryScope !== 'cloud') return undefined

    if (abortRef.current) {
      abortRef.current.abort()
    }
    const ac = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ac

    const rev = requestRevRef.current + 1
    requestRevRef.current = rev
    setLoadError('')
    setLoadingMore(false)
    setLoading(true)

    Promise.resolve()
      .then(() => fetchCloudAssets({
        mediaKind,
        category: activeTab === 'all' ? '' : activeTab,
        subCategory: activeTab !== 'all' && activePill !== 'all' ? activePill : '',
        q: debouncedSearchQuery.trim(),
        limit: CLOUD_ASSET_PAGE_SIZE,
        offset: 0,
        ...(ac ? { signal: ac.signal } : {}),
      }))
      .then((res) => {
        if (requestRevRef.current !== rev || ac?.signal?.aborted) return
        setCloudRows(Array.isArray(res?.items) ? res.items : [])
        setCloudVersion(res?.version ?? '')
        setCloudTotal(Number(res?.total) || 0)
        setCloudFacets({
          categories: Array.isArray(res?.facets?.categories) ? res.facets.categories : [],
          subCategories: Array.isArray(res?.facets?.subCategories) ? res.facets.subCategories : [],
        })
      })
      .catch((err) => {
        if (ac?.signal?.aborted || err?.name === 'AbortError') return
        if (requestRevRef.current === rev) {
          setCloudRows([])
          setCloudTotal(0)
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (requestRevRef.current === rev && !ac?.signal?.aborted) {
          setLoading(false)
        }
      })

    return () => {
      if (ac) ac.abort()
      if (abortRef.current === ac) abortRef.current = null
      if (requestRevRef.current === rev) {
        requestRevRef.current += 1
      }
    }
  }, [open, libraryScope, mediaKind, activeTab, activePill, debouncedSearchQuery, fetchCloudAssets, catalogRetry])

  const handleScopeChange = useCallback((nextScope) => {
    const normalized = nextScope === 'cloud' ? 'cloud' : 'local'
    if (normalized === libraryScope) return
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    requestRevRef.current += 1
    setLibraryScope(normalized)
    setActiveTab('all')
    setActivePill('all')
    setSearchQuery('')
    setDebouncedSearchQuery('')
    setCloudRows([])
    setCloudTotal(0)
    setLoadError('')
    setLoading(true)
    setLoadingMore(false)
  }, [libraryScope])

  const handleTabChange = useCallback((nextTab) => {
    if (nextTab === activeTab) return
    setActiveTab(nextTab)
    setActivePill('all')
  }, [activeTab])

  const handleLoadMore = useCallback(() => {
    if (!open || libraryScope !== 'cloud' || loading || loadingMore || cloudRows.length >= cloudTotal) return
    const rev = requestRevRef.current
    const ac = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ac
    setLoadingMore(true)
    setLoadError('')

    Promise.resolve()
      .then(() => fetchCloudAssets({
        mediaKind,
        category: activeTab === 'all' ? '' : activeTab,
        subCategory: activeTab !== 'all' && activePill !== 'all' ? activePill : '',
        q: debouncedSearchQuery.trim(),
        limit: CLOUD_ASSET_PAGE_SIZE,
        offset: cloudRows.length,
        ...(cloudVersion ? { version: cloudVersion } : {}),
        ...(ac ? { signal: ac.signal } : {}),
      }))
      .then((res) => {
        if (requestRevRef.current !== rev || ac?.signal?.aborted) return
        const nextRows = Array.isArray(res?.items) ? res.items : []
        setCloudRows((prev) => {
          const seen = new Set(prev.map((r) => String(r?.id || '')))
          const merged = [...prev]
          for (const row of nextRows) {
            const key = String(row?.id || '')
            if (!key || seen.has(key)) continue
            seen.add(key)
            merged.push(row)
          }
          return merged
        })
        if (Number.isFinite(Number(res?.total))) {
          setCloudTotal(Number(res.total))
        }
      })
      .catch((err) => {
        if (ac?.signal?.aborted || err?.name === 'AbortError') return
        if (requestRevRef.current === rev) {
          if (err?.status === 409) {
            setCloudRows([])
            setCloudTotal(0)
            setCatalogRetry((n) => n + 1)
            return
          }
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (requestRevRef.current === rev && !ac?.signal?.aborted) {
          setLoadingMore(false)
        }
      })
  }, [open, libraryScope, loading, loadingMore, cloudRows.length, cloudTotal, cloudVersion, fetchCloudAssets, mediaKind, activeTab, activePill, debouncedSearchQuery])

  const categoryLabels = useMemo(() => {
    const base = {
      all: t('pubAssetCatAll'),
      character: t('pubAssetCatCharacter'),
      scene: t('pubAssetCatScene'),
      prop: t('pubAssetCatProp'),
      material: t('pubAssetCatMaterial'),
      style: libraryScope === 'cloud' ? t('pubAssetCatCloudStyle') : t('pubAssetCatStyle'),
      audio: t('pubAssetCatAudio'),
      costume: t('pubAssetCatCostume'),
      pose: t('pubAssetCatPose'),
      accessory: t('pubAssetCatAccessory'),
      furniture: t('pubAssetCatFurniture'),
      animal: t('pubAssetCatAnimal'),
      lighting: t('pubAssetCatLighting'),
      knowledge: t('pubAssetCatKnowledge'),
      custom: t('pubAssetCatCustom'),
    }
    const isEn = t('pubAssetCatAll') === 'All'
    for (const cat of localCategories) {
      if (cat?.id && cat.kind === 'custom') {
        base[cat.id] = cat.name || cat.zh || cat.id
      } else if (cat?.id && !Object.hasOwn(base, cat.id)) {
        base[cat.id] = isEn ? (cat.en || cat.zh || cat.id) : (cat.zh || cat.en || cat.id)
      }
    }
    return base
  }, [t, libraryScope, localCategories])

  const cloudSubLabels = useMemo(() => buildCloudSubLabelMap(t), [t])

  const tabs = useMemo(() => {
    if (libraryScope === 'cloud') {
      const catIds = cloudFacets.categories.length > 0
        ? cloudFacets.categories.map((c) => c.id).filter(Boolean)
        : CLOUD_ASSET_CATEGORIES
      return [
        { id: 'all', label: categoryLabels.all },
        ...catIds.map((id) => ({ id, label: (Object.hasOwn(categoryLabels, id) && categoryLabels[id]) || id })),
      ]
    }
    const localIds = localCategories.length > 0
      ? localCategories.map((c) => c.id).filter(Boolean)
      : ASSET_LIBRARY_CATEGORIES
    return [
      { id: 'all', label: categoryLabels.all },
      ...localIds.map((id) => ({ id, label: (Object.hasOwn(categoryLabels, id) && categoryLabels[id]) || id })),
    ]
  }, [libraryScope, cloudFacets.categories, localCategories, categoryLabels])

  const pills = useMemo(() => {
    if (libraryScope === 'cloud') {
      if (activeTab === 'all' || cloudFacets.subCategories.length === 0) return []
      return [
        { id: 'all', label: categoryLabels.all },
        ...cloudFacets.subCategories.map((sub) => ({
          id: sub.id,
          label: cloudSubLabels[sub.id] || sub.id,
        })),
      ]
    }
    return collectLibraryTagPills(localAssets, { mediaKind, allLabel: categoryLabels.all })
  }, [libraryScope, activeTab, cloudFacets.subCategories, cloudSubLabels, localAssets, mediaKind, categoryLabels.all])

  const items = useMemo(() => {
    if (libraryScope === 'cloud') {
      return projectCloudMediaItems(cloudRows, { mediaKind, categoryLabels, alreadyKeys })
    }
    return projectLibraryMediaItems(localAssets, { mediaKind, categoryLabels, alreadyKeys })
  }, [libraryScope, cloudRows, localAssets, mediaKind, categoryLabels, alreadyKeys])

  const multiple = purpose === 'media' && mediaKind === 'image'
  const title = purpose === 'cover'
    ? t('pubAssetLibraryCoverTitle')
    : mediaKind === 'video'
      ? t('pubAssetLibraryVideoTitle')
      : t('pubAssetLibraryImageTitle')

  const formatHint = mediaKind === 'video' ? t('pubDropHintVideo') : t('pubDropHintImage')
  const emptyFallback = libraryScope === 'cloud' ? t('pubAssetEmptyCloud') : t('pubAssetEmptyLocal')

  const headerLeading = (
    <div className="omnimux-social-asset-scope-wrap">
      <div
        className="omnimux-social-asset-scope-switch"
        role="group"
        aria-label={t('pubAssetScopeAria')}
        data-library-scope-switch="true"
      >
        <button /* exempt-ui01: 资产来源分段切换按钮 */
          type="button"
          className="omnimux-social-asset-scope-btn"
          data-library-scope="local"
          data-active={libraryScope === 'local' ? 'true' : 'false'}
          aria-pressed={libraryScope === 'local'}
          onClick={() => handleScopeChange('local')}
        >
          {t('pubAssetScopeLocal')}
        </button>
        <button /* exempt-ui01: 资产来源分段切换按钮 */
          type="button"
          className="omnimux-social-asset-scope-btn"
          data-library-scope="cloud"
          data-active={libraryScope === 'cloud' ? 'true' : 'false'}
          aria-pressed={libraryScope === 'cloud'}
          onClick={() => handleScopeChange('cloud')}
        >
          {t('pubAssetScopeCloud')}
        </button>
      </div>
      <span className="omnimux-social-asset-scope-divider" aria-hidden="true" />
    </div>
  )

  return (
    <MediaPickerDialogBase
      DialogComponent={ModalDialog}
      ButtonComponent={Button}
      open={open}
      onClose={onClose}
      title={title}
      headerLeading={headerLeading}
      tabs={tabs}
      defaultTab="all"
      activeTab={activeTab}
      onTabChange={handleTabChange}
      tabsAriaLabel={t('pubAssetLibraryTitle')}
      items={items}
      multiple={multiple}
      pills={pills}
      activePill={activePill}
      onPillChange={setActivePill}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      filterItemsLocally={libraryScope === 'local'}
      toolbarHint={loadError || formatHint}
      searchPlaceholder={t('pubAssetSearchPlaceholder')}
      searchAriaLabel={t('pubAssetSearchPlaceholder')}
      loading={loading}
      loadingText={t('pubAssetLoading')}
      emptyText={loadError || emptyFallback}
      emptySearchText={loadError || t('pubAssetEmptySearch')}
      loadError={loadError}
      hasMore={libraryScope === 'cloud' && cloudRows.length < cloudTotal}
      loadingMore={loadingMore}
      loadMoreLabel={t('pubAssetLoadMore')}
      loadingMoreLabel={t('pubAssetLoadingMore')}
      onLoadMore={handleLoadMore}
      showUploadCard={false}
      alreadyLabel={t('pubAssetAlreadyAdded')}
      missingLabel={t('pubAssetMissing')}
      closeLabel={t('close')}
      cancelLabel={t('cancel')}
      confirmLabel={t('pubAssetConfirm')}
      quickConfirmOnDoubleClick={!multiple}
      selectionMetaFormatter={({ selectedCount }) => (
        multiple
          ? t('pubAssetSelectedCount').replace('{n}', String(selectedCount))
          : (selectedCount > 0 ? t('pubAssetSelectedSingle') : t('pubAssetPickOneHint'))
      )}
      onConfirm={async (picked) => {
        await onConfirmItems?.(picked)
      }}
    />
  )
}
