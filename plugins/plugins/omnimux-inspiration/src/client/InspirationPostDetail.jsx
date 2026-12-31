import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, CopyButton, Drawer, IconButton, InputField, Tabs, createPortalSafe } from 'dsh-ui-kit'
import { ArrowRight, Check, ChevronLeft, ChevronRight, ExternalLink, FileText, Film, Minus, Plus, RotateCcw, Sparkles, X, ZoomIn } from 'lucide-react'
import { getPostBody, getPostMedia, analysisTargetKey, getTargetAnalysis, hasLegacyAnalysis, getBodyTranslation, analysisDirections, hasRunningAnalysis, decideAnalysisPollOutcome, detectPostVariant, headlessStageLocaleKey, matchHeadlessSkillEvent, samePostIdentity, stablePostKey, isTargetMediaCompatible, assessPromotionDraft } from './post-detail.js'
import { getInspirationPreviewData, parseDocAnalysis, renderPlainBreakdownText, scriptCopyText, deconstructionCopyText } from './inspiration-preview-data.js'
import { triggerAnalyzeInspiration, cancelAnalyzeInspiration, getAnalysisService, confirmOfficialAnalysisService, translateInspiration, saveCreationDraft, prepareCreationReferences, ensureLocalInspiration, getLocalInspiration, pickCoverSrc, resolveTikTokEmbedUrl } from './api.js'
import { createImportPoller } from './import-poller.js'
import { PostMediaCarousel } from './PostMediaCarousel.jsx'
import { formatPlatformName } from './feed-helpers.js'
import { safeExternalHttpHref, safeMediaLinkHref } from './safe-href.js'
import { parseShotTimeWindow } from '../structure-script.js'
import { createEmptyCreationDraft, creationBasis, reconcileCreationDraft, validateCreationDraft, confirmCreationDraftBasis } from '../creation-draft.js'

/** @typedef {{ scope: 'post' | 'body' | 'media', media_index?: number }} AnalysisTarget */
/** @typedef {{ kind: 'body' | 'media' | 'analysis', media_index?: number, scope?: string, input_fingerprint?: string, result_snapshot?: Record<string, unknown> }} PostReference */

function AnalysisText({ value }) {
  return parseDocAnalysis(value).map((group, index) => (
    <section className="omnimux-inspiration-doc-group" key={index}>
      {group.title && <h4 className="omnimux-inspiration-doc-title">{group.title}</h4>}
      <div className="omnimux-inspiration-doc-analysis">
        {group.entries.map((entry, i) => entry.type === 'record'
          ? <div className="omnimux-inspiration-doc-record" key={i}>{entry.fields.map((field, n) => <div className="omnimux-inspiration-doc-labeled-row" key={n}><span className="omnimux-inspiration-doc-label">{field.label}:</span><span className="omnimux-inspiration-doc-desc">{field.desc}</span></div>)}</div>
          : <p className="omnimux-inspiration-doc-desc" key={i}>{entry.label && <strong>{entry.label}: </strong>}{entry.desc || entry.text}</p>)}
      </div>
    </section>
  ))
}

function AnalysisResult({ result, t, onSeek }) {
  const data = getInspirationPreviewData({ analysis: result })
  return <>
    {result.summary && <p className="omnimux-post-analysis-summary">{renderPlainBreakdownText(result.summary)}</p>}
    {data.sections.map((section) => <article className="omnimux-inspiration-doc-section" key={section.id}>
      <h4 className="omnimux-inspiration-doc-title">{section.title}</h4>
      {section.quote && <blockquote className="omnimux-inspiration-doc-quote">{section.quote}</blockquote>}
      <AnalysisText value={section.analysis} />
    </article>)}
    {!data.sections.length && (data.rawMarkdown ? <AnalysisText value={data.rawMarkdown} /> : [
      ['hook', data.hook], ['goal', data.targetGoal], ['narrative', data.narrative], ['visual', data.visual], ['replication', data.replication],
    ].filter(([, value]) => value).map(([name, value]) => <article className="omnimux-inspiration-doc-section" key={name}><h4>{t(`modal.deconstruction.${name}`)}</h4><AnalysisText value={value} /></article>))}
    {data.shots.length > 0 && <section className="omnimux-inspiration-modal-script-panel">
      <div className="omnimux-post-section-heading"><h3>{t('modal.deconstruction.shotsTitle')} ({data.shots.length})</h3><CopyButton text={scriptCopyText(data)} label={t('modal.script.copy')} size="sm" variant="ghost" /></div>
      {data.shots.map((shot, index) => <article className="omnimux-inspiration-shot-card" key={shot.id || index}>
        <Button variant="ghost" size="sm" onClick={() => onSeek(parseShotTimeWindow(shot).start)}>{shot.time_range || `${t('post.shot')} ${index + 1}`}</Button>
        {shot.title && <h4>{shot.title}</h4>}{shot.description && <p>{shot.description}</p>}{shot.script && <p>{shot.script}</p>}{shot.prompt && <p className="omnimux-inspiration-shot-prompt">{shot.prompt}</p>}
      </article>)}
    </section>}
    {!data.shots.length && data.segments.length > 0 && <ol className="omnimux-inspiration-modal-script-list">{data.segments.map(segment => <li key={segment.id}><Button variant="ghost" size="sm" onClick={() => onSeek(segment.start || 0)}>{segment.startLabel || t('post.body')}</Button><span>{segment.text}</span></li>)}</ol>}
  </>
}

/** Preserve two-decimal clip duration without rounding short videos down to zero. */
function formatDefaultClipEnd(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return ''
  const scaled = Math.floor(Number((duration * 100).toPrecision(12))) / 100
  if (scaled > 0 && scaled <= duration) return String(scaled)
  return String(duration)
}

function ReferenceButton({ selected, onClick, t, disabled }) {
  return <Button size="sm" disabled={disabled} variant={selected ? 'secondary' : 'ghost'} aria-pressed={selected} onClick={onClick} leadingIcon={selected ? <Check size={14} /> : <Plus size={14} />}>{t(selected ? 'post.selected' : 'post.selectReference')}</Button>
}

/** A post remains mounted while analysis, reference selection and drawers change. */
export function InspirationPostDetail({ item, t, onItemUpdated, onReplicate, replicateBusy, onClose, notice, mode = 'modal', initialTab = '' }) {
  const root = useRef(null)
  const analysisSectionRef = useRef(null)
  const videos = useRef(new Map())
  const mediaNodes = useRef(new Map())
  const clipPlayback = useRef(null)
  const mountedRef = useRef(true)
  const currentItemRef = useRef(item)
  const prevItemRef = useRef(item)
  const promotedIdRef = useRef('')
  if (!samePostIdentity(prevItemRef.current, item) && promotedIdRef.current !== String(item?.id ?? '')) {
    promotedIdRef.current = ''
  }
  prevItemRef.current = item
  currentItemRef.current = item
  const body = getPostBody(item)
  const media = useMemo(() => getPostMedia(item), [item])
  const imageMedia = useMemo(() => media.filter(asset => asset.type === 'image'), [media])
  const isImageCarousel = media.length > 1 && imageMedia.length === media.length
  const variant = useMemo(() => detectPostVariant(item, media, body), [item, media, body])
  const [expanded, setExpanded] = useState(false)
  const [translated, setTranslated] = useState(false)
  const [translating, setTranslating] = useState(false)
  const [translationError, setTranslationError] = useState('')
  const [target, setTarget] = useState(() => {
    const video = media.find(asset => asset.type === 'video')
    return /** @type {AnalysisTarget} */ (video && hasLegacyAnalysis(item) && !item.analysis_results?.post ? { scope: 'media', media_index: video.index } : { scope: 'post' })
  })
  const hadVideoRef = useRef(media.some(asset => asset.type === 'video'))
  const [directions, setDirections] = useState(() => analysisDirections())
  const [runningKey, setRunningKey] = useState('')
  const [cancellingKey, setCancellingKey] = useState('')
  const [liveStages, setLiveStages] = useState({})
  const submittingAnalysis = useRef(false)
  const analysisReadVersion = useRef(0)
  const analysisPoller = useRef(null)
  const hubHealthyRef = useRef(false)
  const runningStateRef = useRef(false)
  const updateItem = useRef(onItemUpdated)
  updateItem.current = onItemUpdated
  const [statusReady, setStatusReady] = useState(item.is_local !== true)
  const [statusError, setStatusError] = useState('')
  const [localizing, setLocalizing] = useState(false)
  const [configureKey, setConfigureKey] = useState('')
  const [analysisErrors, setAnalysisErrors] = useState({})
  const [analysisService, setAnalysisService] = useState(null)
  const [serviceError, setServiceError] = useState('')
  const [savingService, setSavingService] = useState(false)
  const savingServiceRef = useRef(false)
  const [mobilePane, setMobilePane] = useState(() => (initialTab === 'deconstruct' || initialTab === 'analysis' ? 'analysis' : 'post'))
  const [image, setImage] = useState(null)
  const [zoom, setZoom] = useState(1)
  const [dimensions, setDimensions] = useState({})
  const [failedMedia, setFailedMedia] = useState({})
  const [failedImages, setFailedImages] = useState({})
  const [drawer, setDrawer] = useState(false)
  const [draftDirty, setDraftDirty] = useState(false)
  const [confirmCloseDrawer, setConfirmCloseDrawer] = useState(false)
  const keepEditingRef = useRef(null)
  const discardDialogRef = useRef(null)
  const discardReturnFocusRef = useRef(null)
  const [pendingOverwrite, setPendingOverwrite] = useState(null)
  const [overwriting, setOverwriting] = useState(false)
  const overwritingRef = useRef(false)
  const cancelOverwriteRef = useRef(null)
  const overwriteDialogRef = useRef(null)
  const overwriteReturnFocusRef = useRef(null)
  useEffect(() => {
    if (!confirmCloseDrawer) return
    keepEditingRef.current?.focus()
  }, [confirmCloseDrawer])
  useEffect(() => {
    if (!pendingOverwrite) return
    cancelOverwriteRef.current?.focus()
  }, [pendingOverwrite])
  const [draft, setDraft] = useState(() => reconcileCreationDraft(item, item.creation_draft || createEmptyCreationDraft(item)))
  const savedDraftRef = useRef(draft)
  const currentDraftRef = useRef(draft)
  currentDraftRef.current = draft
  const autoClipEndIndicesRef = useRef(new Set())
  const manualClipEndRef = useRef(new Set())
  const [savingAction, setSavingAction] = useState('')
  const saving = Boolean(savingAction)
  const savingRef = useRef(false)
  const [draftError, setDraftError] = useState('')
  const [saved, setSaved] = useState(false)
  const id = String(item.id)
  const postIdentity = stablePostKey(item)
  const isStale = (originItem) => {
    if (!mountedRef.current) return true
    const current = currentItemRef.current
    if (samePostIdentity(originItem, current)) return false
    const currentId = current?.id == null ? '' : String(current.id)
    return !(promotedIdRef.current && currentId === promotedIdRef.current)
  }
  const preview = getInspirationPreviewData(item)
  const key = analysisTargetKey(target)
  const record = getTargetAnalysis(item, target)
  const targetMedia = target.scope === 'body' ? [] : target.scope === 'media' ? media.filter(asset => asset.index === target.media_index) : media
  const needsAnalysisService = targetMedia.some(asset => asset.type === 'video') || (targetMedia.length > 0 && !analysisService?.imageToolConfigured)
  const servicePending = needsAnalysisService && analysisService?.channel === 'pending'
  const analyzing = runningKey === key || item.analysis_results?.[key]?.status === 'running'
  const selectedResult = record?.result || null
  const configuring = !selectedResult || configureKey === key
  const cloudCatalogResult = record?.source === 'cloud_catalog'
  const historicalResult = !cloudCatalogResult && (record?.status === 'legacy' || record?.source === 'legacy_unknown')
  const bodyTranslation = getBodyTranslation(item)?.text || ''
  const displayedBody = translated && bodyTranslation ? bodyTranslation : body
  const selected = draft.references || []
  const basis = creationBasis(item, draft)
  const manualStale = Boolean(draft.manual && draft.stale)
  const copy = (name) => t(`post.${name}`)
  const imageLightboxPosition = image ? imageMedia.findIndex(asset => asset.id === image.id) : -1
  const stepImage = (delta) => {
    if (!image) return
    const next = imageMedia[imageLightboxPosition + delta]
    if (!next) return
    setImage(next)
    setZoom(1)
  }
  const refKey = (ref) => ref.kind === 'media' ? `media:${ref.media_index}` : ref.kind === 'analysis' ? `analysis:${analysisTargetKey(ref)}` : 'body'
  const hasReference = (ref) => selected.some((entry) => refKey(entry) === refKey(ref))
  const labelFor = (ref) => ref.kind === 'body' ? copy('body') : ref.kind === 'analysis' ? `${copy('analysis')} ${targetLabel(ref)}` : media.find(value => value.index === ref.media_index)?.label || copy('media')
  function targetLabel(value) { return value.scope === 'post' ? copy('wholePost') : value.scope === 'body' ? copy('body') : media.find(entry => entry.index === value.media_index)?.label || copy('media') }

  const mediaIdentity = media.map(asset => `${asset.id}:${asset.url}`).join('\n')
  useEffect(() => {
    let current = true
    setAnalysisService(null); setServiceError('')
    setLiveStages({}); setCancellingKey('')
    getAnalysisService().then(response => {
      if (!current) return
      if (response.ok) setAnalysisService(response.body)
      else setAnalysisService({ unavailable: true })
    }).catch(() => {
      if (current) setAnalysisService({ unavailable: true })
    })
    return () => { current = false }
  }, [id])
  useEffect(() => {
    if (item.is_local !== true) { setStatusReady(true); return }
    let current = true
    setStatusReady(false)
    const apply = (next) => {
      if (!current) return
      setStatusReady(true); setStatusError('')
      updateItem.current?.(next)
    }
    const fetchItem = async () => {
      const version = analysisReadVersion.current
      let response
      try { response = await getLocalInspiration(id) }
      catch (error) { if (current) setStatusError(copy('statusSyncFailed')); throw error }
      if (!current || version !== analysisReadVersion.current) return null
      if (!response.ok || String(response.body?.data?.id) !== id) {
        setStatusError(copy('statusSyncFailed'))
        return response.status === 404 ? response : null
      }
      return response
    }
    const hubEvents = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    hubHealthyRef.current = Boolean(hubEvents?.isHealthy?.())
    const poller = createImportPoller({ interpret: decideAnalysisPollOutcome, deps: { fetchItem, onItem: apply } })
    analysisPoller.current = poller
    if (!hubHealthyRef.current) poller.start()

    const retryTimers = new Set()
    const RECONCILE_DELAYS_MS = [120, 350, 800]
    const reconcileItem = (attempt = 0) => {
      fetchItem().then(response => {
        if (!current) return
        const outcome = decideAnalysisPollOutcome(response)
        if (outcome.item) apply(outcome.item)
        // Hub emits terminal omnimux:headless-skill slightly before scoped-analysis finishes
        // writing to disk; retry briefly if the row still reflects running.
        if ((outcome.action === 'pending' || outcome.action === 'keep') && attempt < RECONCILE_DELAYS_MS.length) {
          const timer = setTimeout(() => {
            retryTimers.delete(timer)
            if (current) reconcileItem(attempt + 1)
          }, RECONCILE_DELAYS_MS[attempt])
          retryTimers.add(timer)
        }
      }).catch(() => {
        if (current) setStatusError(copy('statusSyncFailed'))
      })
    }

    const unsubHub = hubEvents?.subscribe?.('*', (ev) => {
      if (!current || !ev) return
      if (ev.type === 'omnimux:connected' || ev.type === 'omnimux:heartbeat') {
        const wasUnhealthy = !hubHealthyRef.current
        hubHealthyRef.current = true
        poller.stop()
        if (wasUnhealthy && runningStateRef.current) reconcileItem(0)
        return
      }
      if (ev.type === 'omnimux:disconnected' || ev.type === 'omnimux:silence') {
        hubHealthyRef.current = false
        poller.start()
        if (runningStateRef.current) poller.track(id)
        return
      }
      const matched = matchHeadlessSkillEvent(ev, id)
      if (!matched) return
      if (matched.terminal) {
        setLiveStages(prev => {
          if (!prev[matched.targetKey]) return prev
          const next = { ...prev }
          delete next[matched.targetKey]
          return next
        })
        reconcileItem(0)
      } else {
        setLiveStages(prev => ({ ...prev, [matched.targetKey]: matched }))
      }
    })

    // Read once on reopen; poll only when hubEvents is unavailable or unhealthy.
    fetchItem().then(response => {
      if (!current) return
      const outcome = decideAnalysisPollOutcome(response)
      if (outcome.item) apply(outcome.item)
      if (!hubHealthyRef.current && (outcome.action === 'pending' || outcome.action === 'keep')) poller.track(id)
    }).catch(() => {
      if (current) {
        setStatusError(copy('statusSyncFailed'))
        if (!hubHealthyRef.current) poller.track(id)
      }
    })
    return () => {
      current = false
      for (const timer of retryTimers) clearTimeout(timer)
      retryTimers.clear()
      if (typeof unsubHub === 'function') unsubHub()
      poller.dispose()
      analysisPoller.current = null
    }
  }, [id, item.is_local])
  const serverRunning = hasRunningAnalysis(item)
  runningStateRef.current = Boolean(runningKey || serverRunning)
  useEffect(() => {
    if ((runningKey || serverRunning) && !hubHealthyRef.current) {
      analysisPoller.current?.start?.()
      analysisPoller.current?.track(id)
    }
  }, [id, runningKey, serverRunning])
  useEffect(() => {
    setFailedMedia({}); setFailedImages({}); setDimensions({})
    setImage(current => current && media.some(asset => asset.id === current.id && asset.url === current.url) ? current : null)
    const firstVideo = media.find(asset => asset.type === 'video')
    const hadVideo = hadVideoRef.current
    hadVideoRef.current = Boolean(firstVideo)
    setTarget(current => {
      if (current.scope === 'media' && !media.some(asset => asset.index === current.media_index)) return { scope: 'post' }
      if (!hadVideo && firstVideo && current.scope === 'post' && hasLegacyAnalysis(currentItemRef.current) && !currentItemRef.current?.analysis_results?.post) {
        return { scope: 'media', media_index: firstVideo.index }
      }
      return current
    })
  }, [mediaIdentity])
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false; clipPlayback.current?.() }
  }, [])
  useEffect(() => {
    if (initialTab !== 'deconstruct' && initialTab !== 'analysis') return
    setMobilePane('analysis')
    const reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    analysisSectionRef.current?.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
  }, [initialTab, postIdentity])
  const dismissDiscardConfirm = () => {
    const savedFocus = discardReturnFocusRef.current
    discardReturnFocusRef.current = null
    const hostDialog = root.current?.closest('dialog')
    const drawerRoot = hostDialog?.querySelector('.omnimux-post-creation-drawer')
      || (typeof document !== 'undefined' ? document.querySelector('.omnimux-post-creation-drawer') : null)
    const focusTarget = savedFocus && savedFocus.isConnected && !savedFocus.disabled && drawerRoot?.contains(savedFocus)
      ? savedFocus
      : drawerRoot?.querySelector('button:not([disabled]), textarea:not([disabled]), input:not([disabled])')
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus()
    setConfirmCloseDrawer(false)
  }
  const dismissOverwriteConfirm = () => {
    if (overwritingRef.current) return
    const savedFocus = overwriteReturnFocusRef.current
    overwriteReturnFocusRef.current = null
    const hostDialog = root.current?.closest('dialog')
    const drawerRoot = hostDialog?.querySelector('.omnimux-post-creation-drawer')
      || (typeof document !== 'undefined' ? document.querySelector('.omnimux-post-creation-drawer') : null)
    const focusTarget = savedFocus && savedFocus.isConnected && !savedFocus.disabled && drawerRoot?.contains(savedFocus)
      ? savedFocus
      : drawerRoot?.querySelector('button:not([disabled]), textarea:not([disabled]), input:not([disabled])')
    setPendingOverwrite(null)
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus()
  }
  const requestCloseDrawer = () => {
    if (savingRef.current || overwritingRef.current) return
    if (draftDirty) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null
      discardReturnFocusRef.current = activeEl && activeEl !== document.body && typeof activeEl.focus === 'function'
        ? activeEl
        : null
      setConfirmCloseDrawer(true)
    } else {
      setDrawer(false)
    }
  }
  useEffect(() => {
    const currentItem = currentItemRef.current
    const baseline = reconcileCreationDraft(currentItem, currentItem.creation_draft || createEmptyCreationDraft(currentItem))
    savedDraftRef.current = baseline
    autoClipEndIndicesRef.current.clear()
    manualClipEndRef.current.clear()
    setDraft(baseline)
    setDraftDirty(false)
    setDraftError('')
    setSaved(false)
    setConfirmCloseDrawer(false)
    setPendingOverwrite(null)
    setOverwriting(false)
    overwritingRef.current = false
  }, [postIdentity])
  useEffect(() => {
    if (!image && !drawer) return
    const cancel = (event) => {
      if (event.key === 'Tab' && (pendingOverwrite || confirmCloseDrawer)) {
        const dialogNode = pendingOverwrite ? overwriteDialogRef.current : discardDialogRef.current
        const btns = dialogNode ? [...dialogNode.querySelectorAll('button:not([disabled])')] : []
        if (btns.length > 0) {
          event.preventDefault()
          event.stopImmediatePropagation()
          const currentIndex = btns.indexOf(document.activeElement)
          const nextIndex = event.shiftKey
            ? (currentIndex <= 0 ? btns.length - 1 : currentIndex - 1)
            : (currentIndex < 0 || currentIndex >= btns.length - 1 ? 0 : currentIndex + 1)
          btns[nextIndex].focus()
        }
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (!image) return
        event.preventDefault()
        event.stopImmediatePropagation()
        stepImage(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (image) setImage(null)
      else if (pendingOverwrite) dismissOverwriteConfirm()
      else if (confirmCloseDrawer) dismissDiscardConfirm()
      else requestCloseDrawer()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [image, drawer, draftDirty, confirmCloseDrawer, pendingOverwrite])
  const container = () => root.current?.closest('dialog') || root.current?.closest('.omnimux-inspiration-modal-container') || (typeof document !== 'undefined' ? document.body : root.current)
  const changeDraft = (next) => { if (savingRef.current || overwritingRef.current) return; setDraft(current => reconcileCreationDraft(item, current, next)); setDraftDirty(true); setSaved(false); setDraftError('') }
  const toggleReference = (reference) => {
    if (savingRef.current || overwritingRef.current) return
    const exists = hasReference(reference)
    const next = exists ? selected.filter(entry => refKey(entry) !== refKey(reference)) : [...selected, reference]
    const clips = (draft.clips || []).filter(clip => next.some(entry => entry.kind === 'media' && entry.media_index === clip.media_index))
    if (exists && reference.kind === 'media') {
      autoClipEndIndicesRef.current.delete(reference.media_index)
      manualClipEndRef.current.delete(reference.media_index)
    }
    if (!exists && reference.kind === 'media' && media.find(value => value.index === reference.media_index)?.type === 'video') {
      const videoAsset = media.find(value => value.index === reference.media_index)
      const duration = dimensions[reference.media_index]?.duration ?? videoAsset?.duration
      const defaultEnd = formatDefaultClipEnd(duration)
      manualClipEndRef.current.delete(reference.media_index)
      autoClipEndIndicesRef.current.add(reference.media_index)
      clips.push({ media_index: reference.media_index, start_seconds: '0', end_seconds: defaultEnd })
    }
    changeDraft({ references: next, clips })
  }
  const recordVideoMetadata = (assetIndex, node) => {
    const duration = node.duration
    setDimensions(value => ({ ...value, [assetIndex]: { width: node.videoWidth, height: node.videoHeight, duration } }))
    if (!Number.isFinite(duration) || duration <= 0) return
    const defaultEnd = formatDefaultClipEnd(duration)
    if (savedDraftRef.current && Array.isArray(savedDraftRef.current.clips)) {
      let savedChanged = false
      const nextSavedClips = savedDraftRef.current.clips.map(clip => {
        if (clip.media_index !== assetIndex || String(clip.end_seconds ?? '').trim() !== '') return clip
        savedChanged = true
        return { ...clip, end_seconds: defaultEnd }
      })
      if (savedChanged) {
        savedDraftRef.current = reconcileCreationDraft(currentItemRef.current, savedDraftRef.current, { clips: nextSavedClips })
      }
    }
    const isAutoManaged = autoClipEndIndicesRef.current.has(assetIndex)
    const isManuallyEdited = manualClipEndRef.current.has(assetIndex)
    setDraft(current => {
      const list = Array.isArray(current.clips) ? current.clips : []
      let changed = false
      const nextClips = list.map(clip => {
        if (clip.media_index !== assetIndex) return clip
        const currentEnd = String(clip.end_seconds ?? '').trim()
        const canReplace = isAutoManaged || (currentEnd === '' && !isManuallyEdited)
        if (!canReplace || currentEnd === defaultEnd) return clip
        changed = true
        return { ...clip, end_seconds: defaultEnd }
      })
      return changed ? reconcileCreationDraft(item, current, { clips: nextClips }) : current
    })
  }
  const chooseTarget = (next) => { setTarget(next); setMobilePane('analysis') }
  const seek = (seconds, index = target.scope === 'media' ? target.media_index : media.find(value => value.type === 'video')?.index) => {
    clipPlayback.current?.()
    const node = videos.current.get(index)
    if (!node) return
    setMobilePane('post')
    const reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    mediaNodes.current.get(index)?.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' })
    node.currentTime = Number(seconds) || 0
    node.play?.().catch((err) => {
      console.warn('[omnimux-inspiration] clip preview play failed:', err?.message || err)
    })
    return node
  }
  const previewClip = (clip) => {
    if (clipError) { setDraftError(copy('clipInvalid')); return }
    setDrawer(false)
    const node = seek(clip.start_seconds, clip.media_index)
    if (!node) return
    const stop = () => {
      if (node.currentTime < Number(clip.end_seconds)) return
      node.pause()
      clipPlayback.current?.()
    }
    node.addEventListener('timeupdate', stop)
    clipPlayback.current = () => { node.removeEventListener('timeupdate', stop); clipPlayback.current = null }
  }
  const ensureCurrent = async ({ commit = true } = {}) => {
    const originItem = currentItemRef.current
    if (originItem.is_local === false) setLocalizing(true)
    try {
      const savedRow = await ensureLocalInspiration(originItem)
      if (isStale(originItem)) throw new Error(copy('savedReview'))
      promotedIdRef.current = String(savedRow.id)
      const nextMediaIdentity = getPostMedia(savedRow).map(asset => `${asset.id}:${asset.url}`).join('\n')
      const mediaChanged = nextMediaIdentity !== mediaIdentity
      const assessed = assessPromotionDraft(originItem, savedRow, currentDraftRef.current)
      if (commit) {
        if (mediaChanged || assessed.bodyChanged || assessed.promoted) setDraft(assessed.nextDraft)
        onItemUpdated?.(savedRow)
      }
      return { savedRow, mediaChanged, bodyChanged: assessed.bodyChanged, promoted: assessed.promoted, assessed }
    } finally { if (mountedRef.current && !isStale(originItem)) setLocalizing(false) }
  }
  const analyze = async () => {
    if (submittingAnalysis.current || runningKey || serverRunning || !statusReady || !directions.length || savingServiceRef.current || servicePending) return
    const originItem = currentItemRef.current
    submittingAnalysis.current = true
    analysisReadVersion.current++
    setRunningKey(key); setAnalysisErrors(current => ({ ...current, [key]: '' }))
    try {
      const local = await ensureCurrent()
      if (isStale(originItem)) return
      if (!isTargetMediaCompatible(originItem, local.savedRow, target)) { setAnalysisErrors(current => ({ ...current, [key]: copy('savedReview') })); return }
      const response = await triggerAnalyzeInspiration(local.savedRow.id, { ...target, directions })
      if (isStale(originItem)) return
      analysisReadVersion.current++
      if (response.body?.data) { onItemUpdated?.(response.body.data); setConfigureKey('') }
      const cancelledResponse = response.status === 499
        || response.body?.code === 'analysis-cancelled'
        || response.body?.error === 'aborted'
      if (!response.ok) {
        if (cancelledResponse) {
          // Prefer localized persisted cancel status rather than raw HTTP 499 text.
          setAnalysisErrors(current => ({ ...current, [key]: '' }))
          if (!response.body?.data && local.savedRow?.id) {
            const readVersion = analysisReadVersion.current
            getLocalInspiration(local.savedRow.id).then((latest) => {
              if (
                !isStale(originItem)
                && readVersion === analysisReadVersion.current
                && latest?.ok
                && latest.body?.data
              ) {
                onItemUpdated?.(latest.body.data)
              }
            }).catch(() => null)
          }
        } else {
          setAnalysisErrors(current => ({ ...current, [key]: response.body?.error || copy('analysisFailed') }))
        }
      }
    } catch (error) { if (!isStale(originItem)) setAnalysisErrors(current => ({ ...current, [key]: error.message || copy('analysisFailed') })) }
    finally { submittingAnalysis.current = false; if (!isStale(originItem)) setRunningKey('') }
  }
  const cancelAnalysis = async () => {
    if (cancellingKey || !id || item.is_local === false) return
    const originItem = currentItemRef.current
    setCancellingKey(key)
    try {
      const live = liveStages[key]
      const response = await cancelAnalyzeInspiration(id, {
        scope: target.scope,
        ...(target.scope === 'media' ? { media_index: target.media_index } : {}),
        ...(live?.jobId ? { job_id: live.jobId } : {}),
      })
      if (isStale(originItem)) return
      if (response.body?.data) onItemUpdated?.(response.body.data)
      setLiveStages(current => {
        if (!current[key]) return current
        const next = { ...current }
        delete next[key]
        return next
      })
    } catch (error) {
      if (!isStale(originItem)) setAnalysisErrors(current => ({ ...current, [key]: error?.message || copy('analysisFailed') }))
    } finally {
      if (!isStale(originItem)) setCancellingKey('')
    }
  }
  const confirmAnalysisService = async () => {
    if (savingServiceRef.current || runningKey || serverRunning || analysisService?.channel !== 'pending') return
    savingServiceRef.current = true; setSavingService(true); setServiceError('')
    const originItem = currentItemRef.current
    try {
      const response = await confirmOfficialAnalysisService(analysisService.revision)
      if (isStale(originItem)) return
      if (response.ok) { setAnalysisService(response.body); setAnalysisErrors({}) }
      else {
        setServiceError(response.body?.error || copy('serviceSaveFailed'))
        const current = await getAnalysisService()
        if (!isStale(originItem) && current.ok) setAnalysisService(current.body)
      }
    } catch { if (!isStale(originItem)) setServiceError(copy('serviceSaveFailed')) }
    finally { savingServiceRef.current = false; if (!isStale(originItem)) setSavingService(false) }
  }
  const translate = async () => {
    if (bodyTranslation) { setTranslated(value => !value); return }
    if (translating || !body) return
    const originItem = currentItemRef.current
    setTranslating(true); setTranslationError('')
    try {
      const local = await ensureCurrent()
      if (isStale(originItem)) return
      const response = await translateInspiration(local.savedRow.id, 'zh', { scope: 'body' })
      if (isStale(originItem)) return
      if (response.body?.data) onItemUpdated?.(response.body.data)
      if (response.ok) setTranslated(true)
      else setTranslationError(response.body?.error || t('modal.script.translateFailed'))
    } catch (error) { if (!isStale(originItem)) setTranslationError(error.message) }
    finally { if (!isStale(originItem)) setTranslating(false) }
  }
  useEffect(() => {
    setDraft(current => reconcileCreationDraft(item, current))
  }, [item])
  useEffect(() => {
    if (!draftDirty) savedDraftRef.current = draft
  }, [draft, draftDirty])
  const clipError = (draft.clips || []).some(clip => clip.start_seconds === '' || clip.end_seconds === '' || !Number.isFinite(Number(clip.start_seconds)) || !Number.isFinite(Number(clip.end_seconds)) || Number(clip.start_seconds) < 0 || Number(clip.end_seconds) <= Number(clip.start_seconds) || (dimensions[clip.media_index]?.duration && Number(clip.end_seconds) > dimensions[clip.media_index].duration))
  const save = async (prepare = false) => {
    if (savingRef.current || overwritingRef.current || !selected.length) return
    if (clipError) { setDraftError(copy('clipInvalid')); return }
    if (manualStale) { setDraftError(copy('manualChanged')); return }
    const originItem = currentItemRef.current
    const validation = validateCreationDraft(originItem, currentDraftRef.current)
    if (!validation.ok) { setDraftError(validation.error); return }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null
    const triggerEl = activeEl && activeEl !== document.body && typeof activeEl.focus === 'function'
      ? activeEl
      : null
    savingRef.current = true
    setSavingAction(prepare ? 'chat' : 'draft'); setDraftError('')
    let promotedRow = null
    let promotedDraft = null
    try {
      const local = await ensureCurrent({ commit: false })
      if (isStale(originItem)) return
      const { savedRow, assessed } = local
      const didPromote = assessed.promoted || local.mediaChanged || assessed.bodyChanged
      if (didPromote) {
        promotedRow = savedRow
        promotedDraft = assessed.nextDraft
      }
      if (assessed.requiresReview) {
        setDraft(assessed.nextDraft)
        onItemUpdated?.(savedRow)
        setDraftError(copy('savedReview'))
        return
      }
      const nextClips = (assessed.nextDraft.clips || []).map(clip => ({ ...clip, start_seconds: Number(clip.start_seconds), end_seconds: Number(clip.end_seconds) }))
      const basePayload = { ...assessed.nextDraft, clips: nextClips }
      const payload = { ...basePayload, basis: creationBasis(savedRow, basePayload), stale: false }
      const localValidation = validateCreationDraft(savedRow, payload)
      if (!localValidation.ok) {
        if (didPromote) {
          setDraft(assessed.nextDraft)
          onItemUpdated?.(savedRow)
        }
        setDraftError(localValidation.error)
        return
      }
      analysisReadVersion.current++
      const response = prepare ? await prepareCreationReferences(savedRow.id, payload) : await saveCreationDraft(savedRow.id, payload)
      if (isStale(originItem)) return
      if (!response.ok) {
        if (didPromote) {
          setDraft(assessed.nextDraft)
          onItemUpdated?.(savedRow)
        }
        setDraftError(response.body?.error || copy('saveFailed'))
        return
      }
      const updated = response.body?.data
      const persisted = updated?.id ? updated : savedRow
      promotedIdRef.current = String(persisted.id)
      // Update draft state before item promotion so [item] reconciliation preserves manual/auto basis.
      savedDraftRef.current = payload
      autoClipEndIndicesRef.current.clear()
      manualClipEndRef.current.clear()
      setDraft(payload)
      setDraftDirty(false)
      onItemUpdated?.(persisted)
      setSaved(true)
      if (prepare) {
        const reference = persisted?.creation_reference
        if (!reference) { setDraftError(copy('prepareFailed')); return }
        const preparedRow = { ...persisted, creation_reference: reference }
        const result = await onReplicate?.(preparedRow, { handleDraftProtected: true })
        if (isStale(originItem)) return
        if (result?.draftProtected === true) {
          const hostDialog = root.current?.closest('dialog')
          const drawerRoot = hostDialog?.querySelector('.omnimux-post-creation-drawer')
            || (typeof document !== 'undefined' ? document.querySelector('.omnimux-post-creation-drawer') : null)
          const fallbackBtn = drawerRoot?.querySelector('.omnimux-post-draft-actions button:last-of-type')
          overwriteReturnFocusRef.current = (triggerEl && drawerRoot?.contains(triggerEl) ? triggerEl : null) || fallbackBtn || null
          setPendingOverwrite({ row: preparedRow, originItem })
          return
        }
        if (result?.ok !== true) { setDraftError(result?.error || copy('prepareFailed')); return }
        setDrawer(false)
        onClose?.()
      }
    } catch (error) {
      if (!isStale(originItem)) {
        if (promotedRow && promotedDraft) {
          setDraft(promotedDraft)
          onItemUpdated?.(promotedRow)
        }
        setDraftError(error.message || copy('saveFailed'))
      }
    } finally { savingRef.current = false; if (mountedRef.current) setSavingAction('') }
  }
  const confirmOverwriteDraft = async () => {
    if (!pendingOverwrite || overwritingRef.current) return
    const { row: preparedRow, originItem } = pendingOverwrite
    overwritingRef.current = true
    setOverwriting(true)
    setDraftError('')
    try {
      const result = await onReplicate?.(preparedRow, { overwrite: true })
      if (isStale(originItem)) return
      setPendingOverwrite(null)
      if (result?.ok !== true) {
        setDraftError(result?.error || copy('prepareFailed'))
        return
      }
      setDrawer(false)
      onClose?.()
    } catch (error) {
      console.warn('[omnimux-inspiration] draft overwrite failed:', error)
      if (!isStale(originItem)) {
        setPendingOverwrite(null)
        setDraftError(error?.message || copy('prepareFailed'))
      }
    } finally {
      overwritingRef.current = false
      if (mountedRef.current) setOverwriting(false)
    }
  }

  const isSidebar = mode === 'sidebar'
  const mediaFirstInSidebar = isSidebar && (variant === 'video' || variant === 'carousel' || variant === 'image')
  const liveStage = liveStages[key] || null
  const stageText = t(headlessStageLocaleKey(liveStage?.stage, liveStage?.status))

  const safeSourceHref = safeExternalHttpHref(item.source_url)
  const authorNode = <div className="omnimux-post-author"><div className="omnimux-post-avatar" aria-hidden="true">{(preview.creator.name || preview.title).slice(0, 1)}</div><div><strong>{preview.creator.name || copy('unknownAuthor')}</strong><div className="omnimux-post-meta">{preview.creator.handle && <span>@{preview.creator.handle}</span>}<span className="omnimux-post-platform-text">{formatPlatformName(preview.platform, t)}</span><span>{preview.publishedAt || preview.createdAt}</span></div></div>{safeSourceHref && <a className="omnimux-post-source-link" href={safeSourceHref} target="_blank" rel="noopener noreferrer" aria-label={copy('openSource')}><ExternalLink size={16} /></a>}</div>

  const bodyNode = body ? <article className="omnimux-post-original" data-reference="body">
    <div className={`omnimux-post-body ${expanded ? 'is-expanded' : ''}`}>{expanded || displayedBody.length <= 420 ? displayedBody : `${displayedBody.slice(0, 420)}…`}</div>
    <div className="omnimux-post-actions">
      {displayedBody.length > 420 && <Button variant="ghost" size="sm" onClick={() => setExpanded(value => !value)}>{copy(expanded ? 'collapse' : 'expand')}</Button>}
      <Button variant="ghost" size="sm" loading={translating} onClick={translate}>{copy(translated ? 'showOriginal' : 'translateBody')}</Button>
      <CopyButton text={body} label={copy('copyOriginal')} size="sm" variant="ghost" />
      <ReferenceButton disabled={saving} selected={hasReference({ kind: 'body' })} onClick={() => toggleReference({ kind: 'body' })} t={t} />
    </div>{translationError && <p role="alert" className="omnimux-inspiration-error-text">{translationError}</p>}
  </article> : null

  const embedUrl = !media.length
    ? [
        item.analysis?.embed_player_url,
        item.analysis?.tiktok_video_id,
        item.deconstruction?.embed_player_url,
        item.deconstruction?.tiktok_video_id,
        item.source_url,
      ].map(resolveTikTokEmbedUrl).find(Boolean) || null
    : null

  const mediaNode = <>
    {isImageCarousel ? <PostMediaCarousel
      assets={media}
      dimensions={dimensions}
      failedImages={failedImages}
      fallbackUrl={pickCoverSrc(item)}
      t={t}
      saving={saving}
      onOpen={asset => { setImage(asset); setZoom(1) }}
      onDimension={(asset, size) => setDimensions(value => ({ ...value, [asset.index]: size }))}
      onImageError={asset => setFailedImages(value => ({ ...value, [asset.id]: true }))}
      onAnalyze={asset => chooseTarget({ scope: 'media', media_index: asset.index })}
      onToggleReference={asset => toggleReference({ kind: 'media', media_index: asset.index })}
      hasReference={asset => hasReference({ kind: 'media', media_index: asset.index })}
    /> : media.map(asset => <article key={asset.id} ref={node => node ? mediaNodes.current.set(asset.index, node) : mediaNodes.current.delete(asset.index)} className="omnimux-post-media" data-media-id={asset.id}>
      <div className="omnimux-inspiration-modal-player-box omnimux-post-media-viewer">
        {asset.type === 'video' ? <video ref={node => node ? videos.current.set(asset.index, node) : videos.current.delete(asset.index)} src={asset.url} poster={asset.poster || pickCoverSrc(item) || undefined} hidden={Boolean(failedMedia[asset.id])} controls playsInline preload="metadata" className="omnimux-inspiration-player-frame" aria-label={asset.label} onError={() => setFailedMedia(value => ({ ...value, [asset.id]: true }))} onLoadedMetadata={event => recordVideoMetadata(asset.index, event.currentTarget)} />
          : <Button className="omnimux-post-image-open" variant="ghost" aria-label={`${copy('openImage')} ${asset.label}`} onClick={() => { setImage(asset); setZoom(1) }}><img src={asset.url} alt={asset.title || asset.label} className="omnimux-inspiration-modal-cover-bg" onError={() => setFailedImages(value => ({ ...value, [asset.id]: true }))} onLoad={event => { const node = event.currentTarget; setDimensions(value => ({ ...value, [asset.index]: { width: node.naturalWidth, height: node.naturalHeight } })) }} /><span className="omnimux-post-image-caption"><ZoomIn size={14} />{copy('openImage')}</span></Button>}
      {failedMedia[asset.id] && pickCoverSrc(item) && <img src={pickCoverSrc(item)} alt={copy('videoCover')} className="omnimux-inspiration-modal-cover-bg" />}
      </div>
      {failedImages[asset.id] && <p role="alert" className="omnimux-inspiration-error-text">{copy('imageUnavailable')}</p>}
      {failedMedia[asset.id] && <p className="omnimux-inspiration-player-notice" role="alert">{t('modal.video.unplayable')}</p>}
      <div className="omnimux-post-asset-footer"><div><strong>{asset.label}</strong><p className="omnimux-post-asset-specs">{dimensions[asset.index]?.width > 0 ? <span>{`${dimensions[asset.index].width} × ${dimensions[asset.index].height}`}</span> : null}{asset.type === 'video' && dimensions[asset.index]?.duration > 0 ? <span>{`${Math.round(dimensions[asset.index].duration)} ${copy('seconds')}`}</span> : null}</p></div><div className="omnimux-post-actions"><Button variant="ghost" size="sm" leadingIcon={<Sparkles size={14} />} onClick={() => chooseTarget({ scope: 'media', media_index: asset.index })}>{copy(asset.type === 'video' ? 'analyzeVideo' : 'analyzeImage')}</Button><ReferenceButton disabled={saving} selected={hasReference({ kind: 'media', media_index: asset.index })} onClick={() => toggleReference({ kind: 'media', media_index: asset.index })} t={t} /></div></div>
    </article>)}
    {!media.length && embedUrl && <iframe className="omnimux-post-embed" src={embedUrl} title={preview.title} allowFullScreen />}
    {!media.length && !embedUrl && (!body || variant === 'video') && pickCoverSrc(item) && <img className="omnimux-post-orphan-cover" src={pickCoverSrc(item)} alt={copy('videoCover')} />}
    {!body && !media.length && !embedUrl && <p className="omnimux-inspiration-modal-empty">{copy('noOriginal')}</p>}
  </>

  const ColumnsContainer = isSidebar ? 'div' : 'main'

  return <div ref={root} className={`omnimux-post-detail is-${mode} is-variant-${variant}`} data-layout-mode={mode} data-post-variant={variant}>
    {!isSidebar && <Tabs className="omnimux-post-mobile-tabs" items={[{ id: 'post', label: copy('originalPost') }, { id: 'analysis', label: copy('analysis') }]} activeId={mobilePane} onChange={setMobilePane} aria-label={copy('panes')} />}
    <ColumnsContainer className={`omnimux-inspiration-modal-body omnimux-post-columns ${isSidebar ? 'is-sidebar' : ''}`}>
      <section className={`omnimux-post-source omnimux-inspiration-modal-video-panel ${isSidebar || mobilePane === 'post' ? 'is-active' : ''}`} aria-label={copy('originalPost')}>
        {mediaFirstInSidebar ? <>
          {mediaNode}
          {notice}
          {localizing && <p role="status" className="omnimux-post-help">{copy('savingPost')}</p>}
          {authorNode}
          {bodyNode}
        </> : <>
          {authorNode}
          {bodyNode}
          {notice}
          {localizing && <p role="status" className="omnimux-post-help">{copy('savingPost')}</p>}
          {mediaNode}
        </>}
      </section>
      <section ref={analysisSectionRef} className={`omnimux-post-analysis omnimux-inspiration-modal-deconstruction-panel ${isSidebar || mobilePane === 'analysis' ? 'is-active' : ''}`} aria-label={copy('analysis')}>
        <div className="omnimux-post-analysis-header"><h3><Sparkles size={17} />{copy('analysis')}</h3></div>
        <div className="omnimux-post-targets" role="group" aria-label={copy('scope')}>
          {[{ scope: 'post' }, ...(body ? [{ scope: 'body' }] : []), ...media.map(asset => ({ scope: 'media', media_index: asset.index }))].map(value => <Button key={analysisTargetKey(value)} size="sm" variant={key === analysisTargetKey(value) ? 'secondary' : 'ghost'} aria-pressed={key === analysisTargetKey(value)} onClick={() => chooseTarget(value)}>{targetLabel(value)}</Button>)}
        </div>
        <div className="omnimux-post-analysis-scroll">
          {analysisService?.unavailable && <p className="omnimux-post-help" role="status">{copy('serviceReadFailed')}</p>}
          {servicePending && <div className="omnimux-post-service-recovery">
            <p className="omnimux-post-help" role="status">{copy('servicePending')}</p>
            <Button variant="outline" size="sm" loading={savingService} disabled={savingService || Boolean(runningKey) || serverRunning} onClick={confirmAnalysisService}>{copy('useOfficialService')}</Button>
            <p className="omnimux-post-help">{copy('serviceScope')}</p>
          </div>}
          {serviceError && <p className="omnimux-inspiration-error-text" role="alert">{serviceError}</p>}
          {configuring ? <>
          <div className="omnimux-post-directions">{analysisDirections().map(value => <label className="omnimux-post-direction" key={value}><input type="checkbox" checked={directions.includes(value)} onChange={() => setDirections(current => current.includes(value) ? current.filter(entry => entry !== value) : [...current, value])} /><span><strong>{copy(`direction.${value}`)}</strong><small>{copy(`directionHint.${value}`)}</small></span></label>)}</div>
          <div className="omnimux-post-analyze-actions">
            <Button variant="primary" leadingIcon={<Sparkles size={14} />} loading={analyzing} disabled={Boolean(runningKey) || serverRunning || !statusReady || !directions.length || savingService || servicePending || item.import_status === 'importing'} onClick={analyze}>{copy(analyzing ? 'parsing' : record ? 'reanalyze' : 'analyzeTarget')}</Button>
            {analyzing && item.is_local !== false ? <Button variant="ghost" size="sm" loading={cancellingKey === key} disabled={cancellingKey === key} onClick={cancelAnalysis}>{copy(cancellingKey === key ? 'cancelling' : 'cancelAnalysis')}</Button> : null}
          </div>
          </> : <div className="omnimux-post-analyze-actions">
            <Button variant="ghost" size="sm" leadingIcon={<RotateCcw size={14} />} loading={analyzing} disabled={Boolean(runningKey) || serverRunning || !statusReady} onClick={() => setConfigureKey(key)}>{copy(analyzing ? 'parsing' : 'reanalyze')}</Button>
            {analyzing && item.is_local !== false ? <Button variant="ghost" size="sm" loading={cancellingKey === key} disabled={cancellingKey === key} onClick={cancelAnalysis}>{copy(cancellingKey === key ? 'cancelling' : 'cancelAnalysis')}</Button> : null}
          </div>}
          {statusError && <p className="omnimux-inspiration-error-text" role="alert">{statusError}</p>}
          {(analysisErrors[key] || record?.error) && <p className="omnimux-inspiration-error-text" role="alert">{analysisErrors[key] || record.error}</p>}
          {record?.status === 'stale' && <p role="status" className="omnimux-post-warning">{copy('staleAnalysis')}</p>}
          {analyzing && <div role="status" className="omnimux-post-live-stage" data-stage={liveStage?.stage || 'running'}><span className="omnimux-post-live-dot" aria-hidden="true" /><span>{stageText}</span></div>}
          {record?.status === 'partial' && <p className="omnimux-post-warning" role="status">{copy('partial')}</p>}
          {selectedResult && <div className="omnimux-post-result" data-analysis-scope={key}>
            <div className="omnimux-post-section-heading omnimux-inspiration-deconstruct-heading"><span className="omnimux-post-meta"><span>{cloudCatalogResult ? copy('cloudCatalogResult') : historicalResult ? copy('historical') : copy('modelResult')}</span></span><CopyButton text={deconstructionCopyText(getInspirationPreviewData({ analysis: selectedResult })) || selectedResult.summary || ''} label={t('modal.deconstruction.copy')} size="sm" variant="ghost" /></div>
            <AnalysisResult result={selectedResult} t={t} onSeek={seconds => seek(seconds)} />
            {record?.status === 'done' && record?.source === 'live' && <ReferenceButton disabled={saving} t={t} selected={hasReference({ kind: 'analysis', ...target })} onClick={() => toggleReference({ kind: 'analysis', ...target, input_fingerprint: record.input_fingerprint, result_snapshot: record.result })} />}
          </div>}
          {!record && <p className="omnimux-post-analysis-empty">{copy('noAnalysis')}</p>}
        </div>
      </section>
    </ColumnsContainer>
    <footer className="omnimux-inspiration-modal-footer omnimux-post-reference-bar"><div><strong>{selected.length ? `${copy('selectedReferences')} ${selected.length}` : copy('chooseHint')}</strong><div className="omnimux-post-reference-chips">{selected.map(ref => <span key={refKey(ref)}>{labelFor(ref)}</span>)}</div></div><Button className="omnimux-inspiration-modal-replicate" variant="primary" leadingIcon={<ArrowRight size={15} />} disabled={!selected.length} onClick={() => setDrawer(true)}>{copy('create')}</Button></footer>
    <Drawer open={Boolean(image)} onClose={() => setImage(null)} title={<div className="omnimux-post-drawer-heading"><span>{image?.label || copy('image')}</span><IconButton variant="ghost" aria-label={t('close')} onClick={() => setImage(null)}><X size={16} /></IconButton></div>} closable={false} className="omnimux-post-lightbox" width="100%" container={container} closeOnEsc={false} footer={image && <ReferenceButton disabled={saving} selected={hasReference({ kind: 'media', media_index: image.index })} onClick={() => toggleReference({ kind: 'media', media_index: image.index })} t={t} />}>
      {image && <><div className="omnimux-post-lightbox-tools"><IconButton variant="ghost" aria-label={copy('previousImage')} disabled={imageLightboxPosition <= 0} onClick={() => stepImage(-1)}><ChevronLeft size={16} /></IconButton><span className="omnimux-post-lightbox-counter">{imageLightboxPosition + 1} / {imageMedia.length}</span><IconButton variant="ghost" aria-label={copy('nextImage')} disabled={imageLightboxPosition < 0 || imageLightboxPosition >= imageMedia.length - 1} onClick={() => stepImage(1)}><ChevronRight size={16} /></IconButton><IconButton variant="ghost" aria-label={copy('zoomOut')} onClick={() => setZoom(value => Math.max(1, value - .5))}><Minus size={16} /></IconButton><Button size="sm" variant="ghost" leadingIcon={<RotateCcw size={14} />} onClick={() => setZoom(1)}>{zoom === 1 ? copy('fit') : `${Math.round(zoom * 100)}%`}</Button><IconButton variant="ghost" aria-label={copy('zoomIn')} onClick={() => setZoom(value => Math.min(4, value + .5))}><Plus size={16} /></IconButton>{safeMediaLinkHref(image.url) && <a href={safeMediaLinkHref(image.url)} target="_blank" rel="noopener noreferrer">{copy('openOriginal')}</a>}</div><div className={`omnimux-post-lightbox-canvas ${zoom > 1 ? 'is-zoomed' : ''}`}><img src={image.url} alt={image.title || image.label} style={zoom > 1 ? { width: `${(dimensions[image.index]?.width || 600) * zoom}px`, maxWidth: 'none', maxHeight: 'none' } : undefined} /></div></>}
    </Drawer>
    <Drawer open={drawer} onClose={requestCloseDrawer} title={<div className="omnimux-post-drawer-heading"><span>{copy('creationTitle')}</span><IconButton variant="ghost" aria-label={t('close')} onClick={requestCloseDrawer}><X size={16} /></IconButton></div>} closable={false} width={460} container={container} closeOnEsc={false} className="omnimux-post-creation-drawer" footer={<div className="omnimux-post-draft-actions"><Button variant="secondary" loading={savingAction === 'draft'} disabled={saving || !selected.length} onClick={() => save(false)}>{copy('saveDraft')}</Button><Button variant="primary" loading={savingAction === 'chat' || replicateBusy} disabled={saving || !selected.length || !onReplicate || manualStale || clipError} onClick={() => save(true)}>{copy('useInChat')}</Button></div>}>
      <div className="omnimux-post-draft-content">
        <section><h4>{copy('reference')}</h4>{selected.map(ref => <div className="omnimux-post-draft-reference" key={refKey(ref)}><span>{ref.kind === 'media' ? <Film size={15} /> : <FileText size={15} />}{labelFor(ref)}</span><Button size="sm" variant="ghost" disabled={saving} onClick={() => toggleReference(ref)}>{copy('remove')}</Button></div>)}</section>
        {(draft.clips || []).map(clip => <fieldset className="omnimux-post-clip" key={clip.media_index}><legend>{labelFor({ kind: 'media', media_index: clip.media_index })} {copy('clip')}</legend><p>{copy('clipHint')}</p><div>{['start_seconds', 'end_seconds'].map(field => <InputField key={field} label={copy(field === 'start_seconds' ? 'start' : 'end')} disabled={saving} type="number" min="0" step="any" value={clip[field]} onChange={event => { if (field === 'end_seconds') { autoClipEndIndicesRef.current.delete(clip.media_index); manualClipEndRef.current.add(clip.media_index) } changeDraft({ clips: draft.clips.map(value => value.media_index === clip.media_index ? { ...value, [field]: event.target.value } : value) }) }} />)}<Button size="sm" variant="ghost" disabled={clipError} onClick={() => previewClip(clip)}>{copy('previewClip')}</Button></div></fieldset>)}
        <section><h4>{copy('purpose')}</h4><div className="omnimux-post-purpose">{['idea', 'story', 'script', 'motion', 'visual', 'scene'].map(value => <Button key={value} size="sm" variant={draft.purpose === value ? 'secondary' : 'ghost'} aria-pressed={draft.purpose === value} disabled={saving} onClick={() => changeDraft({ purpose: value })}>{copy(`purpose.${value}`)}</Button>)}</div></section>
        <label className="omnimux-post-draft-field">{copy('intent')}<textarea disabled={saving} rows={3} value={draft.intent || ''} placeholder={copy('intentPlaceholder')} onChange={event => changeDraft({ intent: event.target.value })} /></label>
        <label className="omnimux-post-draft-field">{copy('draftText')}<textarea disabled={saving} rows={9} value={draft.text || ''} onChange={event => changeDraft({ text: event.target.value, manual: true, basis })} /></label>
        {manualStale && <div className="omnimux-post-warning" role="status"><p>{copy('manualChanged')}</p><Button size="sm" variant="secondary" disabled={saving} onClick={() => changeDraft({ manual: false })}>{copy('rebuildDraft')}</Button><Button size="sm" variant="ghost" disabled={saving} onClick={() => { if (savingRef.current) return; setDraft(current => confirmCreationDraftBasis(item, current)); setDraftDirty(true); setSaved(false); setDraftError('') }}>{copy('keepDraft')}</Button></div>}
        {draftError && <p role="alert" className="omnimux-inspiration-error-text">{draftError}</p>}{saved && <p role="status">{copy('saved')}</p>}
        <p className="omnimux-post-help">{copy('noAutoSend')}</p>
      </div>
    </Drawer>
    {pendingOverwrite ? createPortalSafe(
      <div
        className="omnimux-post-discard-backdrop"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget && !overwritingRef.current) dismissOverwriteConfirm()
        }}
      >
        <div
          ref={overwriteDialogRef}
          className="omnimux-post-discard-dialog"
          role="alertdialog"
          aria-modal="true"
          data-dialog="draft-overwrite"
          aria-labelledby="omnimux-post-overwrite-title"
          aria-describedby="omnimux-post-overwrite-desc"
        >
          <h3 id="omnimux-post-overwrite-title" className="omnimux-post-discard-title">{t('post.draftOverwriteTitle')}</h3>
          <p id="omnimux-post-overwrite-desc" className="omnimux-post-discard-message">{t('post.draftOverwriteMessage')}</p>
          <div className="omnimux-post-discard-actions">
            <Button ref={cancelOverwriteRef} variant="outline" disabled={overwriting} onClick={dismissOverwriteConfirm}>{t('post.draftOverwriteCancel')}</Button>
            <Button variant="danger" loading={overwriting} disabled={overwriting} onClick={confirmOverwriteDraft}>{overwriting ? t('post.draftOverwriting') : t('post.draftOverwriteConfirm')}</Button>
          </div>
        </div>
      </div>,
      container,
    ) : null}
    {confirmCloseDrawer ? createPortalSafe(
      <div
        className="omnimux-post-discard-backdrop"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) dismissDiscardConfirm()
        }}
      >
        <div
          ref={discardDialogRef}
          className="omnimux-post-discard-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="omnimux-post-discard-title"
          aria-describedby="omnimux-post-discard-desc"
        >
          <h3 id="omnimux-post-discard-title" className="omnimux-post-discard-title">{t('post.draftUnsavedTitle')}</h3>
          <p id="omnimux-post-discard-desc" className="omnimux-post-discard-message">{t('post.draftUnsavedMessage')}</p>
          <div className="omnimux-post-discard-actions">
            <Button ref={keepEditingRef} variant="outline" onClick={dismissDiscardConfirm}>{t('post.draftKeepEditing')}</Button>
            <Button
              variant="danger"
              onClick={() => {
                discardReturnFocusRef.current = null
                setConfirmCloseDrawer(false)
                autoClipEndIndicesRef.current.clear()
                manualClipEndRef.current.clear()
                const restoredDraft = reconcileCreationDraft(currentItemRef.current, savedDraftRef.current)
                setDraft(restoredDraft)
                setDraftDirty(false)
                setDraftError('')
                setSaved(false)
                setDrawer(false)
                const restoredHasRefs = Array.isArray(restoredDraft.references) && restoredDraft.references.length > 0
                const trigger = restoredHasRefs
                  ? root.current?.querySelector('.omnimux-inspiration-modal-replicate')
                  : null
                const fallbackFocus = root.current?.querySelector(
                  'button:not([disabled]):not(.omnimux-inspiration-modal-replicate), a[href], input:not([disabled]), textarea:not([disabled])',
                )
                const focusTarget = (trigger && !trigger.disabled ? trigger : null) || fallbackFocus
                if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus()
              }}
            >{t('post.draftDiscard')}</Button>
          </div>
        </div>
      </div>,
      container,
    ) : null}
  </div>
}
