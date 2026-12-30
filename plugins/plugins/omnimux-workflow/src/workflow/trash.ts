/**
 * AssetTrash seam adapter for omnimux-workflow.
 *
 * Registers domain restorers for `creation_page` and `project` via the Hub
 * `assetTrash` seam (never importing Hub internals across plugin boundaries).
 */
import { copyFile, lstat, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { CanvasWorkspaceSnapshot } from '../shared/canvasTypes.ts';
import type { ProjectRecord, ProjectStore } from '../projects/ProjectStore.ts';
import { assertProjectWriteSafe, resolveProjectPaths } from '../projects/paths.ts';
import type { ProjectPage } from '../projects/schema.ts';
import type { WorkspaceStore } from './workspace/WorkspaceStore.ts';

export interface AssetTrashMoveInput {
  kind: 'creation_page' | 'project' | 'local_asset' | 'product' | 'inspiration' | 'published_app';
  sourcePlugin?: string;
  originalId?: string;
  title: string;
  subtitle?: string;
  category?: string;
  previewSourcePath?: string;
  previewDataUrl?: string;
  stagedSourceDir?: string;
  stagedFiles?: Array<{ sourcePath: string; relPath?: string }>;
  trustedRoot?: string;
  payload?: Record<string, unknown>;
}

export interface AssetTrashRecord {
  id: string;
  kind: string;
  originalId?: string;
  title?: string;
  payload?: Record<string, unknown>;
}

export interface AssetTrashRestorer {
  restore?: (record: AssetTrashRecord, ctx: { stagedDir: string | null }) => Promise<unknown> | unknown;
  onPurge?: (record: AssetTrashRecord, ctx: { stagedDir: string | null }) => Promise<void> | void;
}

export interface AssetTrashLike {
  registerRestorer?: (kind: string, handler: AssetTrashRestorer) => () => void;
  moveToTrash: (input: AssetTrashMoveInput) => Promise<{ item: { id: string } }>;
  getSettings?: () => Promise<{ settings: { retentionDays: number } }>;
}

export interface CreationPageTrashPayload {
  projectId: string;
  projectPath: string;
  page: ProjectPage;
  canvasSnapshot: CanvasWorkspaceSnapshot | null;
}

export interface ProjectTrashPayload {
  record: ProjectRecord;
  wasExternal: boolean;
  wasPurge: boolean;
  canvases: CanvasWorkspaceSnapshot[];
}

export function registerWorkflowTrashRestorers(deps: {
  assetTrash: AssetTrashLike;
  projectStore: ProjectStore;
  store: WorkspaceStore;
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
}): () => void {
  const { assetTrash, projectStore, store, emitHubEvent } = deps;
  if (typeof assetTrash.registerRestorer !== 'function') return () => {};

  const disposers: Array<() => void> = [];

  disposers.push(
    assetTrash.registerRestorer('creation_page', {
      async restore(record) {
        const payload = (record.payload ?? {}) as Partial<CreationPageTrashPayload>;
        const page = payload.page;
        if (!page || typeof page.id !== 'string' || typeof page.canvasWorkspaceId !== 'string') {
          throw new Error('创作页垃圾箱数据损坏，无法还原');
        }
        let project: ProjectRecord | null = null;
        if (typeof payload.projectId === 'string' && payload.projectId.trim()) {
          try {
            project = projectStore.get(payload.projectId);
          } catch {
            project = null;
          }
        }
        if (!project && typeof payload.projectPath === 'string' && payload.projectPath.trim()) {
          project = projectStore.findByRoot(payload.projectPath);
        }
        if (!project) {
          throw new Error('所属项目已不存在，请先还原该项目后再还原此创作页');
        }

        const existedBefore = store.existsInProject(project.path, page.canvasWorkspaceId);
        if (payload.canvasSnapshot) {
          store.restoreSnapshot(payload.canvasSnapshot, { projectRoot: project.path });
        } else if (!existedBefore) {
          store.create(page.title, page.canvasWorkspaceId);
        }

        let restoredProject: ProjectRecord;
        try {
          restoredProject = projectStore.restorePage(project.id, page);
        } catch (err) {
          if (!existedBefore) {
            try {
              if (payload.canvasSnapshot) {
                store.removeFromProject(project.path, page.canvasWorkspaceId);
              } else {
                store.remove(page.canvasWorkspaceId);
              }
            } catch (rollbackError) {
              console.debug('[omnimux-workflow] restore rollback canvas cleanup warning:', rollbackError instanceof Error ? rollbackError.message : String(rollbackError));
            }
          }
          throw err;
        }

        emitHubEvent?.({
          type: 'omnimux:workflow:project-pages-changed',
          payload: {
            projectId: restoredProject.id,
            pageId: page.id,
            canvasWorkspaceId: page.canvasWorkspaceId,
            op: 'restore',
          },
        });
        return {
          projectId: restoredProject.id,
          pageId: page.id,
          canvasWorkspaceId: page.canvasWorkspaceId,
        };
      },
    }),
  );

  disposers.push(
    assetTrash.registerRestorer('project', {
      async restore(record, ctx) {
        const payload = (record.payload ?? {}) as Partial<ProjectTrashPayload>;
        const projRecord = payload.record;
        if (!projRecord || typeof projRecord.id !== 'string' || typeof projRecord.path !== 'string') {
          throw new Error('项目垃圾箱数据损坏，无法还原');
        }
        const restored = projectStore.restoreProject({
          record: projRecord,
          wasExternal: Boolean(payload.wasExternal),
        });
        if (Array.isArray(payload.canvases)) {
          for (const snapshot of payload.canvases) {
            if (!snapshot || typeof snapshot.id !== 'string') continue;
            // Disbanded (wasPurge: false) projects keep canvases on disk; never overwrite newer edits.
            if (payload.wasPurge || !store.existsInProject(restored.path, snapshot.id)) {
              store.restoreSnapshot(snapshot, { projectRoot: restored.path });
            }
          }
        }
        if (ctx?.stagedDir) {
          const stagedAssetsFile = resolve(ctx.stagedDir, 'files', 'assets.json');
          const stagedBase = resolve(ctx.stagedDir);
          if (stagedAssetsFile.startsWith(stagedBase + '/') || stagedAssetsFile.startsWith(stagedBase + '\\')) {
            let exists = false;
            try {
              const st = await lstat(stagedAssetsFile);
              exists = st.isFile() && !st.isSymbolicLink();
            } catch {
              exists = false;
            }
            if (exists) {
              const destAssetsFile = resolveProjectPaths(restored.path).assetsFile;
              assertProjectWriteSafe(destAssetsFile, restored.path);
              await mkdir(dirname(destAssetsFile), { recursive: true });
              await copyFile(stagedAssetsFile, destAssetsFile);
            }
          }
        }
        emitHubEvent?.({
          type: 'omnimux:workflow:projects-changed',
          payload: {
            projectId: restored.id,
            op: 'restore',
          },
        });
        return { projectId: restored.id, path: restored.path };
      },
    }),
  );

  return () => {
    for (const dispose of disposers) dispose();
  };
}
