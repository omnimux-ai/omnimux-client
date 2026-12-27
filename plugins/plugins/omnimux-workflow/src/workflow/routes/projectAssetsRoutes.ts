/**
 * Project-private assets.json REST (GET/PUT + mkdir/ingest).
 * `POST .../assets/index` forwards to ingest (physical copy).
 * Mounted after workspace CRUD and before execution routes so
 * `/workspaces/:id/assets` is not swallowed by `/workspaces/:id`.
 */
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { projectFileRevisionDigest } from '../../shared/localMedia.ts';
import { readMediaContentDigest, type ResolveCanvasProject, type ResolveProjectMedia } from '../../projects/mediaRevision.ts';
import { assertLocalWrite, jsonBodyProblem } from '../../http/helpers.ts';
import { audioFileAction, AudioFileActionError, type AudioFileActionDeps } from '../audioFileAction.ts';
import type {
  IngestProjectAssetsPayload,
  InstantiateProjectAssetsPayload,
  MkdirProjectAssetsPayload,
  PromoteProjectAssetsPayload,
  SaveProjectAssetsPayload,
} from '../../shared/projectAssets.ts';
import type { ProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { notFound, type RouteTry, type WorkflowDispatchRequest } from './dispatch.ts';

export function createProjectAssetsRoutes(
  store: ProjectAssetsStore,
  audioDeps: AudioFileActionDeps = {},
  prepareImport?: (workspaceId: string) => Promise<void>,
  media?: { resolveFile: ResolveProjectMedia; resolveProject: ResolveCanvasProject },
): { tryHandle: RouteTry } {
  const assetsRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets$`);
  const mkdirRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets/mkdir$`);
  const ingestRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets/ingest$`);
  const indexRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets/index$`);
  const instantiateRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets/instantiate$`);
  const promoteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/assets/promote$`);
  const fileRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/file$`);
  const aliasFilePath = `${WORKFLOW_ROUTE_PREFIX}/api/project-file`;
  const audioActionRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/audio-file-action$`);

  const tryHandle: RouteTry = async (method, path, req: WorkflowDispatchRequest) => {
    const audioActionMatch = audioActionRe.exec(path);
    if (audioActionMatch) {
      if (method !== 'POST') return notFound();
      try { assertLocalWrite(req); } catch {
        return { status: 403, body: { error: 'not-local' } };
      }
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      try {
        await audioFileAction(store, decodeURIComponent(audioActionMatch[1] ?? ''), req.body as { action?: unknown; relativePath?: unknown }, audioDeps);
        return { status: 200, body: { ok: true } };
      } catch (error) {
        if (error instanceof AudioFileActionError) return { status: error.status, body: { error: error.code } };
        throw error;
      }
    }

    const mkdirMatch = mkdirRe.exec(path);
    if (mkdirMatch) {
      if (method !== 'POST') return notFound();
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = req.body as MkdirProjectAssetsPayload;
      const assets = store.mkdir(mkdirMatch[1] ?? '', body);
      return { status: 200, body: { assets } };
    }

    const ingestMatch = ingestRe.exec(path) ?? indexRe.exec(path);
    if (ingestMatch) {
      if (method !== 'POST') return notFound();
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = req.body as IngestProjectAssetsPayload;
      if (!Array.isArray(body.paths) || body.paths.some(path => typeof path !== 'string')) {
        return { status: 400, body: { error: 'invalid-json' } };
      }
      const selected = await req.importSelection?.prepare(body.paths);
      await prepareImport?.(ingestMatch[1] ?? '');
      const wsId = ingestMatch[1] ?? '';
      const verified = selected && { selected, signal: req.signal };
      if (typeof store.ingestDetailed === 'function') {
        const result = await store.ingestDetailed(wsId, body, verified);
        return { status: 200, body: { assets: result.assets, ingested: result.ingested } };
      }
      const assets = await store.ingest(wsId, body, verified);
      return { status: 200, body: { assets } };
    }

    const instantiateMatch = instantiateRe.exec(path);
    if (instantiateMatch) {
      if (method !== 'POST') return notFound();
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = req.body as InstantiateProjectAssetsPayload;
      if (typeof body.globalSubjectId !== 'string' || !body.globalSubjectId.trim()) {
        return { status: 400, body: { error: 'invalid-id', message: '请选择要加入的主体' } };
      }
      if (body.fileIds !== undefined && (!Array.isArray(body.fileIds) || body.fileIds.length === 0
        || body.fileIds.some((id) => typeof id !== 'string' || !id.trim()))) {
        return { status: 400, body: { error: 'invalid-id', message: '请选择要加入的素材文件' } };
      }
      await prepareImport?.(instantiateMatch[1] ?? '');
      const assets = await store.instantiate(instantiateMatch[1] ?? '', body);
      return { status: 200, body: { assets } };
    }

    const promoteMatch = promoteRe.exec(path);
    if (promoteMatch) {
      if (method !== 'POST') return notFound();
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = req.body as PromoteProjectAssetsPayload;
      const promoted = await store.promote(promoteMatch[1] ?? '', body);
      return { status: 200, body: promoted };
    }

    if (method === 'GET' && (fileRe.test(path) || path === aliasFilePath)) {
      const url = new URL(req.url, 'http://127.0.0.1');
      const fromPath = fileRe.exec(path)?.[1];
      const workspaceId = fromPath || url.searchParams.get('workspace') || '';
      const rel = url.searchParams.get('rel') || '';
      const revisions = url.searchParams.getAll('rev');
      const verify = revisions.some(revision => revision.startsWith('sha256:'));
      const digest = projectFileRevisionDigest(url.searchParams.get('rev'));
      if (verify && (!digest || revisions.length !== 1 || url.searchParams.getAll('rel').length !== 1)) {
        return { status: 400, body: { error: 'invalid-media-revision' } };
      }
      const target = media ? await media.resolveFile(workspaceId, rel, media.resolveProject, req.signal) : undefined;
      const file = target?.file ?? store.resolveProjectFile(workspaceId, rel);
      if (digest && !req.streamFiles && digest !== await readMediaContentDigest(file, req.signal, target?.info).catch(() => undefined)) {
        return { status: 409, body: { error: 'media-version-mismatch' } };
      }
      return { status: 200, file, ...(target ? { name: target.name, canonical: true } : {}), ...(digest ? { mediaDigest: digest } : {}) };
    }

    const assetsMatch = assetsRe.exec(path);
    if (assetsMatch) {
      const id = assetsMatch[1] ?? '';
      if (method === 'GET') {
        return { status: 200, body: { assets: store.get(id) } };
      }
      if (method === 'PUT') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const payload = req.body as SaveProjectAssetsPayload;
        if (typeof payload.expectedRev !== 'number') {
          return {
            status: 400,
            body: { error: 'version-required', message: 'expectedRev is required for saves' },
          };
        }
        const assets = store.save(id, payload);
        return { status: 200, body: { assets } };
      }
      return notFound();
    }

    return null;
  };

  return { tryHandle };
}
