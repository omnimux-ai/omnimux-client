import { cloudSaveKey, isCloudAssetSaved } from './cloud-save-flight.js'
import { permitsCloudAction } from './cloud-feed-helpers.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button, ConfirmModal, EmptyState, FilterBar, IconButton, InputField, ModalDialog, PageHeader, SearchField, Tabs } from 'dsh-ui-kit'
import { resolveInitialTabId } from 'dsh-ui-kit/tab-order'
import { ChatIcon, DotsIcon, GridIcon, ListIcon, PlusIcon } from './icons.jsx'
import { AddAssetDialog } from './AddAssetDialog.jsx'
import { DEFAULT_LOCAL_CATEGORIES, mergeLocalCategories, resolveCategoryLabel } from './local-categories.js'
import { prefetchCloudManifest, useCloudManifest } from './use-cloud-manifest.js'
import { AssetBrowse } from './AssetBrowse.jsx'
import { AssetGrid } from './AssetGrid.jsx'
import { AssetDetail } from './AssetDetail.jsx'
import { AssetPreviewModal } from './AssetPreviewModal.jsx'
import { isEditableTextPreview } from './asset-routing.js'
import { isRecipeAsset } from './recipe-batch-helpers.js'
import { RecipeBatchModal } from './RecipeBatchModal.jsx'
import { AssetTextEditorModal } from './text-editor/AssetTextEditorModal.jsx'
import { CloudAssetsView } from './CloudAssetsView.jsx'
import { cleanCloudDisplayText } from './cloud-feed-helpers.js'
import { cloudAssetToPreviewItem } from './cloud-preview.js'
import { useCloudSave } from './use-cloud-save.js'
import { computeEmptyState } from './feed-helpers.js'
import { addAssetToConversation } from './add-to-chat.js'
import { revealAssetEntry } from './api.js'
import { injectAssetsStyles } from './styles.js'
import { useAssetsFeed } from './use-assets-feed.js'
import { ProductCategoryNav } from './ProductCategoryNav.jsx'
import { ProductTab } from './ProductTab.jsx'
import { ProductFormPage, ProductTopicsPage } from 'omnimux-products/ui'
import { CreateProductMenu } from './CreateProductMenu.jsx'
import { GenerationsCategoryNav, GenerationsView } from './GenerationsView.jsx'
import { TrashView } from './TrashView.jsx'

const TRASH_FILTER_KEY = '__trash__'
const ASSETS_TAB_ORDER_STORAGE_KEY = 'omnimux-assets:tab-order'
const ASSETS_PRIMARY_TAB_IDS = ['local', 'cloud', 'product', 'generations']

const TAB_ID = 'omnimux-assets:library'
export const CLOUD_ASSETS_ORIGIN = 'https://assets.omnimux.ai'
export const CLOUD_FILES_ORIGIN = 'https://files.omnimux.ai'
const CLOUD_PRECONNECT_ORIGINS = [CLOUD_ASSETS_ORIGIN, CLOUD_FILES_ORIGIN]

/**
 * 幂等注入公网资源 CDN 预连接标签，将 220-580ms 冷 TLS 握手前置到打开资产页时。
 * 图片与视频标签均为非 CORS 请求，因此不设置 crossOrigin 以免预热隔离连接池；
 * files.omnimux.ai 用于云端目录返回的缩略图直链与模板精选资源。
 * @param {Document | undefined} [targetDoc]
 */
export const ensureCloudPreconnect = (targetDoc) => {
  const doc = targetDoc ?? (typeof document !== 'undefined' ? document : undefined)
  if (!doc || !doc.head) return
  for (const origin of CLOUD_PRECONNECT_ORIGINS) {
    if (!doc.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) {
      const preconnect = doc.createElement('link')
      preconnect.rel = 'preconnect'
      preconnect.href = origin
      doc.head.appendChild(preconnect)
    }
    if (!doc.head.querySelector(`link[rel="dns-prefetch"][href="${origin}"]`)) {
      const dns = doc.createElement('link')
      dns.rel = 'dns-prefetch'
      dns.href = origin
      doc.head.appendChild(dns)
    }
  }
}

function AssetsHeader(props) {
  const { t, inert } = props

  return (
    <PageHeader
      title={t('stage.title')}
      inert={inert}
    />
  )
}

function AssetsActionRow(props) {
  const { t, feed, sourceTab, inert, onOpenCreateProduct, onOpenProductConversation, onOpenImageGeneration } = props
  if (sourceTab === 'generations') {
    return (
      <div className="omnimux-assets-action-row">
        <Button variant="primary" leadingIcon={<PlusIcon />} onClick={onOpenImageGeneration}>
          {t('generations.createButton') || '去生成'}
        </Button>
      </div>
    )
  }
  if (sourceTab === 'cloud') {
    return null
  }
  if (sourceTab === 'local' && feed.filterType === TRASH_FILTER_KEY) {
    return null
  }
  const onAdd = () => {
    feed.setCreating(feed.filterType || 'character')
    feed.setFormError('')
  }

  return (
    <div className="omnimux-assets-action-row" inert={inert}>
      {sourceTab === 'product' ? (
        <>
          <CreateProductMenu t={t} onSelect={onOpenCreateProduct} label={t('product.create')} />
          <Button
            variant="secondary"
            leadingIcon={<ChatIcon />}
            onClick={onOpenProductConversation}
          >
            {t('product.chatButton') || '加入对话'}
          </Button>
        </>
      ) : (
        <Button variant="primary" leadingIcon={<PlusIcon />} onClick={onAdd}>
          {t('add.button')}
        </Button>
      )}
    </div>
  )
}

function CustomCategoryDialog(props) {
  const { open, mode, initialName = '', busy = false, error = '', t, onClose, onSubmit } = props
  const [name, setName] = useState(initialName)
  const inputRef = useRef(null)
  useEffect(() => {
    if (!open) return
    setName(initialName)
    inputRef.current?.focus()
  }, [open, initialName])
  if (!open) return null
  const isRename = mode === 'rename'
  const canSubmit = name.trim() !== '' && !busy
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t(isRename ? 'customCategory.renameTitle' : 'customCategory.createTitle')}
      closeLabel={t('stage.close')}
      size="sm"
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('customCategory.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canSubmit}
            loading={busy}
            onClick={() => { void onSubmit(name.trim()) }}
          >
            {t(isRename ? 'customCategory.renameConfirm' : 'customCategory.createConfirm')}
          </Button>
        </>
      )}
    >
      <div className="omnimux-assets-custom-cat-dialog">
        <InputField
          ref={inputRef}
          value={name}
          placeholder={t('customCategory.namePlaceholder')}
          disabled={busy}
          onChange={(event) => { setName(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && canSubmit) {
              event.preventDefault()
              void onSubmit(name.trim())
            }
          }}
        />
        {error ? <p className="omnimux-assets-error" role="alert">{error}</p> : null}
      </div>
    </ModalDialog>
  )
}

/**
 * Category row for the local library: matches cloud category order and labels
 * dynamically, appends 提示词 (knowledge) and user custom categories, plus the
 * `+ 自定义` creation pill before the divider and 垃圾箱.
 * @param {{
 *   t: (key: string) => string,
 *   categories?: any[],
 *   filterType: string,
 *   onTypeChange: (type: string) => void,
 *   onAddCustom?: () => void,
 *   onRenameCustom?: (category: any) => void,
 *   onDeleteCustom?: (category: any) => void,
 * }} props
 */
function LocalCategoryNav(props) {
  const { t, categories, filterType, onTypeChange, onAddCustom, onRenameCustom, onDeleteCustom } = props
  const [menuCategoryId, setMenuCategoryId] = useState('')
  const resolvedCategories = useMemo(
    () => (Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_LOCAL_CATEGORIES),
    [categories],
  )
  const rows = useMemo(() => [
    { key: '', label: t('chip.all'), kind: 'scope' },
    ...resolvedCategories.map((cat) => ({
      key: cat.id,
      label: resolveCategoryLabel(cat.id, resolvedCategories, t),
      kind: cat.kind || 'cloud',
      raw: cat,
    })),
  ], [resolvedCategories, t])

  return (
    <div className="omnimux-assets-local-nav">
      <div className="omnimux-assets-local-nav-row" role="group" aria-label={t('local.nav.label')}>
        {rows.map((row) => {
          if (row.kind !== 'custom') {
            return (
              <Button
                key={row.key || 'all'}
                variant="ghost"
                size="sm"
                className="omnimux-assets-cloud-chip"
                aria-pressed={row.key === filterType ? 'true' : 'false'}
                onClick={() => onTypeChange(row.key)}
              >
                {row.label}
              </Button>
            )
          }
          const isSelected = row.key === filterType
          const menuOpen = menuCategoryId === row.key
          const menuItems = [
            { id: 'rename', label: t('customCategory.rename') },
            { id: 'delete', label: t('customCategory.delete'), danger: true },
          ]
          return (
            <span
              key={row.key}
              className={`omnimux-assets-local-custom-chip-wrap${isSelected ? ' is-selected' : ''}${menuOpen ? ' is-menu-open' : ''}`}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenuCategoryId(row.key)
              }}
            >
              <Button
                variant="ghost"
                size="sm"
                className="omnimux-assets-cloud-chip omnimux-assets-local-custom-chip"
                aria-pressed={isSelected ? 'true' : 'false'}
                onClick={() => onTypeChange(row.key)}
              >
                {row.label}
              </Button>
              <span className="omnimux-assets-local-custom-more-slot">
                <Menu
                  open={menuOpen}
                  portal
                  dense
                  align="end"
                  items={menuItems}
                  onSelect={(itemId) => {
                    setMenuCategoryId('')
                    if (itemId === 'rename') onRenameCustom?.(row.raw)
                    else if (itemId === 'delete') onDeleteCustom?.(row.raw)
                  }}
                  onClose={() => setMenuCategoryId('')}
                  anchor={(
                    <IconButton
                      variant="ghost"
                      size="xs"
                      className="omnimux-assets-local-custom-more"
                      aria-label={`${t('local.nav.manageCustom')} ${row.label}`}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      onClick={(event) => {
                        event.stopPropagation()
                        setMenuCategoryId((prev) => (prev === row.key ? '' : row.key))
                      }}
                    >
                      <DotsIcon size={12} />
                    </IconButton>
                  )}
                />
              </span>
            </span>
          )
        })}
        {onAddCustom ? (
          <Button
            key="__add_custom__"
            variant="ghost"
            size="sm"
            className="omnimux-assets-cloud-chip omnimux-assets-add-custom-chip"
            data-omnimux-add-custom-category="true"
            aria-label={t('local.nav.addCustomAria')}
            leadingIcon={<PlusIcon size={12} />}
            onClick={onAddCustom}
          >
            {t('local.nav.addCustom')}
          </Button>
        ) : null}
        <span className="omnimux-assets-local-nav-divider" aria-hidden="true" />
        <Button
          key={TRASH_FILTER_KEY}
          variant="ghost"
          size="sm"
          className="omnimux-assets-cloud-chip omnimux-assets-trash-chip"
          data-omnimux-trash-chip="true"
          aria-pressed={filterType === TRASH_FILTER_KEY ? 'true' : 'false'}
          onClick={() => onTypeChange(TRASH_FILTER_KEY)}
        >
          {t('trash.chipLabel') || '垃圾箱'}
        </Button>
      </div>
    </div>
  )
}

function AssetsViewToggle(props) {
  const { t, viewMode, onViewModeChange } = props
  return (
    <div className="omnimux-assets-view-toggle">
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={t('view.grid')}
        aria-pressed={viewMode === 'grid'}
        onClick={() => onViewModeChange('grid')}
      >
        <GridIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={t('view.list')}
        aria-pressed={viewMode === 'list'}
        onClick={() => onViewModeChange('list')}
      >
        <ListIcon />
      </IconButton>
    </div>
  )
}

function AssetsFilterBar(props) {
  const { t, feed, sourceTab, onSourceTabChange } = props

  const searchPlaceholder = sourceTab === 'product'
    ? (t('product.searchPlaceholder') || '搜索产品名称、卖点、品牌')
    : sourceTab === 'generations'
    ? (t('generations.searchPlaceholder') || '搜索生成提示词、模型、标题')
    : t('search.placeholder')

  return (
    <FilterBar
      className="omnimux-assets-stage-toolbar"
      filters={
        <Tabs
          variant="underline"
          reorderable
          orderStorageKey={ASSETS_TAB_ORDER_STORAGE_KEY}
          items={[
            { id: 'local', label: t('source.local') },
            { id: 'cloud', label: t('source.cloud') },
            { id: 'product', label: t('source.product') || '产品库' },
            { id: 'generations', label: t('source.generations') || 'AI 生成' },
          ]}
          activeId={sourceTab}
          onChange={onSourceTabChange}
        />
      }
      tools={
        <div className="omnimux-assets-tools-cluster">
          <div className="omnimux-assets-search-wrap">
            <SearchField
              placeholder={searchPlaceholder}
              value={feed.query}
              onValueChange={feed.setQuery}
              onClear={() => feed.setQuery('')}
            />
          </div>
          {sourceTab === 'local' && feed.filterType !== TRASH_FILTER_KEY ? (
            <AssetsViewToggle t={t} viewMode={feed.viewMode} onViewModeChange={feed.setViewMode} />
          ) : null}
        </div>
      }
    />
  )
}

export function AssetsSelectionBar(props) {
  const { t, feed } = props
  const [batchAdded, setBatchAdded] = useState(false)
  const batchTimerRef = useRef(null)

  useEffect(() => {
    return () => {
      if (batchTimerRef.current) clearTimeout(batchTimerRef.current)
    }
  }, [])

  useEffect(() => {
    setBatchAdded(false)
    if (batchTimerRef.current) {
      clearTimeout(batchTimerRef.current)
      batchTimerRef.current = null
    }
  }, [feed.selecting, feed.selectedCount])

  if (!feed.selecting) return null

  const handleBatchAdd = () => {
    if (batchAdded) return
    const selectedIds = feed.selectedIds || new Set()
    const visibleSelected = (feed.visible || []).filter((row) => selectedIds.has(row.id))
    const seen = new Set(visibleSelected.map((row) => row.id))
    const restSelected = (feed.assets || []).filter((row) => selectedIds.has(row.id) && !seen.has(row.id))
    const targets = [...visibleSelected, ...restSelected]
    if (targets.length === 0) return
    for (const asset of targets) {
      addAssetToConversation(asset)
    }
    setBatchAdded(true)
    if (batchTimerRef.current) clearTimeout(batchTimerRef.current)
    batchTimerRef.current = setTimeout(() => {
      setBatchAdded(false)
    }, 1800)
  }

  return (
    <div className="omnimux-assets-selection">
      <span>{t('select.count').replace('{n}', String(feed.selectedCount))}</span>
      <div className="omnimux-assets-selection-actions">
        <Button
          variant="primary"
          size="sm"
          leadingIcon={<ChatIcon size={14} />}
          disabled={batchAdded}
          onClick={handleBatchAdd}
        >
          {batchAdded ? t('select.addedToConversation') : t('select.addToConversation')}
        </Button>
        <Button variant="ghost" size="sm" onClick={feed.clearSelection}>
          {t('select.clear')}
        </Button>
        <Button variant="danger" size="sm" disabled={feed.busy} onClick={feed.handleOpenBatchDelete}>
          {t('select.delete').replace('{n}', String(feed.selectedCount))}
        </Button>
      </div>
    </div>
  )
}

function AssetsMainView(props) {
  const { t, feed, categories, emptyProps, onOpenAdd, onPreview, onEditDetail, onBatchReplicate, highlightedAssetId = '' } = props
  const {
    detail,
    setDetail,
    visible,
    viewMode,
    copyCite,
    copiedId,
    selectedIds,
    setSelectedIds,
    toggleSelect,
    handleRemoveSingle,
    sortKey,
    sortDirection,
    handleSortChange,
    setError,
  } = feed
  const { emptyLabel, emptyActionLabel, searching } = emptyProps

  const handleRevealAsset = useCallback(async (asset) => {
    const firstFile = Array.isArray(asset?.files) ? asset.files[0] : null
    if (!asset?.id || !firstFile?.id) return
    try {
      const result = await revealAssetEntry(asset.id, firstFile.id, '')
      if (!result.ok) setError(t('browse.revealFailed'))
    } catch (err) {
      console.warn('[omnimux-assets] revealAssetEntry failed:', err)
      setError(t('browse.revealFailed'))
    }
  }, [setError, t])

  if (detail) {
    return (
      <AssetBrowse
        key={detail.id}
        t={t}
        asset={detail}
        onBack={() => setDetail(null)}
        onPreview={onPreview}
        onEdit={onEditDetail}
      />
    )
  }

  return (
    <AssetGrid
      t={t}
      assets={visible}
      categories={categories}
      viewMode={viewMode}
      emptyLabel={emptyLabel}
      emptyActionLabel={emptyActionLabel}
      showEmptyAction={!searching}
      onEmptyAction={onOpenAdd}
      onOpen={setDetail}
      onPreview={onPreview}
      onCopy={copyCite}
      onRemove={handleRemoveSingle}
      onReveal={handleRevealAsset}
      onBatchReplicate={onBatchReplicate}
      onError={feed.setError}
      copiedId={copiedId}
      selectedIds={selectedIds}
      onToggleSelect={toggleSelect}
      onSelectionChange={setSelectedIds}
      sortKey={sortKey}
      sortDirection={sortDirection}
      onSortChange={handleSortChange}
      onBrowse={setDetail}
      highlightedAssetId={highlightedAssetId}
    />
  )
}

function AssetsBody(props) {
  const {
    t,
    productT = t,
    feed,
    categories,
    emptyProps,
    onPreview,
    onCloudPreview,
    cloudSave,
    sourceTab,
    visible,
    productKindTab,
    productIntent,
    onProductViewChange,
    productTopicsOpen,
    onOpenProductConversation,
    onEditDetail,
    onBatchReplicate,
    highlightedAssetId = '',
    generationsSource,
    generationsType,
    promotedArtifactIds,
    onPromotedIdsChange,
    promotingArtifactIds,
    onPromotingIdsChange,
    promoteVersionRef,
    promotedAtVersionRef,
    inFlightPromoteIdsRef,
  } = props
  const onOpenAdd = () => {
    feed.setCreating(feed.filterType || 'character')
    feed.setFormError('')
  }

  if (sourceTab === 'generations') {
    return (
      <div className="omnimux-assets-body">
        <div className="omnimux-assets-main">
          <GenerationsView
            t={t}
            open={visible}
            query={feed.query}
            filterSource={generationsSource}
            filterType={generationsType}
            onPreview={onPreview}
            promotedIds={promotedArtifactIds}
            onPromotedIdsChange={onPromotedIdsChange}
            promotingIds={promotingArtifactIds}
            onPromotingIdsChange={onPromotingIdsChange}
            promoteVersionRef={promoteVersionRef}
            promotedAtVersionRef={promotedAtVersionRef}
            inFlightPromoteIdsRef={inFlightPromoteIdsRef}
          />
        </div>
      </div>
    )
  }

  if (sourceTab === 'cloud') {
    // Mounted only while the cloud tab is selected: leaving it unmounts the
    // feed, which is what stops an in-flight audition and releases its audio.
    // The stage's single save controller reaches the cards through this view as
    // a narrow interface — the two read-only id sets plus the one callback —
    // so the cards and the preview modal report the same saved state.
    return (
      <div className="omnimux-assets-body">
        <div className="omnimux-assets-main">
          <CloudAssetsView
            t={t}
            open={visible}
            onPreview={onCloudPreview}
            query={feed.query}
            savedIds={cloudSave.savedIds}
            savingIds={cloudSave.savingIds}
            saveProgressByKey={cloudSave.progressByKey}
            onSave={cloudSave.save}
            onCancelSave={cloudSave.cancel}
          />
        </div>
      </div>
    )
  }

  if (sourceTab === 'product') {
    return (
      <div className="omnimux-assets-body" inert={productTopicsOpen}>
        <div className="omnimux-assets-main">
          <ProductTab
            t={productT}
            visible={visible}
            query={feed.query}
            kindTab={productKindTab}
            intent={productIntent}
            onViewChange={onProductViewChange}
            onOpenConversation={onOpenProductConversation}
          />
        </div>
      </div>
    )
  }

  if (sourceTab === 'local' && feed.filterType === TRASH_FILTER_KEY) {
    return (
      <div className="omnimux-assets-body">
        <div className="omnimux-assets-main">
          <TrashView
            t={t}
            query={feed.query}
            onLocalAssetRestored={() => {
              if (typeof feed.refreshState === 'function') void feed.refreshState(true)
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="omnimux-assets-body">
      <div className="omnimux-assets-main">
        <AssetsMainView
          t={t}
          feed={feed}
          categories={categories}
          emptyProps={emptyProps}
          onOpenAdd={onOpenAdd}
          onPreview={onPreview}
          onEditDetail={onEditDetail}
          onBatchReplicate={onBatchReplicate}
          highlightedAssetId={highlightedAssetId}
        />
      </div>
    </div>
  )
}

function AddAssetDialogItem(props) {
  const { t, feed, categories, onCreateCategory } = props
  const onCancel = () => {
    feed.setCreating(null)
    feed.setFormError('')
  }
  return (
    <AddAssetDialog
      t={t}
      busy={feed.busy}
      presetType={feed.creating || 'character'}
      categories={categories}
      onCreateCategory={onCreateCategory}
      error={feed.formError}
      onCancel={onCancel}
      onPick={feed.handlePick}
      onSubmit={feed.handleCreate}
    />
  )
}

function ConfirmRemoveDialogItem(props) {
  const { t, feed } = props
  const { pendingRemove, setPendingRemove, busy, handleConfirmDelete } = feed
  const isBatch = Array.isArray(pendingRemove.ids)
    ? pendingRemove.ids.length > 1
    : Boolean(pendingRemove.isBatch)
  const name = String(pendingRemove.names[0] ?? '')
  const countStr = String(pendingRemove.ids.length)
  const removeTitle = isBatch
    ? t('select.removeTitle').replace('{n}', () => countStr)
    : (t('mapping.removeTitle')?.replace('{name}', () => name) || t('remove.title').replace('{name}', () => name))
  const batchHint = t('mapping.removeHintBatch')
  const singleHint = t('mapping.removeHintSingle')
  const message = isBatch
    ? (batchHint && batchHint !== 'mapping.removeHintBatch'
        ? batchHint.replace('{n}', () => countStr)
        : t('mapping.removeHint'))
    : (name
        ? (singleHint && singleHint !== 'mapping.removeHintSingle'
            ? singleHint.replace('{name}', () => name)
            : `${t('mapping.removeHint')}（关联资产：${name}）`)
        : t('mapping.removeHint'))
  return (
    <ConfirmModal
      open
      onClose={() => setPendingRemove(null)}
      title={removeTitle}
      message={message}
      confirmLabel={t('mapping.removeConfirm')}
      cancelLabel={t('mapping.cancel')}
      confirmVariant="danger"
      confirmLoading={busy}
      onConfirm={handleConfirmDelete}
    />
  )
}

function AssetsDialogs(props) {
  const { t, feed, categories, onCreateCategory, detailModalOpen, onCloseDetailModal } = props
  return (
    <>
      {feed.creating ? (
        <AddAssetDialogItem
          t={t}
          feed={feed}
          categories={categories}
          onCreateCategory={onCreateCategory}
        />
      ) : null}
      {feed.pendingRemove ? <ConfirmRemoveDialogItem t={t} feed={feed} /> : null}
      {detailModalOpen && feed.detail ? (
        <AssetDetail
          t={t}
          asset={feed.detail}
          categories={categories}
          onCreateCategory={onCreateCategory}
          busy={feed.busy}
          error={feed.formError}
          onClose={onCloseDetailModal}
          onSave={async (patch) => {
            const ok = await feed.handleSaveDetail(patch)
            if (ok) onCloseDetailModal?.()
          }}
        />
      ) : null}
    </>
  )
}

function CloudSaveToast(props) {
  const { toast, t, onView, onDismiss, onPause, onResume } = props
  const hoverRef = useRef(false)
  const focusRef = useRef(false)
  useEffect(() => {
    hoverRef.current = false
    focusRef.current = false
  }, [toast?.id])
  if (!toast) return null
  const syncPause = () => {
    if (hoverRef.current || focusRef.current) onPause?.()
    else onResume?.()
  }
  const isError = toast.kind === 'error'
  const canView = !isError && Boolean(toast.asset?.id)
  const content = (
    <div
      className={`omnimux-assets-save-toast${isError ? ' omnimux-assets-save-toast--error' : ''}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      onMouseEnter={() => {
        hoverRef.current = true
        syncPause()
      }}
      onMouseLeave={() => {
        hoverRef.current = false
        syncPause()
      }}
      onFocus={() => {
        focusRef.current = true
        syncPause()
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          focusRef.current = false
          syncPause()
        }
      }}
    >
      <span className="omnimux-assets-save-toast-icon" aria-hidden="true">
        {isError ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 4 2.8 20h18.4Z" />
            <path d="M12 10v4" />
            <path d="M12 17.5h.01" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5 9-10" />
          </svg>
        )}
      </span>
      <span className="omnimux-assets-save-toast-text" title={toast.text}>{toast.text}</span>
      {canView ? (
        <Button
          variant="ghost"
          size="xs"
          className="omnimux-assets-save-toast-action"
          onClick={() => onView?.(toast.asset)}
        >
          {t('cloud.save.view')}
        </Button>
      ) : null}
      <IconButton
        variant="ghost"
        size="xs"
        className="omnimux-assets-save-toast-close"
        aria-label={t('cloud.save.closeNotice')}
        onClick={onDismiss}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 6l12 12" />
          <path d="M18 6 6 18" />
        </svg>
      </IconButton>
    </div>
  )
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body)
  }
  return content
}

/**
 * Creative asset library workbench tab component mounted in native ui-sidebar-right.
 * @param {{
 *   t: (key: string) => string,
 *   stage?: { getSnapshot: () => boolean, subscribe: Function, set: Function },
 *   visible?: boolean,
 * }} props
 */
export function AssetsStage(props) {
  const { t, productT = t, stage, visible = true, tab } = props
  const [previewTarget, setPreviewTarget] = useState(null)
  const [detailModalOpen, setDetailModalOpen] = useState(false)
  const [batchRecipeAsset, setBatchRecipeAsset] = useState(null)
  const [locateTarget, setLocateTarget] = useState(null)
  const [highlightedAssetId, setHighlightedAssetId] = useState('')
  const [categoryDialog, setCategoryDialog] = useState(null)
  const [categoryBusy, setCategoryBusy] = useState(false)
  const [categoryError, setCategoryError] = useState('')
  const [pendingDeleteCategory, setPendingDeleteCategory] = useState(null)
  const pendingLocateRef = useRef('')
  const highlightTimerRef = useRef(null)
  const feed = useAssetsFeed({ t, open: visible })
  const { manifest: cloudManifestData } = useCloudManifest({ enabled: visible })
  const localCategories = useMemo(
    () => mergeLocalCategories(feed.categories, cloudManifestData?.categories, feed.customCategories),
    [feed.categories, cloudManifestData?.categories, feed.customCategories],
  )
  // One save controller for the whole stage: the cloud cards and the preview
  // modal share it, so a row saved from either one is marked in both and stays
  // synced with the local library records.
  const cloudSave = useCloudSave({
    t,
    localAssets: feed.assets,
    categories: localCategories,
    localAssetsReady: typeof feed.revisions?.lrev === 'number',
    onAssetSaved: feed.upsertAsset,
  })
  useEffect(() => { injectAssetsStyles() }, [])
  // 打开资产页（默认停在本地 Tab）时提前建连 CDN 并在空闲时预热 5.6 KB 云端清单，
  // 用户切到「公共」Tab 时无需等待冷 TLS 握手与清单往返。
  useEffect(() => {
    if (!visible) return undefined
    ensureCloudPreconnect()
    if (typeof window === 'undefined') return undefined
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(() => { void prefetchCloudManifest() }, { timeout: 1000 })
      return () => { window.cancelIdleCallback?.(idleId) }
    }
    const timer = window.setTimeout(() => { void prefetchCloudManifest() }, 150)
    return () => { window.clearTimeout(timer) }
  }, [visible])
  const everOpened = true

  const emptyProps = computeEmptyState(feed.filterType, feed.query, t, localCategories)
  /**
   * 初始一级 Tab。外部深链（`products_*` 自动跟随、产品选择器「前往产品库管理」）
   * 会通过工作台 `view`/`meta` 带 `filterType: 'product'`，必须在这里落地，
   * 否则请求只是死载荷——Tab 打开了却停在默认「本地」页。
   */
  const [sourceTab, setSourceTab] = useState(() => {
    const requested = tab?.meta?.filterType ?? tab?.view?.filterType
    return requested === 'product'
      ? 'product'
      : resolveInitialTabId(ASSETS_TAB_ORDER_STORAGE_KEY, ASSETS_PRIMARY_TAB_IDS, 'local')
  })
  useEffect(() => {
    if (sourceTab !== 'local') {
      feed.clearSelection?.()
    }
  }, [sourceTab, feed.clearSelection])
  const [productKindTab, setProductKindTab] = useState('all')
  /** 交给 ProductTab 就地展开二级页的意图；nonce 用于重复点击同一产品时也能重开。 */
  const [productIntent, setProductIntent] = useState(null)
  /**
   * 产品二级页的当前视图，由 ProductTab 上报。
   * 二级页挂在 Stage 根上（而不是资产库 main 里），这样它才能像旧产品页一样铺满
   * 整个区域；挂在 main 里会被 16/20px 内边距缩进，视觉上变成一张卡片。
   */
  const [productView, setProductView] = useState(null)
  const [generationsSource, setGenerationsSource] = useState('all')
  const [generationsType, setGenerationsType] = useState('all')
  const [promotedArtifactIds, setPromotedArtifactIds] = useState(() => new Set())
  const [promotingArtifactIds, setPromotingArtifactIds] = useState(() => new Set())
  const promoteVersionRef = useRef(0)
  const promotedAtVersionRef = useRef(new Map())
  const inFlightPromoteIdsRef = useRef(new Set())
  // 深链可能在该 Tab 已挂载后才到达（例如 Agent 自动跟随复用已有 Tab）。
  useEffect(() => {
    const requested = tab?.meta?.filterType ?? tab?.view?.filterType
    if (requested === 'product') setSourceTab('product')
  }, [tab?.meta?.filterType, tab?.view?.filterType])

  const stageRootRef = useRef(null)
  const railRef = useRef(null)
  const productTopicsOpen = sourceTab === 'product' && productView?.name === 'topics'
  const topicTrigger = productTopicsOpen ? productView.trigger : null

  useLayoutEffect(() => {
    if (!productTopicsOpen) return undefined
    const stage = stageRootRef.current
    if (!stage) return undefined
    const scrollTop = stage.scrollTop
    stage.scrollTop = 0
    return () => {
      stage.scrollTop = scrollTop
      globalThis.queueMicrotask(() => topicTrigger?.focus({ preventScroll: true }))
    }
  }, [productTopicsOpen, topicTrigger])

  // 云端分类行吸附在一级工具栏之下：偏移跟随工具栏实测高度（骨架契约 §二·补）
  useEffect(() => {
    const rail = railRef.current
    const stage = stageRootRef.current
    if (!rail || !stage || typeof ResizeObserver !== 'function') return undefined
    const apply = () => stage.style.setProperty('--stage-rail-h', `${Math.round(rail.getBoundingClientRect().height)}px`)
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(rail)
    return () => observer.disconnect()
  }, [])

  // 一级/二级分类切换后，整页滚动位置归零（骨架契约 §二·补，Issue 1977）；
  // 通过顶部收藏提示「查看」定位到本地卡片时不抢滚回顶部。
  useEffect(() => {
    if (sourceTab === 'local' && pendingLocateRef.current) return
    const stage = stageRootRef.current
    if (stage) stage.scrollTop = 0
  }, [sourceTab, feed.filterType, productKindTab, generationsSource, generationsType])

  useEffect(() => {
    if (sourceTab !== 'local') {
      pendingLocateRef.current = ''
      setLocateTarget(null)
      setHighlightedAssetId('')
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }
  }, [sourceTab])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (sourceTab !== 'local' || !locateTarget?.assetId) return undefined
    const targetId = locateTarget.assetId
    const isVisible = Array.isArray(feed.visible) && feed.visible.some((row) => row?.id === targetId)
    if (!isVisible) return undefined

    let cancelled = false
    let rafId = null
    const runLocate = () => {
      if (cancelled) return
      const root = stageRootRef.current
      if (!root) return
      const node = Array.from(root.querySelectorAll('[data-asset-id]')).find(
        (el) => el.getAttribute('data-asset-id') === String(targetId),
      )
      if (!node) return
      const reduceMotion = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      try {
        node.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
      } catch (error) {
        console.warn('[omnimux-assets] smooth scrollIntoView fallback:', error?.message || error)
        node.scrollIntoView?.()
      }
      pendingLocateRef.current = ''
      setLocateTarget(null)
      setHighlightedAssetId(targetId)
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedAssetId('')
        highlightTimerRef.current = null
      }, 2400)
    }

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(runLocate)
    } else {
      runLocate()
    }
    return () => {
      cancelled = true
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId)
      }
    }
  }, [sourceTab, locateTarget, feed.visible])

  const handleViewSavedAsset = useCallback((savedAsset) => {
    cloudSave.dismissToast?.()
    setPreviewTarget(null)
    setDetailModalOpen(false)
    feed.setDetail?.(null)
    if (!savedAsset?.id) return
    feed.upsertAsset?.(savedAsset)
    feed.setQuery?.('')
    const targetType = typeof savedAsset.type === 'string' && savedAsset.type !== '' ? savedAsset.type : 'custom'
    pendingLocateRef.current = savedAsset.id
    feed.setFilterType?.(targetType)
    setSourceTab('local')
    setLocateTarget({ assetId: savedAsset.id, nonce: Date.now() })
  }, [cloudSave, feed])

  // A cloud row has no library record behind it, so opening its preview means
  // translating the catalog row first — and the translation remembers the row
  // id, which is what the modal's save needs.
  const openCloudPreview = useCallback((asset) => {
    const next = cloudAssetToPreviewItem(asset)
    if (next) {
      setPreviewTarget({
        ...next,
        title: cleanCloudDisplayText(next.title),
        text: next.text ? cleanCloudDisplayText(next.text) : '',
      })
    }
  }, [])

  const selectPreviewVariant = useCallback((variant) => {
    setPreviewTarget((item) => {
      const next = cloudAssetToPreviewItem(item?.sourceAsset, variant)
      return next ? { ...next, title: item.title, text: item.text } : next
    })
  }, [])

  const savePreviewItem = useCallback((item) => {
    if (!item?.sourceAssetId || !permitsCloudAction(item.sourceAsset, 'save')) return
    void cloudSave.save({ ...item.sourceAsset, variant: item.variant })
  }, [cloudSave])

  const previewCloudAsset = previewTarget?.cloud === true ? previewTarget.sourceAsset : null

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!api || typeof api.registerContextContributor !== 'function') return undefined
    const unsub = api.registerContextContributor(TAB_ID, () => ({
      view: {
        filterType: feed.filterType,
        query: feed.query,
        sortKey: feed.sortKey,
      },
      selection: Array.from(feed.selectedIds || []).map((id) => {
        const item = feed.assets?.find((a) => a.id === id)
        return { id, name: item?.name, type: item?.type }
      }),
    }))
    return () => {
      if (typeof unsub === 'function') unsub()
    }
  }, [feed.filterType, feed.query, feed.sortKey, feed.selectedIds, feed.assets])

  /**
   * 打开产品二级页：切到产品库 Tab 并把意图交给 ProductTab 就地展开。
   *
   * 这里不再跳去 `omnimux-products:library` —— 产品库页面已经并入资产库，跨 Tab
   * 跳转会让「返回」落到另一个页面里的同名列表，用户看到的就是两个产品库。
   */
  const handleOpenCreateProduct = useCallback((kind = 'physical', productId) => {
    setSourceTab('product')
    setProductIntent({
      mode: productId ? 'edit' : 'create',
      kind: kind === 'digital' ? 'digital' : 'physical',
      productId: productId || null,
      // nonce 让「同一个产品连续点两次」也能重新展开二级页。
      nonce: Date.now(),
    })
  }, [])

  // 外部深链（Agent 自动跟随、产品选择器「前往产品库管理」）与旧意图事件统一收口。
  useEffect(() => {
    const applyIntent = (intent) => {
      if (!intent) return
      if (intent.mode === 'create') handleOpenCreateProduct(intent.kind)
      else if (intent.mode === 'edit' && intent.productId) handleOpenCreateProduct(intent.kind, intent.productId)
    }
    const win = typeof window !== 'undefined' ? window : undefined
    if (!win) return undefined
    if (win.__omnimuxProductsIntent) {
      const intent = win.__omnimuxProductsIntent
      delete win.__omnimuxProductsIntent
      applyIntent(intent)
    }
    const onIntentEvent = (event) => { applyIntent(event?.detail) }
    win.addEventListener('omnimux-products:open', onIntentEvent)
    return () => { win.removeEventListener('omnimux-products:open', onIntentEvent) }
  }, [handleOpenCreateProduct])

  const handleOpenProductConversation = useCallback(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!api) return
    try { api.setConversationCollapsed?.(false) } catch {
      console.warn('[omnimux-assets] Could not expand the product conversation')
    }
    try { api.setFocus?.('split') } catch {
      console.warn('[omnimux-assets] Could not focus the product conversation')
    }
  }, [])

  const handleOpenImageGeneration = useCallback(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (api) {
      if (typeof api.open === 'function') {
        api.open({ tabId: 'omnimux:media-viewer' })
      } else if (typeof api.openWorkbench === 'function') {
        api.openWorkbench({ tabId: 'omnimux:media-viewer' })
      }
    }
  }, [])

  const handleSubmitCategoryDialog = useCallback(async (name) => {
    if (!categoryDialog || categoryBusy) return
    setCategoryBusy(true)
    setCategoryError('')
    try {
      const res = categoryDialog.mode === 'rename'
        ? await feed.handleRenameCategory(categoryDialog.category.id, name)
        : await feed.handleCreateCategory(name)
      if (!res?.ok) {
        setCategoryError(res?.error || t('customCategory.errorInvalid'))
        return
      }
      if (categoryDialog.mode === 'create' && res.category?.id) {
        feed.setFilterType?.(res.category.id)
      }
      setCategoryDialog(null)
    } finally {
      setCategoryBusy(false)
    }
  }, [categoryBusy, categoryDialog, feed, t])

  const handleConfirmDeleteCategory = useCallback(async () => {
    if (!pendingDeleteCategory || categoryBusy) return
    setCategoryBusy(true)
    try {
      const res = await feed.handleDeleteCategory(pendingDeleteCategory.id)
      if (!res?.ok) {
        feed.setError?.(res?.error || t('error.generic'))
      }
      setPendingDeleteCategory(null)
    } finally {
      setCategoryBusy(false)
    }
  }, [categoryBusy, feed, pendingDeleteCategory, t])

  const handleTextSaved = useCallback(() => {
    if (typeof feed.refreshState === 'function') {
      void feed.refreshState(true)
    }
  }, [feed.refreshState])

  return (
    <div
      ref={stageRootRef}
      role="region"
      aria-label={t('stage.title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-assets-stage omx-stage-scroll"
      data-visible={visible ? 'true' : 'false'}
      style={{ display: visible ? 'flex' : 'none', position: 'relative', width: '100%', height: '100%', flexDirection: 'column', overflowY: productTopicsOpen ? 'hidden' : 'auto', overflowX: 'hidden' }} /* exempt-ui02: Stage 根容器布局 */
    >
      <AssetsHeader t={t} inert={productTopicsOpen} />
      <AssetsActionRow
        t={t}
        inert={productTopicsOpen}
        feed={feed}
        sourceTab={sourceTab}
        onOpenCreateProduct={handleOpenCreateProduct}
        onOpenProductConversation={handleOpenProductConversation}
        onOpenImageGeneration={handleOpenImageGeneration}
      />
      {/* 吸附栈：一级 Tab + 二级分类行，随整页滚动到顶后固定（骨架契约 §二·补，Issue 1977） */}
      <div className="omx-stage-sticky" ref={railRef} inert={productTopicsOpen}>
      <AssetsFilterBar t={t} feed={feed} sourceTab={sourceTab} onSourceTabChange={setSourceTab} />
      {sourceTab === 'local' ? (
        // The local tab draws its own category row synced with cloud categories,
        // plus 提示词, user custom categories, and the + 自定义 action pill.
        <LocalCategoryNav
          t={t}
          categories={localCategories}
          filterType={feed.filterType}
          onTypeChange={feed.setFilterType}
          onAddCustom={() => {
            setCategoryError('')
            setCategoryDialog({ mode: 'create', category: null })
          }}
          onRenameCustom={(category) => {
            setCategoryError('')
            setCategoryDialog({ mode: 'rename', category })
          }}
          onDeleteCustom={(category) => {
            setPendingDeleteCategory(category)
          }}
        />
      ) : null}
      {sourceTab === 'product' ? (
        <ProductCategoryNav
          t={t}
          kindTab={productKindTab}
          onKindTabChange={setProductKindTab}
        />
      ) : null}
      {sourceTab === 'generations' ? (
        <GenerationsCategoryNav
          t={t}
          filterSource={generationsSource}
          onSourceChange={setGenerationsSource}
          filterType={generationsType}
          onTypeChange={setGenerationsType}
        />
      ) : null}
      {sourceTab === 'local' && feed.filterType !== TRASH_FILTER_KEY ? <AssetsSelectionBar t={t} feed={feed} /> : null}
      {feed.error !== '' ? <p className="omnimux-assets-error">{feed.error}</p> : null}
      </div>
      <AssetsBody
        t={t}
        productT={productT}
        feed={feed}
        categories={localCategories}
        emptyProps={emptyProps}
        onPreview={setPreviewTarget}
        onCloudPreview={openCloudPreview}
        cloudSave={cloudSave}
        sourceTab={sourceTab}
        visible={visible}
        productKindTab={productKindTab}
        productIntent={productIntent}
        onProductViewChange={setProductView}
        productTopicsOpen={productTopicsOpen}
        onOpenProductConversation={handleOpenProductConversation}
        onEditDetail={() => {
          feed.setFormError('')
          setDetailModalOpen(true)
        }}
        onBatchReplicate={setBatchRecipeAsset}
        highlightedAssetId={highlightedAssetId}
        generationsSource={generationsSource}
        generationsType={generationsType}
        promotedArtifactIds={promotedArtifactIds}
        onPromotedIdsChange={setPromotedArtifactIds}
        promotingArtifactIds={promotingArtifactIds}
        onPromotingIdsChange={setPromotingArtifactIds}
        promoteVersionRef={promoteVersionRef}
        promotedAtVersionRef={promotedAtVersionRef}
        inFlightPromoteIdsRef={inFlightPromoteIdsRef}
      />
      <AssetsDialogs
        t={t}
        feed={feed}
        categories={localCategories}
        onCreateCategory={feed.handleCreateCategory}
        detailModalOpen={detailModalOpen}
        onCloseDetailModal={() => {
          feed.setFormError('')
          setDetailModalOpen(false)
        }}
      />
      <CustomCategoryDialog
        open={Boolean(categoryDialog)}
        mode={categoryDialog?.mode || 'create'}
        initialName={categoryDialog?.category?.name || ''}
        busy={categoryBusy}
        error={categoryError}
        t={t}
        onClose={() => {
          setCategoryDialog(null)
          setCategoryError('')
        }}
        onSubmit={handleSubmitCategoryDialog}
      />
      {pendingDeleteCategory ? (
        <ConfirmModal
          open
          onClose={() => setPendingDeleteCategory(null)}
          title={t('customCategory.deleteTitle').replace('{name}', () => String(pendingDeleteCategory.name || ''))}
          message={t('customCategory.deleteHint')}
          confirmLabel={t('customCategory.deleteConfirm')}
          cancelLabel={t('customCategory.cancel')}
          confirmVariant="danger"
          confirmLoading={categoryBusy}
          onConfirm={() => { void handleConfirmDeleteCategory() }}
        />
      ) : null}
      {previewTarget && (
        isEditableTextPreview(previewTarget) ? (
          <AssetTextEditorModal
            item={previewTarget}
            t={t}
            onClose={() => setPreviewTarget(null)}
            onSaved={handleTextSaved}
            onBatchReplicate={isRecipeAsset(previewTarget.sourceAsset) ? () => {
              const target = previewTarget.sourceAsset
              setPreviewTarget(null)
              setBatchRecipeAsset(target)
            } : undefined}
          />
        ) : (
          <AssetPreviewModal
            item={previewTarget}
            t={t}
            onClose={() => setPreviewTarget(null)}
            saved={Boolean(previewCloudAsset && isCloudAssetSaved(cloudSave.savedIds, previewCloudAsset, previewTarget.variant))}
            saving={Boolean(previewCloudAsset && cloudSave.savingIds.has(cloudSaveKey(previewCloudAsset, previewTarget.variant)))}
            saveProgress={previewCloudAsset ? (cloudSave.progressByKey?.[cloudSaveKey(previewCloudAsset, previewTarget.variant)] ?? null) : null}
            onVariantChange={previewCloudAsset ? selectPreviewVariant : undefined}
            onSaveToLocal={previewCloudAsset && permitsCloudAction(previewCloudAsset, 'save') ? savePreviewItem : undefined}
            onCancelSave={previewCloudAsset && permitsCloudAction(previewCloudAsset, 'save') ? () => cloudSave.cancel?.({ ...previewCloudAsset, variant: previewTarget.variant }) : undefined}
          />
        )
      )}
      <CloudSaveToast
        toast={cloudSave.toast}
        t={t}
        onView={handleViewSavedAsset}
        onDismiss={cloudSave.dismissToast}
        onPause={cloudSave.pauseToast}
        onResume={cloudSave.resumeToast}
      />
      {batchRecipeAsset ? (
        <RecipeBatchModal
          asset={batchRecipeAsset}
          t={t}
          onClose={() => setBatchRecipeAsset(null)}
        />
      ) : null}
      {/* 产品二级页：挂在 Stage 根上铺满整个区域，与旧产品页同一几何。 */}
      {productTopicsOpen ? (
        <ProductTopicsPage
          key={productView.product.id}
          t={productT}
          product={productView.product}
          onLeave={productView.onLeave}
        />
      ) : null}
      {sourceTab === 'product' && productView && productView.name === 'form' ? (
        <ProductFormPage
          t={productT}
          kind={productView.kind}
          mode={productView.mode}
          initial={productView.product}
          serverError={productView.error}
          saving={productView.saving}
          onSubmit={productView.onSubmit}
          onLeave={productView.onLeave}
          onPick={productView.onPick}
        />
      ) : null}
    </div>
  )
}
