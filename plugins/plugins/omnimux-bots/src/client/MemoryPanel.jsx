import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge, Button, DropdownSelect, EmptyState, IconButton,
  IconCheckOutline16, IconCloseOutline16, IconEditOutline16,
  IconLoadingOutline16, IconPlusOutline16, IconRefreshOutline14,
  IconRightUpOutline14, IconTrashOutline16, InputField, SearchField,
  Tabs, createPortalSafe,
} from 'dsh-ui-kit/controls'
import {
  IconClockOutlineRegular, IconLayersOutlineRegular,
  IconPaperPlaneOutlineRegular, IconPinFillRegular,
  IconPinOutlineRegular, IconSparkleRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { errorKey } from './commands.jsx'
import { containsNode, focusFirstFocusable, isImeComposing, stepMenuFocus } from './a11y-helpers.js'
import { buildAuxiliaryModelOptions } from './model-options.js'

const SUMMARY_POLL_MS = 1500
const CONFIRM_RESET_MS = 3000
const ASK_MAX_LENGTH = 2000
const ENTRY_MAX_LENGTH = 300
const LIMIT_MAX = 1_000_000
const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g

function formatRelativeTime(ts, t) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000))
  if (diffMin < 1) return t('memJustNow')
  if (diffMin < 60) return t('memMinsAgo', { count: diffMin })
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t('memHoursAgo', { count: diffHour })
  return t('memDaysAgo', { count: Math.floor(diffHour / 24) })
}

function renderInlineFormatted(text, keyPrefix) {
  const source = String(text ?? '')
  if (!source) return null
  const out = []
  let lastIndex = 0
  let tokenIdx = 0
  INLINE_RE.lastIndex = 0
  let match
  while ((match = INLINE_RE.exec(source)) !== null) {
    if (match.index > lastIndex) {
      out.push(<Fragment key={`${keyPrefix}-t-${tokenIdx}`}>{source.slice(lastIndex, match.index)}</Fragment>)
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      out.push(<code key={`${keyPrefix}-c-${tokenIdx}`} className="omx-mem-inline-code">{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out.push(<strong key={`${keyPrefix}-b-${tokenIdx}`}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out.push(<em key={`${keyPrefix}-i-${tokenIdx}`}>{token.slice(1, -1)}</em>)
    }
    lastIndex = match.index + token.length
    tokenIdx += 1
  }
  if (lastIndex < source.length) {
    out.push(<Fragment key={`${keyPrefix}-tail`}>{source.slice(lastIndex)}</Fragment>)
  }
  return out
}

function renderSummaryMarkdown(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const blocks = []
  let i = 0
  let idx = 0
  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i += 1
      continue
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (heading) {
      const Tag = heading[1].length <= 2 ? 'h3' : 'h4'
      blocks.push(
        <Tag key={`md-${idx}`} className="omx-mem-md-h">
          {renderInlineFormatted(heading[2], `h-${idx}`)}
        </Tag>,
      )
      idx += 1
      i += 1
      continue
    }
    if (/^[-*]\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul key={`md-${idx}`} className="omx-mem-md-list">
          {items.map((item, liIdx) => (
            <li key={`li-${liIdx}`}>{renderInlineFormatted(item, `li-${idx}-${liIdx}`)}</li>
          ))}
        </ul>,
      )
      idx += 1
      continue
    }
    const paraLines = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !/^(#{1,3})\s+/.test(lines[i].trim())
      && !/^[-*]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim())
      i += 1
    }
    blocks.push(
      <p key={`md-${idx}`} className="omx-mem-md-p">
        {renderInlineFormatted(paraLines.join(' '), `p-${idx}`)}
      </p>,
    )
    idx += 1
  }
  return blocks
}

function computeMoveMenuPos(triggerEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(240, Math.max(180, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.() ?? { top: 120, bottom: 148, left: 16, right: 240 }
  const anchorRight = rect.right > 0 ? rect.right : width + 16
  const left = Math.max(8, Math.min(anchorRight - width, vw - width - 8))
  const estHeight = 240
  const downTop = (rect.bottom > 0 ? rect.bottom : 120) + 4
  const top = downTop + estHeight <= vh - 8
    ? downTop
    : Math.max(8, (rect.top > 0 ? rect.top : 240) - estHeight - 4)
  return { top, left, width }
}

function entryStableKey(entry) {
  return `${entry.scope}:${entry.topic ?? ''}:${entry.id || entry.text}`
}

function groupByTopic(entries) {
  const groups = new Map()
  for (const entry of entries) {
    const key = entry.topic ?? ''
    if (!groups.has(key)) groups.set(key, { topic: entry.topic ?? null, items: [] })
    groups.get(key).items.push(entry)
  }
  const ordered = []
  if (groups.has('')) ordered.push(groups.get(''))
  for (const [key, value] of groups) {
    if (key !== '') ordered.push(value)
  }
  return ordered
}

function parsePositiveInt(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!/^\d+$/.test(trimmed)) return null
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < 1 || num > LIMIT_MAX) return null
  return num
}

function summarizeSignature(key, version, list) {
  const items = Array.isArray(list) ? list : []
  const body = items
    .map(e => `${e?.scope ?? ''}:${e?.topic ?? ''}:${e?.id || e?.text || ''}:${e?.expired ? '1' : '0'}`)
    .join('\n')
  return `${key}#${version}#${items.length}#${body}`
}

function tidyOpLabel(op, t) {
  if (op === 'merged') return t('memTidyOpMerged')
  if (op === 'moved') return t('memTidyOpMoved')
  if (op === 'retired') return t('memTidyOpRetired')
  return typeof op === 'string' && op.trim() !== '' ? op.trim() : ''
}

export function MemoryPanel({ owner, teamOnly = false, botsClient, readOnly = false, prefs, t }) {
  const isGroup = Boolean(owner?.roomId)
  const targetId = isGroup ? owner?.roomId : owner?.botId
  const targetKey = `${teamOnly ? 'team:' : ''}${isGroup ? `room:${targetId ?? ''}` : `bot:${targetId ?? ''}`}`
  const targetName = owner?.name ?? ''
  const targetParams = useMemo(
    () => (isGroup ? { roomId: owner?.roomId } : { botId: owner?.botId }),
    [isGroup, owner?.roomId, owner?.botId],
  )
  const defaultScope = teamOnly ? 'team' : (isGroup ? 'group' : 'own')

  const [lastTargetKey, setLastTargetKey] = useState(targetKey)
  const [subView, setSubView] = useState('summary')
  const [view, setView] = useState(null)
  const [loadingView, setLoadingView] = useState(true)
  const [viewError, setViewError] = useState()

  const [history, setHistory] = useState({ rows: [], more: null })
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false)
  const [historyError, setHistoryError] = useState()
  const [confirmRestoreId, setConfirmRestoreId] = useState()

  const [searchQuery, setSearchQuery] = useState('')
  const [addScope, setAddScope] = useState(defaultScope)
  const [addDraft, setAddDraft] = useState('')
  const [addTopic, setAddTopic] = useState('')

  const [editingKey, setEditingKey] = useState()
  const [editDraft, setEditDraft] = useState('')
  const [confirmForgetKey, setConfirmForgetKey] = useState()
  const [moveMenu, setMoveMenu] = useState(null)

  const [actionBusy, setActionBusy] = useState(false)
  const [localTidying, setLocalTidying] = useState(false)
  const [actionError, setActionError] = useState()

  const [askDraft, setAskDraft] = useState('')
  const [askBusy, setAskBusy] = useState(false)
  const [askResult, setAskResult] = useState(null)
  const [askError, setAskError] = useState()

  const [limitInputs, setLimitInputs] = useState({ bot: '8000', group: '12000', team: '4000' })
  const [limitsDirty, setLimitsDirty] = useState(false)
  const [availableModels, setAvailableModels] = useState([])
  const [configError, setConfigError] = useState()
  const [configBusy, setConfigBusy] = useState(false)

  const mountedRef = useRef(true)
  const targetKeyRef = useRef(targetKey)
  const versionRef = useRef(0)
  const viewEpochRef = useRef(0)
  const mutationEpochRef = useRef(0)
  const historyEpochRef = useRef(0)
  const actionInFlightRef = useRef(false)
  const tidyInFlightRef = useRef(false)
  const askInFlightRef = useRef(false)
  const configInFlightRef = useRef(false)
  const subViewRef = useRef(subView)
  const autoSummarizeAttemptRef = useRef('')
  const historyPageCountRef = useRef(1)
  const moveMenuRef = useRef(null)
  const moveTriggerRef = useRef(null)
  const forgetTimerRef = useRef(null)
  const restoreTimerRef = useRef(null)

  subViewRef.current = subView

  if (targetKeyRef.current !== targetKey) {
    targetKeyRef.current = targetKey
    versionRef.current += 1
    viewEpochRef.current += 1
    mutationEpochRef.current += 1
    historyEpochRef.current += 1
    actionInFlightRef.current = false
    tidyInFlightRef.current = false
    askInFlightRef.current = false
    configInFlightRef.current = false
    autoSummarizeAttemptRef.current = ''
    historyPageCountRef.current = 1
  }

  if (lastTargetKey !== targetKey) {
    setLastTargetKey(targetKey)
    setView(null)
    setLoadingView(true)
    setViewError(undefined)
    setHistory({ rows: [], more: null })
    setHistoryLoaded(false)
    setLoadingHistory(false)
    setLoadingMoreHistory(false)
    setHistoryError(undefined)
    setConfirmRestoreId(undefined)
    setSearchQuery('')
    setAddScope(defaultScope)
    setAddDraft('')
    setAddTopic('')
    setEditingKey(undefined)
    setEditDraft('')
    setConfirmForgetKey(undefined)
    setMoveMenu(null)
    setActionBusy(false)
    setLocalTidying(false)
    setActionError(undefined)
    setAskDraft('')
    setAskBusy(false)
    setAskResult(null)
    setAskError(undefined)
    setLimitsDirty(false)
    setConfigError(undefined)
    setConfigBusy(false)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(forgetTimerRef.current)
      clearTimeout(restoreTimerRef.current)
    }
  }, [])

  const effectivePrefs = prefs ?? botsClient?.getSnapshot?.()?.prefs
  const [syncedConfig, setSyncedConfig] = useState(null)

  useEffect(() => {
    setSyncedConfig(null)
  }, [effectivePrefs])

  const autoRecallEnabled = (syncedConfig?.memoryAutoRecall ?? effectivePrefs?.memoryAutoRecall ?? view?.memoryAutoRecall) !== false
  const resolvedAuxModelRaw = syncedConfig && Object.hasOwn(syncedConfig, 'auxiliaryModel')
    ? syncedConfig.auxiliaryModel
    : (effectivePrefs?.auxiliaryModel ?? view?.auxiliaryModel ?? '')
  const resolvedAuxModel = typeof resolvedAuxModelRaw === 'string' ? resolvedAuxModelRaw : ''
  const resolvedBotLimit = syncedConfig?.memoryLimits?.bot ?? effectivePrefs?.memoryLimits?.bot ?? view?.limits?.bot ?? 8000
  const resolvedGroupLimit = syncedConfig?.memoryLimits?.group ?? effectivePrefs?.memoryLimits?.group ?? view?.limits?.group ?? 12000
  const resolvedTeamLimit = syncedConfig?.memoryLimits?.team ?? effectivePrefs?.memoryLimits?.team ?? view?.limits?.team ?? 4000
  const auxModelOptions = useMemo(
    () => buildAuxiliaryModelOptions(availableModels, resolvedAuxModel, t),
    [availableModels, resolvedAuxModel, t],
  )

  useEffect(() => {
    if (subView !== 'settings' || typeof botsClient?.readCatalogs !== 'function') return
    let cancelled = false
    Promise.resolve(botsClient.readCatalogs()).then(res => {
      if (cancelled || !mountedRef.current) return
      setAvailableModels(Array.isArray(res?.models) ? res.models : [])
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: auxiliary model catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [subView, botsClient])

  useEffect(() => {
    if (limitsDirty) return
    setLimitInputs({
      bot: String(resolvedBotLimit),
      group: String(resolvedGroupLimit),
      team: String(resolvedTeamLimit),
    })
  }, [limitsDirty, resolvedBotLimit, resolvedGroupLimit, resolvedTeamLimit])

  const loadView = useCallback(async ({ summarize = false, regenerate = false, quiet = false } = {}) => {
    if (!botsClient?.readMemoryView || !targetId) {
      if (mountedRef.current) setLoadingView(false)
      return
    }
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    const callMutation = mutationEpochRef.current
    const callEpoch = ++viewEpochRef.current
    const isCurrent = () => (
      mountedRef.current
      && targetKeyRef.current === callKey
      && versionRef.current === callVersion
      && mutationEpochRef.current === callMutation
      && viewEpochRef.current === callEpoch
    )
    if (!quiet && mountedRef.current) {
      setLoadingView(true)
      setViewError(undefined)
    }
    try {
      const next = await botsClient.readMemoryView({ ...targetParams, summarize, regenerate })
      if (!isCurrent()) return
      if (summarize || regenerate) {
        autoSummarizeAttemptRef.current = summarizeSignature(callKey, callVersion, next?.entries)
      }
      setView(next ?? null)
      setViewError(undefined)
      setLoadingView(false)
    } catch (err) {
      if (!isCurrent()) return
      if (!quiet) setViewError(err?.code ?? 'unavailable')
    } finally {
      if (isCurrent()) {
        setLoadingView(false)
      }
    }
  }, [botsClient, targetId, targetParams])

  const loadHistory = useCallback(async ({ before, quiet = false, preservePages = false } = {}) => {
    if (!botsClient?.readMemoryHistory || !targetId) return
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    const isMore = before !== undefined && before !== null
    const callHistoryEpoch = isMore ? historyEpochRef.current : ++historyEpochRef.current
    const isCurrent = () => (
      mountedRef.current
      && targetKeyRef.current === callKey
      && versionRef.current === callVersion
      && historyEpochRef.current === callHistoryEpoch
    )
    if (mountedRef.current) {
      if (isMore) setLoadingMoreHistory(true)
      else if (!quiet) setLoadingHistory(true)
      setHistoryError(undefined)
    }
    try {
      const page = await botsClient.readMemoryHistory({ ...targetParams, ...(isMore ? { before } : {}) })
      if (!isCurrent()) return
      const rows = Array.isArray(page?.rows) ? page.rows : []
      if (isMore) {
        historyPageCountRef.current += 1
        setHistory(prev => ({
          rows: [...prev.rows, ...rows],
          more: page?.more ?? null,
        }))
      } else if (preservePages && historyPageCountRef.current > 1 && page?.more !== undefined && page?.more !== null) {
        const combined = [...rows]
        let cursor = page.more
        for (let p = 1; p < historyPageCountRef.current && cursor !== null; p += 1) {
          const nextPage = await botsClient.readMemoryHistory({ ...targetParams, before: cursor })
          if (!isCurrent()) return
          const extraRows = Array.isArray(nextPage?.rows) ? nextPage.rows : []
          combined.push(...extraRows)
          cursor = nextPage?.more ?? null
        }
        setHistory({ rows: combined, more: cursor })
      } else {
        historyPageCountRef.current = 1
        setHistory({
          rows,
          more: page?.more ?? null,
        })
      }
      setHistoryLoaded(true)
      if (!isMore) setLoadingHistory(false)
    } catch (err) {
      if (!isCurrent()) return
      setHistoryError(err?.code ?? 'unavailable')
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        if (isMore) setLoadingMoreHistory(false)
        else if (historyEpochRef.current === callHistoryEpoch) setLoadingHistory(false)
      }
    }
  }, [botsClient, targetId, targetParams])

  useEffect(() => {
    void loadView({ summarize: true })
  }, [targetKey, loadView])

  useEffect(() => {
    if (subView !== 'summary' || !view) return
    const raw = Array.isArray(view.entries) ? view.entries : []
    const list = teamOnly ? raw.filter(e => e.scope === 'team') : raw
    if (list.length === 0 || view.summary || view.summarizing || view.error) return
    const sig = summarizeSignature(targetKeyRef.current, versionRef.current, list)
    if (autoSummarizeAttemptRef.current === sig) return
    autoSummarizeAttemptRef.current = sig
    void loadView({ summarize: true, quiet: true })
  }, [subView, targetKey, teamOnly, view, loadView])

  useEffect(() => {
    if (subView === 'history' && !historyLoaded) {
      void loadHistory()
    }
  }, [subView, historyLoaded, loadHistory])

  useEffect(() => {
    if (!botsClient?.subscribeMemoryEvents) return undefined
    return botsClient.subscribeMemoryEvents(() => {
      void loadView({ summarize: false, quiet: true })
      if (subViewRef.current === 'history') {
        void loadHistory({ quiet: true, preservePages: true })
      }
    })
  }, [botsClient, loadView, loadHistory])

  useEffect(() => {
    if (view?.summarizing !== true) return undefined
    const timer = setInterval(() => {
      void loadView({ summarize: true, quiet: true })
    }, SUMMARY_POLL_MS)
    return () => clearInterval(timer)
  }, [view?.summarizing, targetKey, loadView])

  const moveMenuOpen = moveMenu !== null
  useEffect(() => {
    if (!moveMenuOpen) return undefined
    focusFirstFocusable(moveMenuRef.current)
    const updatePos = () => {
      if (moveTriggerRef.current) {
        setMoveMenu(prev => (prev ? { ...prev, pos: computeMoveMenuPos(moveTriggerRef.current) } : null))
      }
    }
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        setMoveMenu(null)
        moveTriggerRef.current?.focus?.()
      }
    }
    const onPointerDown = event => {
      const target = event.target
      if (containsNode(moveMenuRef.current, target) || containsNode(moveTriggerRef.current, target)) return
      setMoveMenu(null)
    }
    const onScroll = event => {
      if (containsNode(moveMenuRef.current, event.target)) return
      setMoveMenu(null)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [moveMenuOpen])

  const rawEntries = Array.isArray(view?.entries) ? view.entries : []
  const entries = useMemo(
    () => (teamOnly ? rawEntries.filter(e => e.scope === 'team') : rawEntries),
    [teamOnly, rawEntries],
  )
  const visibleHistoryRows = useMemo(
    () => (teamOnly ? history.rows.filter(r => r.scope === 'team') : history.rows),
    [teamOnly, history.rows],
  )

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return entries
    return entries.filter(entry => (
      String(entry.text ?? '').toLowerCase().includes(q)
      || String(entry.topic ?? '').toLowerCase().includes(q)
    ))
  }, [entries, searchQuery])

  const scopeOrder = teamOnly ? ['team'] : (isGroup ? ['group'] : ['own', 'team'])
  const effectiveWriteScope = teamOnly ? 'team' : (isGroup ? 'group' : addScope)
  const scopeOptions = useMemo(() => (
    isGroup
      ? [{ value: 'group', label: t('memScopeGroup') }]
      : [
          { value: 'own', label: t('memScopeOwn', { name: targetName }) },
          { value: 'team', label: t('memScopeTeam') },
        ]
  ), [isGroup, targetName, t])

  function moveDestinationsFor(entry) {
    const currentScopeKey = view?.keys?.[entry.scope] ?? ''
    const places = Array.isArray(view?.places) ? view.places : []
    const groups = []
    if (currentScopeKey !== 'team') {
      groups.push({
        heading: t('memMoveGroupTeam'),
        items: [{ key: 'team', label: t('memScopeTeam') }],
      })
    }
    const botPlaces = places.filter(p => p.kind === 'bot' && p.key !== currentScopeKey)
    if (botPlaces.length > 0) {
      groups.push({
        heading: t('memMoveGroupBots'),
        items: botPlaces.map(p => ({ key: p.key, label: p.name })),
      })
    }
    const roomPlaces = places.filter(p => p.kind === 'group' && p.key !== currentScopeKey)
    if (roomPlaces.length > 0) {
      groups.push({
        heading: t('memMoveGroupRooms'),
        items: roomPlaces.map(p => ({ key: p.key, label: p.name })),
      })
    }
    return groups
  }

  const tidyBusy = localTidying || view?.tidying === true

  async function runMemoryAction(fn, { reloadHistory = false } = {}) {
    if (actionInFlightRef.current || actionBusy || readOnly) return undefined
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    const callMutation = ++mutationEpochRef.current
    actionInFlightRef.current = true
    setActionBusy(true)
    setActionError(undefined)
    try {
      const nextView = await fn()
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion || mutationEpochRef.current !== callMutation) return undefined
      if (nextView && typeof nextView === 'object') {
        viewEpochRef.current += 1
        setView(nextView)
        setLoadingView(false)
      }
      if (reloadHistory || subViewRef.current === 'history') {
        void loadHistory({ quiet: true, preservePages: true })
      }
      return nextView
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion && mutationEpochRef.current === callMutation) {
        setActionError(err?.code ?? 'unavailable')
      }
      return undefined
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion && mutationEpochRef.current === callMutation) {
        actionInFlightRef.current = false
        setActionBusy(false)
      }
    }
  }

  async function handleAddEntry(event) {
    event.preventDefault()
    const text = addDraft.trim()
    if (!text || !botsClient?.addMemory) return
    const topic = addTopic.trim()
    const res = await runMemoryAction(() => botsClient.addMemory({
      ...targetParams,
      scope: effectiveWriteScope,
      ...(topic ? { topic } : {}),
      text,
    }))
    if (res && mountedRef.current) {
      setAddDraft('')
      setAddTopic('')
    }
  }

  function startEdit(entry) {
    setEditingKey(entryStableKey(entry))
    setEditDraft(entry.text ?? '')
    setActionError(undefined)
  }

  function cancelEdit() {
    setEditingKey(undefined)
    setEditDraft('')
  }

  async function handleSaveEdit(event, entry) {
    event.preventDefault()
    const next = editDraft.trim()
    if (!next || !botsClient?.editMemory) return
    const res = await runMemoryAction(() => botsClient.editMemory({
      ...targetParams,
      scope: entry.scope,
      ...(entry.topic ? { topic: entry.topic } : {}),
      text: entry.text,
      next,
    }))
    if (res && mountedRef.current) {
      setEditingKey(undefined)
      setEditDraft('')
    }
  }

  async function handlePin(entry) {
    if (!botsClient?.pinMemory) return
    await runMemoryAction(() => botsClient.pinMemory({
      ...targetParams,
      scope: entry.scope,
      ...(entry.topic ? { topic: entry.topic } : {}),
      text: entry.text,
      pin: !entry.pinned,
    }))
  }

  async function handleLayer(entry) {
    if (!botsClient?.layerMemory || entry.scope !== 'team') return
    await runMemoryAction(() => botsClient.layerMemory({
      ...targetParams,
      ...(entry.topic ? { topic: entry.topic } : {}),
      text: entry.text,
      always: entry.topic !== null,
    }))
  }

  function armConfirmForget(key) {
    clearTimeout(forgetTimerRef.current)
    setConfirmForgetKey(key)
    forgetTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setConfirmForgetKey(undefined)
    }, CONFIRM_RESET_MS)
  }

  async function handleForget(entry) {
    if (!botsClient?.forgetMemory) return
    clearTimeout(forgetTimerRef.current)
    setConfirmForgetKey(undefined)
    await runMemoryAction(() => botsClient.forgetMemory({
      ...targetParams,
      scope: entry.scope,
      ...(entry.topic ? { topic: entry.topic } : {}),
      text: entry.text,
    }))
  }

  function openMoveMenu(entry, triggerEl) {
    const groups = moveDestinationsFor(entry)
    if (groups.length === 0) return
    const key = entryStableKey(entry)
    if (moveMenu?.key === key) {
      setMoveMenu(null)
      return
    }
    moveTriggerRef.current = triggerEl
    setMoveMenu({ key, entry, groups, pos: computeMoveMenuPos(triggerEl) })
  }

  async function handleMove(entry, toKey) {
    if (!botsClient?.moveMemory) return
    setMoveMenu(null)
    await runMemoryAction(() => botsClient.moveMemory({
      ...targetParams,
      scope: entry.scope,
      ...(entry.topic ? { topic: entry.topic } : {}),
      text: entry.text,
      to: toKey,
    }))
  }

  async function handleUndoTidy() {
    if (!view?.tidy || !botsClient?.undoTidyMemory) return
    await runMemoryAction(() => botsClient.undoTidyMemory({
      ...targetParams,
      scope: view.tidy.scope,
      batch: view.tidy.batch,
    }))
  }

  async function handleTidyNow() {
    if (tidyInFlightRef.current || tidyBusy || readOnly || !botsClient?.tidyMemory) return
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    tidyInFlightRef.current = true
    setLocalTidying(true)
    setActionError(undefined)
    try {
      const nextView = await botsClient.tidyMemory({
        ...targetParams,
        scope: effectiveWriteScope,
      })
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion) return
      if (nextView && typeof nextView === 'object') {
        viewEpochRef.current += 1
        setView(nextView)
        setLoadingView(false)
      }
      if (subViewRef.current === 'history') {
        void loadHistory({ quiet: true, preservePages: true })
      }
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        setActionError(err?.code ?? 'unavailable')
      }
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        tidyInFlightRef.current = false
        setLocalTidying(false)
      }
    }
  }

  function armConfirmRestore(rowId) {
    clearTimeout(restoreTimerRef.current)
    setConfirmRestoreId(rowId)
    restoreTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setConfirmRestoreId(undefined)
    }, CONFIRM_RESET_MS)
  }

  async function handleRestore(row) {
    if (!botsClient?.restoreMemory) return
    clearTimeout(restoreTimerRef.current)
    setConfirmRestoreId(undefined)
    await runMemoryAction(() => botsClient.restoreMemory({
      ...targetParams,
      id: row.id,
    }), { reloadHistory: true })
  }

  async function handleAskSubmit(event) {
    event.preventDefault()
    const text = askDraft.trim()
    if (!text || askInFlightRef.current || askBusy || readOnly || !botsClient?.askMemory) return
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    const callMutation = ++mutationEpochRef.current
    askInFlightRef.current = true
    setAskBusy(true)
    setAskError(undefined)
    try {
      const res = await botsClient.askMemory({ ...targetParams, text })
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion || mutationEpochRef.current !== callMutation) return
      setAskResult({
        reply: String(res?.reply ?? ''),
        changes: Array.isArray(res?.changes) ? res.changes : [],
      })
      if (res?.view && typeof res.view === 'object') {
        viewEpochRef.current += 1
        setView(res.view)
        setLoadingView(false)
      }
      setAskDraft('')
      if (subViewRef.current === 'history') void loadHistory({ quiet: true, preservePages: true })
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion && mutationEpochRef.current === callMutation) {
        setAskError(err?.code ?? 'unavailable')
      }
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion && mutationEpochRef.current === callMutation) {
        askInFlightRef.current = false
        setAskBusy(false)
      }
    }
  }

  async function handleToggleAutoRecall(next) {
    if (readOnly || configInFlightRef.current || configBusy || !botsClient?.setMemoryConfig) return
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    configInFlightRef.current = true
    setConfigBusy(true)
    setConfigError(undefined)
    try {
      const res = await botsClient.setMemoryConfig({ autoRecall: Boolean(next) })
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion) return
      setSyncedConfig(prev => ({
        memoryAutoRecall: typeof res?.memoryAutoRecall === 'boolean' ? res.memoryAutoRecall : Boolean(next),
        memoryLimits: res?.memoryLimits && typeof res.memoryLimits === 'object' ? res.memoryLimits : prev?.memoryLimits,
        ...(res && Object.hasOwn(res, 'auxiliaryModel')
          ? { auxiliaryModel: res.auxiliaryModel }
          : (prev && Object.hasOwn(prev, 'auxiliaryModel') ? { auxiliaryModel: prev.auxiliaryModel } : {})),
      }))
      await loadView({ summarize: false, quiet: true })
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        setConfigError(err?.code ?? 'invalid')
      }
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        configInFlightRef.current = false
        setConfigBusy(false)
      }
    }
  }

  async function handleSelectAuxiliaryModel(nextValue) {
    if (readOnly || configInFlightRef.current || configBusy || !botsClient?.setMemoryConfig) return
    const nextRef = typeof nextValue === 'string' && nextValue.trim() !== '' ? nextValue.trim() : null
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    configInFlightRef.current = true
    setConfigBusy(true)
    setConfigError(undefined)
    try {
      const res = await botsClient.setMemoryConfig({ auxiliaryModel: nextRef })
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion) return
      setSyncedConfig(prev => ({
        memoryAutoRecall: typeof res?.memoryAutoRecall === 'boolean' ? res.memoryAutoRecall : prev?.memoryAutoRecall,
        memoryLimits: res?.memoryLimits && typeof res.memoryLimits === 'object' ? res.memoryLimits : prev?.memoryLimits,
        auxiliaryModel: res && Object.hasOwn(res, 'auxiliaryModel') ? (res.auxiliaryModel ?? null) : nextRef,
      }))
      await loadView({ summarize: false, quiet: true })
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        setConfigError(err?.code ?? 'invalid')
      }
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        configInFlightRef.current = false
        setConfigBusy(false)
      }
    }
  }

  async function handleSaveLimits(event) {
    event.preventDefault()
    if (readOnly || configInFlightRef.current || configBusy || !botsClient?.setMemoryConfig) return
    const botLimit = parsePositiveInt(limitInputs.bot)
    const groupLimit = parsePositiveInt(limitInputs.group)
    const teamLimit = parsePositiveInt(limitInputs.team)
    if (botLimit === null || groupLimit === null || teamLimit === null) {
      setConfigError('limit-validation')
      return
    }
    const callKey = targetKeyRef.current
    const callVersion = versionRef.current
    configInFlightRef.current = true
    setConfigBusy(true)
    setConfigError(undefined)
    try {
      const limits = { bot: botLimit, group: groupLimit, team: teamLimit }
      const res = await botsClient.setMemoryConfig({ limits })
      if (!mountedRef.current || targetKeyRef.current !== callKey || versionRef.current !== callVersion) return
      setLimitsDirty(false)
      setSyncedConfig(prev => ({
        memoryAutoRecall: typeof res?.memoryAutoRecall === 'boolean' ? res.memoryAutoRecall : prev?.memoryAutoRecall,
        memoryLimits: res?.memoryLimits && typeof res.memoryLimits === 'object' ? res.memoryLimits : limits,
        ...(res && Object.hasOwn(res, 'auxiliaryModel')
          ? { auxiliaryModel: res.auxiliaryModel }
          : (prev && Object.hasOwn(prev, 'auxiliaryModel') ? { auxiliaryModel: prev.auxiliaryModel } : {})),
      }))
      await loadView({ summarize: false, quiet: true })
    } catch (err) {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        setConfigError(err?.code ?? 'invalid')
      }
    } finally {
      if (mountedRef.current && targetKeyRef.current === callKey && versionRef.current === callVersion) {
        configInFlightRef.current = false
        setConfigBusy(false)
      }
    }
  }

  const subTabs = [
    { id: 'summary', label: t('memViewSummary') },
    { id: 'entries', label: t('memViewEntries'), badge: entries.length || undefined },
    { id: 'history', label: t('memViewHistory') },
    { id: 'settings', label: t('memViewSettings') },
  ]

  const moveMenuStyle = moveMenu
    ? {
        '--omnimux-bots-popover-top': `${moveMenu.pos.top}px`,
        '--omnimux-bots-popover-left': `${moveMenu.pos.left}px`,
        '--omnimux-bots-popover-width': `${moveMenu.pos.width}px`,
      }
    : undefined

  return <div className="omx-mem-panel">
    <div className="omx-mem-nav">
      <Tabs
        size="sm"
        variant="pill"
        items={subTabs}
        activeId={subView}
        onChange={setSubView}
      />
    </div>

    {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}

    {subView === 'summary' && <div className="omx-mem-section">
      {loadingView && !view && <div className="omx-mem-status" role="status">
        <IconLoadingOutline16 size={14} />
        <span>{t('memLoading')}</span>
      </div>}

      {viewError && !view && <div className="omx-mem-alert" role="alert">
        <p className="omx-task-error">{t(errorKey(viewError))}</p>
        <Button size="xs" variant="outline" onClick={() => void loadView({ summarize: true })}>
          {t('retry')}
        </Button>
      </div>}

      {view && entries.length === 0 && <EmptyState
        compact
        icon={<IconLayersOutlineRegular size={22} />}
        title={t('memEmptyTitle')}
        description={t(teamOnly ? 'memEmptyTeamDesc' : (isGroup ? 'memEmptyGroupDesc' : 'memEmptyBotDesc'))}
      />}

      {view && entries.length > 0 && <>
        {view.error && !view.summarizing && <div className="omx-mem-alert" role="alert">
          <p className="omx-task-error">{view.error}</p>
          <Button
            size="xs"
            variant="outline"
            disabled={readOnly || actionBusy}
            onClick={() => void loadView({ regenerate: true })}
          >
            {t('retry')}
          </Button>
        </div>}

        {!view.summary && view.summarizing && <div className="omx-mem-status" role="status" aria-busy="true">
          <IconLoadingOutline16 size={14} />
          <span>{t('memSummarizing')}</span>
        </div>}

        {!view.summary && !view.summarizing && !view.error && <div className="omx-mem-summary-card omx-mem-summary-fallback">
          <div className="omx-mem-summary-head">
            <span className="omx-task-section-title">{t('memSummaryPendingTitle')}</span>
            <Button
              size="xs"
              variant="outline"
              leadingIcon={<IconRefreshOutline14 size={12} />}
              disabled={readOnly || actionBusy}
              onClick={() => void loadView({ regenerate: true })}
            >
              {t('memGenerateSummary')}
            </Button>
          </div>
        </div>}

        {view.summary && <div className="omx-mem-summary-card" data-stale={!view.fresh || undefined}>
          <div className="omx-mem-summary-head">
            <div className="omx-mem-summary-meta">
              {!view.fresh && <Badge size="sm" variant="warning">{t('memStaleBadge')}</Badge>}
              {view.summary.at && <span className="omx-mem-meta-item">
                {formatRelativeTime(view.summary.at, t)}
              </span>}
            </div>
            <Button
              size="xs"
              variant="outline"
              leadingIcon={<IconRefreshOutline14 size={12} />}
              disabled={readOnly || view.summarizing || entries.length === 0 || actionBusy}
              loading={view.summarizing}
              onClick={() => void loadView({ regenerate: true })}
            >
              {t('memRegenerate')}
            </Button>
          </div>
          <div className="omx-mem-summary-body">
            {renderSummaryMarkdown(view.summary.text)}
          </div>
        </div>}
      </>}
    </div>}

    {subView === 'entries' && <div className="omx-mem-section">
      {view?.tidy && <div className="omx-mem-tidy-card">
        <div className="omx-mem-tidy-head">
          <div className="omx-mem-tidy-meta">
            <span className="omx-task-section-title">{t('memTidyBannerTitle')}</span>
            {(Number(view.tidy.merged) > 0 || Number(view.tidy.moved) > 0 || Number(view.tidy.retired) > 0) && (
              <span className="omx-mem-meta-item">
                {[
                  Number(view.tidy.merged) > 0 && t('memTidyMerged', { count: view.tidy.merged }),
                  Number(view.tidy.moved) > 0 && t('memTidyMoved', { count: view.tidy.moved }),
                  Number(view.tidy.retired) > 0 && t('memTidyRetired', { count: view.tidy.retired }),
                ].filter(Boolean).join('  ')}
              </span>
            )}
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={readOnly || actionBusy}
            onClick={() => void handleUndoTidy()}
          >
            {t('memTidyUndo')}
          </Button>
        </div>
        {Array.isArray(view.tidy.items) && view.tidy.items.length > 0 && <details className="omx-mem-tidy-details">
          <summary>{t('memTidyDetails')}</summary>
          <ul className="omx-mem-tidy-list">
            {view.tidy.items.map((item, idx) => {
              if (typeof item === 'string') return <li key={idx}>{item}</li>
              if (item && typeof item === 'object') {
                const label = tidyOpLabel(item.op, t)
                const topic = typeof item.topic === 'string' && item.topic.trim() !== '' ? item.topic.trim() : ''
                const text = item.text !== undefined && item.text !== null ? String(item.text) : ''
                if (!label && !topic && !text) return null
                return <li key={idx}>
                  <span className="omx-mem-tidy-item">
                    {label && <span className="omx-mem-meta-item">{label}</span>}
                    {topic && <span className="omx-mem-tidy-topic">{`[[${topic}]]`}</span>}
                    {text && <span className="omx-mem-tidy-text">{text}</span>}
                  </span>
                </li>
              }
              return <li key={idx}>{String(item ?? '')}</li>
            })}
          </ul>
        </details>}
      </div>}

      <div className="omx-mem-toolbar">
        <SearchField
          stretch
          debounceMs={0}
          value={searchQuery}
          onValueChange={setSearchQuery}
          placeholder={t('memSearchPlaceholder')}
          clearLabel={t('memSearchClear')}
        />
        <div className="omx-mem-toolbar-row">
          {!isGroup && !teamOnly && <div className="omx-mem-scope-picker">
            <DropdownSelect
              aria-label={t('memAddScopeLabel')}
              value={addScope}
              options={scopeOptions}
              disabled={readOnly || actionBusy}
              onChange={setAddScope}
            />
          </div>}
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<IconSparkleRegular size={13} />}
            loading={tidyBusy}
            disabled={readOnly || tidyBusy || entries.length === 0}
            data-mem-tidy-now="true"
            onClick={() => void handleTidyNow()}
          >
            {t('memTidyNow')}
          </Button>
        </div>
      </div>

      {tidyBusy && (
        <div className="omx-mem-status" role="status" aria-busy="true" data-mem-tidy-status="running">
          <IconLoadingOutline16 size={14} />
          <span>{t('memTidyRunning')}</span>
        </div>
      )}

      <form className="omx-mem-add-form" onSubmit={handleAddEntry}>
        <InputField
          aria-label={t('memAddPlaceholder')}
          placeholder={t('memAddPlaceholder')}
          value={addDraft}
          maxLength={ENTRY_MAX_LENGTH}
          disabled={readOnly || actionBusy || !view}
          onChange={e => setAddDraft(e.target.value)}
        />
        <div className="omx-mem-add-row">
          <div className="omx-mem-topic-input">
            <InputField
              aria-label={t('memTopicPlaceholder')}
              placeholder={t('memTopicPlaceholder')}
              value={addTopic}
              maxLength={60}
              disabled={readOnly || actionBusy || !view}
              onChange={e => setAddTopic(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            leadingIcon={<IconPlusOutline16 size={13} />}
            disabled={readOnly || actionBusy || !view || !addDraft.trim()}
          >
            {t('memAddAction')}
          </Button>
        </div>
      </form>

      {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

      {searchQuery.trim() !== '' && filteredEntries.length === 0 && <EmptyState
        compact
        icon={<IconLayersOutlineRegular size={20} />}
        title={t('memSearchEmpty', { query: searchQuery.trim() })}
      />}

      {view && scopeOrder.map(scopeTag => {
        const scopedEntries = filteredEntries.filter(e => e.scope === scopeTag)
        if (searchQuery.trim() !== '' && scopedEntries.length === 0) return null
        const used = view.sizes?.[scopeTag] ?? 0
        const limit = view.limits?.[scopeTag] ?? 0
        const scopeTitle = scopeTag === 'own'
          ? t('memScopeOwn', { name: targetName })
          : (scopeTag === 'team' ? t('memScopeTeam') : t('memScopeGroup'))
        const scopeHint = scopeTag === 'team'
          ? t('memScopeTeamHint')
          : (scopeTag === 'group' ? t('memScopeGroupHint') : '')
        const topicGroups = groupByTopic(scopedEntries)

        return <section key={scopeTag} className="omx-mem-scope-section">
          <div className="omx-mem-scope-head">
            <div className="omx-mem-scope-title-wrap">
              <span className="omx-task-section-title">{scopeTitle}</span>
              {scopeHint && <span className="omx-mem-meta-item">{scopeHint}</span>}
            </div>
            <span className="omx-mem-meta-item omx-mem-usage-text">
              {`${used} / ${limit}`}
            </span>
          </div>

          {scopedEntries.length === 0 ? (
            <p className="omx-mem-meta-item omx-mem-scope-empty">{t('memScopeEmpty')}</p>
          ) : topicGroups.map(group => (
            <div key={group.topic ?? '__main__'} className="omx-mem-topic-group">
              <span className="omx-mem-topic-label">
                {group.topic === null ? t('memTopicMain') : group.topic}
              </span>
              <ul className="omx-mem-list">
                {group.items.map(entry => {
                  const key = entryStableKey(entry)
                  const isEditing = editingKey === key
                  const isConfirmingForget = confirmForgetKey === key
                  const destGroups = moveDestinationsFor(entry)
                  const isMoveOpen = moveMenu?.key === key

                  return <li key={key} className="omx-mem-entry-row" data-expired={entry.expired || undefined}>
                    {isEditing ? (
                      <form className="omx-mem-edit-form" onSubmit={e => void handleSaveEdit(e, entry)}>
                        <InputField
                          aria-label={t('memEdit')}
                          value={editDraft}
                          maxLength={ENTRY_MAX_LENGTH}
                          disabled={readOnly || actionBusy}
                          onChange={e => setEditDraft(e.target.value)}
                        />
                        <div className="omx-mem-entry-actions">
                          <Button type="submit" size="xs" variant="primary" disabled={readOnly || actionBusy || !editDraft.trim()}>
                            {t('save')}
                          </Button>
                          <Button size="xs" variant="ghost" disabled={actionBusy} onClick={cancelEdit}>
                            {t('cancel')}
                          </Button>
                        </div>
                      </form>
                    ) : <>
                      <p className="omx-mem-entry-text">{entry.text}</p>
                      <div className="omx-mem-entry-foot">
                        <div className="omx-mem-entry-meta">
                          {entry.pinned && <Badge size="sm" variant="brand">{t('memPinnedBadge')}</Badge>}
                          {entry.added && <span className="omx-mem-meta-item">{entry.added}</span>}
                          {(entry.source || entry.by) && <span className="omx-mem-meta-item">
                            {entry.source === 'memory panel' || entry.by === 'user'
                              ? t('memByYou')
                              : t('memByActor', { name: entry.by || entry.source })}
                          </span>}
                          {entry.until && <Badge size="sm" variant={entry.expired ? 'warning' : 'neutral'}>
                            {entry.expired ? t('memEndedAt', { day: entry.until }) : t('memUntilAt', { day: entry.until })}
                          </Badge>}
                        </div>
                        <div className="omx-mem-entry-actions">
                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t(entry.pinned ? 'memUnpin' : 'memPin')}
                            title={t(entry.pinned ? 'memUnpin' : 'memPin')}
                            aria-pressed={Boolean(entry.pinned)}
                            disabled={readOnly || actionBusy}
                            onClick={() => void handlePin(entry)}
                          >
                            {entry.pinned ? <IconPinFillRegular size={13} /> : <IconPinOutlineRegular size={13} />}
                          </IconButton>

                          {entry.scope === 'team' && <Button
                            size="xs"
                            variant="ghost"
                            disabled={readOnly || actionBusy}
                            onClick={() => void handleLayer(entry)}
                          >
                            {t(entry.topic === null ? 'memLayerEveryChat' : 'memLayerOnDemand')}
                          </Button>}

                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('memEdit')}
                            title={t('memEdit')}
                            disabled={readOnly || actionBusy}
                            onClick={() => startEdit(entry)}
                          >
                            <IconEditOutline16 size={13} />
                          </IconButton>

                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('memMoveTo')}
                            title={t('memMoveTo')}
                            aria-haspopup="menu"
                            aria-expanded={isMoveOpen}
                            disabled={readOnly || actionBusy || destGroups.length === 0}
                            onClick={e => openMoveMenu(entry, e.currentTarget)}
                          >
                            <IconRightUpOutline14 size={13} />
                          </IconButton>

                          {isConfirmingForget ? (
                            <Button
                              size="xs"
                              variant="danger"
                              disabled={readOnly || actionBusy}
                              onClick={() => void handleForget(entry)}
                            >
                              {t('memConfirmRemove')}
                            </Button>
                          ) : (
                            <IconButton
                              size="xs"
                              variant="ghost"
                              aria-label={t('memRemove')}
                              title={t('memRemove')}
                              disabled={readOnly || actionBusy}
                              onClick={() => armConfirmForget(key)}
                            >
                              <IconTrashOutline16 size={13} />
                            </IconButton>
                          )}
                        </div>
                      </div>
                    </>}
                  </li>
                })}
              </ul>
            </div>
          ))}
        </section>
      })}
    </div>}

    {subView === 'history' && <div className="omx-mem-section">
      {loadingHistory && !historyLoaded && <div className="omx-mem-status" role="status">
        <IconLoadingOutline16 size={14} />
        <span>{t('memLoading')}</span>
      </div>}

      {historyError && <div className="omx-mem-alert" role="alert">
        <p className="omx-task-error">{t(errorKey(historyError))}</p>
        <Button size="xs" variant="outline" onClick={() => void loadHistory()}>
          {t('retry')}
        </Button>
      </div>}

      {historyLoaded && visibleHistoryRows.length === 0 && !historyError && <EmptyState
        compact
        icon={<IconClockOutlineRegular size={20} />}
        title={t('memHistoryEmpty')}
      />}

      {visibleHistoryRows.length > 0 && <ul className="omx-mem-history-list">
        {visibleHistoryRows.map(row => {
          const opKey = row.op === 'remove'
            ? 'memHistoryOpRemove'
            : (row.op === 'replace' ? 'memHistoryOpReplace' : 'memHistoryOpAdd')
          const opVariant = row.op === 'remove' ? 'warning' : (row.op === 'add' ? 'success' : 'neutral')
          const scopeLabel = row.scope === 'team'
            ? t('memScopeTeam')
            : (row.scope === 'group' ? t('memScopeGroup') : t('memScopeOwn', { name: targetName }))
          const isConfirming = confirmRestoreId === row.id

          return <li key={row.id} className="omx-mem-history-row">
            <div className="omx-mem-history-head">
              <div className="omx-mem-entry-meta">
                <Badge size="sm" variant={opVariant}>{t(opKey)}</Badge>
                <span className="omx-mem-meta-item">{scopeLabel}</span>
                {row.time && <span className="omx-mem-meta-item">{formatRelativeTime(Date.parse(row.time), t) || row.time}</span>}
                {row.by && <span className="omx-mem-meta-item">
                  {row.by === 'user' ? t('memByYou') : t('memByActor', { name: row.by })}
                </span>}
              </div>
              {row.restored ? (
                <Badge size="sm" variant="neutral">{t('memRestoredBadge')}</Badge>
              ) : (isConfirming ? (
                <Button
                  size="xs"
                  variant="primary"
                  disabled={readOnly || actionBusy}
                  onClick={() => void handleRestore(row)}
                >
                  {t('memConfirmUndo')}
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={readOnly || actionBusy}
                  onClick={() => armConfirmRestore(row.id)}
                >
                  {t('memUndo')}
                </Button>
              ))}
            </div>
            <p className="omx-mem-entry-text">{row.text}</p>
          </li>
        })}
      </ul>}

      {history.more !== null && <div className="omx-mem-load-more">
        <Button
          size="sm"
          variant="outline"
          loading={loadingMoreHistory}
          disabled={loadingMoreHistory}
          onClick={() => void loadHistory({ before: history.more })}
        >
          {t('memLoadMore')}
        </Button>
      </div>}
    </div>}

    {subView === 'settings' && <div className="omx-mem-section">
      <div className="omx-bot-switch-row">
        <div className="omx-bot-switch-meta">
          <span className="omx-bot-switch-title">{t('memAutoRecallTitle')}</span>
          <span className="omx-bot-switch-hint">{t('memAutoRecallHint')}</span>
        </div>
        <Switch
          checked={autoRecallEnabled}
          label={t('memAutoRecallTitle')}
          disabled={readOnly || configBusy}
          onChange={next => void handleToggleAutoRecall(next)}
        />
      </div>

      <div className="omx-mem-aux-row">
        <div className="omx-bot-switch-meta">
          <span className="omx-bot-switch-title">{t('memAuxModelTitle')}</span>
          <span className="omx-bot-switch-hint">{t('memAuxModelHint')}</span>
        </div>
        <div className="omx-mem-aux-picker">
          <DropdownSelect
            aria-label={t('memAuxModelTitle')}
            value={resolvedAuxModel}
            options={auxModelOptions}
            searchable
            searchPlaceholder={t('memAuxModelPlaceholder')}
            disabled={readOnly || configBusy}
            onChange={next => void handleSelectAuxiliaryModel(next)}
          />
        </div>
      </div>

      <form className="omx-mem-config-form" onSubmit={handleSaveLimits}>
        <div className="omx-mem-limits-grid">
          <InputField
            label={t('memLimitBotLabel')}
            type="number"
            min={1}
            max={LIMIT_MAX}
            value={limitInputs.bot}
            disabled={readOnly || configBusy}
            onChange={e => {
              setLimitsDirty(true)
              setConfigError(undefined)
              setLimitInputs(prev => ({ ...prev, bot: e.target.value }))
            }}
          />
          <InputField
            label={t('memLimitGroupLabel')}
            type="number"
            min={1}
            max={LIMIT_MAX}
            value={limitInputs.group}
            disabled={readOnly || configBusy}
            onChange={e => {
              setLimitsDirty(true)
              setConfigError(undefined)
              setLimitInputs(prev => ({ ...prev, group: e.target.value }))
            }}
          />
          <InputField
            label={t('memLimitTeamLabel')}
            type="number"
            min={1}
            max={LIMIT_MAX}
            value={limitInputs.team}
            disabled={readOnly || configBusy}
            onChange={e => {
              setLimitsDirty(true)
              setConfigError(undefined)
              setLimitInputs(prev => ({ ...prev, team: e.target.value }))
            }}
          />
        </div>
        {configError && <p className="omx-task-error" role="alert">
          {configError === 'limit-validation' ? t('memLimitInvalid') : t(errorKey(configError))}
        </p>}
        <div className="omx-bot-form-actions">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={configBusy}
            disabled={readOnly || configBusy}
          >
            {t('memSaveConfig')}
          </Button>
        </div>
      </form>
    </div>}

    {(subView === 'summary' || subView === 'entries') && (
      <div className="omx-mem-ask-bar">
        {askError && <p className="omx-task-error" role="alert">{t(errorKey(askError))}</p>}
        {askResult && <div className="omx-mem-ask-card" role="status">
          <div className="omx-mem-ask-head">
            <span className="omx-task-section-title">{t('memAskResultTitle')}</span>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('close')}
              onClick={() => setAskResult(null)}
            >
              <IconCloseOutline16 size={12} />
            </IconButton>
          </div>
          {askResult.reply && <p className="omx-mem-ask-reply">{askResult.reply}</p>}
          {askResult.changes.length > 0 && <ul className="omx-mem-ask-changes">
            {askResult.changes.map((ch, idx) => (
              <li key={idx} className="omx-mem-ask-change" data-ok={ch.ok ? '1' : '0'}>
                <span className="omx-mem-ask-icon">
                  {ch.ok ? <IconCheckOutline16 size={12} /> : <IconCloseOutline16 size={12} />}
                </span>
                <span className="omx-mem-ask-change-text">{ch.text || ch.error || ch.op}</span>
              </li>
            ))}
          </ul>}
        </div>}

        <form className="omx-mem-ask-form" onSubmit={handleAskSubmit}>
          <div className="omx-mem-ask-input">
            <InputField
              aria-label={t(isGroup ? 'memAskGroupPlaceholder' : 'memAskPlaceholder')}
              placeholder={t(isGroup ? 'memAskGroupPlaceholder' : 'memAskPlaceholder')}
              value={askDraft}
              maxLength={ASK_MAX_LENGTH}
              disabled={readOnly || askBusy || !view}
              onChange={e => setAskDraft(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            leadingIcon={<IconPaperPlaneOutlineRegular size={13} />}
            disabled={readOnly || askBusy || !view || !askDraft.trim()}
            loading={askBusy}
          >
            {t('memAskSend')}
          </Button>
        </form>
      </div>
    )}

    {moveMenu && createPortalSafe(
      <div
        ref={moveMenuRef}
        className="omx-mem-move-menu"
        role="menu"
        aria-label={t('memMoveMenuLabel')}
        style={moveMenuStyle}
        onKeyDown={event => stepMenuFocus(moveMenuRef.current, event, '[role="menuitem"]:not(:disabled)')}
      >
        {moveMenu.groups.map(group => (
          <div key={group.heading} className="omx-mem-move-group">
            <span className="omx-mem-move-heading">{group.heading}</span>
            {group.items.map(dest => (
              <Button
                key={dest.key}
                size="sm"
                variant="ghost"
                role="menuitem"
                className="omx-mem-move-item"
                onClick={() => void handleMove(moveMenu.entry, dest.key)}
              >
                {dest.label}
              </Button>
            ))}
          </div>
        ))}
      </div>,
      document.body,
    )}
  </div>
}
