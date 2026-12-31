import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { getCachedPickersChunk, loadPickersChunk } from '../lazy-pickers-loader.js'
import { buildAgentTabs, findSelectedModel, formatEffortLabel, tabForProvider } from './catalog.js'
import { ChevronDownIcon, SwitcherBrandIcon } from './icons.jsx'
import { getGlobalComposerSwitcherStore } from './store.js'

/**
 * Replacement occupant for `conversation.input.model` (priority -10).
 * Intentionally omits DSH's child slots and uses `aria-haspopup="dialog"` plus
 * isolated `omx-cs-*` class names so legacy `composer-compact.js` fixed-"模型"
 * CSS overrides never hijack this trigger.
 */
export function ComposerSwitcherTrigger({
  available = true,
  locked = false,
  directory,
  load,
  select,
  refreshCatalog,
  isBlank,
  sessionId,
  t,
  useDocumentPortal,
  store: storeProp,
  popoverComponent,
}) {
  const store = storeProp || getGlobalComposerSwitcherStore()
  const state = useSyncExternalStore(
    (fn) => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const extState = useSyncExternalStore(
    (fn) => store.subscribe(fn),
    () => store.getSnapshot(),
  )
  const [open, setOpen] = useState(false)
  const [pickersMod, setPickersMod] = useState(() => getCachedPickersChunk())
  const [chunkError, setChunkError] = useState(false)
  const triggerRef = useRef(null)

  const tr = useCallback((key, params, fallback) => {
    if (typeof t !== 'function') return fallback
    const val = t(key, params)
    return typeof val === 'string' && val && val !== key ? val : fallback
  }, [t])

  useEffect(() => {
    if (!available) return
    void store.load({ force: false })
  }, [available, store])

  useEffect(() => {
    if (!open || popoverComponent || pickersMod) return undefined
    let cancelled = false
    setChunkError(false)
    loadPickersChunk()
      .then((mod) => { if (!cancelled) setPickersMod(mod) })
      .catch(() => { if (!cancelled) setChunkError(true) })
    return () => { cancelled = true }
  }, [open, popoverComponent, pickersMod])

  const tabs = useMemo(
    () => buildAgentTabs({ groups: state.groups, agents: extState.agents, byokConfig: extState.byokConfig, t: tr }),
    [state.groups, extState.agents, extState.byokConfig, tr],
  )
  const selected = useMemo(() => findSelectedModel(tabs, state.current), [tabs, state.current])
  const tabId = tabForProvider(state.current?.provider)
  const displayName = selected?.model?.name
    || state.current?.model
    || tr('composerSwitcher.triggerFallback', undefined, '选择模型')
  const effortId = state.current?.reasoningEffort ?? selected?.model?.reasoning?.defaultEffort
  const effortLabel = selected?.model?.reasoning?.efforts?.length
    ? formatEffortLabel(effortId, '', tr)
    : (state.retainedEffort || '')

  const handleClose = useCallback((restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) {
      queueMicrotask(() => { triggerRef.current?.focus?.() })
    }
  }, [])

  if (!available) return null

  const PopoverComp = popoverComponent || pickersMod?.ComposerSwitcherPopover

  return (
    <div className="omx-cs-root" data-omx-composer-switcher-root="true">
      <button // exempt-ui01: 输入框模型槽位触发胶囊（隔离旧版样式覆盖）
        ref={triggerRef}
        type="button"
        className="omx-cs-trigger"
        data-omx-composer-switcher-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={effortLabel ? `${displayName} ${effortLabel}` : displayName}
        title={effortLabel ? `${displayName} ${effortLabel}` : displayName}
        disabled={locked}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev
            if (next) load?.()
            else store.clearStaged(sessionId)
            return next
          })
        }}
      >
        <SwitcherBrandIcon id={tabId} size={15} />
        <span className="omx-cs-name">{displayName}</span>
        {effortLabel ? <span className="omx-cs-effort-tag">{effortLabel}</span> : null}
        <ChevronDownIcon size={12} open={open} />
      </button>

      {open && PopoverComp ? (
        <PopoverComp
          anchorRef={triggerRef}
          sessionId={sessionId}
          directory={directory}
          loadDirectory={load}
          selectModel={select}
          refreshCatalog={refreshCatalog}
          isBlank={isBlank}
          locked={locked}
          t={t}
          useDocumentPortal={useDocumentPortal}
          store={store}
          onClose={handleClose}
        />
      ) : null}

      {open && !PopoverComp && chunkError ? (
        <div className="omx-cs-chunk-error" role="alert">
          <span>{tr('composerSwitcher.error.loadPanel', undefined, '面板加载失败')}</span>
          <Button
            variant="secondary"
            size="xs"
            staticScale
            className="omx-cs-retry-btn"
            onClick={() => {
              setChunkError(false)
              loadPickersChunk()
                .then((mod) => setPickersMod(mod))
                .catch(() => setChunkError(true))
            }}
          >
            {tr('composerSwitcher.action.retry', undefined, '重试')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
