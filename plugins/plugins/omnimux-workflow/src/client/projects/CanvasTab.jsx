/**
 * Native right-sidebar canvas tab: per-session creation page projection.
 *
 * Workspace ownership comes from WorkspaceContextStore (session.cwd -> project).
 * Each session independently owns its bound creation page (Host SessionPageStore
 * SSOT). `<CanvasBridge>` only mounts while `visible === true` so keepMounted
 * background tabs never evict the single-root canvas island.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { workspacePathToCanvasId } from '../../shared/sessionWorkspaceId.ts'
import { setSessionCanvasPage } from '../api.js'
import { CanvasBridge, CanvasLoadingState } from '../CanvasBridge.jsx'
import { injectWorkflowStyles } from '../styles.js'
import { NewLocalProjectDialog } from './NewLocalProjectDialog.jsx'
import { runNewProject } from './newProject.js'
import { CANVAS_TAB_ID } from './projectCanvas.js'
import { resolveWorkspaceContextPage, useWorkspaceContext } from './workspace-context.js'
import { sameClipBinding } from '../../shared/clip/clipEvents.ts'
import { claimCanvasClipNavigation, readCanvasClipNavigation, visibleClipBinding } from './canvasClipNavigation.js'
import { CanvasClipMediaReturnBar } from './CanvasClipMediaReturnBar.jsx'
import { useCanvasClipMediaReturn } from './useCanvasClipMediaReturn.js'

/** Stable page id for UI Context Envelope (Agent workspace targeting). */
export const CANVAS_PAGE_ID = 'workflow-canvas'

function safeGetService(target, prop) {
  if (!target || typeof target !== 'object') return undefined
  try {
    return target[prop]
  } catch (error) {
    console.debug('[omnimux-workflow] service lookup unavailable', prop, error)
    return undefined
  }
}

function readMetaCanvasHint(meta, sessionId) {
  if (!meta || typeof meta !== 'object') return { pageId: undefined, canvasWorkspaceId: undefined }
  const owner = typeof meta.canvasSessionId === 'string' && meta.canvasSessionId ? meta.canvasSessionId : undefined
  if (owner && sessionId && owner !== sessionId) {
    return { pageId: undefined, canvasWorkspaceId: undefined }
  }
  const pageId = typeof meta.pageId === 'string' && meta.pageId.trim() ? meta.pageId.trim() : undefined
  const rawWs = meta.canvasWorkspaceId ?? meta.workspaceId ?? meta.extra?.workspaceId
  const canvasWorkspaceId = typeof rawWs === 'string' && rawWs.trim() ? rawWs.trim() : undefined
  return { pageId, canvasWorkspaceId }
}

/**
 * @param {{
 *   ctx: { locale?: { subscribe: Function, getLocale: Function } },
 *   t: (key: string) => string,
 *   visible: boolean,
 *   scope?: { sessionId?: string, pageId?: string },
 *   tab?: { id?: string, meta?: { focusGroupId?: unknown, pageId?: unknown, canvasWorkspaceId?: unknown, canvasSessionId?: unknown } },
 *   navigation?: { revision?: number },
 *   sessions?: object,
 *   workspaces?: object,
 *   layout?: object,
 *   getSessionNavigation?: () => ({ openSession?: (id: string) => void } | undefined),
 *   getSidebarRight?: () => object | undefined,
 *   getSidebarRightTabs?: () => object | undefined,
 *   workspaceContext?: object,
 * }} props
 */
export function CanvasTab({
  ctx,
  t,
  visible,
  scope,
  tab,
  navigation,
  sessions: propSessions,
  workspaces: propWorkspaces,
  layout: propLayout,
  getSessionNavigation,
  getSidebarRight,
  getSidebarRightTabs,
  workspaceContext,
  clipMediaReturn,
}) {
  useEffect(() => { injectWorkflowStyles() }, [])
  const locale = ctx?.locale
  const activeLocale = useSyncExternalStore(
    locale ? (onStoreChange) => locale.subscribe(onStoreChange) : () => () => {},
    () => (locale ? locale.getLocale().active : 'zh'),
  )
  const sessionId = scope?.sessionId
  const context = useWorkspaceContext(workspaceContext)
  const contextForThisSession = context.sessionId === sessionId ? context : null
  const project = contextForThisSession?.project ?? null
  const clipRequest = readCanvasClipNavigation(tab?.meta)
  const requestedPage = project?.pages?.find((page) => page.canvasWorkspaceId === clipRequest?.workspaceId)
  const metaHint = readMetaCanvasHint(tab?.meta, sessionId)
  const scopePageId = typeof scope?.pageId === 'string' ? scope.pageId : undefined
  const hostSessionBound = contextForThisSession?.sessionPageSource === 'session' && Boolean(contextForThisSession?.activePage)
  const metaMatchedPage = project?.pages?.find((page) => (
    (metaHint.canvasWorkspaceId && page.canvasWorkspaceId === metaHint.canvasWorkspaceId)
    || (metaHint.pageId && page.id === metaHint.pageId)
  )) ?? null
  const pageId = requestedPage?.id
    || (hostSessionBound ? contextForThisSession.activePage.id : undefined)
    || metaMatchedPage?.id
    || scopePageId
  const activePage = project
    ? (requestedPage
      ?? (hostSessionBound ? contextForThisSession.activePage : null)
      ?? metaMatchedPage
      ?? contextForThisSession?.activePage
      ?? resolveWorkspaceContextPage(project, pageId))
    : null
  const scratchWorkspaceId = !project && contextForThisSession?.workspacePath
    ? workspacePathToCanvasId(contextForThisSession.workspacePath)
    : undefined
  const targetWorkspaceId = activePage?.canvasWorkspaceId || scratchWorkspaceId
  const hasSession = typeof sessionId === 'string' && sessionId !== ''
  const contextReady = !workspaceContext || contextForThisSession !== null
  const isUnprojected = Boolean(
    hasSession
    && contextReady
    && contextForThisSession
    && (contextForThisSession.status === 'workspace-no-project' || contextForThisSession.status === 'no-workspace'),
  )
  const isLoading = !contextReady || (contextForThisSession?.status === 'loading-project' && !project)
  const hostRef = useRef(null)
  const lastSyncedNavRevRef = useRef(null)
  const lastNavBaselineRef = useRef({ sessionId, rev: typeof navigation?.revision === 'number' ? navigation.revision : undefined })
  const [projectDialogOpen, setProjectDialogOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [createError, setCreateError] = useState('')
  const [autoPromptedSession, setAutoPromptedSession] = useState(null)
  const [clipNavigation, setClipNavigation] = useState(null)
  const requestedNodeId = clipRequest?.nodeId
  const requestedProjectId = clipRequest?.projectId
  const requestedWorkspaceId = clipRequest?.workspaceId
  const resolvedPageId = requestedPage?.id
  const tabId = tab?.id
  const navRev = typeof navigation?.revision === 'number' ? navigation.revision : undefined
  const mediaReturn = useCanvasClipMediaReturn({
    manager: clipMediaReturn, hostRef, sessionId, tab, visible, initialWorkspaceId: targetWorkspaceId, workspaceContext,
  })
  const liveWorkspaceId = mediaReturn.workspaceId || targetWorkspaceId
  const liveWorkspaceIdRef = useRef(liveWorkspaceId)
  liveWorkspaceIdRef.current = liveWorkspaceId
  const graphSummaryRef = useRef({ workspaceId: liveWorkspaceId, nodeCount: 0, ready: false })
  if (graphSummaryRef.current.workspaceId !== liveWorkspaceId) {
    graphSummaryRef.current = { workspaceId: liveWorkspaceId, nodeCount: 0, ready: false }
  }

  const handleGraphSummaryChange = useCallback((summary) => {
    if (!summary || typeof summary.workspaceId !== 'string' || summary.workspaceId !== liveWorkspaceIdRef.current) return
    const prev = graphSummaryRef.current
    const prevState = prev.workspaceId !== summary.workspaceId || !prev.ready
      ? 'loading'
      : (prev.nodeCount > 0 ? 'populated' : 'empty')
    const nodeCount = Number.isSafeInteger(summary.nodeCount) && summary.nodeCount >= 0 ? summary.nodeCount : 0
    const ready = summary.ready === true
    const nextState = !ready ? 'loading' : (nodeCount > 0 ? 'populated' : 'empty')
    graphSummaryRef.current = { workspaceId: summary.workspaceId, nodeCount, ready }
    if (nextState !== prevState && typeof window !== 'undefined') {
      void window.__omnimuxHubEvents?.pushViewport?.()
    }
  }, [])

  // Sync explicit live navigation metadata (e.g. workbench_open_tab) to Host SessionPageStore.
  // Never let a stale tab.meta on mount/flush/remount revert an existing Host session binding.
  useEffect(() => {
    const prev = lastNavBaselineRef.current
    const sameSession = prev.sessionId === sessionId
    const navAdvancedWhileMounted = sameSession && prev.rev !== undefined && navRev !== undefined && navRev > prev.rev
    lastNavBaselineRef.current = { sessionId, rev: navRev }
    if (!visible || !sessionId || !project || !metaMatchedPage || navRev === undefined) return
    const navKey = `${sessionId}:${navRev}:${metaMatchedPage.id}`
    if (lastSyncedNavRevRef.current === navKey) return
    if (contextForThisSession?.sessionPageSource === 'session' && !navAdvancedWhileMounted) return
    lastSyncedNavRevRef.current = navKey
    if (contextForThisSession?.activePage?.id === metaMatchedPage.id
      && contextForThisSession?.sessionPageSource === 'session') return
    workspaceContext?.setSessionPage?.(sessionId, {
      pageId: metaMatchedPage.id,
      canvasWorkspaceId: metaMatchedPage.canvasWorkspaceId,
    })
    void setSessionCanvasPage(sessionId, {
      projectId: project.id,
      projectPath: project.path,
      pageId: metaMatchedPage.id,
      canvasWorkspaceId: metaMatchedPage.canvasWorkspaceId,
    }).catch((error) => {
      console.debug('[omnimux-workflow] sync nav meta to session page store failed', error)
    })
  }, [visible, sessionId, project, metaMatchedPage, navRev, contextForThisSession?.activePage?.id, contextForThisSession?.sessionPageSource, workspaceContext])

  useEffect(() => {
    if (!visible) {
      setClipNavigation(null)
      return
    }
    if (!requestedWorkspaceId || requestedWorkspaceId !== targetWorkspaceId || !sessionId || !tabId) return
    const binding = { workspaceId: requestedWorkspaceId, nodeId: requestedNodeId, projectId: requestedProjectId }
    const workbench = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!claimCanvasClipNavigation({
      sessionId,
      tabId,
      binding,
      pageId: resolvedPageId,
      currentMeta: tab?.meta,
      sidebarRight: getSidebarRight?.(),
      workbench,
    })) return
    if (!sameClipBinding(visibleClipBinding(hostRef.current), binding)) {
      setClipNavigation({ ...binding, sessionId })
    }
  }, [visible, sessionId, tabId, requestedWorkspaceId, requestedNodeId, requestedProjectId, resolvedPageId, targetWorkspaceId, getSidebarRight, tab?.meta])
  const handleClipNavigation = useCallback(operation => {
    setClipNavigation(current => current === operation ? null : current)
  }, [])

  const handleActivePageChange = useCallback((newWorkspaceId) => {
    const matchedPage = project?.pages?.find((page) => page.canvasWorkspaceId === newWorkspaceId)
    if (sessionId && newWorkspaceId) {
      workspaceContext?.setSessionPage?.(sessionId, {
        pageId: matchedPage?.id || null,
        canvasWorkspaceId: newWorkspaceId,
      })
      const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
      if (tabId) {
        wb?.updateTab?.(tabId, {
          meta: {
            ...(matchedPage?.id ? { pageId: matchedPage.id } : {}),
            canvasWorkspaceId: newWorkspaceId,
            canvasSessionId: sessionId,
          },
        }, sessionId)
      }
      if (typeof window !== 'undefined') {
        void window.__omnimuxHubEvents?.pushViewport?.()
      }
    }
    mediaReturn.onActivePageChange(newWorkspaceId)
  }, [project?.pages, sessionId, tabId, workspaceContext, mediaReturn])

  useEffect(() => {
    if (visible && isUnprojected && autoPromptedSession !== sessionId) {
      setAutoPromptedSession(sessionId)
      setProjectDialogOpen(true)
    }
  }, [visible, isUnprojected, autoPromptedSession, sessionId])

  const focusGroupId = typeof tab?.meta?.focusGroupId === 'string' ? tab.meta.focusGroupId : undefined

  // Contribute session-bound canvas workspaceId into the UI Context Envelope.
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!api || typeof api.registerContextContributor !== 'function') return undefined
    if (!visible || !liveWorkspaceId || !contextForThisSession) return undefined
    const unsub = api.registerContextContributor(CANVAS_TAB_ID, () => {
      const binding = visibleClipBinding(hostRef.current)
      const clip = binding?.workspaceId === liveWorkspaceId ? { mode: 'canvas', ...binding } : undefined
      const summary = graphSummaryRef.current?.workspaceId === liveWorkspaceId ? graphSummaryRef.current : null
      const canvasMeta = summary?.ready
        ? {
            canvasNodeCount: summary.nodeCount,
            canvasState: summary.nodeCount === 0 ? 'empty' : 'populated',
          }
        : { canvasState: 'loading' }
      return {
        view: {
          kind: 'canvas',
          pageId: CANVAS_PAGE_ID,
          extra: { workspaceId: liveWorkspaceId, ...canvasMeta, ...(clip ? { clip } : {}) },
        },
        selection: [],
      }
    })
    return () => {
      if (typeof unsub === 'function') unsub()
      else api.unregisterContextContributor?.(CANVAS_TAB_ID)
    }
  }, [liveWorkspaceId, visible, contextForThisSession])

  const onClose = useCallback(() => {}, [])

  return (
    <div
      ref={hostRef}
      data-omnimux-canvas-tab=""
      data-canvas-workspace-id={liveWorkspaceId}
      data-canvas-session-id={sessionId || ''}
      className="omnimux-workflow-canvas-tab"
      data-visible={visible ? 'true' : 'false'}
    >
      {mediaReturn.record && <CanvasClipMediaReturnBar key={mediaReturn.record.transfer.requestId}
        manager={clipMediaReturn} state={mediaReturn} t={t} />}
      <div className="omnimux-workflow-canvas-body">
        {isUnprojected ? (
          <div className="omnimux-workflow-canvas-unprojected">
            {createError ? <div className="omnimux-workflow-library-error">{createError}</div> : null}
            <div className="omnimux-workflow-unprojected-title">
              {(() => {
                const val = t('canvas.unprojectedTitle')
                return !val || val === 'canvas.unprojectedTitle' ? '当前工作区尚未创建项目' : val
              })()}
            </div>
            <div className="omnimux-workflow-unprojected-sub">
              {(() => {
                const val = t('canvas.unprojectedSub')
                return !val || val === 'canvas.unprojectedSub' ? '在一个工作区开启创作画布，需要先创建项目档案并生成初始创作页。' : val
              })()}
            </div>
            <Button variant="primary" onClick={() => { setProjectDialogOpen(true) }}>
              {t('projects.newButton') || '新建项目'}
            </Button>
          </div>
        ) : visible && targetWorkspaceId && !isLoading ? (
          <CanvasBridge
            onClose={onClose}
            t={t}
            locale={activeLocale}
            sessionId={sessionId}
            workspaceId={targetWorkspaceId}
            focusGroupId={focusGroupId}
            clipNavigation={visible && clipNavigation && clipNavigation.sessionId === sessionId && clipNavigation.workspaceId === targetWorkspaceId
              ? clipNavigation : undefined}
            onClipNavigationHandled={handleClipNavigation}
            onActivePageChange={handleActivePageChange}
            onGraphSummaryChange={handleGraphSummaryChange}
            existingWorkspaceOnly={mediaReturn.existingWorkspaceOnly}
            registerMediaReturnCanvas={mediaReturn.registerMediaReturnCanvas}
            clipMediaFocus={mediaReturn.clipMediaFocus}
          />
        ) : (
          <CanvasLoadingState t={t} />
        )}
      </div>

      {projectDialogOpen ? (
        <NewLocalProjectDialog
          t={t}
          busy={busy}
          error={createError}
          initialPath={contextForThisSession?.workspacePath || ''}
          initialTitle=""
          onCancel={() => { if (!busy) setProjectDialogOpen(false) }}
          onClearError={() => setCreateError('')}
          onSubmit={async (payload) => {
            setBusy(true)
            setCreateError('')
            try {
              const effectiveSessions = propSessions
                || safeGetService(ctx, 'sessions')
                || (typeof window !== 'undefined' ? window.__omnimuxWorkflow?.sessions || window.__omnimuxSessions : undefined)
              const effectiveWorkspaces = propWorkspaces
                || safeGetService(ctx, 'workspaces')
                || (typeof window !== 'undefined' ? window.__omnimuxWorkflow?.workspaces || window.__omnimuxWorkspaces : undefined)
              const effectiveLayout = propLayout
                || safeGetService(ctx, 'layout')
                || (typeof window !== 'undefined' ? window.__omnimuxWorkflow?.layout : undefined)
              const res = await runNewProject(
                {
                  sessions: effectiveSessions,
                  workspaces: effectiveWorkspaces,
                  layout: effectiveLayout,
                  cordis: ctx,
                  getSessionNavigation,
                  getSidebarRight,
                  getSidebarRightTabs,
                  workspaceContext,
                  t,
                },
                payload,
              )
              if (!res?.ok) {
                setCreateError(res?.error || t('projects.genericError') || '创建失败')
                return res
              }
              setProjectDialogOpen(false)
              if (res.canvasOpened === false) {
                setCreateError(t('projects.canvasNotOpened') || '项目已创建，但创作画布未能打开，请重试。')
              }
              await workspaceContext?.refresh?.()
              return res
            } catch (err) {
              setCreateError(err instanceof Error ? err.message : String(err))
            } finally {
              setBusy(false)
            }
          }}
        />
      ) : null}
    </div>
  )
}
