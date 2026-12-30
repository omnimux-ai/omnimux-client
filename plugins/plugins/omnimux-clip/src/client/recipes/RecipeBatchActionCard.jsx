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
  gap: 6px;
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
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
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
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState('')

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

  const headerMeta = (
    <div className="omx-rb-meta">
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
            return (
              <li key={item.productId} className="omx-rb-receipt-row">
                <span>{item.projectName || item.productName || item.productId}</span>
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

  const items = details.products.map((product) => ({
    id: product.productId,
    title: product.name,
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
  }))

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
