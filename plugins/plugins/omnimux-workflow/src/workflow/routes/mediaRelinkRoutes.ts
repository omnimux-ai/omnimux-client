/**
 * Authenticated workspace self-healing media relink route (Issue #711).
 *
 * POST /omnimux-workflow/api/workspaces/:id/media/relink
 * Enforces strict same-origin guards, body field allowlists, and server-derived project containment.
 */
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import type { MaterialType } from '../../shared/canvasTypes.ts';
import type { WorkspaceMediaRelinkTarget } from '../../shared/localMedia.ts';
import { assertLocalWrite, jsonBodyProblem } from '../../http/helpers.ts';
import { MAX_RELINK_TARGETS, type createMediaRelinkService } from '../media/mediaRelinkService.ts';
import { notFound, type RouteTry, type WorkflowDispatchRequest } from './dispatch.ts';

const ALLOWED_BODY_KEYS = new Set(['targets', 'apply', 'expectedVersion']);
const ALLOWED_TARGET_KEYS = new Set([
  'nodeId',
  'relPath',
  'relativePath',
  'sha256',
  'assetId',
  'sizeBytes',
  'originalName',
  'materialType',
]);
const ALLOWED_MATERIAL_TYPES = new Set<MaterialType>(['text', 'image', 'video', 'audio', 'document']);

function isCrossSite(req: WorkflowDispatchRequest): boolean {
  const site = String(req.secFetchSite || '').trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') return true;
  try {
    assertLocalWrite(req);
    return false;
  } catch {
    return true;
  }
}

function invalidArgs(message: string) {
  return { status: 400, body: { error: 'invalid-args', message } };
}

export function createMediaRelinkRoutes(
  service: ReturnType<typeof createMediaRelinkService>,
): { tryHandle: RouteTry } {
  const relinkRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/media/relink$`);

  const tryHandle: RouteTry = async (method, path, req: WorkflowDispatchRequest) => {
    const match = relinkRe.exec(path);
    if (!match) return null;
    if (method !== 'POST') return notFound();

    if (isCrossSite(req)) {
      return { status: 403, body: { error: 'not-local', message: 'cross-origin media relink refused' } };
    }

    let workspaceId: string;
    try {
      workspaceId = decodeURIComponent(match[1] ?? '');
    } catch {
      return { status: 400, body: { error: 'invalid-id', message: 'invalid workspace id' } };
    }

    if (req.body !== undefined) {
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
    }

    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return { status: 400, body: { error: 'invalid-json', message: 'request body must be an object' } };
    }
    for (const key of Object.keys(rawBody)) {
      if (!ALLOWED_BODY_KEYS.has(key)) {
        return invalidArgs(`unsupported field "${key}" in media relink request`);
      }
    }

    if (rawBody.apply !== undefined && typeof rawBody.apply !== 'boolean') {
      return invalidArgs('apply must be a boolean');
    }
    if (
      rawBody.expectedVersion !== undefined
      && (typeof rawBody.expectedVersion !== 'number'
        || !Number.isSafeInteger(rawBody.expectedVersion)
        || rawBody.expectedVersion < 0)
    ) {
      return invalidArgs('expectedVersion must be a non-negative integer');
    }

    let targets: WorkspaceMediaRelinkTarget[] | undefined;
    if (rawBody.targets !== undefined) {
      if (!Array.isArray(rawBody.targets)) {
        return invalidArgs('targets must be an array');
      }
      if (rawBody.targets.length > MAX_RELINK_TARGETS) {
        return invalidArgs(`targets exceeds maximum of ${String(MAX_RELINK_TARGETS)}`);
      }
      targets = [];
      for (const entry of rawBody.targets) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return invalidArgs('each target must be an object');
        }
        const rec = entry as Record<string, unknown>;
        for (const key of Object.keys(rec)) {
          if (!ALLOWED_TARGET_KEYS.has(key)) {
            return invalidArgs(`unsupported target field "${key}"`);
          }
        }
        if (typeof rec.nodeId !== 'string' || !rec.nodeId.trim()) {
          return invalidArgs('target.nodeId must be a non-empty string');
        }
        for (const stringField of ['relPath', 'relativePath', 'sha256', 'assetId', 'originalName'] as const) {
          const val = new Map(Object.entries(rec)).get(stringField);
          if (val !== undefined && typeof val !== 'string') {
            return invalidArgs(`target.${stringField} must be a string`);
          }
        }
        if (rec.materialType !== undefined) {
          if (typeof rec.materialType !== 'string' || !ALLOWED_MATERIAL_TYPES.has(rec.materialType as MaterialType)) {
            return invalidArgs('target.materialType is invalid');
          }
        }
        if (
          rec.sizeBytes !== undefined
          && (typeof rec.sizeBytes !== 'number' || !Number.isFinite(rec.sizeBytes) || rec.sizeBytes < 0)
        ) {
          return invalidArgs('target.sizeBytes must be a non-negative number');
        }
        targets.push(rec as unknown as WorkspaceMediaRelinkTarget);
      }
    }

    const result = await service.relinkWorkspaceMedia(workspaceId, {
      ...(targets !== undefined ? { targets } : {}),
      ...(rawBody.apply !== undefined ? { apply: rawBody.apply as boolean } : {}),
      ...(rawBody.expectedVersion !== undefined ? { expectedVersion: rawBody.expectedVersion as number } : {}),
      signal: req.signal,
    });
    return { status: 200, body: result };
  };

  return { tryHandle };
}
