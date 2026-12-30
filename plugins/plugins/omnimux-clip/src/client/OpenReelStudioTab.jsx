import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, DropdownSelect } from 'dsh-ui-kit'
import { useHostLocale } from './useHostLocale.js'
import OpenReelApp from './openreel/web/App.tsx'
import { useProjectStore } from './openreel/web/stores/project-store.ts'
import { resetOpenReelRouter } from './openreel/web/hooks/use-router.ts'
import { ClipEditorActions, EditorOpening, EditorSyncNotice, useEditorInert, useEditorSeat } from './live/EditorSeat.jsx'
import { injectClipStyles } from './styles.js'
import { useClipUiMode } from './simple-mode/uiModeStore.js'
import { useHostNonFullscreenSplit } from './useHostNonFullscreenSplit.js'
import { ClipErrorBoundary } from './ClipStage.jsx'
import './openreel/web/index.css'
import './theme/dsw-map.css'
import './theme/media-gallery-card.css'
import './theme/track-header.css'
import './simple-mode/simple-mode.css'
import './theme/apple-hig.css'
import './presence/agent-presence.css'

const PRESETS = [
  ['1920x1080', 'tab.landscape'],
  ['1080x1920', 'tab.portrait'],
  ['1080x1080', 'tab.square'],
  ['1280x720', 'tab.landscape'],
]
const FRAME_RATES = ['24', '25', '30', '60'].map(value => ({ value, label: `${value} fps` }))

function formatDuration(durationMs) {
  const total = Math.max(0, Math.round((Number(durationMs) || 0) / 1000))
  const min = Math.floor(total / 60)
  const sec = total % 60
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

function ChevronDownIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function useClipProjectList(runtime, { enabled, scope, sessionId }) {
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const requestSeqRef = useRef(0)
  const refresh = useCallback(async () => {
    if (!enabled || typeof runtime?.listProjects !== 'function') return
    const seq = ++requestSeqRef.current
    setLoading(true)
    setError(false)
    try {
      const response = await runtime.listProjects({ scope, limit: 50 })
      if (seq !== requestSeqRef.current) return
      const rows = Array.isArray(response?.projects) ? response.projects : []
      setProjects(rows)
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      console.debug('[Clip] Could not list projects.', err?.code ?? err?.message ?? err)
      setProjects([])
      setError(true)
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [enabled, runtime, scope, sessionId])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { projects, loading, error, refresh }
}

function ScopeFilter({ scope, onChange, t }) {
  return (
    <div className="openreel-studio-scope-filter" role="group" aria-label={t('tab.openExisting')}>
      <button
        type="button"
        className="openreel-studio-scope-btn"
        aria-pressed={scope === 'all'}
        onClick={() => onChange('all')}
      >
        {t('tab.scopeAll')}
      </button>
      <button
        type="button"
        className="openreel-studio-scope-btn"
        aria-pressed={scope === 'session'}
        onClick={() => onChange('session')}
      >
        {t('tab.scopeSession')}
      </button>
    </div>
  )
}

function ProjectSwitcher({ t, runtime, sessionId, currentProjectId, label, disabled, onNewProject }) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState('session')
  const wrapRef = useRef(null)
  const { projects, loading, error, refresh } = useClipProjectList(runtime, { enabled: open, scope, sessionId })

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const pickProject = (projectId) => {
    setOpen(false)
    runtime?.session?.selectStudioProject?.(projectId)
  }

  return (
    <div className="openreel-studio-switcher" ref={wrapRef}>
      <button
        type="button"
        className="openreel-studio-switcher-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('tab.switchProject')}
        disabled={disabled}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="openreel-studio-switcher-label">{label}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div className="openreel-studio-switcher-menu" aria-label={t('tab.switchProject')}>
          <ScopeFilter scope={scope} onChange={setScope} t={t} />
          <div className="openreel-studio-switcher-list" role="listbox" aria-label={t('tab.switchProject')}>
            {!loading && error && (
              <div className="openreel-studio-switcher-empty" role="alert">
                <span>{t('tab.loadFailed')}</span>
                <Button type="button" variant="secondary" onClick={() => void refresh()}>{t('tab.retry')}</Button>
              </div>
            )}
            {!loading && !error && projects.length === 0 && (
              <div className="openreel-studio-switcher-empty">
                <span>{t('tab.noProjects')}</span>
                {scope === 'session' && <span>{t('tab.emptyHint')}</span>}
              </div>
            )}
            {projects.map((row) => (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={currentProjectId === row.id}
                className="openreel-studio-switcher-option"
                onClick={() => pickProject(row.id)}
              >
                <span className="openreel-studio-switcher-option-name">{row.projectName || row.id}</span>
                <span className="openreel-studio-switcher-option-meta">{formatDuration(row.durationMs)}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="openreel-studio-switcher-new"
            onClick={() => {
              setOpen(false)
              onNewProject()
            }}
          >
            {t('tab.newProject')}
          </button>
        </div>
      )}
    </div>
  )
}

function StudioCreateForm({ t, runtime, sessionId, onCreated, onWelcome, onSelectProject }) {
  const [name, setName] = useState('')
  const [preset, setPreset] = useState('1920x1080')
  const [fps, setFps] = useState('30')
  const [scope, setScope] = useState('session')
  const { projects, loading, error, refresh } = useClipProjectList(runtime, { enabled: true, scope, sessionId })
  const submit = (event) => {
    event.preventDefault()
    const [width, height] = preset.split('x').map(Number)
    useProjectStore.getState().createNewProject(name.trim() || t('tab.untitled'), { width, height, frameRate: Number(fps) })
    resetOpenReelRouter({ route: 'editor', params: {} })
    onCreated()
  }
  return (
    <div className="openreel-studio-fallback">
      <form className="omnimux-clip-create-form" onSubmit={submit}>
        <strong>{t('tab.createTitle')}</strong>
        <label className="omnimux-clip-create-field" htmlFor="omnimux-clip-project-name">
          {t('tab.nameLabel')}
          <input id="omnimux-clip-project-name" value={name} placeholder={t('tab.namePlaceholder')} onChange={event => setName(event.target.value)} />
        </label>
        <div className="omnimux-clip-create-fields">
          <div className="omnimux-clip-create-field">
            <span>{t('tab.sizeLabel')}</span>
            <DropdownSelect id="omnimux-clip-preset" aria-label={t('tab.sizeLabel')} value={preset} onChange={setPreset}
              options={PRESETS.map(([value, key]) => ({ value, label: `${t(key)} ${value.replace('x', '×')}` }))} />
          </div>
          <div className="omnimux-clip-create-field">
            <span>{t('tab.fpsLabel')}</span>
            <DropdownSelect id="omnimux-clip-fps" aria-label={t('tab.fpsLabel')} value={fps} options={FRAME_RATES} onChange={setFps} />
          </div>
        </div>
        <div className="omnimux-clip-create-actions">
          <Button type="button" variant="secondary" onClick={onWelcome}>{t('tab.openOfficial')}</Button>
          <Button type="submit" variant="primary">{t('tab.create')}</Button>
        </div>
      </form>
      <section className="omnimux-clip-existing-projects" aria-label={t('tab.openExisting')}>
        <div className="omnimux-clip-existing-head">
          <strong>{t('tab.openExisting')}</strong>
          <ScopeFilter scope={scope} onChange={setScope} t={t} />
        </div>
        {!loading && error ? (
          <div className="openreel-studio-switcher-empty" role="alert">
            <span>{t('tab.loadFailed')}</span>
            <Button type="button" variant="secondary" onClick={() => void refresh()}>{t('tab.retry')}</Button>
          </div>
        ) : !loading && projects.length === 0 ? (
          <div className="openreel-studio-switcher-empty">
            <span>{t('tab.noProjects')}</span>
            {scope === 'session' && <span>{t('tab.emptyHint')}</span>}
          </div>
        ) : (
          <div className="omnimux-clip-existing-list">
            {projects.map((row) => (
              <button
                key={row.id}
                type="button"
                className="openreel-studio-switcher-option"
                onClick={() => onSelectProject(row.id)}
              >
                <span className="openreel-studio-switcher-option-name">{row.projectName || row.id}</span>
                <span className="openreel-studio-switcher-option-meta">{formatDuration(row.durationMs)}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

const NOOP_OVERLAY_SUBSCRIBE = () => () => {}

function useTabOverlayMetaRevision(tabId) {
  const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
  const subscribe = typeof wb?.subscribeTabOverlay === 'function' ? wb.subscribeTabOverlay : NOOP_OVERLAY_SUBSCRIBE
  const getSnapshot = () => (tabId && typeof wb?.getTabMetaRevision === 'function'
    ? (wb.getTabMetaRevision(tabId) ?? 0)
    : 0)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function OpenReelStudioTab({ t, scope, tab, sessionId: propSessionId, locale, runtime, visible = true }) {
  useHostLocale(locale)
  useEffect(() => {
    injectClipStyles()
  }, [])
  const sessionId = scope?.sessionId ?? propSessionId
  const root = useRef(null)
  const [showWelcome, setShowWelcome] = useState(false)
  const clip = tab?.meta?.clip
  const overlayMetaRev = useTabOverlayMetaRevision(tab?.id)
  const matchesSession = Boolean(!clip?.sessionId || (sessionId && clip.sessionId === sessionId))
  const fallbackRequestKey = clip?.projectId
    ? (overlayMetaRev > 0 ? `${clip.projectId}#${overlayMetaRev}` : clip.projectId)
    : undefined
  const view = useEditorSeat(runtime, {
    mode: 'standalone', root, sessionId, tabInstanceId: tab?.id,
    isVisible: () => visible && root.current?.isConnected && root.current.dataset.visible === 'true',
    studioRequest: clip?.mode === 'standalone' && matchesSession ? {
      projectId: clip.projectId, key: clip.requestId ?? fallbackRequestKey, mediaReturn: clip.mediaReturn,
    } : undefined,
  })

  const editorRootRef = useEditorInert(view.resolving)
  const { mode: uiMode } = useClipUiMode()
  const nonFullscreenSplit = useHostNonFullscreenSplit()
  const editing = view.phase === 'editing'
  const welcome = view.phase === 'welcome'
  const active = visible && (editing || welcome && showWelcome)
  const headerLabel = editing && view.title || t('tab.title')
  const handleNewProject = () => {
    setShowWelcome(false)
    runtime?.session?.selectStudioProject?.(null)
  }
  const handleSelectProject = (projectId) => {
    setShowWelcome(true)
    runtime?.session?.selectStudioProject?.(projectId)
  }
  return (
    <div className="openreel-studio-root omnimux-clip-studio-entry" aria-hidden={!visible || undefined} ref={root}
      data-visible={visible ? 'true' : 'false'} data-clip-mode="standalone" data-clip-ui-mode={uiMode}
      data-clip-non-fullscreen={nonFullscreenSplit ? 'true' : undefined}
      data-clip-editing={editing ? 'true' : 'false'} data-clip-project-id={view.projectId}
      data-clip-session-id={sessionId}>
      <div className="openreel-studio-hostbar">
        <div className="openreel-studio-hostbar-title">
          <ProjectSwitcher
            t={t}
            runtime={runtime}
            sessionId={sessionId}
            currentProjectId={view.projectId}
            label={headerLabel}
            disabled={view.resolving}
            onNewProject={handleNewProject}
          />
        </div>
        <div className="openreel-studio-hostbar-status" role="status">{editing && view.status ? t(`tab.${view.status}`) : ''}</div>
        <Button type="button" variant="secondary" className="omnimux-clip-stage-save-btn" disabled={!editing || view.resolving}
          onClick={() => void runtime.session.save()}>{t('tab.save')}</Button>
      </div>
      <div className="openreel-studio-body omnimux-clip-stage">
        {visible && (view.phase === 'loading' || view.phase === 'error' || view.phase === 'hidden') && <EditorOpening view={view} t={t} runtime={runtime} />}
        {visible && welcome && !showWelcome && (
          <StudioCreateForm
            t={t}
            runtime={runtime}
            sessionId={sessionId}
            onCreated={() => setShowWelcome(true)}
            onWelcome={() => {
              resetOpenReelRouter({ route: 'welcome', params: {} })
              setShowWelcome(true)
            }}
            onSelectProject={handleSelectProject}
          />
        )}
        <div ref={editorRootRef} style={{ height: '100%', display: active ? undefined : 'none' }}>
          <ClipEditorActions runtime={runtime} view={view}>
            <ClipErrorBoundary>
              <OpenReelApp active={active} managed />
            </ClipErrorBoundary>
          </ClipEditorActions>
        </div>
        <EditorSyncNotice view={view} runtime={runtime} t={t} showStatus={false} />
      </div>
    </div>
  )
}

export default OpenReelStudioTab
