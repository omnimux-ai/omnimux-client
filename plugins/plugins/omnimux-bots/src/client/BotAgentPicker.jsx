/**
 * 1:1 Orca-aligned 3-column Agent / Model / Effort / Permission picker popover.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  CopyButton,
  IconButton,
  IconCheckOutline16,
  IconRefreshOutline14,
  createPortalSafe,
} from 'dsh-ui-kit/controls'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { EFFORT_LEVELS } from '../protocol.js'
import { containsNode, isImeComposing } from './a11y-helpers.js'
import { AgentBrandIcon } from './AgentBrandIcon.jsx'
import { PermissionPicker } from './PermissionPicker.jsx'

const CLOUD_AGENT_ID = 'cloud'

function effortLabelOf(id, t) {
  const key = String(id ?? '').trim().toLowerCase()
  if (!key) return t('effortShortDefault')
  if (key === 'minimal') return t('effortShortMinimal')
  if (key === 'low') return 'Low'
  if (key === 'medium') return 'Medium'
  if (key === 'high') return 'High'
  if (key === 'xhigh') return t('effortShortXHigh')
  if (key === 'max') return 'Max'
  return id
}

function splitRef(ref) {
  if (typeof ref !== 'string' || !ref) return null
  const idx = ref.indexOf('/')
  if (idx <= 0) return null
  return { provider: ref.slice(0, idx), model: ref.slice(idx + 1) }
}

function isLocalRef(ref) {
  return typeof ref === 'string' && ref.startsWith('local-')
}

function isDefaultModelItem(m) {
  return Boolean(m && (m.id === 'default' || splitRef(m.ref)?.model === 'default'))
}

function modelDisplayName(m, t) {
  if (!m) return ''
  if (isDefaultModelItem(m)) return t('localCliDefaultModel')
  return m.name || m.label || m.id || splitRef(m.ref)?.model || m.ref || ''
}

function modelUnavailableMeta(m, isCloud, t) {
  if (m?.selectable === false && m?.needsKey) return t('modelNeedsKey')
  if (!isCloud && m?.localInstalled === false) return t('localCliMissing')
  if (m?.selectable === false && (m?.unavailable === true || m?.reason === 'unavailable')) {
    return t('presetBroken')
  }
  return ''
}

function clampPickerPos(anchorEl, popW = 560, popH = 420) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = anchorEl?.getBoundingClientRect?.()
  const width = Math.min(popW, Math.max(260, vw - 24))
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { left: Math.max(12, Math.round((vw - width) / 2)), top: 64, width, maxHeight: Math.max(260, vh - 88) }
  }
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  const spaceBelow = vh - rect.bottom - 12
  const spaceAbove = rect.top - 12
  let top
  let maxHeight
  if (spaceBelow >= Math.min(popH, 320) || spaceBelow >= spaceAbove) {
    maxHeight = Math.max(240, Math.min(popH, spaceBelow))
    top = Math.max(12, Math.min(rect.bottom + 6, vh - maxHeight - 12))
  } else {
    maxHeight = Math.max(240, Math.min(popH, spaceAbove))
    top = Math.max(12, rect.top - maxHeight - 6)
  }
  return { left, top, width, maxHeight }
}

export function buildAgentEntries({ models = [], localAgents = {}, currentModel = '', t }) {
  const cloudModels = []
  const localModelsByRoute = new Map()
  const seenRefs = new Set()

  for (const item of models ?? []) {
    if (!item?.ref || seenRefs.has(item.ref)) continue
    seenRefs.add(item.ref)
    const refStr = String(item.ref)
    const isLocal = Boolean(item.isLocalCli === true || item.isLocal === true || isLocalRef(refStr))
    if (isLocal) {
      const route = String(item.provider ?? splitRef(refStr)?.provider ?? '')
      if (!route) continue
      const list = localModelsByRoute.get(route) ?? []
      list.push(item)
      localModelsByRoute.set(route, list)
    } else {
      cloudModels.push(item)
    }
  }

  const currentParsed = splitRef(currentModel)
  const currentRoute = currentParsed && isLocalRef(currentParsed.provider) ? currentParsed.provider : ''

  const allLocalMeta = [
    ...(Array.isArray(localAgents?.builtIn) ? localAgents.builtIn : []),
    ...(Array.isArray(localAgents?.profiles) ? localAgents.profiles : []),
    ...(Array.isArray(localAgents?.custom) ? localAgents.custom : []),
  ]
  const metaByRoute = new Map()
  for (const entry of allLocalMeta) {
    const route = entry?.route ?? entry?.id
    if (route && !metaByRoute.has(route)) metaByRoute.set(route, entry)
  }

  const railLocal = []
  const allLocalForSearch = []
  const seenRoutes = new Set()
  const pushLocal = (route, entry) => {
    if (!route || seenRoutes.has(route)) return
    seenRoutes.add(route)
    const routeModels = localModelsByRoute.get(route) ?? []
    const hasInstalledModel = routeModels.some(m => m.localInstalled !== false)
    const available = entry ? entry.available === true : hasInstalledModel
    const isCurrent = route === currentRoute
    const normalized = {
      id: route,
      name: entry?.name || routeModels[0]?.providerName || route,
      isCloud: false,
      isProfile: route.includes('@'),
      available,
      signedIn: entry?.signedIn ?? null,
      signIn: entry?.signIn || '',
      railOrder: typeof entry?.railOrder === 'number' ? entry.railOrder : (route.startsWith('local-acp-') ? 800 : 900),
      permissionModes: entry ? (entry.permissionModes ?? null) : null,
      models: routeModels,
      kind: entry?.kind ?? 'acp',
    }
    allLocalForSearch.push(normalized)
    if (available || isCurrent) railLocal.push(normalized)
  }

  for (const [route, entry] of metaByRoute.entries()) pushLocal(route, entry)
  for (const route of localModelsByRoute.keys()) pushLocal(route, metaByRoute.get(route))
  if (currentRoute && !seenRoutes.has(currentRoute)) pushLocal(currentRoute, undefined)

  railLocal.sort((a, b) => a.railOrder - b.railOrder || a.name.localeCompare(b.name))
  allLocalForSearch.sort((a, b) => a.railOrder - b.railOrder || a.name.localeCompare(b.name))

  const cloudEntry = {
    id: CLOUD_AGENT_ID,
    name: t('modelGroupCloud'),
    isCloud: true,
    isProfile: false,
    available: true,
    signedIn: null,
    signIn: '',
    railOrder: 0,
    permissionModes: null,
    models: cloudModels,
  }

  const railEntries = [cloudEntry, ...railLocal]
  const searchEntries = [cloudEntry, ...allLocalForSearch]
  return { railEntries, searchEntries, cloudEntry, metaByRoute }
}

export function BotAgentPicker({
  id,
  value = '',
  effort = '',
  permission = '',
  models = [],
  localAgents = {},
  permissionsCatalog,
  isPrivate = false,
  loadingCatalogs = false,
  disabled = false,
  onChange,
  onRefreshAll,
  onProbeAgentModels,
  t,
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeAgentId, setActiveAgentId] = useState(CLOUD_AGENT_ID)
  const [refreshing, setRefreshing] = useState(false)
  const [probingRoute, setProbingRoute] = useState('')
  const [probeErrorByRoute, setProbeErrorByRoute] = useState({})
  const [probedModelsByRoute, setProbedModelsByRoute] = useState({})
  const [pos, setPos] = useState({ left: 16, top: 80, width: 560, maxHeight: 420 })

  const triggerRef = useRef(null)
  const popRef = useRef(null)
  const searchInputRef = useRef(null)
  const probedOnceRef = useRef(new Set())
  const probeGenRef = useRef(new Map())
  const wasOpenRef = useRef(false)
  const popId = useId()

  const mergedModels = useMemo(() => {
    const out = []
    const seen = new Set()
    for (const item of models ?? []) {
      if (!item?.ref || seen.has(item.ref)) continue
      seen.add(item.ref)
      out.push(item)
    }
    for (const [route, list] of Object.entries(probedModelsByRoute)) {
      for (const m of list ?? []) {
        if (!m?.id) continue
        const ref = m.ref ?? `${route}/${m.id}`
        if (seen.has(ref)) continue
        seen.add(ref)
        out.push({
          ...m,
          ref,
          provider: route,
          isLocalCli: true,
          localInstalled: true,
          selectable: m.selectable !== false,
        })
      }
    }
    return out
  }, [models, probedModelsByRoute])

  const { railEntries, searchEntries } = useMemo(
    () => buildAgentEntries({ models: mergedModels, localAgents, currentModel: value, t }),
    [mergedModels, localAgents, value, t],
  )

  useEffect(() => {
    const justOpened = !wasOpenRef.current && open
    wasOpenRef.current = open
    if (!justOpened) return
    const parsed = splitRef(value)
    if (parsed && isLocalRef(parsed.provider) && railEntries.some(e => e.id === parsed.provider)) {
      setActiveAgentId(parsed.provider)
    } else if (railEntries.some(e => e.id === CLOUD_AGENT_ID)) {
      setActiveAgentId(CLOUD_AGENT_ID)
    } else {
      setActiveAgentId(railEntries[0]?.id ?? CLOUD_AGENT_ID)
    }
  }, [open, value, railEntries])

  useEffect(() => {
    if (!open) return
    if (!railEntries.some(e => e.id === activeAgentId)) {
      setActiveAgentId(railEntries[0]?.id ?? CLOUD_AGENT_ID)
    }
  }, [open, railEntries, activeAgentId])

  const activeEntry = useMemo(
    () => railEntries.find(e => e.id === activeAgentId) ?? railEntries[0],
    [railEntries, activeAgentId],
  )

  const selectedModelMeta = useMemo(
    () => (value ? mergedModels.find(m => m.ref === value) : undefined),
    [mergedModels, value],
  )

  const selectedAgentEntry = useMemo(() => {
    if (!value) return undefined
    const parsed = splitRef(value)
    if (!parsed) return undefined
    if (isLocalRef(parsed.provider)) {
      return railEntries.find(e => e.id === parsed.provider)
    }
    return railEntries.find(e => e.id === CLOUD_AGENT_ID)
  }, [value, railEntries])

  const effortTargetModel = useMemo(() => {
    if (!selectedModelMeta || !activeEntry) return undefined
    const p = selectedModelMeta.provider ?? splitRef(selectedModelMeta.ref)?.provider ?? ''
    if (activeEntry.isCloud && !isLocalRef(p)) return selectedModelMeta
    if (!activeEntry.isCloud && p === activeEntry.id) return selectedModelMeta
    return undefined
  }, [selectedModelMeta, activeEntry])

  const isLocalActive = Boolean(activeEntry && !activeEntry.isCloud)
  const rawEfforts = useMemo(() => {
    if (effortTargetModel?.reasoning?.efforts?.length > 0) {
      return effortTargetModel.reasoning.efforts
    }
    if (effortTargetModel && isLocalActive) return []
    if (isLocalActive) {
      const aggregated = []
      const seen = new Set()
      for (const m of activeEntry?.models ?? []) {
        for (const item of m?.reasoning?.efforts ?? []) {
          const eid = String(item?.id ?? '').trim()
          if (!eid || seen.has(eid)) continue
          seen.add(eid)
          aggregated.push(item)
        }
      }
      if (aggregated.length > 0) return aggregated
      if (
        probingRoute === activeEntry?.id
        || activeEntry?.kind === 'codex'
        || activeEntry?.kind === 'claude'
      ) {
        return EFFORT_LEVELS.map(eid => ({ id: eid, name: eid }))
      }
      return []
    }
    return EFFORT_LEVELS.map(eid => ({ id: eid, name: eid }))
  }, [effortTargetModel, isLocalActive, activeEntry, probingRoute])

  const effortOptions = useMemo(() => {
    const opts = [{ id: '', label: effortLabelOf('', t) }]
    const seen = new Set([''])
    for (const item of rawEfforts) {
      const eid = String(item?.id ?? '').trim()
      if (!eid || seen.has(eid)) continue
      seen.add(eid)
      opts.push({ id: eid, label: effortLabelOf(eid, t) })
    }
    return opts
  }, [rawEfforts, t])

  const isSearching = search.trim().length > 0
  const searchResults = useMemo(() => {
    if (!isSearching) return { agents: [], models: [] }
    const q = search.trim().toLowerCase()
    const matchedAgents = searchEntries.filter(entry =>
      entry.name.toLowerCase().includes(q) || entry.id.toLowerCase().includes(q),
    )
    const matchedModels = []
    for (const entry of searchEntries) {
      for (const m of entry.models) {
        const hay = `${m.name ?? ''} ${m.label ?? ''} ${m.id ?? ''} ${m.providerName ?? ''} ${entry.name} ${m.ref}`.toLowerCase()
        if (hay.includes(q)) {
          matchedModels.push({ entry, model: m })
        }
      }
    }
    return { agents: matchedAgents, models: matchedModels }
  }, [isSearching, search, searchEntries])

  async function probeRoute(route, { force = false } = {}) {
    if (!route || route === CLOUD_AGENT_ID || typeof onProbeAgentModels !== 'function') return
    if (!force && probedOnceRef.current.has(route)) return
    probedOnceRef.current.add(route)
    const gen = (probeGenRef.current.get(route) ?? 0) + 1
    probeGenRef.current.set(route, gen)
    setProbingRoute(route)
    setProbeErrorByRoute(prev => {
      if (!prev[route]) return prev
      const next = { ...prev }
      delete next[route]
      return next
    })
    try {
      const res = await onProbeAgentModels(route, { fresh: true })
      if (probeGenRef.current.get(route) !== gen) return
      const list = Array.isArray(res?.models) ? res.models : []
      if (list.length > 0) {
        setProbedModelsByRoute(prev => ({ ...prev, [route]: list }))
      }
    } catch (err) {
      if (probeGenRef.current.get(route) !== gen) return
      setProbeErrorByRoute(prev => ({ ...prev, [route]: err?.code || 'unavailable' }))
    } finally {
      if (probeGenRef.current.get(route) === gen) {
        setProbingRoute(curr => (curr === route ? '' : curr))
      }
    }
  }

  function handleSelectRailTab(entry) {
    setActiveAgentId(entry.id)
    if (!entry.isCloud && entry.available && entry.kind !== 'claude') {
      const hasRealModels = entry.models.some(m => !isDefaultModelItem(m))
      if (!hasRealModels) {
        void probeRoute(entry.id)
      }
    }
  }

  async function handleRefresh() {
    if (refreshing) return
    setRefreshing(true)
    probedOnceRef.current.clear()
    try {
      await onRefreshAll?.()
      if (activeEntry && !activeEntry.isCloud && activeEntry.available && activeEntry.kind !== 'claude') {
        await probeRoute(activeEntry.id, { force: true })
      }
    } finally {
      setRefreshing(false)
    }
  }

  function commitModel(nextRef, nextModelMeta) {
    const nextIsLocal = isLocalRef(nextRef)
    const allowedEfforts = nextModelMeta?.reasoning?.efforts
    let nextEffort = effort
    if (!nextRef) {
      nextEffort = ''
    } else if (nextIsLocal && (!Array.isArray(allowedEfforts) || allowedEfforts.length === 0)) {
      nextEffort = ''
    } else if (nextEffort && Array.isArray(allowedEfforts) && allowedEfforts.length > 0 && !allowedEfforts.some(e => e.id === nextEffort)) {
      nextEffort = ''
    }
    const parsedNext = splitRef(nextRef)
    const targetEntry = nextRef && isLocalRef(parsedNext?.provider ?? '')
      ? railEntries.find(e => e.id === parsedNext.provider)
      : railEntries.find(e => e.id === CLOUD_AGENT_ID)
    const targetModes = targetEntry?.permissionModes
    let nextPermission = permission
    if (Array.isArray(targetModes) && nextPermission && !targetModes.includes(nextPermission)) {
      nextPermission = ''
    }
    onChange?.({ model: nextRef, effort: nextEffort, permission: nextPermission, modelMeta: nextModelMeta ?? null })
    setOpen(false)
    setSearch('')
    triggerRef.current?.focus?.({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!open) return
    setPos(clampPickerPos(triggerRef.current, 560, 430))
  }, [open, isSearching])

  useEffect(() => {
    if (!open) return undefined
    const timer = requestAnimationFrame(() => searchInputRef.current?.focus?.({ preventScroll: true }))
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        if (document.querySelector('.omx-perm-menu')) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setSearch('')
        triggerRef.current?.focus?.({ preventScroll: true })
      }
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(popRef.current, target) || containsNode(triggerRef.current, target)) return
      if (target?.closest?.('.omx-perm-menu')) return
      setOpen(false)
      setSearch('')
    }
    const onResize = () => {
      setPos(clampPickerPos(triggerRef.current, 560, 430))
    }
    const onScroll = event => {
      if (containsNode(popRef.current, event?.target)) return
      if (event?.target?.closest?.('.omx-perm-menu')) return
      const tr = triggerRef.current?.getBoundingClientRect?.()
      if (tr && tr.width > 0 && tr.height > 0 && (tr.bottom <= 0 || tr.top >= window.innerHeight || tr.right <= 0 || tr.left >= window.innerWidth)) {
        setOpen(false)
        setSearch('')
        return
      }
      onResize()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      cancelAnimationFrame(timer)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const triggerLabel = useMemo(() => {
    if (!value) return t('agentChatDefault')
    const parsed = splitRef(value)
    const modelName = selectedModelMeta
      ? modelDisplayName(selectedModelMeta, t)
      : (parsed?.model === 'default' ? t('localCliDefaultModel') : (parsed?.model || value))
    const agentName = selectedAgentEntry?.name || selectedModelMeta?.providerName || parsed?.provider || ''
    if (!agentName || agentName === modelName) return modelName
    return `${agentName} / ${modelName}`
  }, [value, selectedModelMeta, selectedAgentEntry, t])

  const permModes = activeEntry?.permissionModes
  const noApprovals = Array.isArray(permModes) && permModes.length === 0
  const effectiveAllowedPerms = Array.isArray(permModes) && permModes.length > 0 ? permModes : undefined

  const popStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-width': `${pos.width}px`,
    '--omnimux-bots-popover-max-height': `${pos.maxHeight}px`,
  }

  return (
    <>
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        variant="outline"
        staticScale
        className="omx-agent-picker-trigger"
        aria-label={t('agentFieldLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen(prev => !prev) }}
      >
        <span className="omx-agent-picker-trigger-inner">
          {value ? (
            <AgentBrandIcon
              agentId={selectedAgentEntry?.id ?? (isLocalRef(value) ? splitRef(value)?.provider : CLOUD_AGENT_ID)}
              size={16}
            />
          ) : (
            <span className="omx-agent-default-dot" aria-hidden="true" />
          )}
          <span className="omx-agent-picker-trigger-label">{triggerLabel}</span>
          {value && effort && (
            <span className="omx-agent-picker-trigger-effort">{effortLabelOf(effort, t)}</span>
          )}
          <IconChevronDownOutlineRegular size={13} aria-hidden="true" className="omx-agent-picker-chevron" />
        </span>
      </Button>

      {open && createPortalSafe(
        <div
          ref={popRef}
          id={popId}
          className="omx-agent-picker-popover"
          role="dialog"
          aria-label={t('agentFieldLabel')}
          data-searching={isSearching ? 'true' : undefined}
          style={popStyle}
        >
          <Button
            type="button"
            variant="ghost"
            staticScale
            role="menuitemradio"
            aria-checked={value === ''}
            className="omx-agent-picker-default-row"
            onClick={() => commitModel('', undefined)}
          >
            <span className="omx-agent-default-dot" aria-hidden="true" />
            <span className="omx-agent-picker-default-text">{t('agentChatDefault')}</span>
            {value === '' && <IconCheckOutline16 size={14} aria-hidden="true" />}
          </Button>

          <div className="omx-agent-picker-search-row">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="omx-agent-picker-search-icon">
              <circle cx="7.2" cy="7.2" r="4.5" stroke="currentColor" strokeWidth="1.4" />
              <path d="m10.7 10.7 3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <input
              ref={searchInputRef}
              type="search"
              className="omx-agent-picker-search-input"
              placeholder={t('agentSearchPlaceholder')}
              aria-label={t('agentSearchPlaceholder')}
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
            <IconButton
              type="button"
              size="xs"
              variant="ghost"
              className={refreshing ? 'omx-agent-picker-refresh is-spinning' : 'omx-agent-picker-refresh'}
              aria-label={t('localCliRefresh')}
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <IconRefreshOutline14 size={14} />
            </IconButton>
          </div>

          <div className="omx-agent-picker-body">
            {!isSearching && (
              <div className="omx-agent-picker-rail" role="tablist" aria-orientation="vertical" aria-label={t('agentRailLabel')}>
                {railEntries.map(entry => {
                  const selected = entry.id === activeEntry?.id
                  return (
                    <Button
                      key={entry.id}
                      type="button"
                      size="xs"
                      variant="ghost"
                      staticScale
                      role="tab"
                      aria-selected={selected}
                      aria-label={entry.name}
                      title={entry.name}
                      className="omx-agent-picker-rail-tab"
                      onClick={() => handleSelectRailTab(entry)}
                    >
                      <AgentBrandIcon agentId={entry.id} size={18} />
                    </Button>
                  )
                })}
              </div>
            )}

            <div className="omx-agent-picker-models">
              {isSearching ? (
                <>
                  {searchResults.models.map(({ entry, model: m }) => {
                    const checked = value === m.ref
                    const displayName = modelDisplayName(m, t)
                    const statusMeta = modelUnavailableMeta(m, entry.isCloud, t)
                    const rowMeta = statusMeta || entry.name
                    return (
                      <Button
                        key={m.ref}
                        type="button"
                        variant="ghost"
                        staticScale
                        role="menuitemradio"
                        aria-checked={checked}
                        disabled={m.selectable === false}
                        className="omx-agent-picker-model-row"
                        onClick={() => commitModel(m.ref, m)}
                      >
                        <AgentBrandIcon agentId={entry.id} size={15} />
                        <span className="omx-agent-picker-model-name">{displayName}</span>
                        <span className="omx-agent-picker-model-meta">{rowMeta}</span>
                        {checked && <IconCheckOutline16 size={13} aria-hidden="true" />}
                      </Button>
                    )
                  })}
                  {searchResults.agents.map(entry => (
                    <Button
                      key={`agent:${entry.id}`}
                      type="button"
                      variant="ghost"
                      staticScale
                      className="omx-agent-picker-model-row"
                      disabled={!entry.available}
                      onClick={() => {
                        if (!entry.available) return
                        setSearch('')
                        handleSelectRailTab(entry)
                      }}
                    >
                      <AgentBrandIcon agentId={entry.id} size={15} />
                      <span className="omx-agent-picker-model-name">{entry.name}</span>
                      <span className="omx-agent-picker-model-meta">
                        {entry.available ? t('agentJumpToAgent') : t('localCliMissing')}
                      </span>
                    </Button>
                  ))}
                  {searchResults.models.length === 0 && searchResults.agents.length === 0 && (
                    <div className="omx-agent-picker-status">{t('modelEmptySearch')}</div>
                  )}
                </>
              ) : (
                <>
                  {(loadingCatalogs || (activeEntry && probingRoute === activeEntry.id)) && (
                    <div className="omx-agent-picker-status" role="status">{t('agentModelsLoading')}</div>
                  )}

                  {activeEntry && !activeEntry.isCloud && activeEntry.signedIn === false && (
                    <div className="omx-agent-picker-signin-note">
                      <Badge size="sm" variant="warning">{t('localCliSignInNeeded')}</Badge>
                      {activeEntry.signIn && (
                        <CopyButton
                          size="xs"
                          variant="outline"
                          text={activeEntry.signIn}
                          label={t('localCliCopySignIn')}
                          copiedLabel={t('localCliCopied')}
                        />
                      )}
                    </div>
                  )}

                  {activeEntry && !activeEntry.isCloud && !activeEntry.available && (
                    <div className="omx-agent-picker-status">{t('localCliMissing')}</div>
                  )}

                  {activeEntry && probeErrorByRoute[activeEntry.id] && (
                    <div className="omx-agent-picker-error">
                      <span>{t('agentProbeFailed')}</span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void probeRoute(activeEntry.id, { force: true })}
                      >
                        {t('retry')}
                      </Button>
                    </div>
                  )}

                  {activeEntry && activeEntry.available && !activeEntry.isCloud && !activeEntry.models.some(m => isDefaultModelItem(m)) && (
                    <Button
                      type="button"
                      variant="ghost"
                      staticScale
                      role="menuitemradio"
                      aria-checked={value === `${activeEntry.id}/default`}
                      className="omx-agent-picker-model-row"
                      onClick={() => commitModel(`${activeEntry.id}/default`, { ref: `${activeEntry.id}/default`, id: 'default', provider: activeEntry.id })}
                    >
                      <span className="omx-agent-picker-model-name">{t('localCliDefaultModel')}</span>
                      <span className="omx-agent-picker-model-meta">{activeEntry.name}</span>
                      {value === `${activeEntry.id}/default` && <IconCheckOutline16 size={13} aria-hidden="true" />}
                    </Button>
                  )}

                  {activeEntry?.models.map(m => {
                    const checked = value === m.ref
                    const displayName = modelDisplayName(m, t)
                    const meta = modelUnavailableMeta(m, activeEntry.isCloud, t)
                      || (activeEntry.isCloud && m.providerName && m.providerName !== displayName ? m.providerName : '')
                    return (
                      <Button
                        key={m.ref}
                        type="button"
                        variant="ghost"
                        staticScale
                        role="menuitemradio"
                        aria-checked={checked}
                        disabled={m.selectable === false}
                        className="omx-agent-picker-model-row"
                        onClick={() => commitModel(m.ref, m)}
                      >
                        <span className="omx-agent-picker-model-name">{displayName}</span>
                        {meta && <span className="omx-agent-picker-model-meta">{meta}</span>}
                        {checked && <IconCheckOutline16 size={13} aria-hidden="true" />}
                      </Button>
                    )
                  })}

                  {activeEntry && activeEntry.isCloud && !loadingCatalogs && activeEntry.models.length === 0 && (
                    <div className="omx-agent-picker-status">{t('modelEmptySearch')}</div>
                  )}
                </>
              )}
            </div>

            {!isSearching && (
              <div className="omx-agent-picker-effort" role="radiogroup" aria-label={t('reasoningEffortLabel')}>
                <div className="omx-agent-picker-effort-head">{t('reasoningEffortLabel')}</div>
                {rawEfforts.length === 0 && isLocalActive ? (
                  <div className="omx-agent-picker-effort-note">{t('effortNotSupported')}</div>
                ) : (
                  effortOptions.map(opt => {
                    const checked = effort === opt.id
                    return (
                      <Button
                        key={opt.id || '__default__'}
                        type="button"
                        size="xs"
                        variant="ghost"
                        staticScale
                        role="radio"
                        aria-checked={checked}
                        disabled={!value || !effortTargetModel}
                        className="omx-agent-picker-effort-row"
                        onClick={() => {
                          if (!value || !effortTargetModel) return
                          onChange?.({ model: value, effort: opt.id, permission, modelMeta: selectedModelMeta ?? null })
                        }}
                      >
                        <span className="omx-agent-picker-effort-text">{opt.label}</span>
                        {checked && <IconCheckOutline16 size={13} aria-hidden="true" />}
                      </Button>
                    )
                  })
                )}
              </div>
            )}
          </div>

          <div className="omx-agent-picker-footer">
            <span className="omx-agent-picker-footer-label">{t('permissionShortLabel')}</span>
            {noApprovals ? (
              <span className="omx-agent-picker-no-approvals">{t('agentManagedPermission')}</span>
            ) : (
              <PermissionPicker
                aria-label={t('permission')}
                value={permission}
                permissionsCatalog={permissionsCatalog}
                allowedValues={effectiveAllowedPerms}
                includeDefault
                showResolvedDefault={false}
                showDefaultBadge
                disableNever={isPrivate}
                disabled={disabled}
                className="omx-agent-picker-perm-btn"
                t={t}
                onChange={nextPerm => onChange?.({ model: value, effort, permission: nextPerm })}
              />
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
