import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, InputField, ModalDialog, SearchField } from 'dsh-ui-kit'
import { AlertIcon, BatchIcon, FileIcon } from './icons.jsx'
import {
  BATCH_MAX_PRODUCTS,
  cancelRecipeBatchRequest,
  createRecipeBatchRequest,
  fetchProductsForBatch,
  getRecipeBatchRequest,
  isBatchTerminalStatus,
  listRecipeBatchesRequest,
  openClipProjectInWorkbench,
  retryRecipeBatchRequest,
} from './recipe-batch-helpers.js'

const POLL_INTERVAL_MS = 1000
const DRAFT_KEY_PREFIX = 'omnimux-assets:recipe-batch-draft:'

function readDraft(assetId) {
  if (!assetId || typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(`${DRAFT_KEY_PREFIX}${assetId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      selectedIds: Array.isArray(parsed.selectedIds)
        ? parsed.selectedIds.filter((id) => typeof id === 'string' && id.trim() !== '').slice(0, BATCH_MAX_PRODUCTS)
        : [],
      projectNamePrefix: typeof parsed.projectNamePrefix === 'string' ? parsed.projectNamePrefix.slice(0, 40) : '',
    }
  } catch (err) {
    console.debug('[omnimux-assets] RecipeBatchModal draft read failed:', err)
    return null
  }
}

function writeDraft(assetId, draft) {
  if (!assetId || typeof sessionStorage === 'undefined') return
  try {
    const selectedIds = Array.isArray(draft?.selectedIds) ? draft.selectedIds : []
    const projectNamePrefix = typeof draft?.projectNamePrefix === 'string' ? draft.projectNamePrefix : ''
    if (selectedIds.length === 0 && projectNamePrefix === '') {
      sessionStorage.removeItem(`${DRAFT_KEY_PREFIX}${assetId}`)
      return
    }
    sessionStorage.setItem(`${DRAFT_KEY_PREFIX}${assetId}`, JSON.stringify({ selectedIds, projectNamePrefix }))
  } catch (err) {
    console.debug('[omnimux-assets] RecipeBatchModal draft write failed:', err)
  }
}

function clearDraft(assetId) {
  if (!assetId || typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(`${DRAFT_KEY_PREFIX}${assetId}`)
  } catch (err) {
    console.debug('[omnimux-assets] RecipeBatchModal draft clear failed:', err)
  }
}

const STATUS_KEY = {
  queued: 'recipeBatch.statusQueued',
  running: 'recipeBatch.statusRunning',
  done: 'recipeBatch.statusDone',
  failed: 'recipeBatch.statusFailed',
  canceled: 'recipeBatch.statusCanceled',
}

function ProductThumb({ product }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    setBroken(false)
  }, [product?.id, product?.cover_media_id])

  if (product?.cover_media_id && !broken) {
    const src = `/omnimux/products/${encodeURIComponent(product.id)}?preview=${encodeURIComponent(product.cover_media_id)}`
    return (
      <span className="omnimux-recipe-batch-thumb">
        <img
          src={src}
          alt=""
          className="omnimux-recipe-batch-thumb-img"
          onError={() => setBroken(true)}
        />
      </span>
    )
  }
  return (
    <span className="omnimux-recipe-batch-thumb omnimux-recipe-batch-thumb--empty" aria-hidden="true">
      <FileIcon size={15} />
    </span>
  )
}

/**
 * Two-step modal for replicating one Clip recipe across multiple library products:
 * Step 1 loads `/omnimux/products/state` and lets the user pick up to 20 products.
 * Step 2 tracks the Host sequential queue `/omnimux-clip/api/recipe-batches/:id` with
 * live cancel, retry, and direct Clip Studio navigation.
 */
export function RecipeBatchModal({
  asset,
  t,
  onClose,
  initialBatch = null,
  workbench,
  pollIntervalMs = POLL_INTERVAL_MS,
}) {
  const [step, setStep] = useState(initialBatch ? 'queue' : 'select')
  const [products, setProducts] = useState([])
  const [loadingProducts, setLoadingProducts] = useState(!initialBatch)
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState([])
  const [projectNamePrefix, setProjectNamePrefix] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [batch, setBatch] = useState(initialBatch)
  const [recentBatch, setRecentBatch] = useState(null)
  const [queueBusy, setQueueBusy] = useState(false)
  const [queueError, setQueueError] = useState('')
  const [openingId, setOpeningId] = useState('')
  const draftLoadedForRef = useRef('')

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadProducts = useCallback(async (signal) => {
    setLoadingProducts(true)
    setLoadError('')
    const res = await fetchProductsForBatch({ signal })
    if (!mountedRef.current || res.aborted) return
    if (res.ok) {
      setProducts(res.products)
      setLoadingProducts(false)
      return
    }
    setProducts([])
    setLoadingProducts(false)
    setLoadError(res.error || t('recipeBatch.loadProductsFailed'))
  }, [t])

  useEffect(() => {
    if (!asset?.id) return undefined
    const savedDraft = initialBatch ? null : readDraft(asset.id)
    draftLoadedForRef.current = asset.id
    setStep(initialBatch ? 'queue' : 'select')
    setBatch(initialBatch)
    setRecentBatch(null)
    setSelectedIds(savedDraft?.selectedIds ?? [])
    setQuery('')
    setProjectNamePrefix(savedDraft?.projectNamePrefix ?? '')
    setSubmitError('')
    setQueueError('')
    if (initialBatch) return undefined

    const controller = new AbortController()
    void loadProducts(controller.signal)
    void listRecipeBatchesRequest(asset.id, { limit: 1, signal: controller.signal }).then((res) => {
      if (!mountedRef.current || controller.signal.aborted || res.aborted || !res.ok) return
      const latest = res.batches[0]
      if (!latest?.batchId) return
      if (!isBatchTerminalStatus(latest.status)) {
        setBatch(latest)
        setQueueError('')
        setStep('queue')
      } else {
        setRecentBatch(latest)
      }
    })
    return () => controller.abort()
  }, [asset?.id, initialBatch, loadProducts])

  useEffect(() => {
    if (!asset?.id || initialBatch || draftLoadedForRef.current !== asset.id) return
    writeDraft(asset.id, { selectedIds, projectNamePrefix })
  }, [asset?.id, initialBatch, selectedIds, projectNamePrefix])

  const isTerminal = isBatchTerminalStatus(batch?.status)

  useEffect(() => {
    if (step !== 'queue' || !batch?.batchId || isTerminal) return undefined
    let active = true
    let timer = null
    const controller = new AbortController()
    const batchId = batch.batchId
    const schedule = () => {
      if (!active) return
      timer = setTimeout(async () => {
        if (!active || controller.signal.aborted) return
        const res = await getRecipeBatchRequest(batchId, { signal: controller.signal })
        if (!active || !mountedRef.current || controller.signal.aborted || res.aborted) return
        if (res.ok && res.batch) {
          setBatch(res.batch)
          setQueueError('')
          if (!isBatchTerminalStatus(res.batch.status)) {
            schedule()
          }
          return
        }
        if (res.error) setQueueError(res.error)
        schedule()
      }, pollIntervalMs)
    }
    schedule()
    return () => {
      active = false
      controller.abort()
      if (timer !== null) clearTimeout(timer)
    }
  }, [step, batch?.batchId, isTerminal, pollIntervalMs])

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return products
    return products.filter((p) => (
      String(p?.name || '').toLowerCase().includes(q)
      || String(p?.brand || '').toLowerCase().includes(q)
      || String(p?.selling_points || '').toLowerCase().includes(q)
    ))
  }, [products, query])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  if (!asset) return null

  const toggleProduct = (productId) => {
    setSubmitError('')
    setSelectedIds((prev) => {
      if (prev.includes(productId)) {
        return prev.filter((id) => id !== productId)
      }
      if (prev.length >= BATCH_MAX_PRODUCTS) {
        setSubmitError(t('recipeBatch.maxReached').replace('{max}', String(BATCH_MAX_PRODUCTS)))
        return prev
      }
      return [...prev, productId]
    })
  }

  const handleSelectAllFiltered = () => {
    setSubmitError('')
    const filteredIds = filteredProducts.map((p) => p.id).filter(Boolean)
    if (filteredIds.length === 0) return
    const next = [...selectedIds]
    for (const id of filteredIds) {
      if (next.length >= BATCH_MAX_PRODUCTS) break
      if (!next.includes(id)) next.push(id)
    }
    if (filteredIds.some((id) => !next.includes(id))) {
      setSubmitError(t('recipeBatch.maxReached').replace('{max}', String(BATCH_MAX_PRODUCTS)))
    }
    setSelectedIds(next)
  }

  const handleClearSelection = () => {
    setSubmitError('')
    setSelectedIds([])
  }

  const handleStartBatch = async () => {
    if (selectedIds.length === 0 || submitting) return
    setSubmitting(true)
    setSubmitError('')
    const res = await createRecipeBatchRequest({
      recipeAssetId: asset.id,
      productIds: selectedIds,
      projectNamePrefix,
    })
    if (!mountedRef.current) return
    setSubmitting(false)
    if (!res.ok || !res.batch) {
      setSubmitError(res.error || t('recipeBatch.createFailed'))
      return
    }
    clearDraft(asset.id)
    setBatch(res.batch)
    setRecentBatch(null)
    setQueueError('')
    setStep('queue')
  }

  const handleCancelRemaining = async () => {
    if (!batch?.batchId || queueBusy) return
    setQueueBusy(true)
    setQueueError('')
    const res = await cancelRecipeBatchRequest(batch.batchId)
    if (!mountedRef.current) return
    setQueueBusy(false)
    if (res.ok && res.batch) {
      setBatch(res.batch)
    } else {
      setQueueError(res.error || t('recipeBatch.actionFailed'))
    }
  }

  const handleRetry = async (productIds) => {
    if (!batch?.batchId || queueBusy) return
    setQueueBusy(true)
    setQueueError('')
    const res = await retryRecipeBatchRequest(batch.batchId, { productIds })
    if (!mountedRef.current) return
    setQueueBusy(false)
    if (res.ok && res.batch) {
      setBatch(res.batch)
    } else {
      setQueueError(res.error || t('recipeBatch.actionFailed'))
    }
  }

  const handleOpenProject = async (projectId) => {
    if (!projectId || openingId) return
    setOpeningId(projectId)
    const res = await openClipProjectInWorkbench(projectId, workbench)
    if (!mountedRef.current) return
    setOpeningId('')
    if (res.ok) {
      onClose?.()
      return
    }
    setQueueError(res.error || t('recipeBatch.openClipFailed'))
  }

  const counts = batch?.counts ?? { total: 0, queued: 0, running: 0, done: 0, failed: 0, canceled: 0 }
  const finishedCount = counts.done + counts.failed + counts.canceled
  const progressPct = counts.total > 0 ? Math.min(100, Math.round((finishedCount / counts.total) * 100)) : 0
  const retryableCount = counts.failed + counts.canceled
  const queueItems = Array.isArray(batch?.items) ? batch.items : []

  const footer = step === 'select' ? (
    <div className="omnimux-recipe-batch-footer">
      <Button type="button" variant="secondary" onClick={onClose}>
        {t('recipeBatch.cancel')}
      </Button>
      <Button
        type="button"
        variant="primary"
        disabled={selectedIds.length === 0 || submitting}
        loading={submitting}
        onClick={handleStartBatch}
      >
        {t('recipeBatch.start')}
      </Button>
    </div>
  ) : (
    <div className="omnimux-recipe-batch-footer">
      {!isTerminal ? (
        <Button type="button" variant="secondary" disabled={queueBusy} loading={queueBusy} onClick={handleCancelRemaining}>
          {t('recipeBatch.cancelRemaining')}
        </Button>
      ) : (
        <>
          <Button
            type="button"
            variant="ghost"
            disabled={queueBusy}
            onClick={() => {
              setStep('select')
              if (products.length === 0 && !loadingProducts) {
                void loadProducts()
              }
            }}
          >
            {t('recipeBatch.backToSelect')}
          </Button>
          {retryableCount > 0 ? (
            <Button type="button" variant="secondary" disabled={queueBusy} loading={queueBusy} onClick={() => handleRetry()}>
              {t('recipeBatch.retryFailed')}
            </Button>
          ) : null}
        </>
      )}
      <Button type="button" variant={isTerminal ? 'primary' : 'secondary'} onClick={onClose}>
        {isTerminal ? t('recipeBatch.doneBtn') : t('recipeBatch.close')}
      </Button>
    </div>
  )

  return (
    <ModalDialog
      open={Boolean(asset)}
      onClose={onClose}
      title={t('recipeBatch.title')}
      titleIcon={<BatchIcon size={16} />}
      closeLabel={t('recipeBatch.close')}
      size="lg"
      className="omnimux-recipe-batch-dialog"
      contentClassName="omnimux-recipe-batch-body"
      footer={footer}
    >
      <div className="omnimux-recipe-batch-shell omnimux-assets-form">
        <div className="omnimux-recipe-batch-recipe-bar">
          <span className="omnimux-recipe-batch-recipe-name" title={asset.name || t('recipeBatch.untitledRecipe')}>
            {asset.name || t('recipeBatch.untitledRecipe')}
          </span>
          {step === 'select' ? (
            <span className="omnimux-recipe-batch-recipe-meta">
              {recentBatch?.batchId ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setBatch(recentBatch)
                    setQueueError('')
                    setStep('queue')
                  }}
                >
                  {t('recipeBatch.viewLatestBatch')}
                </Button>
              ) : null}
              <span className="omnimux-recipe-batch-counter" data-full={selectedIds.length >= BATCH_MAX_PRODUCTS ? 'true' : 'false'}>
                {t('recipeBatch.selectedCount')
                  .replace('{n}', String(selectedIds.length))
                  .replace('{max}', String(BATCH_MAX_PRODUCTS))}
              </span>
            </span>
          ) : (
            <span className="omnimux-recipe-batch-counter">
              {t('recipeBatch.progressCount')
                .replace('{done}', String(counts.done))
                .replace('{total}', String(counts.total))}
            </span>
          )}
        </div>

        {step === 'select' ? (
          <div className="omnimux-recipe-batch-step" data-step="select">
            <div className="omnimux-recipe-batch-toolbar">
              <div className="omnimux-recipe-batch-search">
                <SearchField
                  placeholder={t('recipeBatch.searchPlaceholder')}
                  value={query}
                  onValueChange={setQuery}
                  onClear={() => setQuery('')}
                  stretch
                />
              </div>
              <div className="omnimux-recipe-batch-toolbar-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={filteredProducts.length === 0}
                  onClick={handleSelectAllFiltered}
                >
                  {t('recipeBatch.selectAll')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={selectedIds.length === 0}
                  onClick={handleClearSelection}
                >
                  {t('recipeBatch.clearSelection')}
                </Button>
              </div>
            </div>

            {loadingProducts ? (
              <div className="omnimux-recipe-batch-empty">{t('recipeBatch.loadingProducts')}</div>
            ) : loadError ? (
              <div className="omnimux-recipe-batch-error-box" role="alert">
                <span>{loadError}</span>
                <Button type="button" size="xs" variant="secondary" onClick={() => void loadProducts()}>
                  {t('recipeBatch.retry')}
                </Button>
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="omnimux-recipe-batch-empty">{t('recipeBatch.emptyProducts')}</div>
            ) : (
              <div className="omnimux-recipe-batch-list" role="group" aria-label={t('recipeBatch.productsLabel')}>
                {filteredProducts.map((product) => {
                  const checked = selectedSet.has(product.id)
                  const mediaCount = Number(product.media_count) || 0
                  return (
                    <label
                      key={product.id}
                      className="omnimux-recipe-batch-product-row"
                      data-selected={checked ? 'true' : 'false'}
                      data-product-id={product.id}
                    >
                      <input
                        type="checkbox"
                        className="omnimux-recipe-batch-checkbox"
                        checked={checked}
                        onChange={() => toggleProduct(product.id)}
                      />
                      <ProductThumb product={product} />
                      <span className="omnimux-recipe-batch-product-main">
                        <span className="omnimux-recipe-batch-product-name" title={product.name}>
                          {product.name}
                        </span>
                        <span className="omnimux-recipe-batch-product-meta">
                          {mediaCount > 0 ? (
                            <span className="omnimux-recipe-batch-media-pill">
                              {t('recipeBatch.mediaCount').replace('{n}', String(mediaCount))}
                            </span>
                          ) : (
                            <span className="omnimux-recipe-batch-warn-pill">
                              <AlertIcon size={12} />
                              {t('recipeBatch.noMediaHint')}
                            </span>
                          )}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            )}

            <div className="omnimux-recipe-batch-prefix-row">
              <InputField
                label={t('recipeBatch.prefixLabel')}
                placeholder={t('recipeBatch.prefixPlaceholder')}
                value={projectNamePrefix}
                maxLength={40}
                onChange={(event) => setProjectNamePrefix(event.target.value)}
              />
            </div>

            {submitError ? (
              <div className="omnimux-recipe-batch-inline-error" role="alert">
                {submitError}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="omnimux-recipe-batch-step" data-step="queue" data-batch-status={batch?.status || ''}>
            <div className="omnimux-recipe-batch-progress-card">
              <div className="omnimux-recipe-batch-progress-stats">
                <span className="omnimux-recipe-batch-stat" data-tone="done">
                  {t('recipeBatch.statDone').replace('{n}', String(counts.done))}
                </span>
                {counts.running > 0 ? (
                  <span className="omnimux-recipe-batch-stat" data-tone="running">
                    {t('recipeBatch.statRunning').replace('{n}', String(counts.running))}
                  </span>
                ) : null}
                {counts.queued > 0 ? (
                  <span className="omnimux-recipe-batch-stat" data-tone="queued">
                    {t('recipeBatch.statQueued').replace('{n}', String(counts.queued))}
                  </span>
                ) : null}
                {counts.failed > 0 ? (
                  <span className="omnimux-recipe-batch-stat" data-tone="failed">
                    {t('recipeBatch.statFailed').replace('{n}', String(counts.failed))}
                  </span>
                ) : null}
                {counts.canceled > 0 ? (
                  <span className="omnimux-recipe-batch-stat" data-tone="canceled">
                    {t('recipeBatch.statCanceled').replace('{n}', String(counts.canceled))}
                  </span>
                ) : null}
              </div>
              <div className="omnimux-recipe-batch-progress-track" aria-hidden="true">
                <div className="omnimux-recipe-batch-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            </div>

            {queueError ? (
              <div className="omnimux-recipe-batch-inline-error" role="alert">
                {queueError}
              </div>
            ) : null}

            <div className="omnimux-recipe-batch-queue-list">
              {queueItems.map((item) => {
                const statusLabel = t(STATUS_KEY[item.status] || 'recipeBatch.statusQueued')
                const firstWarning = Array.isArray(item.warnings) && item.warnings.length > 0 ? item.warnings[0] : ''
                return (
                  <div
                    key={item.productId}
                    className="omnimux-recipe-batch-queue-row"
                    data-product-id={item.productId}
                    data-status={item.status}
                  >
                    <div className="omnimux-recipe-batch-queue-main">
                      <div className="omnimux-recipe-batch-queue-top">
                        <span className="omnimux-recipe-batch-queue-name" title={item.productName || item.productId}>
                          {item.productName || item.productId}
                        </span>
                        <span className="omnimux-recipe-batch-status-pill" data-status={item.status}>
                          {statusLabel}
                        </span>
                      </div>
                      {item.projectName ? (
                        <div className="omnimux-recipe-batch-queue-project" title={item.projectName}>
                          {item.projectName}
                        </div>
                      ) : null}
                      {item.errorMessage ? (
                        <div className="omnimux-recipe-batch-queue-error">{item.errorMessage}</div>
                      ) : firstWarning ? (
                        <div className="omnimux-recipe-batch-queue-warning">{firstWarning}</div>
                      ) : null}
                    </div>
                    <div className="omnimux-recipe-batch-queue-action">
                      {item.status === 'done' && item.projectId ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          loading={openingId === item.projectId}
                          onClick={() => void handleOpenProject(item.projectId)}
                        >
                          {t('recipeBatch.openClip')}
                        </Button>
                      ) : (item.status === 'failed' || item.status === 'canceled') && counts.running === 0 && counts.queued === 0 ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={queueBusy}
                          onClick={() => void handleRetry([item.productId])}
                        >
                          {t('recipeBatch.retry')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  )
}
