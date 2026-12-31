/**
 * Workflow HTTP routes mounted on the official webServer seat.
 *
 * Prefix: /omnimux-workflow/* (canonical, M2+) with the M1 /dsh-workflow/*
 * prefix kept as a legacy alias — both prefixes dispatch into the same
 * handler, so existing sessions/bookmarks keep working without a redirect.
 *
 * Route groups live under `./groups/*.ts`; this file keeps the public
 * assembly, auth/local-write boundary, raw-bytes ordering, and HTTP adapter.
 */
import { createGenerationPreferencesRoutes } from './generationPreferencesRoutes';
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { serveFile, serveIslandBundle } from './serveFile';
import {
  LEGACY_WORKFLOW_ROUTE_PREFIX,
  WORKFLOW_ROUTE_PREFIX,
} from '../../shared/api';
import {
  MAX_JSON_BODY_BYTES,
  sendJson,
  JsonBodyLimitError,
  readJsonBody,
  assertLocalWrite,
  header,
  messageOf,
} from '../../http/helpers';
import { WorkflowStoreError } from '../workspace/WorkspaceStore';
import { ProjectPathError } from '../../projects/paths';
import { createSSEPublisher } from '../execution/ExecutionSSE';
import { createWorkspaceSSEPublisher } from '../workspace/WorkspaceSSE.ts';
import { createMediaRevision, createListMediaRevision, createProjectMediaResolver, type ResolveCanvasProject } from '../../projects/mediaRevision.ts';
import { createProjectDispatcher } from '../../projects/routes';
import type {
  DispatchResult,
  WorkflowDispatcherDeps,
  WorkflowDispatchRequest,
} from './dispatch';
import { resolvePluginRoot } from './pluginRoot';
import { createStaticRoutes } from './staticRoutes';
import { createAppExecutionRoutes } from './appRoutes.ts';
import { createProjectMediaPersister } from '../ingest/persistProjectMedia.ts';
import { createAudioBytesRoutes, assertAudioRequestOrigin } from './audioBytesRoutes.ts';
import { createMediaBytesRoutes } from './mediaBytesRoutes.ts';
import { createWorkflowImportSelection, type WorkflowImportScope } from '../library/importSelection.ts';
import { createLibraryServiceClient } from '../library/libraryService';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore';
import { createProjectStore } from '../../projects/ProjectStore';
import { ensureLibraryRoot } from '../../projects/library';
import { createSpeechToTextRoutes } from './speechToTextRoutes';
import { createComfyBackendRoutes } from '../comfyBackend/routes.ts';
import { DirectorHostError } from '../director/directorHost.ts';
import { createDirectorBytesRoutes } from './directorBytesRoutes.ts';
import { DIRECTOR_DOCUMENT_LIMIT } from '../../shared/directorSchema.ts';
import { createVideoToolRouteGroup } from './groups/videoToolRoutes.ts';
import { createDirectorRouteGroup } from './groups/directorRouteGroup.ts';
import { createWorkspaceAssetRouteGroup } from './groups/workspaceAssetRoutes.ts';

export {
  MAX_JSON_BODY_BYTES,
  sendJson,
  JsonBodyLimitError,
  readJsonBody,
  assertLocalWrite,
};
export type {
  WorkflowDispatcherDeps,
  WorkflowDispatchRequest,
  DispatchResult,
};

const STATUS_BY_CODE: Record<string, number> = {
  'invalid-json': 400,
  'invalid-args': 400,
  'invalid-id': 400,
  'invalid-snapshot': 400,
  'name-required': 400,
  'name-too-long': 400,
  'body-too-large': 413,
  'version_conflict': 409,
  'operation_id_conflict': 409,
  'entity_conflict': 409,
  'mutation-rejected': 400,
  'history-not-found': 404,
  'workspace-not-found': 404,
  'cannot-delete-last-page': 400,
  'project-root-missing': 404,
  'not-found': 404,
  'not-local': 403,
  'path-denied': 400,
  'internal': 500,
  'picker-unsupported': 501,
  'picker-failed': 500,
  'picker-invalid-kind': 400,
  'picker-unavailable': 503,
  'unsupported-media': 415,
  'invalid-path': 400,
  'not-a-file': 400,
  'blob-url-forbidden': 400,
  'name-conflict': 409,
  'name-invalid': 400,
  'version-required': 400,
  'project-required': 400,
  'disk-space-insufficient': 413,
  'subject-has-no-files': 400,
};

const PLUGIN_ROOT = resolvePluginRoot();

export function createWorkflowDispatcher(deps: WorkflowDispatcherDeps) {
  const { store, gateway, mediaDir, executionManager, picker, templates, libraryRoot } = deps;

  const projectStore = deps.projectStore
    ?? createProjectStore({ libraryRoot: libraryRoot ?? ensureLibraryRoot() });
  const staticRoutes = createStaticRoutes({ pluginRoot: PLUGIN_ROOT, gateway });
  const preferenceRoutes = deps.generationPreferences ? createGenerationPreferencesRoutes(deps.generationPreferences, gateway) : null;
  const libraryHttp = createLibraryServiceClient(() => deps.getSeam?.('assetLibrary'));
  const resolveAssetsRoot = deps.resolveAssetsRoot ?? ((workspaceId: string) => projectStore.findByCanvasWorkspaceId(workspaceId));
  const assetsStore = deps.assetsStore ?? deps.builtInAssetsStore ?? createProjectAssetsStore({
    workspacesDir: store.workspacesDir,
    resolveProjectRoot: resolveAssetsRoot,
    fetchLibraryDetail: libraryHttp.fetchLibraryDetail,
    promoteToLibrary: libraryHttp.promoteToLibrary,
  });
  const allowFreeCanvas = Boolean(deps.builtInAssetsStore);
  const readRootOverride = allowFreeCanvas ? undefined : deps.resolveAssetsRoot;
  const resolveProject: ResolveCanvasProject = async (id, signal) => {
    const owner = await projectStore.findCanvasProjectForRead(id, signal);
    signal?.throwIfAborted();
    return readRootOverride ? projectStore.withCanvasProject(id, owner, () => readRootOverride(id)?.path) : owner?.path;
  };
  const media = deps.assetsStore ? undefined : {
    resolveFile: createProjectMediaResolver(store.workspacesDir, { allowFreeCanvas }), resolveProject,
  };
  const projectDispatcher = createProjectDispatcher({
    libraryRoot,
    projectStore,
    sessionPageStore: deps.sessionPageStore,
    emitHubEvent: deps.emitHubEvent,
    getAssetTrash: deps.getAssetTrash,
    workspaceStore: store,
    resolveAssetsRoot: readRootOverride,
    mediaRevision: createMediaRevision(mediaDir, (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath)),
    listMediaRevision: media && createListMediaRevision(mediaDir, media.resolveFile),
    resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
  });
  const appExecutionRoutes = createAppExecutionRoutes({ headlessSeam: deps.headlessSeam });
  const speechToTextRoutes = createSpeechToTextRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
  });
  const persistProjectMedia = createProjectMediaPersister({
    resolveProjectRoot: resolveAssetsRoot,
    assetsStore,
  });
  const videoToolRouteGroup = createVideoToolRouteGroup({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    fetcher: deps.fetcher,
    assetsStore,
    persistProjectMedia,
  });
  const comfyBackendRoutes = deps.comfyBackend
    ? createComfyBackendRoutes(deps.comfyBackend)
    : { tryHandle: async () => null };
  const directorRouteGroup = createDirectorRouteGroup({
    store,
    assetsStore,
    getSeam: deps.getSeam,
    directorOperations: deps.directorOperations,
  });
  const workspaceAssetRouteGroup = createWorkspaceAssetRouteGroup({
    store,
    projectStore,
    sessionPageStore: deps.sessionPageStore,
    emitHubEvent: deps.emitHubEvent,
    getAssetTrash: deps.getAssetTrash,
    assetsStore,
    mediaDir,
    gateway,
    executionManager,
    picker,
    templates,
    getSeam: deps.getSeam,
    resolveAssetsRoot,
    ensureProjectRoot: async (workspaceId) => {
      const snapshot = store.get(workspaceId);
      // Legacy fixture compatibility: when no user-level free resolver is wired,
      // asset writes still need a project root, so seed the owning project once.
      if (!deps.resolveAssetsRoot && !projectStore.findByCanvasWorkspaceId(workspaceId)) {
        projectStore.create(snapshot.name, { canvasWorkspaceIds: [workspaceId] });
      }
    },
    media,
    tryCapabilities: (method, path, req) => staticRoutes.tryCapabilities(method, path, req),
  });

  /**
   * Legacy M1 prefix compatibility: /dsh-workflow/* is rewritten (in-memory,
   * no redirect) to the canonical /omnimux-workflow/* before routing, so old
   * sessions and bookmarks keep working.
   */
  function normalizePath(path: string): string {
    if (path === LEGACY_WORKFLOW_ROUTE_PREFIX) return WORKFLOW_ROUTE_PREFIX;
    if (path.startsWith(`${LEGACY_WORKFLOW_ROUTE_PREFIX}/`)) {
      return WORKFLOW_ROUTE_PREFIX + path.slice(LEGACY_WORKFLOW_ROUTE_PREFIX.length);
    }
    return path;
  }

  async function dispatch(req: WorkflowDispatchRequest): Promise<DispatchResult> {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();
      const path = normalizePath(decodeURIComponent(url.pathname));

      // ---- project shell routes (Phase 0): delegate to the project dispatcher ----
      if (projectDispatcher.owns(path)) {
        return projectDispatcher.dispatch(req);
      }

      const fromAppExecution = await appExecutionRoutes.tryHandle(method, path, req);
      if (fromAppExecution) return fromAppExecution;

      const fromSpeechToText = await speechToTextRoutes.tryHandle(method, path, req);
      if (fromSpeechToText) return fromSpeechToText;

      const fromVideoTools = await videoToolRouteGroup.tryHandle(method, path, req);
      if (fromVideoTools) return fromVideoTools;

      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        try {
          assertLocalWrite(req);
        } catch {
          return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } };
        }
      }

      // Match order matches the original monolith: bundle/manifest,
      // comfy backend, preferences, director, workspaces/assets/execution/media.
      const fromBundle = await Promise.resolve(staticRoutes.tryBundle(method, path, req));
      if (fromBundle) return fromBundle;
      // ComfyUI 托管后端（Issue #3690 M2a）：写请求已过上面的本地来源校验。
      const fromComfyBackend = await comfyBackendRoutes.tryHandle(method, path, req);
      if (fromComfyBackend) return fromComfyBackend;
      const fromPreferences = await preferenceRoutes?.tryHandle(method, path, req);
      if (fromPreferences) return fromPreferences;
      const fromDirector = await directorRouteGroup.tryHandle(method, path, req);
      if (fromDirector) return fromDirector;
      const fromWorkspaceAssets = await workspaceAssetRouteGroup.tryHandle(method, path, req);
      if (fromWorkspaceAssets) return fromWorkspaceAssets;

      return { status: 404, body: { error: 'not-found', message: 'unknown route' } };
    } catch (error) {
      if (error instanceof DirectorHostError) {
        const status = error.code === 'version_conflict' || error.code === 'director-request-conflict' || error.code === 'director-observer-busy' ? 409 : error.code.includes('unavailable') ? 503 : error.code.includes('not-found') ? 404 : 400;
        return { status, body: { error: error.code } };
      }
      if (error instanceof WorkflowStoreError) {
        const conflict = error.code === 'version_conflict';
        // M2 QA fix #5: the server version comes from the error object's
        // `current` field — no message-string regex parsing.
        return {
          status: STATUS_BY_CODE[error.code] ?? 400,
          body: {
            error: error.code,
            message: error.message,
            ...(conflict && error.current !== undefined ? { current: error.current } : {}),
            ...(error.details ? { details: error.details } : {}),
          },
        };
      }
      if (error instanceof ProjectPathError) {
        return {
          status: STATUS_BY_CODE[error.code] ?? 400,
          body: { error: error.code, message: error.message },
        };
      }
      return { status: 500, body: { error: 'internal', message: messageOf(error) } };
    }
  }

  const audioRoutes = createAudioBytesRoutes(assetsStore, () => deps.getSeam?.('connection'));
  const mediaBytesRoutes = createMediaBytesRoutes(assetsStore, () => deps.getSeam?.('connection'));
  const directorBytes = createDirectorBytesRoutes({ store, assetsStore, getSeam: deps.getSeam });
  const authorizeHostRequest = (request: IncomingMessage, peer?: unknown): number | undefined => {
    // When WebServer enforces route-level auth (DSH 0.2.3+), the admitted Peer is passed directly.
    if (peer !== undefined && peer !== null && typeof peer === 'object') {
      return (peer as { signal?: { aborted?: boolean } }).signal?.aborted === true ? 401 : undefined;
    }
    const connection = deps.getSeam?.('connection') as { requestRejection?: (request: IncomingMessage) => number | undefined } | undefined;
    return typeof connection?.requestRejection === 'function' ? connection.requestRejection(request) : 503;
  };
  const publicIdentitySnapshot = () => {
    const identity = deps.getSeam?.('identity') as { getSnapshot?: () => import('../director/directorSession.ts').DirectorPublicIdentityStatus } | undefined;
    return typeof identity?.getSnapshot === 'function' ? identity.getSnapshot() : null;
  };
  const directorSession = (request: IncomingMessage) => deps.directorSessionFactory?.fromAuthenticatedRequest({ authenticated: true, rawCookie: header(request, 'cookie') || '', publicIdentityStatus: publicIdentitySnapshot() });
  const directorSessionCurrent = (session: import('../director/directorSession.ts').DirectorSessionContext, request: IncomingMessage) => {
    if (deps.directorSessionFactory?.isCurrent(session) !== true) return false;
    const refreshed = directorSession(request);
    return refreshed?.epoch === session.epoch && deps.directorSessionFactory.isCurrent(session);
  };
  const accountCatalogScoped = () => Boolean((deps.getSeam?.('modelCatalog') as { isAccountScoped?: () => boolean } | undefined)?.isAccountScoped?.());
  const importSelection = (scope: WorkflowImportScope) => createWorkflowImportSelection(
    () => deps.getSeam?.('assetImportSources'), scope,
  );
  return { dispatch, importSelection, versionedBundle: staticRoutes.versionedBundle, authorizeHostRequest, accountCatalogScoped, directorSession, directorSessionCurrent, handleAudioRequest: audioRoutes.handle, handleMediaBytesRequest: mediaBytesRoutes.handle, handleDirectorRequest: directorBytes.handle };
}

/**
 * Mount the /omnimux-workflow prefix (plus the legacy /dsh-workflow alias)
 * on the official webServer seat. JSON results go through sendJson; file
 * results stream from disk.
 */
export function registerWorkflowRoutes(
  webServer: {
    takeSelectedFiles?: (req: IncomingMessage, paths: string[]) => ReturnType<NonNullable<WorkflowImportScope['takeSelectedFiles']>>;
    register: (route: {
      kind: string;
      path: string;
      auth?: 'required' | 'anonymous';
      handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>;
    }) => () => void;
  },
  dispatcher: ReturnType<typeof createWorkflowDispatcher>,
): () => void {
  const makeHandler = () => {
    return async function handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
      const lifetime = new AbortController();
      const onClose = () => { if (!res.writableFinished) lifetime.abort(); };
      res.once('close', onClose);
      try {
        if (res.destroyed) return;
        let authenticatedDirectorSession: import('../director/directorSession.ts').DirectorSessionContext | undefined;
        const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const requestPath = decodeURIComponent(requestUrl.pathname);
        const isCapabilities = req.method === 'GET' && /^\/(?:omnimux-workflow|dsh-workflow)\/api\/capabilities$/.test(requestPath);
        const routeRejection = dispatcher.authorizeHostRequest(req, peer);
        if (routeRejection !== undefined) {
          sendJson(res, routeRejection, { error: isCapabilities ? 'unauthorized' : (routeRejection === 503 ? 'auth-unavailable' : 'unauthorized') });
          return;
        }
        if (req.method === 'GET' && /^\/(?:omnimux-workflow|dsh-workflow)\/api\/capabilities$/.test(requestPath) && dispatcher.accountCatalogScoped()) {
          const rejection = dispatcher.authorizeHostRequest(req, peer);
          if (rejection !== undefined) { sendJson(res, rejection, { error: 'unauthorized' }); return; }
          try {
            assertLocalWrite({ origin: header(req, 'origin'), referer: header(req, 'referer'), secFetchSite: header(req, 'sec-fetch-site'), host: header(req, 'host'), secure: Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted) });
          } catch {
            sendJson(res, 403, { error: 'not-local' });
            return;
          }
          res.setHeader('Cache-Control', 'private, no-store');
        }
        if (/^\/(?:omnimux-workflow|dsh-workflow)\/api\/workspaces\/[^/]+\/director(?:-operations)?\//.test(requestPath) || /^\/(?:omnimux-workflow|dsh-workflow)\/api\/workspaces\/[^/]+\/director-operations$/.test(requestPath) || /^\/(?:omnimux-workflow|dsh-workflow)\/api\/workspaces\/[^/]+\/director\/[^/]+$/.test(requestPath)) {
          const rejection = dispatcher.authorizeHostRequest(req, peer);
          if (rejection !== undefined) { sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' }); return; }
          assertAudioRequestOrigin(req);
          authenticatedDirectorSession = dispatcher.directorSession(req);
        }
        if (await dispatcher.handleDirectorRequest(req, res, peer)) return;
        if (await dispatcher.handleAudioRequest(req, res, peer)) return;
        if (await dispatcher.handleMediaBytesRequest(req, res, peer)) return;
        const method = (req.method || 'GET').toUpperCase();
        let body: unknown;
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          const pathname = requestPath;
          const directorWrite = method === 'PUT' && /^\/(?:omnimux-workflow|dsh-workflow)\/api\/workspaces\/[^/]+\/director\/[^/]+$/.test(pathname);
          if (directorWrite) body = await readJsonBody(req, DIRECTOR_DOCUMENT_LIMIT);
          else body = await readJsonBody(req);
        }
        const result = await dispatcher.dispatch({
          method,
          url: req.url || `${WORKFLOW_ROUTE_PREFIX}/api/manifest`,
          origin: header(req, 'origin'),
          referer: header(req, 'referer'),
          secFetchSite: header(req, 'sec-fetch-site'),
          host: header(req, 'host'),
          secure: Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted),
          range: header(req, 'range'),
          signal: lifetime.signal,
          streamFiles: true,
          importSelection: dispatcher.importSelection({
            peer,
            regularFilesOnly: true,
            selectionScope: createHash('sha256').update(header(req, 'cookie') ?? '').digest('hex'),
            takeSelectedFiles: (paths) => webServer.takeSelectedFiles?.(req, paths),
          }),
          body,
          browserOwner: authenticatedDirectorSession?.owner,
          directorSession: authenticatedDirectorSession,
          directorTaskScope: authenticatedDirectorSession ? () => {
            if (dispatcher.authorizeHostRequest(req, peer) !== undefined) return null;
            return dispatcher.directorSessionCurrent(authenticatedDirectorSession!, req) ? authenticatedDirectorSession!.modelTaskScope : null;
          } : undefined,
          directorTaskOwner: authenticatedDirectorSession ? () => {
            if (dispatcher.authorizeHostRequest(req, peer) !== undefined) return null;
            return dispatcher.directorSessionCurrent(authenticatedDirectorSession!, req) ? authenticatedDirectorSession!.modelTaskOwner : null;
          } : undefined,
        });
        if (lifetime.signal.aborted) return;
        if ('file' in result) {
          const range = header(req, 'range');
          const artifact = range ? null : await dispatcher.versionedBundle(requestPath, requestUrl.searchParams.get('v'), lifetime.signal);
          if (artifact) {
            await serveIslandBundle(res, result.file, artifact, {
              signal: lifetime.signal,
              acceptEncoding: header(req, 'accept-encoding'),
              ifNoneMatch: header(req, 'if-none-match'),
            });
          } else {
            await serveFile(res, result.file, {
              range, signal: lifetime.signal, head: method === 'HEAD',
              name: result.name, canonical: result.canonical, mediaDigest: result.mediaDigest,
              ifNoneMatch: header(req, 'if-none-match'),
            });
          }
          return;
        }
        if ('sse' in result) {
          // SSE stream: headers + replay log + live event forwarding. The
          // connection stays open until the client disconnects (the
          // publisher cleans up on res 'close').
          createSSEPublisher(res, result.sse.context, { replay: result.sse.eventLog });
          return;
        }
        if ('workspaceSse' in result) {
          createWorkspaceSSEPublisher(res, result.workspaceSse);
          return;
        }
        if ('rawJson' in result) {
          const ifNoneMatch = header(req, 'if-none-match');
          const cacheControl = result.cacheControl ?? 'no-cache';
          if (result.etag && ifNoneMatch && ifNoneMatch.split(',').some((item) => {
            const candidate = item.trim();
            return candidate === '*' || candidate === result.etag;
          })) {
            res.writeHead(304, { ETag: result.etag, 'Cache-Control': cacheControl });
            res.end();
            return;
          }
          res.writeHead(result.status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(result.rawJson.byteLength),
            ...(result.etag ? { ETag: result.etag } : {}),
            'Cache-Control': cacheControl,
          });
          res.write(result.rawJson);
          res.end();
          return;
        }
        sendJson(res, result.status, result.body ?? {});
      } catch (error) {
        if (lifetime.signal.aborted || res.destroyed) return;
        if (res.headersSent) { res.destroy(); return; }
        if (error instanceof JsonBodyLimitError) {
          sendJson(res, STATUS_BY_CODE['body-too-large'] ?? 413, {
            error: 'body-too-large',
            message: `request body exceeds ${String(error.limit)} bytes`,
          });
          return;
        }
        if ((error as { code?: string }).code === 'not-local') { sendJson(res, 403, { error: 'not-local' }); return; }
        sendJson(res, 500, { error: 'internal', message: 'internal error' });
      } finally {
        res.removeListener('close', onClose);
      }
    };
  };

  // Canonical + legacy prefixes both dispatch into the same handler (old
  // sessions/bookmarks keep working without a redirect). Ops note: a clean
  // OmniMux restart is required for prefix changes to take effect — quit can
  // leave an old Host process behind, which serves stale routes.
  const disposers = [
    webServer.register({ kind: 'prefix', path: WORKFLOW_ROUTE_PREFIX, auth: 'required', handler: makeHandler() }),
    webServer.register({ kind: 'prefix', path: LEGACY_WORKFLOW_ROUTE_PREFIX, auth: 'required', handler: makeHandler() }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
