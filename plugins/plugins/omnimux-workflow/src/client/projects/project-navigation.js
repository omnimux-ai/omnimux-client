/**
 * ProjectNavigationService — one entry point for every project/canvas open.
 *
 * Workspace is the anchor: project.path -> WorkspaceView -> one live session
 * in that workspace -> per-session page binding on Host -> official
 * uiWorkspace.openSession -> canvas tab. Never mutates project.activePageId.
 */
import { findProjectByRoot, setSessionCanvasPage } from '../api.js'
import { normalizeWorkspacePath } from './cwd.js'
import { activateProjectCanvas, focusSessionForCanvas } from './projectCanvas.js'

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  return normalizeWorkspacePath(a) === normalizeWorkspacePath(b)
}

function readCurrentSessionId(sessions, getSidebarRight) {
  try {
    const mounted = getSidebarRight?.()?.mounted?.getSnapshot?.()
    if (typeof mounted === 'string' && mounted) return mounted
  } catch (error) { console.debug('[omnimux-workflow] mounted session unavailable', error) }
  try {
    const current = sessions?.list?.getSnapshot?.()?.current
    return typeof current === 'string' && current ? current : null
  } catch (error) {
    console.debug('[omnimux-workflow] current session unavailable', error)
    return null
  }
}

function readArchivedIds(sessions) {
  try {
    return sessions?.list?.getSnapshot?.()?.archivedSessionIds ?? []
  } catch (error) {
    console.debug('[omnimux-workflow] archivedSessionIds unavailable', error)
    return []
  }
}

function readSessionList(sessions) {
  try {
    const snapshot = sessions?.list?.getSnapshot?.()
    return {
      byId: snapshot?.byId ?? {},
      archived: new Set(readArchivedIds(sessions)),
    }
  } catch (error) {
    console.debug('[omnimux-workflow] sessions list unavailable', error)
    return { byId: {}, archived: new Set() }
  }
}

function findWorkspaceByPath(workspaces, path) {
  try {
    const items = workspaces?.list?.getSnapshot?.()?.items ?? []
    return items.find((item) => samePath(item?.path, path)) ?? null
  } catch (error) {
    console.debug('[omnimux-workflow] workspaces list unavailable', error)
    return null
  }
}

function pickPage(project, pageId, canvasWorkspaceId) {
  if (!project || !Array.isArray(project.pages)) return null
  if (canvasWorkspaceId) {
    const byWs = project.pages.find((page) => page?.canvasWorkspaceId === canvasWorkspaceId)
    if (byWs) return byWs
  }
  if (pageId) {
    const exact = project.pages.find((page) => page?.id === pageId)
    if (exact) return exact
  }
  const active = project.pages.find((page) => page?.id === project.activePageId)
  return active ?? project.pages[0] ?? null
}

function sessionBelongsToWorkspace(sessionId, workspace, sessions, archive) {
  if (!sessionId || archive.has(sessionId)) return false
  let row
  try {
    row = sessions?.list?.getSnapshot?.()?.byId?.[sessionId]
  } catch (error) {
    console.debug('[omnimux-workflow] session lookup failed', error)
    return false
  }
  if (!row) return false
  if (row.cwd && !samePath(row.cwd, workspace.path)) return false
  if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) return true
  return samePath(row.cwd, workspace.path)
}

function orderedWorkspaceSessions(workspace, sessions) {
  const { byId, archived } = readSessionList(sessions)
  const ids = Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : []
  const live = ids
    .filter((id) => id && !archived.has(id) && byId[id])
    .sort((a, b) => (byId[b]?.updatedAt ?? 0) - (byId[a]?.updatedAt ?? 0))
  // Prefer a session that actually has a conversation over a fresh blank slot.
  const nonBlank = live.filter((id) => byId[id]?.blank !== true)
  return nonBlank.length > 0 ? nonBlank : live
}

export function createProjectNavigation({
  sessions,
  workspaces,
  layout,
  getSessionNavigation,
  getSidebarRight,
  getSidebarRightTabs,
  workspaceContext,
  t,
  fetchProject = findProjectByRoot,
  bindSessionPage = setSessionCanvasPage,
  activateCanvas = activateProjectCanvas,
} = {}) {
  const resolveWorkspace = async (project) => {
    const path = typeof project?.path === 'string' ? project.path.trim() : ''
    if (!path) return { ok: false, error: 'missing-project-path' }
    const existing = findWorkspaceByPath(workspaces, path)
    if (existing) return { ok: true, workspace: existing }
    if (!workspaces || typeof workspaces.create !== 'function') {
      return { ok: false, error: 'no-workspace-service' }
    }
    let failure = null
    let created = null
    try {
      created = await workspaces.create({ path })
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure) return { ok: false, error: failure }
    const createdId = created?.workspaceId !== undefined && created?.workspaceId !== null
      ? String(created.workspaceId)
      : null
    const resolved = findWorkspaceByPath(workspaces, path)
    const workspace = resolved ?? {
      workspaceId: createdId,
      path,
      title: project?.title ?? null,
      sessionIds: [],
    }
    if (!workspace.workspaceId) return { ok: false, error: 'workspace-create-failed' }
    return { ok: true, workspace }
  }

  const pickSession = async (workspace) => {
    const current = readCurrentSessionId(sessions, getSidebarRight)
    const { archived } = readSessionList(sessions)
    if (sessionBelongsToWorkspace(current, workspace, sessions, archived)) return { ok: true, sessionId: current }
    const ordered = orderedWorkspaceSessions(workspace, sessions)
    if (ordered[0]) return { ok: true, sessionId: ordered[0] }
    if (!sessions || typeof sessions.create !== 'function') return { ok: false, error: 'no-session-service' }
    let failure = null
    let sessionId = null
    try {
      sessionId = await sessions.create({ workspaceId: workspace.workspaceId })
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure) return { ok: false, error: failure }
    if (typeof sessionId !== 'string' || !sessionId) return { ok: false, error: 'session-create-failed' }
    return { ok: true, sessionId }
  }

  const openProject = async (project, options = {}) => {
    const resolved = await resolveWorkspace(project)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const picked = await pickSession(resolved.workspace)
    if (!picked.ok) return { ok: false, error: picked.error }

    let targetPage = null
    if (options.pageId) {
      targetPage = pickPage(project, options.pageId)
      if (!targetPage) return { ok: false, error: 'page-not-found' }
      const bound = await bindSessionPage(picked.sessionId, {
        projectId: project?.id,
        projectPath: resolved.workspace.path,
        pageId: targetPage.id,
        canvasWorkspaceId: targetPage.canvasWorkspaceId,
      })
      if (!bound?.ok) {
        return { ok: false, error: bound?.body?.message || bound?.body?.error || 'page-activate-failed' }
      }
      workspaceContext?.setSessionPage?.(picked.sessionId, {
        pageId: targetPage.id,
        canvasWorkspaceId: targetPage.canvasWorkspaceId,
      })
    } else {
      const cached = workspaceContext?.getSessionPage?.(picked.sessionId)
      if (cached) {
        targetPage = pickPage(project, cached.pageId, cached.canvasWorkspaceId)
      }
      if (!targetPage && typeof fetchProject === 'function') {
        try {
          const info = await fetchProject(resolved.workspace.path, picked.sessionId)
          const sessionPage = info?.ok ? info.body?.sessionPage : null
          if (sessionPage?.source === 'session') {
            targetPage = pickPage(project, sessionPage.pageId, sessionPage.canvasWorkspaceId)
            if (targetPage) {
              workspaceContext?.setSessionPage?.(picked.sessionId, {
                pageId: targetPage.id,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
              })
            }
          }
        } catch (error) {
          console.debug('[omnimux-workflow] session page lookup fallback to default', error)
        }
      }
      if (!targetPage) targetPage = pickPage(project)
    }

    const opened = await activateCanvas(
      { layout, t, sessions, getSessionNavigation, getSidebarRight, getSidebarRightTabs },
      {
        sessionId: picked.sessionId,
        cwd: resolved.workspace.path,
        projectId: project?.id,
        pageId: targetPage?.id,
        title: targetPage?.title || project?.title,
        canvasWorkspaceId: targetPage?.canvasWorkspaceId,
        focusGroupId: options.focusGroupId,
      },
    )
    return {
      ok: Boolean(opened),
      sessionId: picked.sessionId,
      workspace: resolved.workspace,
      page: targetPage,
    }
  }

  const openPage = (project, page, options = {}) => openProject(project, { ...options, pageId: page?.id })

  /**
   * Switch the main conversation to the project workspace without opening the
   * canvas. Useful for the project library's detail view.
   */
  const focusWorkspace = async (project) => {
    const resolved = await resolveWorkspace(project)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const picked = await pickSession(resolved.workspace)
    if (!picked.ok) return { ok: false, error: picked.error }
    const focused = focusSessionForCanvas(
      { sessions, getSessionNavigation, getSidebarRight },
      picked.sessionId,
    )
    if (!focused) return { ok: false, error: 'session-navigation-unavailable' }
    return { ok: true, sessionId: picked.sessionId, workspace: resolved.workspace }
  }

  return { resolveWorkspace, pickSession, openProject, openPage, focusWorkspace }
}
