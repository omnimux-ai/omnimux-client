import { useEffect, useMemo, useState } from 'react'
import { ChecklistActionCardBody } from 'dsh-ui-kit/action-card'
import { Badge, InputField } from 'dsh-ui-kit/controls'
import { RECIPE_BATCH_ACTION, parseRecipeBatchDetails } from './recipe-batch-schema.js'

export { RECIPE_BATCH_ACTION, parseRecipeBatchDetails }
const STYLE_ID = 'omnimux-recipe-batch-card-styles'
const CARD_CSS = `
.omx-rb-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omx-rb-recipe-thumb {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  object-fit: cover;
  flex-shrink: 0;
  display: block;
}
.omx-rb-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omx-rb-thumb-fallback {
  width: 100%;
  height: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-2);
}
.omx-rb-thumb-empty {
  width: 100%;
  height: 100%;
  border-radius: 7px;
  border: 1px dashed var(--dsw-alias-border-l3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-2);
  box-sizing: border-box;
}
.omx-rb-receipt-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-rb-receipt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-rb-receipt-lead {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omx-rb-receipt-thumb {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  object-fit: cover;
  flex-shrink: 0;
  display: block;
}
`

function ensureCardStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CARD_CSS
  document.head.appendChild(style)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function formatText(template, params) {
  let out = String(template || '')
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function RecipeProductPlaceholderIcon({ empty }) {
  if (empty) {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" strokeDasharray="3 2" />
        <path d="M8 15l3-3 2 2 3-3 2 2" />
      </svg>
    )
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="9" cy="10" r="1.5" />
      <path d="M21 15l-5-5-9 9" />
    </svg>
  )
}

function buildProductPreviewUrl(product) {
  if (!isPlainObject(product) || typeof product.id !== 'string' || !product.id.trim()) return ''
  const coverId = typeof product.cover_media_id === 'string' && product.cover_media_id.trim()
    ? product.cover_media_id.trim()
    : (Array.isArray(product.thumbnails) && typeof product.thumbnails[0]?.id === 'string' ? product.thumbnails[0].id.trim() : '')
  if (!coverId) return ''
  return `/omnimux/products/${encodeURIComponent(product.id.trim())}?preview=${encodeURIComponent(coverId)}`
}

/**
 * Interactive checklist card body for `omnimux_recipe_batch_plan`.
 */
export function RecipeBatchActionCard({ proposal, decision, summary, fallback, act, t }) {
  useEffect(() => { ensureCardStyles() }, [])
  const details = useMemo(() => parseRecipeBatchDetails(proposal?.details), [proposal?.details])

  const [selectedMap, setSelectedMap] = useState(() => {
    const initial = {}
    for (const p of details?.products ?? []) initial[p.productId] = p.defaultSelected
    return initial
  })
  const [prefix, setPrefix] = useState(() => details?.projectNamePrefix ?? '')
  const [hydratedThumbs, setHydratedThumbs] = useState({})
  const [brokenThumbs, setBrokenThumbs] = useState({})
  const [recipeThumbBroken, setRecipeThumbBroken] = useState(false)
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    setHydratedThumbs({})
    setBrokenThumbs({})
    setRecipeThumbBroken(false)
    const missing = (details?.products ?? []).filter((p) => !p.thumbnailUrl)
    if (missing.length === 0 || typeof fetch !== 'function') return undefined
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    void (async () => {
      try {
        const res = await fetch('/omnimux/products/state', controller ? { signal: controller.signal } : undefined)
        if (!res || !res.ok) return
        const payload = await res.json()
        const products = Array.isArray(payload?.products) ? payload.products : []
        const byId = new Map()
        const byHandle = new Map()
        const byName = new Map()
        for (const prod of products) {
          if (!isPlainObject(prod)) continue
          if (typeof prod.id === 'string' && prod.id.trim()) byId.set(prod.id.trim(), prod)
          if (typeof prod.handle === 'string' && prod.handle.trim()) byHandle.set(prod.handle.trim(), prod)
          if (typeof prod.name === 'string' && prod.name.trim() && !byName.has(prod.name.trim())) {
            byName.set(prod.name.trim(), prod)
          }
        }
        const next = {}
        for (const item of missing) {
          const match = byId.get(item.productId) ?? byHandle.get(item.productId) ?? byName.get(item.name)
          const url = buildProductPreviewUrl(match)
          if (url) next[item.productId] = url
        }
        if (Object.keys(next).length > 0 && !controller?.signal.aborted) {
          setHydratedThumbs(next)
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.debug?.('[omnimux-clip:action-card] cover hydration skipped:', err instanceof Error ? err.message : String(err))
        }
      }
    })()
    return () => { controller?.abort() }
  }, [details])

  if (!details) return fallback

  const phase = decision?.phase
  const isRunning = phase === 'running'
  const settled = phase === 'done' || phase === 'partial' || phase === 'dismissed'
  const selectedIds = details.products.filter((p) => Boolean(selectedMap[p.productId])).map((p) => p.productId)

  const counts = isPlainObject(decision?.data?.counts) ? decision.data.counts : null
  let statusMessage = ''
  let statusTone = 'neutral'
  if (phase === 'dismissed') {
    statusMessage = t('actionCard.batch.dismissed')
  } else if (phase === 'running') {
    statusTone = 'warning'
    statusMessage = formatText(t('actionCard.batch.running'), {
      done: counts?.done ?? 0,
      total: counts?.total ?? selectedIds.length,
    })
  } else if (phase === 'done') {
    statusTone = 'success'
    statusMessage = formatText(t('actionCard.batch.done'), {
      done: counts?.done ?? 0,
    })
  } else if (phase === 'partial') {
    statusTone = 'warning'
    statusMessage = formatText(t('actionCard.batch.partial'), {
      done: counts?.done ?? 0,
      failed: counts?.failed ?? 0,
    })
  } else if (phase === 'canceled') {
    statusMessage = t('actionCard.batch.canceled')
  } else if (phase === 'failed') {
    statusTone = 'danger'
    statusMessage = decision?.data?.errorMessage || t('actionCard.batch.failed')
  }

  const thumbByProductId = new Map()
  for (const p of details.products) {
    const src = p.thumbnailUrl || hydratedThumbs[p.productId] || ''
    if (src) thumbByProductId.set(p.productId, src)
  }

  const headerMeta = (
    <div className="omx-rb-meta">
      {details.recipeThumbnailUrl && !recipeThumbBroken ? (
        <img
          className="omx-rb-recipe-thumb"
          src={details.recipeThumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => { setRecipeThumbBroken(true) }}
        />
      ) : null}
      {details.aspect ? <Badge size="sm" variant="neutral">{formatText(t('actionCard.batch.aspect'), { aspect: details.aspect })}</Badge> : null}
      {details.durationSec !== undefined ? <Badge size="sm" variant="neutral">{formatText(t('actionCard.batch.duration'), { sec: details.durationSec })}</Badge> : null}
      {details.segmentCount !== undefined ? <Badge size="sm" variant="neutral">{formatText(t('actionCard.batch.segments'), { n: details.segmentCount })}</Badge> : null}
      {details.estimatedCredits !== undefined ? <Badge size="sm" variant="info">{formatText(t('actionCard.batch.credits'), { n: details.estimatedCredits })}</Badge> : null}
    </div>
  )

  const receiptContent = Array.isArray(decision?.data?.items) && decision.data.items.length > 0
    ? (
        <ul className="omx-rb-receipt-list">
          {decision.data.items.map((item) => {
            const label = item.status === 'done'
              ? t('actionCard.batch.itemDone')
              : item.status === 'running'
                ? t('actionCard.batch.itemRunning')
                : item.status === 'queued'
                  ? t('actionCard.batch.itemQueued')
                  : item.status === 'canceled'
                    ? t('actionCard.batch.itemCanceled')
                    : t('actionCard.batch.itemFailed')
            const variant = item.status === 'done' ? 'success' : item.status === 'failed' ? 'error' : 'warning'
            const thumbSrc = thumbByProductId.get(item.productId) || ''
            const showThumb = Boolean(thumbSrc) && !brokenThumbs[item.productId]
            return (
              <li key={item.productId} className="omx-rb-receipt-row">
                <span className="omx-rb-receipt-lead">
                  {showThumb ? (
                    <img
                      className="omx-rb-receipt-thumb"
                      src={thumbSrc}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={() => { setBrokenThumbs((prev) => ({ ...prev, [item.productId]: true })) }}
                    />
                  ) : null}
                  <span>{item.projectName || item.productName || item.productId}</span>
                </span>
                <Badge size="sm" variant={variant}>{label}</Badge>
              </li>
            )
          })}
        </ul>
      )
    : undefined

  const callVerb = async (verb, payload) => {
    setBusy(true)
    setLocalError('')
    try {
      const result = await act(verb, payload)
      if (!result) setLocalError(t('actionCard.batch.errorTransport'))
      else if (result.status === 'refused' || result.status === 'unconfirmed') {
        setLocalError(formatText(t('actionCard.batch.errorRefused'), { reason: result.reason }))
      }
    } catch (err) {
      console.debug?.('[omnimux-clip:action-card] action failed:', verb, err instanceof Error ? err.message : String(err))
      setLocalError(t('actionCard.batch.errorTransport'))
    } finally {
      setBusy(false)
    }
  }

  const items = details.products.map((product) => {
    const thumbSrc = thumbByProductId.get(product.productId) || ''
    const showThumb = Boolean(thumbSrc) && !brokenThumbs[product.productId]
    const isEmptyMedia = product.mediaCount === 0
    return {
      id: product.productId,
      title: product.name,
      thumbnailShape: 'square',
      thumbnail: showThumb ? (
        <img
          className="omx-rb-thumb-img"
          src={thumbSrc}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => { setBrokenThumbs((prev) => ({ ...prev, [product.productId]: true })) }}
        />
      ) : (
        <span className={isEmptyMedia ? 'omx-rb-thumb-empty' : 'omx-rb-thumb-fallback'}>
          <RecipeProductPlaceholderIcon empty={isEmptyMedia} />
        </span>
      ),
      badge: (
        <>
          {product.mediaCount !== undefined ? (
            <Badge size="sm" variant="neutral">
              {product.mediaCount > 0
                ? formatText(t('actionCard.batch.mediaCount'), { n: product.mediaCount })
                : t('actionCard.batch.noMedia')}
            </Badge>
          ) : null}
          {product.warning ? <Badge size="sm" variant="warning">{t('actionCard.batch.warningTag')}</Badge> : null}
        </>
      ),
      subtitle: product.warning || t('actionCard.batch.itemHint'),
      checked: Boolean(selectedMap[product.productId]),
      locked: isRunning,
    }
  })

  return (
    <ChecklistActionCardBody
      summary={summary}
      headerMeta={headerMeta}
      toolbarExtra={!isRunning ? (
        <InputField
          label={t('actionCard.batch.prefixLabel')}
          placeholder={t('actionCard.batch.prefixPlaceholder')}
          maxLength={40}
          value={prefix}
          disabled={busy}
          onChange={(e) => { setPrefix(e.target.value) }}
        />
      ) : undefined}
      selectionCountLabel={formatText(t('actionCard.batch.selectCount'), {
        selected: selectedIds.length,
        total: details.products.length,
      })}
      showSelectAll={!isRunning}
      selectAllLabel={t('actionCard.batch.selectAll')}
      clearAllLabel={t('actionCard.batch.clearAll')}
      items={isRunning ? [] : items}
      onToggle={(id, checked) => { setSelectedMap((prev) => ({ ...prev, [id]: checked })) }}
      onToggleAll={(nextAll) => {
        const next = {}
        for (const p of details.products) next[p.productId] = nextAll
        setSelectedMap(next)
      }}
      receiptContent={receiptContent}
      statusMessage={statusMessage}
      statusTone={statusTone}
      errorMessage={localError}
      settled={settled}
      busy={busy}
      dismissLabel={!isRunning ? t('actionCard.batch.dismiss') : undefined}
      onDismiss={!isRunning ? () => { void callVerb('dismiss') } : undefined}
      secondaryAction={isRunning ? {
        label: t('actionCard.batch.refresh'),
        loading: busy,
        onClick: () => { void callVerb('refresh') },
      } : undefined}
      primaryLabel={!isRunning ? formatText(t('actionCard.batch.start'), { n: selectedIds.length }) : undefined}
      primaryDisabled={selectedIds.length === 0}
      primaryLoading={busy && !isRunning}
      onPrimary={!isRunning ? () => {
        const trimmedPrefix = prefix.trim()
        const payload = trimmedPrefix
          ? { productIds: selectedIds, projectNamePrefix: trimmedPrefix }
          : { productIds: selectedIds }
        void callVerb('start', payload)
      } : undefined}
    />
  )
}
