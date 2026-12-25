/**
 * POST /omnimux-workflow/api/workspaces/:id/node-file-reveal
 * Legacy alias /dsh-workflow/* is normalized by canvasRoutes.ts dispatcher.
 */
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite, jsonBodyProblem } from '../../http/helpers.ts';
import {
  NodeFileRevealError,
  revealNodeFile,
  type NodeFileRevealDeps,
  type NodeFileRevealRequest,
} from '../revealNodeFile.ts';
import type { ProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { notFound, type RouteTry, type WorkflowDispatchRequest } from './dispatch.ts';

function assertStrictSameOrigin(req: WorkflowDispatchRequest): void {
  try {
    assertLocalWrite(req);
    if (!req.host || (!req.origin && !req.referer)) {
      throw new Error('missing origin or host');
    }
    const target = new URL(`${req.secure ? 'https' : 'http'}://${req.host}`);
    if (target.username || target.password || target.host !== req.host) {
      throw new Error('invalid host');
    }
    for (const value of [req.origin, req.referer]) {
      if (!value) continue;
      const source = new URL(value);
      if (source.username || source.password || source.origin !== target.origin) {
        throw new Error('origin mismatch');
      }
    }
  } catch {
    throw new NodeFileRevealError('not-local', 403, 'cross-origin file reveal refused');
  }
}

export function createNodeFileRevealRoutes(
  store: Pick<WorkspaceStore, 'get' | 'resolveProjectRoot' | 'workspacesDir'>,
  assetsStore: Pick<ProjectAssetsStore, 'resolveProjectFile'> | undefined,
  deps: NodeFileRevealDeps = {},
): { tryHandle: RouteTry } {
  const revealRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/node-file-reveal$`);

  const tryHandle: RouteTry = async (method, path, req: WorkflowDispatchRequest) => {
    const match = revealRe.exec(path);
    if (!match) return null;
    if (method !== 'POST') return notFound();
    try {
      assertStrictSameOrigin(req);
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      await revealNodeFile(
        store,
        assetsStore,
        decodeURIComponent(match[1] ?? ''),
        (req.body ?? {}) as NodeFileRevealRequest,
        deps,
      );
      return { status: 200, body: { ok: true } };
    } catch (error) {
      if (error instanceof NodeFileRevealError) {
        return { status: error.status, body: { error: error.code } };
      }
      throw error;
    }
  };

  return { tryHandle };
}
