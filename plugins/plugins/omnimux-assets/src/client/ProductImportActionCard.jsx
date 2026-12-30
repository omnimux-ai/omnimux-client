import { useEffect, useMemo, useState } from 'react'
import { ChecklistActionCardBody } from 'dsh-ui-kit/action-card'
import { Badge, InputField } from 'dsh-ui-kit/controls'
import { PRODUCT_IMPORT_ACTION, parseProductImportDetails } from './product-import-schema.js'

export { PRODUCT_IMPORT_ACTION, parseProductImportDetails }
const STYLE_ID = 'omnimux-product-import-card-styles'
const CARD_CSS = `
.omx-ac-receipt-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-ac-receipt-row {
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
.omx-ac-receipt-lead {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omx-ac-receipt-thumb {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  object-fit: cover;
  flex-shrink: 0;
  display: block;
}
.omx-ac-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omx-ac-thumb-fallback {
  width: 100%;
  height: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-2);
}
.omx-ac-name-input {
  max-width: 280px;
}
@media (max-width: 520px) {
  .omx-ac-name-input {
    max-width: 100%;
  }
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

function ProductThumbFallbackIcon() {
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
 * Interactive checklist card body for `omnimux_product_import_plan`.
 */
export function ProductImportActionCard({ proposal, decision, summary, fallback, act, t }) {
  useEffect(() => { ensureCardStyles() }, [])
  const details = useMemo(() => parseProductImportDetails(proposal?.details), [proposal?.details])

  const [selectedMap, setSelectedMap] = useState(() => {
    const initial = {}
    for (const item of details?.items ?? []) initial[item.id] = item.defaultSelected
    return initial
  })
  const [nameMap, setNameMap] = useState(() => {
    const initial = {}
    for (const item of details?.items ?? []) initial[item.id] = item.name
    return initial
  })
  const [hydratedThumbs, setHydratedThumbs] = useState({})
  const [brokenThumbs, setBrokenThumbs] = useState({})
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    setHydratedThumbs({})
    setBrokenThumbs({})
    const missing = (details?.items ?? []).filter((item) => item.existingProductId && !item.thumbnailUrl)
    if (missing.length === 0 || typeof fetch !== 'function') return undefined
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    void (async () => {
      try {
        const res = await fetch('/omnimux/products/state', controller ? { signal: controller.signal } : undefined)
        if (!res || !res.ok) return
        const payload = await res.json()
        const products = Array.isArray(payload?.products) ? payload.products : []
        const byId = new Map()
        for (const prod of products) {
          if (isPlainObject(prod) && typeof prod.id === 'string' && prod.id.trim()) {
            byId.set(prod.id.trim(), prod)
          }
        }
        const next = {}
        for (const item of missing) {
          const url = buildProductPreviewUrl(byId.get(item.existingProductId))
          if (url) next[item.id] = url
        }
        if (Object.keys(next).length > 0 && !controller?.signal.aborted) {
          setHydratedThumbs(next)
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.debug?.('[omnimux-assets:action-card] cover hydration skipped:', err instanceof Error ? err.message : String(err))
        }
      }
    })()
    return () => { controller?.abort() }
  }, [details])

  if (!details) return fallback

  const phase = decision?.phase
  const settled = phase === 'imported' || phase === 'dismissed'
  const selectedIds = details.items.filter((item) => Boolean(selectedMap[item.id])).map((item) => item.id)

  const rowResults = new Map()
  if (Array.isArray(decision?.data?.results)) {
    for (const row of decision.data.results) {
      if (isPlainObject(row) && typeof row.id === 'string') rowResults.set(row.id, row)
    }
  }

  let statusMessage = ''
  let statusTone = 'neutral'
  if (phase === 'dismissed') {
    statusMessage = t('actionCard.import.dismissed')
  } else if (phase === 'imported') {
    statusTone = 'success'
    statusMessage = formatText(t('actionCard.import.imported'), {
      imported: decision?.data?.importedCount ?? 0,
      updated: decision?.data?.updatedCount ?? 0,
      skipped: decision?.data?.skippedCount ?? 0,
    })
  } else if (phase === 'partial') {
    statusTone = 'warning'
    const okCount = Number(decision?.data?.importedCount ?? 0)
      + Number(decision?.data?.updatedCount ?? 0)
      + Number(decision?.data?.skippedCount ?? 0)
    statusMessage = formatText(t('actionCard.import.partial'), {
      ok: okCount,
      failed: decision?.data?.failedCount ?? 0,
    })
  } else if (phase === 'failed') {
    statusTone = 'danger'
    statusMessage = formatText(t('actionCard.import.failed'), {
      failed: decision?.data?.failedCount ?? 0,
    })
  }

  const thumbById = new Map()
  for (const item of details.items) {
    const src = item.thumbnailUrl || hydratedThumbs[item.id] || ''
    if (src) thumbById.set(item.id, src)
  }

  const receiptContent = Array.isArray(decision?.data?.results) && decision.data.results.length > 0
    ? (
        <ul className="omx-ac-receipt-list">
          {decision.data.results.map((row) => {
            const label = row.status === 'created'
              ? t('actionCard.import.receiptCreated')
              : row.status === 'updated'
                ? t('actionCard.import.receiptUpdated')
                : row.status === 'skipped'
                  ? t('actionCard.import.receiptSkipped')
                  : t('actionCard.import.receiptFailed')
            const variant = row.status === 'created' || row.status === 'updated'
              ? 'success'
              : row.status === 'skipped'
                ? 'warning'
                : 'error'
            const thumbSrc = thumbById.get(row.id) || ''
            const showThumb = Boolean(thumbSrc) && !brokenThumbs[row.id]
            return (
              <li key={row.id} className="omx-ac-receipt-row">
                <span className="omx-ac-receipt-lead">
                  {showThumb ? (
                    <img
                      className="omx-ac-receipt-thumb"
                      src={thumbSrc}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={() => { setBrokenThumbs((prev) => ({ ...prev, [row.id]: true })) }}
                    />
                  ) : null}
                  <span>{row.status === 'failed' ? row.name : `@产品/${row.name}`}</span>
                </span>
                <Badge size="sm" variant={variant}>{label}</Badge>
              </li>
            )
          })}
        </ul>
      )
    : undefined

  const handleToggle = (id, checked) => {
    setLocalError('')
    setSelectedMap((prev) => ({ ...prev, [id]: checked }))
  }

  const handleToggleAll = (nextAll) => {
    setLocalError('')
    const next = {}
    for (const item of details.items) next[item.id] = nextAll
    setSelectedMap(next)
  }

  const handleDismiss = async () => {
    setBusy(true)
    setLocalError('')
    try {
      const result = await act('dismiss')
      if (!result) setLocalError(t('actionCard.import.errorTransport'))
      else if (result.status === 'refused' || result.status === 'unconfirmed') {
        setLocalError(formatText(t('actionCard.import.errorRefused'), { reason: result.reason }))
      }
    } catch (err) {
      console.debug?.('[omnimux-assets:action-card] dismiss failed:', err instanceof Error ? err.message : String(err))
      setLocalError(t('actionCard.import.errorTransport'))
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async () => {
    if (selectedIds.length === 0) return
    const nameOverrides = {}
    for (const id of selectedIds) {
      const rawName = String(nameMap[id] ?? '').trim()
      if (!rawName || rawName.length > 40 || /[/\\\u0000-\u001f]/.test(rawName)) {
        setLocalError(t('actionCard.import.errorInvalidName'))
        return
      }
      const original = details.items.find((it) => it.id === id)
      if (original && rawName !== original.name) {
        nameOverrides[id] = rawName
      }
    }
    setBusy(true)
    setLocalError('')
    try {
      const payload = Object.keys(nameOverrides).length > 0
        ? { selectedIds, nameOverrides }
        : { selectedIds }
      const result = await act('import', payload)
      if (!result) setLocalError(t('actionCard.import.errorTransport'))
      else if (result.status === 'refused' || result.status === 'unconfirmed') {
        setLocalError(formatText(t('actionCard.import.errorRefused'), { reason: result.reason }))
      }
    } catch (err) {
      console.debug?.('[omnimux-assets:action-card] import failed:', err instanceof Error ? err.message : String(err))
      setLocalError(t('actionCard.import.errorTransport'))
    } finally {
      setBusy(false)
    }
  }

  const items = details.items.map((item) => {
    const prevRow = rowResults.get(item.id)
    const subtitleParts = [
      item.mediaCount > 0
        ? formatText(t('actionCard.import.mediaCount'), { n: item.mediaCount })
        : t('actionCard.import.noMedia'),
      item.selling_points || item.description,
    ].filter(Boolean)
    if (item.existingProductId) {
      subtitleParts.push(
        details.onConflict === 'update'
          ? t('actionCard.import.conflictHintUpdate')
          : t('actionCard.import.conflictHintSkip'),
      )
    }
    const thumbSrc = thumbById.get(item.id) || ''
    const showThumb = Boolean(thumbSrc) && !brokenThumbs[item.id]
    return {
      id: item.id,
      title: nameMap[item.id] ?? item.name,
      thumbnailShape: 'square',
      thumbnail: showThumb ? (
        <img
          className="omx-ac-thumb-img"
          src={thumbSrc}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => { setBrokenThumbs((prev) => ({ ...prev, [item.id]: true })) }}
        />
      ) : (
        <span className="omx-ac-thumb-fallback">
          <ProductThumbFallbackIcon />
        </span>
      ),
      badge: (
        <>
          <Badge size="sm" variant="neutral">
            {item.kind === 'digital' ? t('kind.digital') : t('kind.physical')}
          </Badge>
          {item.existingProductId ? (
            <Badge size="sm" variant="warning">{t('actionCard.import.conflictTag')}</Badge>
          ) : null}
        </>
      ),
      subtitle: subtitleParts.join(' | '),
      checked: Boolean(selectedMap[item.id]),
      error: prevRow?.status === 'failed' ? (prevRow.errorMessage || prevRow.errorCode) : undefined,
      detail: (
        <div className="omx-ac-name-input">
          <InputField
            aria-label={t('actionCard.import.nameLabel')}
            value={nameMap[item.id] ?? item.name}
            placeholder={t('actionCard.import.namePlaceholder')}
            maxLength={40}
            disabled={busy}
            onChange={(e) => {
              const nextVal = e.target.value
              setLocalError('')
              setNameMap((prev) => ({ ...prev, [item.id]: nextVal }))
            }}
          />
        </div>
      ),
    }
  })

  return (
    <ChecklistActionCardBody
      summary={summary}
      selectionCountLabel={formatText(t('actionCard.import.selectCount'), {
        selected: selectedIds.length,
        total: details.items.length,
      })}
      selectAllLabel={t('actionCard.import.selectAll')}
      clearAllLabel={t('actionCard.import.clearAll')}
      items={items}
      onToggle={handleToggle}
      onToggleAll={handleToggleAll}
      receiptContent={receiptContent}
      statusMessage={statusMessage}
      statusTone={statusTone}
      errorMessage={localError}
      settled={settled}
      busy={busy}
      dismissLabel={t('actionCard.import.dismiss')}
      onDismiss={() => { void handleDismiss() }}
      primaryLabel={formatText(t('actionCard.import.submit'), { n: selectedIds.length })}
      primaryDisabled={selectedIds.length === 0}
      primaryLoading={busy}
      onPrimary={() => { void handleImport() }}
    />
  )
}
