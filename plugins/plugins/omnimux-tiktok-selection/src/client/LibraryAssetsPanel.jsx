import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  InputField,
  ModalDialog,
  Tabs,
} from 'dsh-ui-kit'
import { api } from './api.js'

function getSelectionMeta(status, t) {
  switch (status) {
    case 'pending_review':
      return { label: t('selPendingReview'), variant: 'neutral' }
    case 'approved':
      return { label: t('selApproved'), variant: 'success' }
    case 'recheck':
      return { label: t('selRecheck'), variant: 'warning' }
    case 'rejected':
      return { label: t('selRejected'), variant: 'error' }
    default:
      return { label: status || '—', variant: 'neutral' }
  }
}

function getAssetMeta(status, t) {
  switch (status) {
    case 'none':
      return { label: t('assetNone'), variant: 'neutral' }
    case 'script_ready':
      return { label: t('assetScriptReady'), variant: 'info' }
    case 'generating':
      return { label: t('assetGenerating'), variant: 'warning' }
    case 'partial':
      return { label: t('assetPartial'), variant: 'warning' }
    case 'ready':
      return { label: t('assetReady'), variant: 'success' }
    case 'failed':
      return { label: t('assetFailed'), variant: 'error' }
    default:
      return { label: status || '—', variant: 'neutral' }
  }
}

export function LibraryAssetsPanel({
  active = true,
  assetsOnly = false,
  overview,
  t,
  onNotify,
  refreshToken,
  onLibraryChanged,
  onJobsChanged,
  onRetrySlot,
}) {
  const [query, setQuery] = useState('')
  const [region, setRegion] = useState('')
  const [selectionStatus, setSelectionStatus] = useState('all')
  const [assetStatus, setAssetStatus] = useState('all')
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())

  const [statusModalOpen, setStatusModalOpen] = useState(false)
  const [targetStatus, setTargetStatus] = useState('approved')
  const [reviewNotes, setReviewNotes] = useState('')

  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false)

  const [scriptModalOpen, setScriptModalOpen] = useState(false)
  const [extraSellingPoints, setExtraSellingPoints] = useState('')

  const [genModalKind, setGenModalKind] = useState('')
  const [genCount, setGenCount] = useState('2')
  const [genPrompt, setGenPrompt] = useState('')
  const [skipExisting, setSkipExisting] = useState(true)
  const [busy, setBusy] = useState(false)

  const [studioItem, setStudioItem] = useState(null)
  const [studioTab, setStudioTab] = useState('image')
  const [failedLocalCoverIds, setFailedLocalCoverIds] = useState(() => new Set())
  const [retryingSlotKeys, setRetryingSlotKeys] = useState(() => new Set())
  const loadSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const wasActiveRef = useRef(active)
  const filtersRef = useRef({ query, region, selectionStatus, assetStatus, assetsOnly })
  filtersRef.current = { query, region, selectionStatus, assetStatus, assetsOnly }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadSeqRef.current += 1
    }
  }, [])

  const loadItems = useCallback(
    async (overrides = {}) => {
      const seq = ++loadSeqRef.current
      const live = filtersRef.current
      const nextQuery = overrides.query !== undefined ? overrides.query : live.query
      const nextRegion = overrides.region !== undefined ? overrides.region : live.region
      const nextSel = overrides.selectionStatus !== undefined ? overrides.selectionStatus : live.selectionStatus
      const nextAsset = overrides.assetStatus !== undefined ? overrides.assetStatus : live.assetStatus
      const isAssetsOnly = live.assetsOnly
      setLoading(true)
      try {
        const res = await api.listLibrary({
          query: nextQuery,
          region: nextRegion,
          selectionStatus: isAssetsOnly ? 'all' : nextSel,
          assetStatus: nextAsset,
          assetsOnly: isAssetsOnly ? true : undefined,
        })
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        const nextItems = res.items || []
        setItems(nextItems)
        setStudioItem((cur) => (cur ? nextItems.find((x) => x.id === cur.id) || cur : null))
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        onNotify(err?.message || t('opFailed'), true)
      } finally {
        if (mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [assetsOnly, onNotify, t],
  )

  useEffect(() => {
    void loadItems()
  }, [assetsOnly, refreshToken, selectionStatus, assetStatus])

  useEffect(() => {
    if (active && !wasActiveRef.current) {
      void loadItems()
    }
    wasActiveRef.current = active
  }, [active, loadItems])

  function toggleRow(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (selectedIds.size === items.length && items.length > 0) setSelectedIds(new Set())
    else setSelectedIds(new Set(items.map((x) => x.id)))
  }

  const chosenIds = [...selectedIds]

  async function handleBatchStatus() {
    if (chosenIds.length === 0) return
    setBusy(true)
    try {
      await api.updateStatus({ ids: chosenIds, selectionStatus: targetStatus, reviewNotes })
      setStatusModalOpen(false)
      setReviewNotes('')
      await loadItems()
      onLibraryChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleBatchRemove() {
    if (chosenIds.length === 0) return
    setBusy(true)
    try {
      await api.removeProducts({ ids: chosenIds, confirm: true })
      setRemoveConfirmOpen(false)
      setSelectedIds(new Set())
      await loadItems()
      onLibraryChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      setBusy(false)
    }
  }

  async function handleEnrichChannel() {
    if (chosenIds.length === 0) return
    try {
      const res = await api.updateStatus({ action: 'enrich_channel', ids: chosenIds, awaitCompletion: false })
      await onJobsChanged?.()
      await loadItems()
      if (res && res.accepted !== true && res.succeeded === 0) {
        const firstErr = res.results?.find((r) => !r.ok)?.message
        onNotify(firstErr || t('channelUnavailableMsg'), true)
      }
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }

  async function handleGenerateScript(ids = chosenIds) {
    if (ids.length === 0) return
    try {
      const res = await api.generateAssets({ kind: 'script', productIds: ids, extraSellingPoints, awaitCompletion: false })
      setScriptModalOpen(false)
      await onJobsChanged?.()
      await loadItems()
      onLibraryChanged?.()
      if (res && res.accepted !== true && res.failed > 0) {
        const firstErr = res.results?.find((r) => !r.ok)?.error
        onNotify(firstErr || t('partialAssetsFailed'), true)
      }
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }

  async function handleGenerateMedia(kind, ids = chosenIds, overrides = {}) {
    if (ids.length === 0) return
    const nextCount = overrides.countPerProduct !== undefined
      ? overrides.countPerProduct
      : (Number(genCount) || (kind === 'image' ? 2 : 1))
    const nextSkipExisting = overrides.skipExisting !== undefined ? overrides.skipExisting : skipExisting
    const nextPrompt = overrides.prompt !== undefined ? overrides.prompt : genPrompt
    try {
      const res = await api.generateAssets({
        kind,
        productIds: ids,
        countPerProduct: nextCount,
        skipExisting: nextSkipExisting,
        prompt: nextPrompt,
        awaitCompletion: false,
      })
      setGenModalKind('')
      await onJobsChanged?.()
      await loadItems()
      onLibraryChanged?.()
      if (res && res.accepted !== true && (res.results || []).some((r) => r.failed > 0)) {
        onNotify(t('partialAssetsFailed'), true)
      }
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }

  async function handleRetrySlot(itemId, slot) {
    if (!itemId || !slot?.id) return
    const key = `${itemId}:${slot.id}`
    if (typeof onRetrySlot === 'function') {
      setRetryingSlotKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      try {
        await onRetrySlot({ itemId, slotId: slot.id, kind: slot.kind })
        await loadItems()
      } finally {
        if (mountedRef.current) {
          setRetryingSlotKeys((prev) => {
            const next = new Set(prev)
            next.delete(key)
            return next
          })
        }
      }
      return
    }
    setRetryingSlotKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    try {
      await api.generateAssets({
        kind: 'retry_slot',
        itemId,
        slotId: slot.id,
        ...(slot.kind === 'image' || slot.kind === 'video' ? { slotKind: slot.kind } : {}),
        awaitCompletion: false,
      })
      await onJobsChanged?.()
      await loadItems()
      onLibraryChanged?.()
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    } finally {
      if (mountedRef.current) {
        setRetryingSlotKeys((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    }
  }

  async function handleSyncOmnimuxProducts() {
    if (chosenIds.length === 0) return
    try {
      const res = await api.generateAssets({ kind: 'sync_omnimux_products', productIds: chosenIds, awaitCompletion: false })
      await onJobsChanged?.()
      await loadItems()
      if (res && res.accepted !== true && res.succeeded < res.total) {
        const firstErr = res.results?.find((r) => !r.ok)?.error
        onNotify(firstErr || t('syncPartialFailed'), true)
      }
    } catch (err) {
      onNotify(err?.message || t('opFailed'), true)
    }
  }

  function handleReset() {
    filtersRef.current = { query: '', region: '', selectionStatus: 'all', assetStatus: 'all', assetsOnly }
    setQuery('')
    setRegion('')
    setSelectionStatus('all')
    setAssetStatus('all')
    void loadItems({ query: '', region: '', selectionStatus: 'all', assetStatus: 'all' })
  }

  return (
    <div className="omnimux-ttsel-stack-16">
      <div className="omnimux-ttsel-card">
        <div className="omnimux-ttsel-grid">
          <InputField label={t('queryLabel')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('queryPlaceholder')} />
          {!assetsOnly && (
            <InputField label={t('regionLabel')} value={region} onChange={(e) => setRegion(e.target.value)} placeholder={t('regionPlaceholder')} />
          )}
          {!assetsOnly && (
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('selStatusLabel')}</span>
              <DropdownSelect
                aria-label={t('selStatusLabel')}
                value={selectionStatus}
                options={[
                  { value: 'all', label: t('allOption') },
                  { value: 'pending_review', label: t('selPendingReview') },
                  { value: 'approved', label: t('selApproved') },
                  { value: 'recheck', label: t('selRecheck') },
                  { value: 'rejected', label: t('selRejected') },
                ]}
                onChange={setSelectionStatus}
              />
            </div>
          )}
          <div className="omnimux-ttsel-field">
            <span className="omnimux-ttsel-label">{t('assetStatusLabel')}</span>
            <DropdownSelect
              aria-label={t('assetStatusLabel')}
              value={assetStatus}
              options={[
                { value: 'all', label: t('allOption') },
                { value: 'none', label: t('assetNone') },
                { value: 'script_ready', label: t('assetScriptReady') },
                { value: 'ready', label: t('assetReady') },
                { value: 'failed', label: t('assetFailed') },
              ]}
              onChange={setAssetStatus}
            />
          </div>
        </div>
        <div className="omnimux-ttsel-row">
          <Button variant="primary" loading={loading} onClick={() => loadItems()}>
            {t('queryAction')}
          </Button>
          <Button variant="secondary" onClick={handleReset}>
            {t('reset')}
          </Button>
        </div>
      </div>

      <div className="omnimux-ttsel-card">
        <div className="omnimux-ttsel-row">
          <Button
            size="sm"
            variant="secondary"
            disabled={chosenIds.length === 0}
            onClick={() => {
              setGenCount('2')
              setGenPrompt(overview?.settings?.defaultImagePrompt || '')
              setGenModalKind('image')
            }}
          >
            {t('batchGenImages')}
          </Button>
          <Button size="sm" variant="secondary" disabled={chosenIds.length === 0} onClick={() => setScriptModalOpen(true)}>
            {t('batchGenScript')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={chosenIds.length === 0}
            onClick={() => {
              setGenCount('1')
              setGenPrompt(overview?.settings?.defaultVideoPrompt || '')
              setGenModalKind('video')
            }}
          >
            {t('batchGenVideos')}
          </Button>
          {!assetsOnly && (
            <>
              <Button size="sm" variant="secondary" disabled={chosenIds.length === 0} onClick={handleEnrichChannel}>
                {t('batchEnrichChannel')}
              </Button>
              <Button size="sm" variant="secondary" disabled={chosenIds.length === 0 || busy} onClick={() => setStatusModalOpen(true)}>
                {t('batchChangeStatus')}
              </Button>
              <Button size="sm" variant="primary" disabled={chosenIds.length === 0} onClick={handleSyncOmnimuxProducts}>
                {t('syncToProducts')}
              </Button>
              <div className="omnimux-ttsel-row-end">
                <Button size="sm" variant="danger" disabled={chosenIds.length === 0 || busy} onClick={() => setRemoveConfirmOpen(true)}>
                  {t('batchRemove')}
                </Button>
              </div>
            </>
          )}
        </div>

        {items.length === 0 ? (
          <EmptyState title={assetsOnly ? t('emptyAssetsTitle') : t('emptyLibraryTitle')} />
        ) : (
          <div className="omnimux-ttsel-table-wrap">
            <table className="omnimux-ttsel-table">
              <thead>
                <tr>
                  <th className="omnimux-ttsel-col-check">
                    <input
                      type="checkbox"
                      aria-label={t('selectAllAria')}
                      checked={items.length > 0 && selectedIds.size === items.length}
                      onChange={toggleAll}
                    />
                  </th>
                  <th>{t('colProduct')}</th>
                  <th>{t('colPrice')}</th>
                  <th>{t('colCommission')}</th>
                  <th>{t('colSales7d')}</th>
                  <th>{t('colCreatorRatio')}</th>
                  <th>{t('colCardRatio')}</th>
                  <th>{t('selStatusLabel')}</th>
                  <th>{t('assetStatusLabel')}</th>
                  <th>{t('colMediaCount')}</th>
                  <th>{t('colActions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const selMeta = getSelectionMeta(item.selectionStatus, t)
                  const assetMeta = getAssetMeta(item.assetStatus, t)
                  return (
                    <tr key={item.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`${t('selectRowPrefix')}${item.title}`}
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggleRow(item.id)}
                        />
                      </td>
                      <td>
                        <div className="omnimux-ttsel-prod-cell">
                          {(() => {
                            const useLocal = Boolean(item.hasLocalCover && !failedLocalCoverIds.has(item.id))
                            const coverSrc = useLocal
                              ? (item.localCoverUrl || api.coverMediaUrl(item.id))
                              : item.coverUrl
                            if (!coverSrc) {
                              return (
                                <div className="omnimux-ttsel-thumb" aria-hidden="true">
                                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                                    <rect x="3" y="4" width="18" height="16" rx="2" />
                                    <circle cx="8.5" cy="9.5" r="1.5" />
                                    <path d="m21 15-4.5-4.5L7 20" />
                                  </svg>
                                </div>
                              )
                            }
                            return (
                              <img
                                className="omnimux-ttsel-thumb"
                                src={coverSrc}
                                alt=""
                                onError={() => {
                                  if (useLocal) {
                                    setFailedLocalCoverIds((prev) => {
                                      if (prev.has(item.id)) return prev
                                      const next = new Set(prev)
                                      next.add(item.id)
                                      return next
                                    })
                                  }
                                }}
                              />
                            )
                          })()}
                          <div>
                            <div className="omnimux-ttsel-title-clamp">{item.title}</div>
                            {item.syncedProductId && <span className="omnimux-ttsel-status-ok">{t('syncedBadge')}</span>}
                          </div>
                        </div>
                      </td>
                      <td className="omnimux-ttsel-num">{item.priceDisplay}</td>
                      <td className="omnimux-ttsel-num">{item.commissionRate !== null ? `${item.commissionRate}%` : '—'}</td>
                      <td className="omnimux-ttsel-num">{item.sales7d ?? '—'}</td>
                      <td className="omnimux-ttsel-num">
                        {item.channelMetrics?.creatorRatio !== null && item.channelMetrics?.creatorRatio !== undefined
                          ? `${item.channelMetrics.creatorRatio}%`
                          : '—'}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {item.channelMetrics?.productCardRatio !== null && item.channelMetrics?.productCardRatio !== undefined
                          ? `${item.channelMetrics.productCardRatio}%`
                          : '—'}
                      </td>
                      <td>
                        {item.selectionStatus === 'recheck' || item.selectionStatus === 'rejected' ? (
                          <Badge variant={selMeta.variant}>{selMeta.label}</Badge>
                        ) : (
                          <span className={item.selectionStatus === 'approved' ? 'omnimux-ttsel-status-ok' : 'omnimux-ttsel-status-text'}>
                            {selMeta.label}
                          </span>
                        )}
                      </td>
                      <td>
                        {item.assetStatus === 'generating' || item.assetStatus === 'partial' || item.assetStatus === 'failed' || item.assetStatus === 'script_ready' ? (
                          <Badge variant={assetMeta.variant}>{assetMeta.label}</Badge>
                        ) : (
                          <span className={item.assetStatus === 'ready' ? 'omnimux-ttsel-status-ok' : 'omnimux-ttsel-status-text'}>
                            {assetMeta.label}
                          </span>
                        )}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {(item.generatedImages || []).filter((x) => x.status === 'ready').length}/10 {' '}
                        {(item.generatedVideos || []).filter((x) => x.status === 'ready').length}/5
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setStudioItem(item)
                            setStudioTab('image')
                          }}
                        >
                          {t('assetStudio')}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ModalDialog
        open={Boolean(active && statusModalOpen)}
        onClose={() => setStatusModalOpen(false)}
        title={`${t('modalStatusTitle')} (${chosenIds.length})`}
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setStatusModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" loading={busy} onClick={handleBatchStatus}>
              {t('updateStatusSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-ttsel-stack-12">
          <DropdownSelect
            aria-label={t('targetStatusAria')}
            value={targetStatus}
            options={[
              { value: 'approved', label: t('selApproved') },
              { value: 'pending_review', label: t('selPendingReview') },
              { value: 'recheck', label: t('selRecheck') },
              { value: 'rejected', label: t('selRejected') },
            ]}
            onChange={setTargetStatus}
          />
          <textarea
            className="omnimux-ttsel-textarea"
            placeholder={t('reviewNotesPlaceholder')}
            value={reviewNotes}
            onChange={(e) => setReviewNotes(e.target.value)}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(active && scriptModalOpen)}
        onClose={() => setScriptModalOpen(false)}
        title={`${t('modalScriptTitle')} (${chosenIds.length})`}
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setScriptModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" onClick={() => handleGenerateScript(chosenIds)}>
              {t('startGenScript')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-ttsel-field">
          <label className="omnimux-ttsel-label" htmlFor="ttsel-selling-points">
            {t('sellingPointsLabel')}
          </label>
          <textarea
            id="ttsel-selling-points"
            className="omnimux-ttsel-textarea"
            placeholder={t('sellingPointsPlaceholder')}
            value={extraSellingPoints}
            onChange={(e) => setExtraSellingPoints(e.target.value)}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(active && genModalKind)}
        onClose={() => setGenModalKind('')}
        title={
          genModalKind === 'image'
            ? `${t('modalGenImageTitle')} (${chosenIds.length})`
            : `${t('modalGenVideoTitle')} (${chosenIds.length})`
        }
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setGenModalKind('')}>
              {t('cancel')}
            </Button>
            <Button variant="primary" onClick={() => handleGenerateMedia(genModalKind, chosenIds)}>
              {genModalKind === 'image' ? t('startGenImages') : t('startGenVideos')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-ttsel-stack-12">
          <InputField
            label={genModalKind === 'image' ? t('countPerProdImgLabel') : t('countPerProdVidLabel')}
            value={genCount}
            onChange={(e) => setGenCount(e.target.value)}
          />
          <label className="omnimux-ttsel-check-row">
            <input type="checkbox" checked={skipExisting} onChange={(e) => setSkipExisting(e.target.checked)} />
            <span>{t('skipExistingAssets')}</span>
          </label>
          <textarea
            className="omnimux-ttsel-textarea"
            value={genPrompt}
            onChange={(e) => setGenPrompt(e.target.value)}
            placeholder={t('customPromptPlaceholder')}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(active && studioItem)}
        onClose={() => setStudioItem(null)}
        title={studioItem ? `${t('studioTitlePrefix')}${studioItem.title.slice(0, 42)}` : t('assetStudio')}
        size="lg"
      >
        {studioItem && (
          <div className="omnimux-ttsel-stack-14">
            <Tabs
              items={[
                { id: 'image', label: `${t('studioImagesTab')} (${(studioItem.generatedImages || []).length}/10)` },
                { id: 'video', label: `${t('studioVideosTab')} (${(studioItem.generatedVideos || []).length}/5)` },
              ]}
              activeId={studioTab}
              onChange={setStudioTab}
              size="sm"
            />
            {studioTab === 'image' ? (
              <div className="omnimux-ttsel-stack-10">
                <div className="omnimux-ttsel-row">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => handleGenerateMedia('image', [studioItem.id], { countPerProduct: 2, skipExisting: false })}
                  >
                    {t('generateTwoImages')}
                  </Button>
                </div>
                {(studioItem.generatedImages || []).length === 0 ? (
                  <EmptyState compact title={t('noImagesYet')} />
                ) : (
                  <div className="omnimux-ttsel-media-grid">
                    {(studioItem.generatedImages || []).map((slot) => {
                      const isGenerating = slot.status === 'generating' || slot.status === 'queued'
                      const retryKey = `${studioItem.id}:${slot.id}`
                      return (
                        <div key={slot.id} className="omnimux-ttsel-media-card" data-slot-status={slot.status}>
                          {slot.status === 'ready' && slot.path ? (
                            <img
                              className="omnimux-ttsel-media-img"
                              src={api.assetMediaUrl(studioItem.id, slot.id)}
                              alt={studioItem.title}
                            />
                          ) : isGenerating ? (
                            <div className="omnimux-ttsel-generating-slot">{t('assetGenerating')}</div>
                          ) : (
                            <div className="omnimux-ttsel-label">{slot.error || t('slotFailedLabel')}</div>
                          )}
                          {(slot.status !== 'ready' || slot.model) && (
                            <div className="omnimux-ttsel-row">
                              {isGenerating ? (
                                <Badge variant="warning">{t('assetGenerating')}</Badge>
                              ) : slot.status !== 'ready' ? (
                                <>
                                  <Badge variant="error">{t('slotFailedLabel')}</Badge>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    loading={retryingSlotKeys.has(retryKey)}
                                    onClick={() => handleRetrySlot(studioItem.id, slot)}
                                  >
                                    {t('retrySlot')}
                                  </Button>
                                </>
                              ) : null}
                              {slot.model && <span className="omnimux-ttsel-label">{slot.model}</span>}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="omnimux-ttsel-stack-10">
                <div className="omnimux-ttsel-row">
                  <Button size="sm" variant="secondary" onClick={() => handleGenerateScript([studioItem.id])}>
                    {t('rewriteScript')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => handleGenerateMedia('video', [studioItem.id], { countPerProduct: 1, skipExisting: false })}
                  >
                    {t('generateOneVideo')}
                  </Button>
                </div>

                {studioItem.videoScript && (
                  <div className="omnimux-ttsel-script-card">
                    {studioItem.videoScript.hook && (
                      <div>
                        <span className="omnimux-ttsel-label">{t('scriptHookLabel')}: </span>
                        <strong>{studioItem.videoScript.hook}</strong>
                      </div>
                    )}
                    {Array.isArray(studioItem.videoScript.sellingPoints) && studioItem.videoScript.sellingPoints.length > 0 && (
                      <div>
                        <div className="omnimux-ttsel-label">{t('scriptSellingPointsLabel')}</div>
                        <ul>
                          {studioItem.videoScript.sellingPoints.map((pt, idx) => (
                            <li key={idx}>{pt}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {Array.isArray(studioItem.videoScript.scenes) && studioItem.videoScript.scenes.length > 0 && (
                      <div>
                        <div className="omnimux-ttsel-label">{t('scriptScenesLabel')}</div>
                        <ul>
                          {studioItem.videoScript.scenes.map((sc, idx) => (
                            <li key={idx}>
                              {typeof sc === 'string'
                                ? sc
                                : [sc.timeRange || sc.duration, sc.visual, sc.voiceover || sc.text].filter(Boolean).join(' - ')}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {studioItem.videoScript.cta && (
                      <div>
                        <span className="omnimux-ttsel-label">{t('scriptCtaLabel')}: </span>
                        <span>{studioItem.videoScript.cta}</span>
                      </div>
                    )}
                  </div>
                )}

                {(studioItem.generatedVideos || []).length === 0 ? (
                  <EmptyState compact title={t('noVideosYet')} />
                ) : (
                  <div className="omnimux-ttsel-media-grid">
                    {(studioItem.generatedVideos || []).map((slot) => {
                      const isGenerating = slot.status === 'generating' || slot.status === 'queued'
                      const retryKey = `${studioItem.id}:${slot.id}`
                      return (
                        <div key={slot.id} className="omnimux-ttsel-media-card" data-slot-status={slot.status}>
                          {slot.status === 'ready' && slot.path ? (
                            <video
                              className="omnimux-ttsel-media-video"
                              controls
                              preload="metadata"
                              src={api.assetMediaUrl(studioItem.id, slot.id)}
                            />
                          ) : isGenerating ? (
                            <div className="omnimux-ttsel-generating-video-slot">{t('assetGenerating')}</div>
                          ) : (
                            <div className="omnimux-ttsel-label">{slot.error || t('slotFailedLabel')}</div>
                          )}
                          {(slot.status !== 'ready' || slot.model) && (
                            <div className="omnimux-ttsel-row">
                              {isGenerating ? (
                                <Badge variant="warning">{t('assetGenerating')}</Badge>
                              ) : slot.status !== 'ready' ? (
                                <>
                                  <Badge variant="error">{t('slotFailedLabel')}</Badge>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    loading={retryingSlotKeys.has(retryKey)}
                                    onClick={() => handleRetrySlot(studioItem.id, slot)}
                                  >
                                    {t('retrySlot')}
                                  </Button>
                                </>
                              ) : null}
                              {slot.model && <span className="omnimux-ttsel-label">{slot.model}</span>}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </ModalDialog>

      <ConfirmModal
        open={Boolean(active && removeConfirmOpen)}
        onClose={() => setRemoveConfirmOpen(false)}
        onConfirm={handleBatchRemove}
        title={t('confirmRemoveTitle')}
        message={`${t('confirmRemovePrefix')}${chosenIds.length}${t('confirmRemoveSuffix')}`}
        confirmLabel={t('confirmRemove')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busy}
      />
    </div>
  )
}
