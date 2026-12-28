import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DropdownSelect, Switch } from 'dsh-ui-kit'
import { filterComposerHubRows } from '../catalog/composer-list.js'
import { RuntimeModeSection } from './RuntimeModeSection.jsx'
import { useStagedConfigScope } from './staged-config-scope.js'
import {
  DEFAULT_OPERATION_AUTO,
  findCatalogModel,
  isSelectableCatalogRow,
  listedOperationsForModel,
  resolveModeRowState,
  resolveModelRowState,
  resolveToolRowState,
} from './model-settings-state.js'



/** Four type groups, each rendered as one card with one row per setting. */
const GROUPS = [
  {
    kind: 'text',
    titleKey: 'models.groupText',
    rows: [
      { key: 'defaultTextModel', labelKey: 'models.rowModel' },
      { key: 'defaultAnalysisModel', labelKey: 'taskModels.analysis', analysisOnly: true },
      { key: 'toolModel', labelKey: 'models.rowToolModel', tool: true },
    ],
  },
  {
    kind: 'image',
    titleKey: 'models.groupImage',
    rows: [
      { key: 'defaultImageModel', labelKey: 'models.rowModel' },
      { key: 'defaultImageOperation', labelKey: 'models.rowMode', mode: true },
    ],
  },
  {
    kind: 'video',
    titleKey: 'models.groupVideo',
    rows: [
      { key: 'defaultVideoModel', labelKey: 'models.rowModel' },
      { key: 'defaultVideoOperation', labelKey: 'models.rowMode', mode: true },
    ],
  },
  {
    kind: 'audio',
    titleKey: 'models.groupAudio',
    rows: [
      { key: 'defaultAudioModel', labelKey: 'models.rowModel' },
    ],
  },
]

const cap = (kind) => `${kind[0].toUpperCase()}${kind.slice(1)}`

function pickSyncTimestamp(snapshot) {
  for (const raw of [snapshot?.fetchedAt, snapshot?.generatedAt]) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed && Number.isFinite(Date.parse(trimmed))) return trimmed
  }
  return ''
}

function formatSyncTimestamp(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const parsed = Date.parse(raw)
  if (Number.isNaN(parsed)) return raw
  try {
    return new Date(parsed).toLocaleString()
  } catch {
    return raw
  }
}

/**
 * Secondary gateway-sync status panel with one explicit refresh action.
 * A successful refresh emits the same event every catalog consumer listens to.
 */
function CatalogSyncPanel({ t }) {
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [syncError, setSyncError] = useState('')
  const mountedRef = useRef(true)
  const refreshingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const load = useCallback(async () => {
    try {
      const response = await fetch('/omnimux/model-catalog?view=diagnostics')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      if (!mountedRef.current) return
      setState(data)
      setSyncError('')
    } catch (caught) {
      if (mountedRef.current) setSyncError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [])

  useEffect(() => {
    void load()
    const onUpdated = () => { void load() }
    window.addEventListener?.('omnimux:model-catalog-updated', onUpdated)
    return () => window.removeEventListener?.('omnimux:model-catalog-updated', onUpdated)
  }, [load])

  const refresh = async () => {
    if (refreshingRef.current || busy) return
    refreshingRef.current = true
    setBusy(true)
    setSyncError('')
    try {
      const response = await fetch('/omnimux/model-catalog/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || body?.status === 'failed') {
        throw new Error(body?.reason || body?.error || `HTTP ${response.status}`)
      }
      if (!mountedRef.current) return
      window.dispatchEvent?.(new CustomEvent('omnimux:model-catalog-updated'))
      await load()
    } catch (caught) {
      if (mountedRef.current) setSyncError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      refreshingRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  const snapshot = state?.snapshot
  const refreshState = state?.refresh
  const syncedAt = pickSyncTimestamp(snapshot)
  const updatedText = syncedAt ? formatSyncTimestamp(syncedAt) : t('models.syncUnknown')
  return (
    <div className="omnimux-models-card" data-section="catalog-sync">
      <div className="omnimux-models-card__head">
        <h3 className="omnimux-models-card__title">{t('models.syncTitle')}</h3>
        <p className="omnimux-models-card__desc">{t('models.syncDescription')}</p>
      </div>
      <div className="omnimux-models-card__body">
        <div className="omnimux-models-card__group-card">
          <div className="omnimux-models-card__row omnimux-models-card__sync-row">
            <div className="omnimux-models-card__row-stack">
              <span className="omnimux-models-card__row-label">{t('models.syncStatus')}</span>
              <span className="omnimux-models-card__status" role="status">
                {snapshot
                  ? `${updatedText}${snapshot.stale ? ` (${t('models.syncStale')})` : ''}`
                  : t('models.syncLoading')}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="tonal"
              className="omnimux-models-card__action"
              disabled={busy}
              loading={busy ? true : undefined}
              onClick={() => { void refresh() }}
            >
              {t('models.syncNow')}
            </Button>
          </div>
        </div>
        {refreshState?.errorCode ? (
          <p className="omnimux-models-card__error omnimux-models-card__group-error" role="alert">{t('runtime.error')}</p>
        ) : null}
        {syncError ? <p className="omnimux-models-card__error omnimux-models-card__group-error" role="alert">{syncError}</p> : null}
      </div>
    </div>
  )
}

/**
 * Consolidated model settings card on the official Plugins page.
 * Stages top-level field edits locally and writes them only on explicit save.
 * Writes go through the official config form scope.
 *
 * @param {{
 *   t: (key: string, params?: Record<string, string>) => string,
 *   scope?: {
 *     getSnapshot: () => object,
 *     subscribe: (listener: () => void) => () => void,
 *     set: (field: string, value: string) => Promise<void>,
 *     unset: (field: string) => Promise<void>,
 *   },
 * }} props
 */
export function ModelsSettingsCard({ t, scope }) {
  const draft = useStagedConfigScope(scope)
  const snapshot = draft.snapshot
  const formScope = draft.scope

  const [catalogState, setCatalogState] = useState({ status: 'loading', data: null })
  const catalog = catalogState.data
  const catalogStatus = catalogState.status
  const catalogLoadSeq = useRef(0)
  const mountedRef = useRef(true)
  const savingRef = useRef(false)
  const [error, setError] = useState('')
  const [composerError, setComposerError] = useState('')

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = () => {
      const seq = catalogLoadSeq.current + 1
      catalogLoadSeq.current = seq
      fetch('/omnimux/model-catalog')
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return response.json()
        })
        .then((body) => {
          if (!cancelled && seq === catalogLoadSeq.current) {
            setCatalogState({ status: 'ready', data: body })
            setError('')
          }
        })
        .catch((caught) => {
          if (!cancelled && seq === catalogLoadSeq.current) {
            setCatalogState((prev) => (prev.data ? prev : { status: 'error', data: null }))
            setError(caught instanceof Error ? caught.message : String(caught))
          }
        })
    }
    load()
    const onUpdated = () => load()
    window.addEventListener?.('omnimux:model-catalog-updated', onUpdated)
    return () => {
      cancelled = true
      window.removeEventListener?.('omnimux:model-catalog-updated', onUpdated)
    }
  }, [
    snapshot?.value?.defaultTextModel,
    snapshot?.value?.defaultAnalysisModel,
    snapshot?.value?.toolModel,
    snapshot?.value?.defaultImageModel,
    snapshot?.value?.defaultVideoModel,
    snapshot?.value?.defaultAudioModel,
    snapshot?.value?.defaultImageOperation,
    snapshot?.value?.defaultVideoOperation,
  ])

  const value = snapshot?.value && typeof snapshot.value === 'object' ? snapshot.value : {}
  const user = snapshot?.user && typeof snapshot.user === 'object' ? snapshot.user : {}
  const writable = snapshot?.writable === true && snapshot?.status === 'ready'
  const available = snapshot?.status === 'ready'

  /** Modes the given model publishes for the given output type, in contract order. */
  const listedOperationsFor = useCallback((kind, modelId) => {
    return listedOperationsForModel(catalog, kind, modelId)
  }, [catalog])

  /** The model a kind's mode row follows: the configured one, else the catalog default. */
  const currentModelIdFor = useCallback((kind) => {
    const chosen = value[`default${cap(kind)}Model`]
    return (typeof chosen === 'string' && chosen && chosen !== DEFAULT_OPERATION_AUTO)
      ? chosen
      : (catalog?.defaults?.[kind] || '')
  }, [value, catalog])

  /**
   * The mode actually in force: an explicit choice while the model still publishes it,
   * else the catalog recommendation, else the model's first listed mode. The picker
   * shows this value, so no "auto" concept reaches the user.
   */
  const effectiveOperationId = useCallback((kind) => {
    const chosen = value[`default${cap(kind)}Model`]
    const explicitModel = typeof chosen === 'string' && chosen && chosen !== DEFAULT_OPERATION_AUTO ? chosen : ''
    const selectableBucket = Array.isArray(catalog?.[kind])
      ? catalog[kind].filter((item) => isSelectableCatalogRow(item))
      : []
    const modelUnavailable = Boolean(explicitModel && catalogStatus === 'ready'
      && !selectableBucket.some((item) => item.id === explicitModel))
    const modelId = currentModelIdFor(kind)
    const operations = modelUnavailable ? [] : listedOperationsFor(kind, modelId)
    const configured = value[`default${cap(kind)}Operation`]
    if (typeof configured === 'string' && configured && configured !== DEFAULT_OPERATION_AUTO) {
      return configured
    }
    const recommended = catalog?.defaultOperations?.[kind]
    if (recommended && recommended.modelId === modelId
      && operations.some((op) => op.id === recommended.operationId)) {
      return recommended.operationId
    }
    return operations[0]?.id ?? ''
  }, [catalog, catalogStatus, currentModelIdFor, listedOperationsFor, value])

  const rowStateFor = useCallback((group, row) => {
    if (row.mode) {
      const storedModel = typeof value[`default${cap(group.kind)}Model`] === 'string'
        ? value[`default${cap(group.kind)}Model`]
        : ''
      const storedOperation = typeof value[row.key] === 'string' ? value[row.key] : ''
      return {
        ...resolveModeRowState({
          catalog,
          catalogStatus,
          kind: group.kind,
          storedModel,
          storedOperation,
          t,
        }),
        note: '',
      }
    }
    if (row.tool) {
      const stored = typeof value.toolModel === 'string' ? value.toolModel : ''
      return resolveToolRowState({ catalog, catalogStatus, stored, t })
    }
    const stored = typeof value[row.key] === 'string' ? value[row.key] : ''
    return resolveModelRowState({
      catalog,
      catalogStatus,
      kind: group.kind,
      analysisOnly: Boolean(row.analysisOnly),
      stored,
      t,
    })
  }, [catalog, catalogStatus, t, value])

  const currentValueForRow = useCallback((group, row) => {
    const raw = typeof value[row.key] === 'string' ? value[row.key] : ''
    const stored = row.tool ? raw.trim() : raw
    if (row.tool) return stored || 'auto'
    if (row.mode) return effectiveOperationId(group.kind) || stored || ''
    return stored || 'auto'
  }, [effectiveOperationId, value])

  const onChange = useCallback(async (field, next) => {
    if (!writable || draft.state.saving) return
    // 'auto' restores the unconfigured state: stage a clear rather than
    // persisting the sentinel. Nothing reaches the Host before save.
    if (next === 'auto' && typeof formScope.unset === 'function') {
      await formScope.unset(field)
    } else {
      await formScope.set(field, next)
    }
  }, [draft.state.saving, formScope, writable])

  const onReset = useCallback(async (field) => {
    if (!writable || draft.state.saving || typeof formScope.unset !== 'function') return
    await formScope.unset(field)
  }, [draft.state.saving, formScope, writable])

  /** Hub-listed chat models — the membership authority for the composer list. */
  const composerModels = filterComposerHubRows(catalog?.text)
  /** Ids the user keeps out of the composer list; a hub-unlisted id can never be added back. */
  const hiddenModels = Array.isArray(value.composerHiddenModels) ? value.composerHiddenModels : []

  /**
   * Flip one model's visibility in the composer list.
   *
   * This records ids to subtract and nothing more: the hub's listed set stays the
   * membership authority, so a model the hub stops listing leaves the list on its
   * own and no local setting can put it back.
   */
  const onToggleComposerModel = useCallback(async (id, visible) => {
    if (!writable || draft.state.saving) return
    const current = Array.isArray(value.composerHiddenModels) ? value.composerHiddenModels : []
    if (!visible && current.length + 1 >= composerModels.length) {
      // Hiding the last visible model would leave the composer with nothing
      // usable, and the sync refuses to write an empty list anyway. Say so
      // rather than staging a choice that cannot take effect.
      setComposerError(t('models.composerKeepOne'))
      return
    }
    const next = visible
      ? current.filter((entry) => entry !== id)
      : [...new Set([...current, id])]
    setComposerError('')
    await formScope.set('composerHiddenModels', next)
  }, [draft.state.saving, formScope, writable, value, composerModels, t])

  const discardDraft = useCallback(() => {
    setComposerError('')
    draft.discard()
  }, [draft])

  const saveDraft = useCallback(async () => {
    if (savingRef.current || draft.state.saving) return
    savingRef.current = true
    try {
      const saved = await draft.save()
      if (!mountedRef.current) return
      if (saved) {
        setComposerError('')
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('omnimux:model-catalog-updated'))
        }
      }
    } finally {
      savingRef.current = false
    }
  }, [draft])

  if (!available) return null

  return (
    <div className="omnimux-settings-sections">
      {draft.state.dirty || draft.state.saving || draft.state.failed ? (
        <div className="omnimux-settings-savebar" data-dirty="true" role="region" aria-label={t('models.unsaved')}>
          <span
            className="omnimux-settings-savebar__dot"
            data-failed={draft.state.failed ? 'true' : undefined}
            aria-hidden="true"
          />
          <span className="omnimux-settings-savebar__label" role="status">
            {draft.state.failed ? t('models.saveFailed') : t('models.unsaved')}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={draft.state.saving}
            onClick={discardDraft}
          >
            {t('models.discard')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={draft.state.saving ? true : undefined}
            disabled={!draft.state.dirty || draft.state.saving}
            onClick={() => { void saveDraft() }}
          >
            {draft.state.saving ? t('models.saving') : t('models.save')}
          </Button>
        </div>
      ) : null}
      {/* 栏目一：对话与媒体生成模型 */}
      <div className="omnimux-models-card" data-section="runtime">
        <div className="omnimux-models-card__head">
          <h3 className="omnimux-models-card__title">{t('runtime.cardTitle')}</h3>
          <p className="omnimux-models-card__desc">{t('runtime.cardDesc')}</p>
        </div>
        <div className="omnimux-models-card__body">
          <RuntimeModeSection t={t} scope={formScope} />
        </div>
      </div>

      {/* 栏目二：创作画布模型 */}
      <div className="omnimux-models-card" data-section="canvas-models">
        <div className="omnimux-models-card__head">
          <h3 className="omnimux-models-card__title">{t('models.title')}</h3>
          <p className="omnimux-models-card__desc">{t('models.description')}</p>
        </div>
        <div className="omnimux-models-card__body">
          {GROUPS.map((group) => (
            <div key={group.kind} className="omnimux-models-card__group">
              <p className="omnimux-models-card__group-title">{t(group.titleKey)}</p>
              <div className="omnimux-models-card__group-card">
                {group.rows.map((row) => {
                  const rowState = rowStateFor(group, row)
                  const options = rowState.options
                  const current = currentValueForRow(group, row)
                  const overridden = Object.prototype.hasOwnProperty.call(user, row.key)
                  const controls = (
                    <>
                      <span className="omnimux-models-card__row-label">{t(row.labelKey)}</span>
                      <div className="omnimux-models-card__row-body">
                        {overridden ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="omnimux-models-card__reset"
                            disabled={!writable || draft.state.saving}
                            onClick={() => { void onReset(row.key) }}
                          >
                            {t('models.reset')}
                          </Button>
                        ) : null}
                        <DropdownSelect
                          id={`omnimux-${row.key}`}
                          aria-label={`${t(group.titleKey)} ${t(row.labelKey)}`}
                          value={current}
                          options={options}
                          disabled={!writable || draft.state.saving || rowState.disabled}
                          placeholder={rowState.placeholder}
                          onChange={(next) => { void onChange(row.key, next) }}
                        />
                      </div>
                    </>
                  )
                  return (
                    <div
                      key={row.key}
                      className={rowState.note
                        ? 'omnimux-models-card__row omnimux-models-card__row--with-note'
                        : 'omnimux-models-card__row'}
                    >
                      <div className="omnimux-models-card__row-main">{controls}</div>
                      {rowState.note ? (
                        <p className="omnimux-models-card__row-note" data-unavailable-hint={row.key} role="status">
                          {rowState.note}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          {composerModels.length > 0 ? (
            <div className="omnimux-models-card__group" data-group="composer-models">
              <p className="omnimux-models-card__group-title">{t('models.composerTitle')}</p>
              <div className="omnimux-models-card__group-card">
                {composerModels.map((model) => {
                  const visible = !hiddenModels.includes(model.id)
                  const switchId = `omnimux-composer-${model.id}`
                  const labelId = `${switchId}-label`
                  const modelLabel = model.label || model.id
                  const isDisabled = !writable || draft.state.saving
                  return (
                    <div
                      key={model.id}
                      className={isDisabled
                        ? 'omnimux-models-card__row omnimux-models-card__toggle-row omnimux-models-card__toggle-row--disabled'
                        : 'omnimux-models-card__row omnimux-models-card__toggle-row'}
                      data-composer-model={model.id}
                    >
                      <label id={labelId} htmlFor={switchId} className="omnimux-models-card__toggle-label">
                        {modelLabel}
                      </label>
                      <Switch
                        id={switchId}
                        checked={visible}
                        disabled={isDisabled}
                        aria-labelledby={labelId}
                        onChange={(next) => { void onToggleComposerModel(model.id, next) }}
                      />
                    </div>
                  )
                })}
              </div>
              <p className="omnimux-models-card__group-foot">{t('models.composerHint')}</p>
              {composerError ? (
                <p className="omnimux-models-card__error omnimux-models-card__group-error" role="alert">
                  {composerError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        {error ? <p className="omnimux-models-card__error" role="status">{error}</p> : null}
      </div>
      <CatalogSyncPanel t={t} />
    </div>
  )
}
