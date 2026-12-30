/**
 * Per-session creation page control tool (`workflow_page`).
 *
 * Keeps project folder ownership separate from each session's active creation
 * page: list/current expose soft occupancy (`otherSessionIds` /
 * `otherSessionCount`), while switch/create update only the calling session's
 * Host binding and broadcast a session-scoped event (never mutating shared
 * `project.activePageId` or hijacking another session's canvas).
 */
import { isValidMaxParallel } from '../../shared/canvasTypes.ts';
import type { ProjectRecord } from '../../projects/ProjectStore.ts';
import type { ProjectPage } from '../../projects/schema.ts';
import { isValidSessionBindingId } from '../../projects/SessionPageStore.ts';
import {
  type AgentToolSpec,
  type WorkflowAgentDeps,
  bindCanvasWorkspaceProject,
  errorBody,
  extractSessionContext,
  jsonOut,
  objectParams,
  readString,
  readUiContextWorkspaceId,
} from './agentToolShared.ts';

function resolveSessionDir(
  deps: Pick<WorkflowAgentDeps, 'resolveSessionWorkspaceDir'>,
  sessionContext: { sessionId?: string; workspaceDir?: string },
): string | undefined {
  if (sessionContext.workspaceDir) return sessionContext.workspaceDir;
  if (sessionContext.sessionId && deps.resolveSessionWorkspaceDir) {
    try {
      return deps.resolveSessionWorkspaceDir(sessionContext.sessionId);
    } catch (err) {
      console.debug('[omnimux-workflow] resolveSessionWorkspaceDir failed:', err instanceof Error ? err.message : String(err));
    }
  }
  return undefined;
}

function resolveProject(
  deps: Pick<WorkflowAgentDeps, 'projectStore' | 'resolveSessionWorkspaceDir' | 'sessionPageStore'>,
  sessionContext: { sessionId?: string; workspaceDir?: string },
  explicitWorkspaceId?: string,
): { project: ProjectRecord | null; workspaceDir?: string } {
  const workspaceDir = resolveSessionDir(deps, sessionContext);
  if (!deps.projectStore) return { project: null, workspaceDir };
  if (workspaceDir) {
    return { project: deps.projectStore.findByRoot(workspaceDir), workspaceDir };
  }
  if (explicitWorkspaceId) {
    return { project: deps.projectStore.findByCanvasWorkspaceId(explicitWorkspaceId), workspaceDir };
  }
  const boundCanvasId = sessionContext.sessionId
    ? deps.sessionPageStore?.get(sessionContext.sessionId)?.canvasWorkspaceId
    : undefined;
  if (boundCanvasId) {
    return { project: deps.projectStore.findByCanvasWorkspaceId(boundCanvasId), workspaceDir };
  }
  return { project: null, workspaceDir };
}

function resolveCurrentPage(
  deps: Pick<WorkflowAgentDeps, 'sessionPageStore' | 'getActiveView'>,
  project: ProjectRecord,
  sessionId: string | undefined,
): { page: ProjectPage | null; source: 'session-binding' | 'ui-context' | 'project-default' } {
  const pages = project.pages || [];
  if (deps.sessionPageStore && sessionId) {
    const resolved = deps.sessionPageStore.resolveForProject(sessionId, project);
    if (resolved.source === 'session' && resolved.page) {
      return { page: resolved.page, source: 'session-binding' };
    }
  }
  const fromUi = readUiContextWorkspaceId(deps.getActiveView, sessionId);
  if (fromUi) {
    const matched = pages.find((p) => p.canvasWorkspaceId === fromUi);
    if (matched) return { page: matched, source: 'ui-context' };
  }
  const fallback = pages.find((p) => p.id === project.activePageId) ?? pages[0] ?? null;
  return { page: fallback, source: 'project-default' };
}

function formatPageEntry(
  deps: Pick<WorkflowAgentDeps, 'store' | 'sessionPageStore'>,
  page: ProjectPage,
  currentWorkspaceId: string | undefined,
  sessionId: string | undefined,
) {
  let version = 0;
  let nodeCount = 0;
  try {
    const snapshot = deps.store.get(page.canvasWorkspaceId);
    version = snapshot.version;
    nodeCount = snapshot.nodes.length;
  } catch (err) {
    console.debug('[omnimux-workflow] page workspace missing:', page.canvasWorkspaceId, err instanceof Error ? err.message : String(err));
  }
  const otherSessionIds = deps.sessionPageStore
    ? deps.sessionPageStore
      .listSessionsForCanvas(page.canvasWorkspaceId, { excludeSessionId: sessionId })
      .map((row) => row.sessionId)
    : [];
  return {
    pageId: page.id,
    title: page.title,
    workspaceId: page.canvasWorkspaceId,
    version,
    nodeCount,
    isCurrentSession: Boolean(currentWorkspaceId && page.canvasWorkspaceId === currentWorkspaceId),
    otherSessionIds,
    otherSessionCount: otherSessionIds.length,
    updatedAt: page.updatedAt || page.createdAt,
  };
}

function emitPageChanged(
  deps: Pick<WorkflowAgentDeps, 'emitHubEvent'>,
  payload: {
    sessionId: string;
    projectId: string | null;
    projectPath: string | null;
    pageId: string;
    pageTitle: string;
    canvasWorkspaceId: string;
    openCanvas: boolean;
    source: string;
    updatedAt: string;
  },
): void {
  deps.emitHubEvent?.({ type: 'omnimux:workflow:session-page-changed', payload });
}

export function createWorkflowPageTool(deps: WorkflowAgentDeps): AgentToolSpec {
  return {
    name: 'workflow_page',
    description:
      'Manage per-session creation pages in the current project: list, current, switch, create, rename, delete (moves to Trash; requires confirm:true). Exposes otherSessionIds; background switches never steal focus.',
    parameters: objectParams({
      action: {
        type: 'string',
        enum: ['list', 'current', 'switch', 'create', 'rename', 'delete'],
        required: true,
        description: 'Page operation',
      },
      page_id: {
        type: 'string',
        description: 'Target page id',
      },
      workspace_id: {
        type: 'string',
        description: 'Target canvas workspace id',
      },
      title: {
        type: 'string',
        description: 'Page title (create/rename)',
      },
      bind: {
        type: 'boolean',
        description: 'Bind created page (default true)',
      },
      open_canvas: {
        type: 'boolean',
        description: 'Open canvas tab (default true)',
      },
      confirm: {
        type: 'boolean',
        description: 'Required true for delete',
      },
      max_parallel: {
        type: 'integer',
        description: 'Parallel node limit on create (1-16)',
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const action = readString(args, 'action');
      if (!action || !['list', 'current', 'switch', 'create', 'rename', 'delete'].includes(action)) {
        return errorBody('invalid-args', 'action must be list | current | switch | create | rename | delete');
      }
      const sessionContext = extractSessionContext(exec);
      const sessionId = sessionContext.sessionId;
      const pageIdArg = readString(args, 'page_id');
      const workspaceIdArg = readString(args, 'workspace_id');
      const titleArg = readString(args, 'title');
      const openCanvas = args.open_canvas !== false;

      if (action === 'create') {
        if (args.max_parallel !== undefined && !isValidMaxParallel(args.max_parallel)) {
          return errorBody('invalid-args', 'max_parallel must be an integer between 1 and 16');
        }
        const resolvedBefore = resolveProject(deps, sessionContext);
        const pageTitle = titleArg || (resolvedBefore.project
          ? `创作页 ${(resolvedBefore.project.pages?.length ?? 0) + 1}`
          : '新建创作页');
        let workspace;
        try {
          workspace = deps.store.create(
            pageTitle,
            undefined,
            args.max_parallel !== undefined ? { maxParallel: args.max_parallel as number } : undefined,
          );
        } catch (err) {
          return errorBody('invalid-args', err instanceof Error ? err.message : String(err));
        }
        let project = resolvedBefore.project;
        let createdPage: ProjectPage | undefined;
        if (project && deps.projectStore) {
          const updated = deps.projectStore.addPage(project.id, pageTitle, {
            canvasWorkspaceId: workspace.id,
            activate: false,
          });
          project = updated;
          createdPage = updated.pages?.find((p) => p.canvasWorkspaceId === workspace.id);
        } else {
          await bindCanvasWorkspaceProject(deps, workspace.id, pageTitle, sessionContext);
          project = deps.projectStore?.findByCanvasWorkspaceId(workspace.id) ?? null;
          createdPage = project?.pages?.find((p) => p.canvasWorkspaceId === workspace.id);
        }
        const shouldBind = args.bind !== false && Boolean(sessionId) && isValidSessionBindingId(sessionId);
        let boundToSession = false;
        if (shouldBind && sessionId && deps.sessionPageStore) {
          const binding = deps.sessionPageStore.set({
            sessionId,
            projectId: project?.id ?? null,
            projectPath: project?.path ?? resolvedBefore.workspaceDir ?? null,
            pageId: createdPage?.id ?? workspace.id,
            canvasWorkspaceId: workspace.id,
          });
          boundToSession = true;
          emitPageChanged(deps, {
            sessionId,
            projectId: project?.id ?? null,
            projectPath: project?.path ?? resolvedBefore.workspaceDir ?? null,
            pageId: binding.pageId,
            pageTitle: createdPage?.title ?? pageTitle,
            canvasWorkspaceId: workspace.id,
            openCanvas,
            source: 'agent',
            updatedAt: binding.updatedAt,
          });
        }
        return {
          ok: true,
          action: 'create',
          ...(project ? { project: { id: project.id, title: project.title } } : {}),
          page: createdPage
            ? formatPageEntry(deps, createdPage, boundToSession ? workspace.id : undefined, sessionId)
            : {
                pageId: workspace.id,
                title: pageTitle,
                workspaceId: workspace.id,
                version: workspace.version,
                nodeCount: workspace.nodes.length,
                isCurrentSession: boundToSession,
                otherSessionIds: [],
                otherSessionCount: 0,
              },
          boundToSession,
        };
      }

      const { project, workspaceDir } = resolveProject(deps, sessionContext, workspaceIdArg);

      if (action === 'list') {
        if (!project) {
          const boundCanvasId = sessionId ? deps.sessionPageStore?.get(sessionId)?.canvasWorkspaceId : undefined;
          const fallbackCanvasId = boundCanvasId || readUiContextWorkspaceId(deps.getActiveView, sessionId);
          return {
            ok: true,
            project: null,
            current: fallbackCanvasId ? { workspaceId: fallbackCanvasId, source: boundCanvasId ? 'session-binding' : 'ui-context' } : null,
            pages: [],
          };
        }
        const current = resolveCurrentPage(deps, project, sessionId);
        const pages = (project.pages || []).map((page) =>
          formatPageEntry(deps, page, current.page?.canvasWorkspaceId, sessionId),
        );
        return {
          ok: true,
          project: { id: project.id, title: project.title },
          current: current.page
            ? { ...formatPageEntry(deps, current.page, current.page.canvasWorkspaceId, sessionId), source: current.source }
            : null,
          pages,
        };
      }

      if (action === 'current') {
        if (!project) {
          const binding = sessionId ? deps.sessionPageStore?.get(sessionId) : null;
          if (binding) {
            return {
              ok: true,
              project: null,
              source: 'session-binding',
              page: { pageId: binding.pageId, workspaceId: binding.canvasWorkspaceId },
            };
          }
          const fromUi = readUiContextWorkspaceId(deps.getActiveView, sessionId);
          if (fromUi) {
            return {
              ok: true,
              project: null,
              source: 'ui-context',
              page: { pageId: fromUi, workspaceId: fromUi },
            };
          }
          return errorBody('no-current-workspace', 'no project or bound creation page for this session');
        }
        const current = resolveCurrentPage(deps, project, sessionId);
        if (!current.page) {
          return errorBody('page-not-found', `project "${project.title}" has no creation pages`);
        }
        return {
          ok: true,
          project: { id: project.id, title: project.title },
          source: current.source,
          page: formatPageEntry(deps, current.page, current.page.canvasWorkspaceId, sessionId),
        };
      }

      if (action === 'switch') {
        if (!sessionId || !isValidSessionBindingId(sessionId)) {
          return errorBody('session-required', 'workflow_page switch requires a valid session context');
        }
        if (!pageIdArg && !workspaceIdArg) {
          return errorBody('invalid-args', 'switch requires page_id or workspace_id');
        }
        if (project) {
          const pages = project.pages || [];
          const targetPage = pageIdArg
            ? pages.find((p) => p.id === pageIdArg)
            : pages.find((p) => p.canvasWorkspaceId === workspaceIdArg);
          if (!targetPage) {
            if (workspaceIdArg && !pageIdArg) {
              return errorBody(
                'outside-project-boundary',
                `workspace "${workspaceIdArg}" does not belong to current project "${project.title}"`,
              );
            }
            return errorBody('page-not-found', `page "${pageIdArg || workspaceIdArg}" not found in project "${project.title}"`);
          }
          if (workspaceIdArg && targetPage.canvasWorkspaceId !== workspaceIdArg) {
            return errorBody(
              'outside-project-boundary',
              `workspace "${workspaceIdArg}" does not match page "${targetPage.id}"`,
            );
          }
          try {
            deps.store.get(targetPage.canvasWorkspaceId);
          } catch (err) {
            console.debug('[omnimux-workflow] provisioning missing canvas for page switch:', err instanceof Error ? err.message : String(err));
            deps.store.create(targetPage.title, targetPage.canvasWorkspaceId);
          }
          const binding = deps.sessionPageStore
            ? deps.sessionPageStore.set({
                sessionId,
                projectId: project.id,
                projectPath: project.path,
                pageId: targetPage.id,
                canvasWorkspaceId: targetPage.canvasWorkspaceId,
              })
            : null;
          emitPageChanged(deps, {
            sessionId,
            projectId: project.id,
            projectPath: project.path,
            pageId: targetPage.id,
            pageTitle: targetPage.title,
            canvasWorkspaceId: targetPage.canvasWorkspaceId,
            openCanvas,
            source: 'agent',
            updatedAt: binding?.updatedAt ?? new Date().toISOString(),
          });
          return {
            ok: true,
            action: 'switch',
            project: { id: project.id, title: project.title },
            page: formatPageEntry(deps, targetPage, targetPage.canvasWorkspaceId, sessionId),
            boundToSession: Boolean(binding),
          };
        }
        if (!workspaceIdArg) {
          return errorBody('no-current-workspace', 'no project found for this session; pass workspace_id to switch');
        }
        let wsSnapshot;
        try {
          wsSnapshot = deps.store.get(workspaceIdArg);
        } catch {
          return errorBody('workspace-not-found', `workspace ${workspaceIdArg} not found`);
        }
        const binding = deps.sessionPageStore
          ? deps.sessionPageStore.set({
              sessionId,
              projectId: null,
              projectPath: workspaceDir ?? null,
              pageId: pageIdArg || wsSnapshot.id,
              canvasWorkspaceId: wsSnapshot.id,
            })
          : null;
        emitPageChanged(deps, {
          sessionId,
          projectId: null,
          projectPath: workspaceDir ?? null,
          pageId: pageIdArg || wsSnapshot.id,
          pageTitle: wsSnapshot.name,
          canvasWorkspaceId: wsSnapshot.id,
          openCanvas,
          source: 'agent',
          updatedAt: binding?.updatedAt ?? new Date().toISOString(),
        });
        return {
          ok: true,
          action: 'switch',
          project: null,
          page: {
            pageId: pageIdArg || wsSnapshot.id,
            title: wsSnapshot.name,
            workspaceId: wsSnapshot.id,
            version: wsSnapshot.version,
            nodeCount: wsSnapshot.nodes.length,
            isCurrentSession: true,
            otherSessionIds: [],
            otherSessionCount: 0,
          },
          boundToSession: Boolean(binding),
        };
      }

      if (action === 'delete') {
        if (args.confirm !== true) {
          return errorBody('confirmation-required', 'workflow_page delete requires confirm: true');
        }
        if (!project || !deps.projectStore) {
          return errorBody('no-current-workspace', 'delete requires a project for this session');
        }
        const pages = project.pages || [];
        let targetPage = pageIdArg
          ? pages.find((p) => p.id === pageIdArg)
          : (workspaceIdArg ? pages.find((p) => p.canvasWorkspaceId === workspaceIdArg) : undefined);
        if (!pageIdArg && !workspaceIdArg) {
          targetPage = resolveCurrentPage(deps, project, sessionId).page ?? undefined;
        }
        if (!targetPage) {
          if (workspaceIdArg && !pageIdArg) {
            return errorBody(
              'outside-project-boundary',
              `workspace "${workspaceIdArg}" does not belong to current project "${project.title}"`,
            );
          }
          return errorBody('page-not-found', `page "${pageIdArg || workspaceIdArg || ''}" not found in project "${project.title}"`);
        }
        if (workspaceIdArg && targetPage.canvasWorkspaceId !== workspaceIdArg) {
          return errorBody(
            'outside-project-boundary',
            `workspace "${workspaceIdArg}" does not match page "${targetPage.id}"`,
          );
        }
        if (pages.length <= 1) {
          return errorBody('cannot-delete-last-page', '项目至少需要保留一个创作页');
        }
        let canvasSnapshot = null;
        try {
          canvasSnapshot = deps.store.get(targetPage.canvasWorkspaceId);
        } catch {
          canvasSnapshot = null;
        }
        const trash = deps.getAssetTrash?.();
        let trashedId: string | null = null;
        if (trash && typeof trash.moveToTrash === 'function') {
          try {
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
          } catch (err) {
            return errorBody('trash-failed', err instanceof Error ? err.message : String(err));
          }
        }
        const updated = deps.projectStore.removePage(project.id, targetPage.id);
        try {
          deps.store.removeFromProject(project.path, targetPage.canvasWorkspaceId);
        } catch (removeError) {
          console.debug('[omnimux-workflow] deleted page project canvas cleanup warning:', removeError instanceof Error ? removeError.message : String(removeError));
        }
        try {
          deps.store.remove(targetPage.canvasWorkspaceId);
        } catch (removeError) {
          console.debug('[omnimux-workflow] deleted page canvas cleanup warning:', removeError instanceof Error ? removeError.message : String(removeError));
        }
        deps.sessionPageStore?.removeByCanvasWorkspaceId(targetPage.canvasWorkspaceId);
        const nextPage = updated.pages.find((p) => p.id === updated.activePageId) ?? updated.pages[0] ?? null;
        if (sessionId && isValidSessionBindingId(sessionId) && nextPage && deps.sessionPageStore && !deps.sessionPageStore.get(sessionId)) {
          const binding = deps.sessionPageStore.set({
            sessionId,
            projectId: updated.id,
            projectPath: updated.path,
            pageId: nextPage.id,
            canvasWorkspaceId: nextPage.canvasWorkspaceId,
          });
          emitPageChanged(deps, {
            sessionId,
            projectId: updated.id,
            projectPath: updated.path,
            pageId: nextPage.id,
            pageTitle: nextPage.title,
            canvasWorkspaceId: nextPage.canvasWorkspaceId,
            openCanvas,
            source: 'agent',
            updatedAt: binding.updatedAt,
          });
        }
        return {
          ok: true,
          action: 'delete',
          trashedId,
          project: { id: updated.id, title: updated.title },
          deletedPage: {
            pageId: targetPage.id,
            title: targetPage.title,
            workspaceId: targetPage.canvasWorkspaceId,
          },
          nextPage: nextPage ? formatPageEntry(deps, nextPage, nextPage.canvasWorkspaceId, sessionId) : null,
        };
      }

      // action === 'rename'
      if (!titleArg) {
        return errorBody('invalid-args', 'rename requires title');
      }
      if (!project || !deps.projectStore) {
        return errorBody('no-current-workspace', 'rename requires a project for this session');
      }
      const pages = project.pages || [];
      let targetPage = pageIdArg
        ? pages.find((p) => p.id === pageIdArg)
        : (workspaceIdArg ? pages.find((p) => p.canvasWorkspaceId === workspaceIdArg) : undefined);
      if (!pageIdArg && !workspaceIdArg) {
        targetPage = resolveCurrentPage(deps, project, sessionId).page ?? undefined;
      }
      if (!targetPage) {
        if (workspaceIdArg && !pageIdArg) {
          return errorBody(
            'outside-project-boundary',
            `workspace "${workspaceIdArg}" does not belong to current project "${project.title}"`,
          );
        }
        return errorBody('page-not-found', `page "${pageIdArg || workspaceIdArg || ''}" not found in project "${project.title}"`);
      }
      if (workspaceIdArg && targetPage.canvasWorkspaceId !== workspaceIdArg) {
        return errorBody(
          'outside-project-boundary',
          `workspace "${workspaceIdArg}" does not match page "${targetPage.id}"`,
        );
      }
      try {
        const updated = deps.projectStore.renamePage(project.id, targetPage.id, titleArg);
        const renamed = updated.pages?.find((p) => p.id === targetPage!.id) ?? targetPage;
        const current = resolveCurrentPage(deps, updated, sessionId);
        return {
          ok: true,
          action: 'rename',
          project: { id: updated.id, title: updated.title },
          page: formatPageEntry(deps, renamed, current.page?.canvasWorkspaceId, sessionId),
        };
      } catch (err) {
        return errorBody('invalid-args', err instanceof Error ? err.message : String(err));
      }
    },
  };
}
