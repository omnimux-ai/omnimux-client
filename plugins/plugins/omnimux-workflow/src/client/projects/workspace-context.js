/**
 * WorkspaceContextStore — client-side truth for «which workspace / project /
 * creation page is each conversation looking at».
 *
 * Workspace ownership comes from official DSH state:
 *   session -> session.cwd -> workspaces.list path match -> project by path.
 * Active creation page is isolated per session (Host SessionPageStore SSOT
 * returned via `?sessionId=`, plus live `omnimux:workflow:session-page-changed`
 * events); `project.activePageId` is only the default for unbound sessions.
 */
import { useSyncExternalStore } from 'react'
import { findProjectByRoot } from '../api.js'
import { normalizeWorkspacePath } from './cwd.js'

const EMPTY = Object.freeze({
  status: 'loading',
  sessionId: null,
  workspaceId: null,
  workspacePath: null,
  workspaceTitle: null,
  project: null,
  activePage: null,
  sessionPageSource: null,
  error: null,
})

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  return normalizeWorkspacePath(a) === normalizeWorkspacePath(b)
}

function readSessionId(sessions, sidebarRight) {
  try {
    const mounted = sidebarRight?.mounted?.getSnapshot?.()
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

function readSessionRow(sessions, sessionId) {
  try {
    return sessions?.list?.getSnapshot?.()?.byId?.[sessionId] ?? null
  } catch (error) {
    console.debug('[omnimux-workflow] session row unavailable', error)
    return null
  }
}

function readWorkspace(workspaces, cwd) {
  try {
    const items = workspaces?.list?.getSnapshot?.()?.items ?? []
    return items.find((item) => samePath(item?.path, cwd)) ?? null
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

function resolveSessionPage(project, serverSessionPage, cachedEntry) {
  if (!project || !Array.isArray(project.pages) || project.pages.length === 0) {
    return { activePage: null, source: null }
  }
  if (serverSessionPage && (serverSessionPage.canvasWorkspaceId || serverSessionPage.pageId)) {
    const matched = (serverSessionPage.canvasWorkspaceId
      ? project.pages.find((page) => page?.canvasWorkspaceId === serverSessionPage.canvasWorkspaceId)
      : null)
      ?? (serverSessionPage.pageId
        ? project.pages.find((page) => page?.id === serverSessionPage.pageId)
        : null)
    if (matched) {
      return {
        activePage: matched,
        source: serverSessionPage.source === 'session' ? 'session' : 'project-default',
      }
    }
  }
  if (cachedEntry && (cachedEntry.canvasWorkspaceId || cachedEntry.pageId)) {
    const matched = (cachedEntry.canvasWorkspaceId
      ? project.pages.find((page) => page?.canvasWorkspaceId === cachedEntry.canvasWorkspaceId)
      : null)
      ?? (cachedEntry.pageId
        ? project.pages.find((page) => page?.id === cachedEntry.pageId)
        : null)
    if (matched) {
      return { activePage: matched, source: 'session' }
    }
  }
  return {
    activePage: pickPage(project),
    source: 'project-default',
  }
}

export function createWorkspaceContextStore({
  sessions,
  workspaces,
  getSidebarRight,
  fetchProject = findProjectByRoot,
} = {}) {
  let snapshot = EMPTY
  let disposed = false
  let requestId = 0
  const listeners = new Set()
  /** @type {Map<string, { pageId: string | null, canvasWorkspaceId: string | null }>} */
  const sessionPages = new Map()

  const emit = (next) => {
    if (disposed) return
    snapshot = Object.freeze(next)
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { console.debug('[omnimux-workflow] workspace context listener failed', error) }
    }
  }

  const refresh = async () => {
    const current = ++requestId
    const sessionId = readSessionId(sessions, getSidebarRight?.())
    if (!sessionId) {
      emit({ ...EMPTY, status: 'no-session' })
      return snapshot
    }
    const row = readSessionRow(sessions, sessionId)
    const workspacePath = typeof row?.cwd === 'string' && row.cwd ? row.cwd : null
    if (!workspacePath) {
      emit({ ...EMPTY, status: 'no-workspace', sessionId })
      return snapshot
    }
    const workspace = readWorkspace(workspaces, workspacePath)
    if (!workspace) {
      emit({ ...EMPTY, status: 'no-workspace', sessionId, workspacePath })
      return snapshot
    }
    const workspaceId = workspace.workspaceId !== undefined && workspace.workspaceId !== null
      ? String(workspace.workspaceId)
      : null
    const scope = {
      ...EMPTY,
      sessionId,
      workspaceId,
      workspacePath: workspace.path ?? workspacePath,
      workspaceTitle: workspace.title ?? null,
    }
    const sameScope = snapshot.sessionId === sessionId && snapshot.workspaceId === workspaceId
      && samePath(snapshot.workspacePath, scope.workspacePath)
    // Sending a message updates the session list. Keep its current project
    // visible while revalidating the same conversation and workspace.
    if (!sameScope || !snapshot.project) emit({ ...scope, status: 'loading-project' })

    let result
    try {
      result = await fetchProject(workspacePath, sessionId)
    } catch (error) {
      if (current === requestId) {
        emit({ ...scope, status: 'error', error: error instanceof Error ? error.message : String(error) })
      }
      return snapshot
    }
    if (disposed || current !== requestId) return snapshot
    if (!result?.ok && result?.status !== 404 && result?.body?.error !== 'not-found') {
      emit({ ...scope, status: 'error', error: result?.body?.message || result?.body?.error || 'project lookup failed' })
      return snapshot
    }
    const project = result?.ok ? result.body?.project ?? null : null
    if (!project) {
      emit({
        ...scope,
        status: 'workspace-no-project',
        project: null,
        activePage: null,
        sessionPageSource: null,
      })
      return snapshot
    }
    const serverSessionPage = result?.body?.sessionPage ?? null
    if (serverSessionPage?.source === 'session' && (serverSessionPage.canvasWorkspaceId || serverSessionPage.pageId)) {
      sessionPages.set(sessionId, {
        pageId: serverSessionPage.pageId ?? null,
        canvasWorkspaceId: serverSessionPage.canvasWorkspaceId ?? null,
      })
    }
    const resolved = resolveSessionPage(project, serverSessionPage, sessionPages.get(sessionId))
    emit({
      ...scope,
      status: 'ready',
      project,
      activePage: resolved.activePage,
      sessionPageSource: resolved.source,
    })
    return snapshot
  }

  const setSessionPage = (sessionId, entry = {}) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!sid || sid === 'default') return
    const pageId = typeof entry.pageId === 'string' && entry.pageId.trim() ? entry.pageId.trim() : null
    const canvasWorkspaceId = typeof entry.canvasWorkspaceId === 'string' && entry.canvasWorkspaceId.trim()
      ? entry.canvasWorkspaceId.trim()
      : null
    if (!pageId && !canvasWorkspaceId) return
    sessionPages.set(sid, { pageId, canvasWorkspaceId })
    if (disposed || snapshot.sessionId !== sid || !snapshot.project) return
    const matched = (canvasWorkspaceId
      ? snapshot.project.pages?.find((page) => page?.canvasWorkspaceId === canvasWorkspaceId)
      : null)
      ?? (pageId
        ? snapshot.project.pages?.find((page) => page?.id === pageId)
        : null)
    if (matched) {
      emit({
        ...snapshot,
        activePage: matched,
        sessionPageSource: 'session',
      })
    } else {
      void refresh()
    }
  }

  const unsubscribers = []
  const subscribeOfficial = (store, listener) => {
    try {
      if (store && typeof store.subscribe === 'function') {
        unsubscribers.push(store.subscribe(listener))
      }
    } catch (error) { console.debug('[omnimux-workflow] optional host subscription unavailable', error) }
  }
  subscribeOfficial(sessions?.list, refresh)
  subscribeOfficial(workspaces?.list, refresh)
  subscribeOfficial(getSidebarRight?.()?.mounted, refresh)
  void refresh()

  return {
    getSnapshot: () => snapshot,
    getSessionPage: (sessionId) => (typeof sessionId === 'string' ? sessionPages.get(sessionId) ?? null : null),
    setSessionPage,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh,
    dispose() {
      disposed = true
      requestId += 1
      for (const stop of unsubscribers) {
        try { stop?.() } catch (error) { console.debug('[omnimux-workflow] workspace context unsubscribe failed', error) }
      }
      unsubscribers.length = 0
      sessionPages.clear()
      listeners.clear()
    },
  }
}

export function useWorkspaceContext(store) {
  return useSyncExternalStore(
    (listener) => store?.subscribe?.(listener) ?? (() => {}),
    () => store?.getSnapshot?.() ?? EMPTY,
    () => store?.getSnapshot?.() ?? EMPTY,
  )
}

export function resolveWorkspaceContextPage(project, pageId, canvasWorkspaceId) {
  return pickPage(project, pageId, canvasWorkspaceId)
}
