/**
 * Workspace CRUD (optimistic-lock PUT, name-validated POST) and per-session
 * creation page bindings.
 */
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import type { SaveCanvasWorkspacePayload, WorkspacePatchPayload } from '../../shared/canvasTypes.ts';
import { jsonBodyProblem, messageOf } from '../../http/helpers.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { ProjectRecord, ProjectStore } from '../../projects/ProjectStore.ts';
import { isValidSessionBindingId, type SessionPageStore } from '../../projects/SessionPageStore.ts';
import type { AssetTrashLike } from '../trash.ts';
import { notFound, type RouteTry, type WorkflowDispatchRequest } from './dispatch.ts';

export interface WorkspaceRoutesOptions {
  sessionPageStore?: SessionPageStore;
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  getAssetTrash?: () => AssetTrashLike | undefined;
}

export function createWorkspaceRoutes(
  store: WorkspaceStore,
  projectStore?: ProjectStore,
  options: WorkspaceRoutesOptions = {},
): { tryHandle: RouteTry } {
  const { sessionPageStore, emitHubEvent, getAssetTrash } = options;
  const workspacesPath = `${WORKFLOW_ROUTE_PREFIX}/api/workspaces`;
  const workspaceRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)$`);
  // PR3: lightweight version probe for external-edit detection (agent tools
  // bump the version without the open canvas noticing — the island polls
  // this and rehydrates when it falls behind).
  const workspaceVersionRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/version$`);
  const workspaceEventsRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/events$`);
  const workspaceHistoryRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/history$`);
  const workspaceHistoryRestoreRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/history/([^/]+)/restore$`);
  const projectPagesRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/project-pages$`);
  const projectPageItemRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/project-pages/([^/]+)$`);
  const sessionCanvasPageRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/sessions/([^/]+)/canvas-page$`);

  function emitSessionPageChanged(payload: {
    sessionId: string;
    projectId: string | null;
    projectPath: string | null;
    pageId: string;
    pageTitle: string;
    canvasWorkspaceId: string;
    openCanvas: boolean;
    source: string;
    updatedAt: string;
  }): void {
    emitHubEvent?.({ type: 'omnimux:workflow:session-page-changed', payload });
  }

  function resolveProjectForSessionBinding(body: {
    projectId?: unknown;
    projectPath?: unknown;
    canvasWorkspaceId?: unknown;
  }): { project: ProjectRecord | null; error?: { status: number; body: Record<string, unknown> } } {
    if (!projectStore) return { project: null };
    const projectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : '';
    const projectPath = typeof body.projectPath === 'string' && body.projectPath.trim() ? body.projectPath.trim() : '';
    const canvasWorkspaceId = typeof body.canvasWorkspaceId === 'string' && body.canvasWorkspaceId.trim()
      ? body.canvasWorkspaceId.trim()
      : '';
    if (projectId) {
      try {
        return { project: projectStore.get(projectId) };
      } catch (error) {
        return {
          project: null,
          error: { status: 404, body: { error: 'project-not-found', message: messageOf(error) } },
        };
      }
    }
    if (projectPath) {
      return { project: projectStore.findByRoot(projectPath) };
    }
    if (canvasWorkspaceId) {
      return { project: projectStore.findByCanvasWorkspaceId(canvasWorkspaceId) };
    }
    return { project: null };
  }

  const tryHandle: RouteTry = (method, path, req: WorkflowDispatchRequest) => {
    // Per-session active canvas page binding GET/PUT /omnimux-workflow/api/sessions/:sessionId/canvas-page
    const sessionPageMatch = sessionCanvasPageRe.exec(path);
    if (sessionPageMatch) {
      const rawSessionId = sessionPageMatch[1] ?? '';
      if (!isValidSessionBindingId(rawSessionId)) {
        return { status: 400, body: { error: 'invalid-args', message: 'valid sessionId is required' } };
      }
      const sessionId = rawSessionId.trim();
      if (method === 'GET') {
        return { status: 200, body: { binding: sessionPageStore?.get(sessionId) ?? null } };
      }
      if (method === 'PUT') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as {
          projectId?: unknown;
          projectPath?: unknown;
          pageId?: unknown;
          canvasWorkspaceId?: unknown;
          openCanvas?: unknown;
        };
        const reqPageId = typeof body.pageId === 'string' && body.pageId.trim() ? body.pageId.trim() : '';
        const reqCanvasId = typeof body.canvasWorkspaceId === 'string' && body.canvasWorkspaceId.trim()
          ? body.canvasWorkspaceId.trim()
          : '';
        if (!reqPageId && !reqCanvasId) {
          return { status: 400, body: { error: 'invalid-args', message: 'pageId or canvasWorkspaceId is required' } };
        }
        const resolved = resolveProjectForSessionBinding(body);
        if (resolved.error) return resolved.error;
        const project = resolved.project;
        if (project) {
          const pages = project.pages ?? [];
          let targetPage = reqPageId ? pages.find((p) => p.id === reqPageId) : undefined;
          if (!targetPage && reqCanvasId) {
            targetPage = pages.find((p) => p.canvasWorkspaceId === reqCanvasId);
          }
          if (!targetPage) {
            if (reqCanvasId && !reqPageId) {
              return {
                status: 400,
                body: {
                  error: 'outside-project-boundary',
                  message: `workspace "${reqCanvasId}" does not belong to project "${project.title}"`,
                },
              };
            }
            return {
              status: 404,
              body: {
                error: 'page-not-found',
                message: `page "${reqPageId || reqCanvasId}" not found in project "${project.title}"`,
              },
            };
          }
          if (reqCanvasId && targetPage.canvasWorkspaceId !== reqCanvasId) {
            return {
              status: 400,
              body: {
                error: 'outside-project-boundary',
                message: `workspace "${reqCanvasId}" does not match page "${targetPage.id}"`,
              },
            };
          }
          const binding = sessionPageStore
            ? sessionPageStore.set({
                sessionId,
                projectId: project.id,
                projectPath: project.path,
                pageId: targetPage.id,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
              })
            : {
                sessionId,
                projectId: project.id,
                projectPath: project.path,
                pageId: targetPage.id,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
                updatedAt: new Date().toISOString(),
              };
          emitSessionPageChanged({
            sessionId,
            projectId: project.id,
            projectPath: project.path,
            pageId: targetPage.id,
            pageTitle: targetPage.title,
            canvasWorkspaceId: targetPage.canvasWorkspaceId,
            openCanvas: body.openCanvas === true,
            source: 'http',
            updatedAt: binding.updatedAt,
          });
          return { status: 200, body: { ok: true, binding, page: targetPage } };
        }
        if (!reqCanvasId) {
          return { status: 400, body: { error: 'invalid-args', message: 'canvasWorkspaceId is required without a project' } };
        }
        const pageId = reqPageId || reqCanvasId;
        const binding = sessionPageStore
          ? sessionPageStore.set({
              sessionId,
              projectId: null,
              projectPath: typeof body.projectPath === 'string' && body.projectPath.trim() ? body.projectPath.trim() : null,
              pageId,
              canvasWorkspaceId: reqCanvasId,
            })
          : {
              sessionId,
              projectId: null,
              projectPath: typeof body.projectPath === 'string' && body.projectPath.trim() ? body.projectPath.trim() : null,
              pageId,
              canvasWorkspaceId: reqCanvasId,
              updatedAt: new Date().toISOString(),
            };
        emitSessionPageChanged({
          sessionId,
          projectId: binding.projectId,
          projectPath: binding.projectPath,
          pageId: binding.pageId,
          pageTitle: '',
          canvasWorkspaceId: binding.canvasWorkspaceId,
          openCanvas: body.openCanvas === true,
          source: 'http',
          updatedAt: binding.updatedAt,
        });
        return {
          status: 200,
          body: {
            ok: true,
            binding,
            page: { id: binding.pageId, canvasWorkspaceId: binding.canvasWorkspaceId },
          },
        };
      }
      return notFound();
    }

    // 创作页集合路由 GET/POST /omnimux-workflow/api/workspaces/:id/project-pages
    const pagesMatch = projectPagesRe.exec(path);
    if (pagesMatch) {
      const workspaceId = pagesMatch[1] ?? '';
      if (method !== 'GET' && method !== 'POST') return notFound();
      const project = projectStore?.findByCanvasWorkspaceId(workspaceId);
      const parsedUrl = new URL(req.url, 'http://127.0.0.1');
      if (method === 'GET') {
        const rawSessionId = parsedUrl.searchParams.get('sessionId');
        const sessionId = isValidSessionBindingId(rawSessionId) ? rawSessionId.trim() : null;
        if (project) {
          const basePages = project.pages && project.pages.length > 0
            ? project.pages
            : [{
                id: 'page-default',
                title: project.title || '创作页 1',
                canvasWorkspaceId: workspaceId,
                createdAt: project.createdAt,
                updatedAt: project.updatedAt,
              }];
          const resolvedPage = sessionId && sessionPageStore
            ? sessionPageStore.resolveForProject(sessionId, project).page
            : (basePages.find((p) => p.canvasWorkspaceId === workspaceId)
              ?? basePages.find((p) => p.id === project.activePageId)
              ?? basePages[0]);
          const pages = basePages.map((page) => {
            const otherSessions = sessionPageStore
              ? sessionPageStore.listSessionsForCanvas(page.canvasWorkspaceId, { excludeSessionId: sessionId })
              : [];
            return {
              ...page,
              otherSessionCount: otherSessions.length,
            };
          });
          return {
            status: 200,
            body: {
              projectId: project.id,
              projectTitle: project.title,
              activePageId: resolvedPage?.id || project.activePageId || basePages[0]?.id,
              pages,
            },
          };
        }
        // 未建项工作区：单一真源就是当前画布本身，不再依赖 page-groups.json 影子结构
        const defaultPage = {
          id: 'page-default',
          title: '创作页 1',
          canvasWorkspaceId: workspaceId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          otherSessionCount: 0,
        };
        return {
          status: 200,
          body: {
            projectId: null,
            projectTitle: null,
            activePageId: 'page-default',
            pages: [defaultPage],
          },
        };
      }
      if (method === 'POST') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { title?: unknown; sessionId?: unknown };
        const sessionId = isValidSessionBindingId(body.sessionId) ? body.sessionId.trim() : null;
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : '新建创作页';
        const newWs = store.create(title);
        if (project && projectStore) {
          if (!project.pages || project.pages.length === 0) {
            projectStore.addPage(project.id, project.title || '创作页 1', { canvasWorkspaceId: workspaceId });
          }
          const updatedProject = projectStore.addPage(project.id, title, {
            canvasWorkspaceId: newWs.id,
            activate: false,
          });
          const newPage = updatedProject.pages?.find((p) => p.canvasWorkspaceId === newWs.id);
          let binding = null;
          if (sessionId && newPage && sessionPageStore) {
            binding = sessionPageStore.set({
              sessionId,
              projectId: updatedProject.id,
              projectPath: updatedProject.path,
              pageId: newPage.id,
              canvasWorkspaceId: newPage.canvasWorkspaceId,
            });
            emitSessionPageChanged({
              sessionId,
              projectId: updatedProject.id,
              projectPath: updatedProject.path,
              pageId: newPage.id,
              pageTitle: newPage.title,
              canvasWorkspaceId: newPage.canvasWorkspaceId,
              openCanvas: false,
              source: 'http',
              updatedAt: binding.updatedAt,
            });
          }
          return {
            status: 200,
            body: {
              page: newPage || { id: newWs.id, title, canvasWorkspaceId: newWs.id },
              workspace: newWs,
              project: updatedProject,
              pages: updatedProject.pages,
              activePageId: newPage?.id ?? updatedProject.activePageId,
              ...(binding ? { binding } : {}),
            },
          };
        }
        const newPage = {
          id: newWs.id,
          title,
          canvasWorkspaceId: newWs.id,
          createdAt: newWs.metadata.createdAt,
          updatedAt: newWs.metadata.updatedAt,
        };
        if (sessionId && sessionPageStore) {
          const binding = sessionPageStore.set({
            sessionId,
            projectId: null,
            projectPath: null,
            pageId: newPage.id,
            canvasWorkspaceId: newPage.canvasWorkspaceId,
          });
          emitSessionPageChanged({
            sessionId,
            projectId: null,
            projectPath: null,
            pageId: newPage.id,
            pageTitle: newPage.title,
            canvasWorkspaceId: newPage.canvasWorkspaceId,
            openCanvas: false,
            source: 'http',
            updatedAt: binding.updatedAt,
          });
        }
        return {
          status: 200,
          body: {
            page: newPage,
            workspace: newWs,
            pages: [newPage],
            activePageId: newWs.id,
          },
        };
      }
    }

    // 创作页单项路由 PATCH/DELETE /omnimux-workflow/api/workspaces/:id/project-pages/:pageId
    const pageItemMatch = projectPageItemRe.exec(path);
    if (pageItemMatch) {
      const workspaceId = pageItemMatch[1] ?? '';
      const pageId = pageItemMatch[2] ?? '';
      const project = projectStore?.findByCanvasWorkspaceId(workspaceId);
      if (method === 'PATCH') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { active?: unknown; title?: unknown; sessionId?: unknown };
        const sessionId = isValidSessionBindingId(body.sessionId) ? body.sessionId.trim() : null;
        if (project && projectStore) {
          let updatedProject = project;
          if (typeof body.title === 'string' && body.title.trim()) {
            updatedProject = projectStore.renamePage(project.id, pageId, body.title.trim());
          }
          if (body.active === true) {
            if (sessionId && sessionPageStore) {
              const targetPage = updatedProject.pages?.find((p) => p.id === pageId);
              if (!targetPage) {
                return {
                  status: 404,
                  body: { error: 'page-not-found', message: `page ${pageId} not found in project ${project.id}` },
                };
              }
              const binding = sessionPageStore.set({
                sessionId,
                projectId: updatedProject.id,
                projectPath: updatedProject.path,
                pageId: targetPage.id,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
              });
              emitSessionPageChanged({
                sessionId,
                projectId: updatedProject.id,
                projectPath: updatedProject.path,
                pageId: targetPage.id,
                pageTitle: targetPage.title,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
                openCanvas: false,
                source: 'http',
                updatedAt: binding.updatedAt,
              });
              return {
                status: 200,
                body: {
                  ok: true,
                  activePage: targetPage,
                  canvasWorkspaceId: targetPage.canvasWorkspaceId,
                  binding,
                },
              };
            }
            updatedProject = projectStore.setActivePage(project.id, pageId);
          }
          const activePage = updatedProject.pages?.find((p) => p.id === pageId);
          return {
            status: 200,
            body: {
              ok: true,
              activePage,
              canvasWorkspaceId: activePage?.canvasWorkspaceId || workspaceId,
            },
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            activePage: { id: pageId },
            canvasWorkspaceId: workspaceId,
          },
        };
      }
      if (method === 'DELETE') {
        if (project && projectStore) {
          return (async () => {
            const existingPages = project.pages ?? [];
            const targetPage = existingPages.find((p) => p.id === pageId);
            if (!targetPage) {
              return {
                status: 404,
                body: { error: 'page-not-found', message: `page ${pageId} not found in project ${project.id}` },
              };
            }
            if (existingPages.length <= 1) {
              return {
                status: 400,
                body: { error: 'cannot-delete-last-page', message: '项目至少需要保留一个创作页' },
              };
            }
            const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
            const bodyObj = req.body && typeof req.body === 'object' ? req.body as { sessionId?: unknown } : null;
            const rawSessionId = bodyObj?.sessionId ?? parsedUrl.searchParams.get('sessionId');
            const sessionId = isValidSessionBindingId(rawSessionId) ? rawSessionId.trim() : null;

            let canvasSnapshot = null;
            try {
              canvasSnapshot = store.get(targetPage.canvasWorkspaceId);
            } catch {
              canvasSnapshot = null;
            }
            const trash = getAssetTrash?.();
            let trashedId: string | null = null;
            if (trash && typeof trash.moveToTrash === 'function') {
              const moved = await trash.moveToTrash({
                kind: 'creation_page',
                sourcePlugin: 'omnimux-workflow',
                originalId: targetPage.id,
                title: targetPage.title,
                subtitle: project.title,
                category: 'creation_page',
                payload: {
                  projectId: project.id,
                  projectPath: project.path,
                  page: targetPage,
                  canvasSnapshot,
                },
              });
              trashedId = moved?.item?.id ?? null;
            }
            const updatedProject = projectStore.removePage(project.id, pageId);
            try {
              store.removeFromProject(project.path, targetPage.canvasWorkspaceId);
            } catch (removeError) {
              console.debug('[omnimux-workflow] deleted page project canvas cleanup warning:', messageOf(removeError));
            }
            try {
              store.remove(targetPage.canvasWorkspaceId);
            } catch (removeError) {
              console.debug('[omnimux-workflow] deleted page canvas cleanup warning:', messageOf(removeError));
            }
            sessionPageStore?.removeByCanvasWorkspaceId(targetPage.canvasWorkspaceId);
            const nextPage = updatedProject.pages?.find((p) => p.id === updatedProject.activePageId)
              ?? updatedProject.pages?.[0]
              ?? null;
            if (sessionId && nextPage && sessionPageStore && !sessionPageStore.get(sessionId)) {
              const binding = sessionPageStore.set({
                sessionId,
                projectId: updatedProject.id,
                projectPath: updatedProject.path,
                pageId: nextPage.id,
                canvasWorkspaceId: nextPage.canvasWorkspaceId,
              });
              emitSessionPageChanged({
                sessionId,
                projectId: updatedProject.id,
                projectPath: updatedProject.path,
                pageId: nextPage.id,
                pageTitle: nextPage.title,
                canvasWorkspaceId: nextPage.canvasWorkspaceId,
                openCanvas: false,
                source: 'http',
                updatedAt: binding.updatedAt,
              });
            }
            return {
              status: 200,
              body: {
                ok: true,
                trashedId,
                project: updatedProject,
                nextPage,
                nextWorkspaceId: nextPage?.canvasWorkspaceId ?? null,
              },
            };
          })();
        }
        return { status: 200, body: { ok: true } };
      }
      return notFound();
    }
    const versionMatch = workspaceVersionRouteRe.exec(path);
    if (versionMatch) {
      if (method !== 'GET') return notFound();
      const snapshot = store.get(versionMatch[1] ?? '');
      return { status: 200, body: { id: snapshot.id, version: snapshot.version } };
    }

    const eventsMatch = workspaceEventsRouteRe.exec(path);
    if (eventsMatch) {
      if (method !== 'GET') return notFound();
      const snapshot = store.get(eventsMatch[1] ?? '');
      return {
        status: 200,
        workspaceSse: {
          workspaceId: snapshot.id,
          currentVersion: snapshot.version,
          events: store.events,
        },
      };
    }

    const historyRestoreMatch = workspaceHistoryRestoreRouteRe.exec(path);
    if (historyRestoreMatch) {
      if (method !== 'POST') return notFound();
      const workspaceId = historyRestoreMatch[1] ?? '';
      const snapshotId = historyRestoreMatch[2] ?? '';
      const restored = store.restoreHistorySnapshot(workspaceId, snapshotId, { actor: 'ui-restore' });
      return { status: 200, body: restored };
    }

    const historyMatch = workspaceHistoryRouteRe.exec(path);
    if (historyMatch) {
      if (method !== 'GET') return notFound();
      const workspaceId = historyMatch[1] ?? '';
      const snapshot = store.get(workspaceId);
      return {
        status: 200,
        body: {
          snapshots: store.history.list(workspaceId),
          currentVersion: snapshot.version,
        },
      };
    }

    if (path === workspacesPath) {
      if (method === 'GET') {
        return { status: 200, body: { workspaces: store.list() } };
      }
      if (method === 'POST') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { name?: unknown; id?: unknown };
        const name = typeof body.name === 'string' ? body.name : undefined;
        const id = typeof body.id === 'string' ? body.id : undefined;
        return { status: 200, body: { workspace: store.create(name, id) } };
      }
      return notFound();
    }

    const workspaceMatch = workspaceRouteRe.exec(path);
    if (workspaceMatch) {
      const id = workspaceMatch[1] ?? '';
      if (method === 'GET') {
        return { status: 200, body: { workspace: store.get(id) } };
      }
      if (method === 'PUT') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const payload = req.body as SaveCanvasWorkspacePayload;
        if (typeof payload.expectedVersion !== 'number') {
          return { status: 400, body: { error: 'version-required', message: 'expectedVersion is required for saves' } };
        }
        const result = store.save(id, payload);
        return { status: 200, body: { workspace: result.snapshot } };
      }
      if (method === 'PATCH') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const payload = req.body as WorkspacePatchPayload;
        if (typeof payload.baseVersion !== 'number' || !Number.isSafeInteger(payload.baseVersion) || payload.baseVersion < 0) {
          return { status: 400, body: { error: 'version-required', message: 'baseVersion is required for patch saves' } };
        }
        const result = store.patch(id, payload);
        return { status: 200, body: result };
      }
      if (method === 'DELETE') {
        store.remove(id);
        sessionPageStore?.removeByCanvasWorkspaceId(id);
        return { status: 200, body: { ok: true } };
      }
      return notFound();
    }

    return null;
  };

  return { tryHandle };
}
