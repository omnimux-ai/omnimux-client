/**
 * Workflow HTTP routes mounted on the official webServer seat.
 *
 * Prefix: /omnimux-workflow/* (canonical, M2+) with the M1 /dsh-workflow/*
 * prefix kept as a legacy alias — both prefixes dispatch into the same
 * handler, so existing sessions/bookmarks keep working without a redirect.
 *   GET  /omnimux-workflow/canvas.js            island bundle (cache-busted)
 *   GET  /omnimux-workflow/api/manifest         build manifest (canvas.js hash)
 *   GET  /omnimux-workflow/api/workspaces       list summaries
 *   POST /omnimux-workflow/api/workspaces       create (name validated, 400 if >200 chars)
 *   GET  /omnimux-workflow/api/workspaces/:id   snapshot
 *   PUT  /omnimux-workflow/api/workspaces/:id   save (optimistic lock -> 409, body limit 1MB)
 *   DELETE /omnimux-workflow/api/workspaces/:id
 *   GET  /omnimux-workflow/api/capabilities     capability catalog (stub in M1)
 *   GET  /omnimux-workflow/media/*              media files (traversal- + symlink-guarded)
 *   POST /omnimux-workflow/api/pick             native file picker (absolute paths)
 *   GET  /omnimux-workflow/api/local-file       stream imported realPath (Range 206)
 *   POST /omnimux-workflow/api/local-file/probe batch exists/size for realPath[]
 *   GET  /omnimux-workflow/api/workspaces/:id/assets          project assets.json
 *   PUT  /omnimux-workflow/api/workspaces/:id/assets          save (independent rev)
 *   POST /omnimux-workflow/api/workspaces/:id/assets/mkdir    create folder record
 *   POST /omnimux-workflow/api/workspaces/:id/assets/ingest   copy into project assets/imported/
 *   POST /omnimux-workflow/api/workspaces/:id/assets/media-bytes bounded pasted/uploaded media bytes into assets/imported/
 *   POST /omnimux-workflow/api/workspaces/:id/assets/index    deprecated alias of ingest
 *   GET  /omnimux-workflow/api/workspaces/:id/file?rel=       stream project-relative file
 *   GET  /omnimux-workflow/api/project-file?workspace=&rel=   alias of workspace file
 *   GET  /omnimux-workflow/api/templates        list reusable workflow templates
 *   POST /omnimux-workflow/api/templates        create template from a group subgraph
 *   GET  /omnimux-workflow/api/templates/:id    one template
 *   DELETE /omnimux-workflow/api/templates/:id
 *
 *   POST /omnimux-workflow/api/workspaces/:id/speech-to-text audio → text via hub seam
 *
 * Dispatch is composed from per-domain route modules; this file stays the
 * public assembly + HTTP adapter. Named exports keep the original surface.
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
import { createMediaRevision, createListMediaRevision, createProjectMediaResolver, type ResolveCanvasProject } from '../../projects/mediaRevision.ts';
import { createProjectDispatcher } from '../../projects/routes';
import type {
  DispatchResult,
  WorkflowDispatcherDeps,
  WorkflowDispatchRequest,
} from './dispatch';
import { resolvePluginRoot } from './pluginRoot';
import { createStaticRoutes } from './staticRoutes';
import { createWorkspaceRoutes } from './workspaceRoutes';
import { createExecutionRoutes } from './executionRoutes';
import { createAppExecutionRoutes } from './appRoutes.ts';
import { createMediaRoutes } from './mediaRoutes';
import { createMediaRelinkService } from '../media/mediaRelinkService.ts';
import { createProjectMediaPersister } from '../ingest/persistProjectMedia.ts';
import { createMediaRelinkRoutes } from './mediaRelinkRoutes.ts';
import { createLocalFileRoutes } from './localFileRoutes';
import { createProjectAssetsRoutes } from './projectAssetsRoutes';
import { createNodeFileRevealRoutes } from './nodeFileRevealRoutes.ts';
import { createAudioBytesRoutes, assertAudioRequestOrigin } from './audioBytesRoutes.ts';
import { createMediaBytesRoutes } from './mediaBytesRoutes.ts';
import { createWorkflowImportSelection, type WorkflowImportScope } from '../library/importSelection.ts';
import { createLibraryServiceClient } from '../library/libraryService';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore';
import { createProjectStore } from '../../projects/ProjectStore';
import { ensureLibraryRoot } from '../../projects/library';
import { createTemplateRoutes } from './templateRoutes';
import { createTableRoutes } from './tableRoutes';
import { createSpeechToTextRoutes } from './speechToTextRoutes';
import { createVideoExtractionRoutes } from './videoExtractionRoutes';
import { createVideoDeconstructRoutes } from './videoDeconstructRoutes';
import { createVideoStoryboardRoutes } from './videoStoryboardRoutes';
import { createAudioExtractRoutes } from './audioExtractRoutes';
import { createVideoDepthRoutes } from './videoDepthRoutes';
import { createVideoFrameCaptureRoutes } from './videoFrameCaptureRoutes';
import { createVideoTrimRoutes } from './videoTrimRoutes';
import { createVideoCropRoutes } from './videoCropRoutes';
import { createImageReversePromptRoutes } from './imageReversePromptRoutes.ts';
import { createVideoCleanRegionRoutes } from './videoCleanRegionRoutes';
import { createVideoSeparateAvRoutes } from './videoSeparateAvRoutes';
import { createVideoReversePromptRoutes } from './videoReversePromptRoutes';
import { createVideoBreakdownRoutes } from './videoBreakdownRoutes';
import { createComfyBackendRoutes } from '../comfyBackend/routes.ts';
import { resolveVideoAbsolutePath } from '../videoDeconstruct/service';
import { createDirectorRoutes } from './directorRoutes.ts';
import { createDirectorAssistantRoutes } from './directorAssistantRoutes.ts';
import { createDirectorOperationRoutes } from './directorOperationRoutes.ts';
import { DirectorHostError } from '../director/directorHost.ts';
import { createDirectorBytesRoutes } from './directorBytesRoutes.ts';
import { DIRECTOR_DOCUMENT_LIMIT } from '../../shared/directorSchema.ts';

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
  'workspace-not-found': 404,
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
  const workspaceRoutes = createWorkspaceRoutes(store, projectStore);
  const preferenceRoutes = deps.generationPreferences ? createGenerationPreferencesRoutes(deps.generationPreferences, gateway) : null;
  const directorRoutes = createDirectorRoutes(store);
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
  const projectDispatcher = createProjectDispatcher({ libraryRoot, projectStore, workspaceStore: store, resolveAssetsRoot: readRootOverride,
    mediaRevision: createMediaRevision(mediaDir, (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath)),
    listMediaRevision: media && createListMediaRevision(mediaDir, media.resolveFile),
    resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
  });
  const projectAssetsRoutes = createProjectAssetsRoutes(assetsStore, {}, async (workspaceId) => {
    const snapshot = store.get(workspaceId);
    // Legacy fixture compatibility: when no user-level free resolver is wired,
    // asset writes still need a project root, so seed the owning project once.
    if (!deps.resolveAssetsRoot && !projectStore.findByCanvasWorkspaceId(workspaceId)) {
      projectStore.create(snapshot.name, { canvasWorkspaceIds: [workspaceId] });
    }
  }, media);
  const nodeFileRevealRoutes = createNodeFileRevealRoutes(store, assetsStore, { mediaDir });
  const directorAssistant = createDirectorAssistantRoutes({ store, assetsStore, getSeam: deps.getSeam });
  const directorOperationRoutes = createDirectorOperationRoutes(deps.directorOperations);
  const appExecutionRoutes = createAppExecutionRoutes({ headlessSeam: deps.headlessSeam });
  const executionRoutes = createExecutionRoutes({
    store,
    mediaDir,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
    executionManager,
    resolveAssetsRoot,
    getCatalog: async () => (await gateway.capabilities()) as import('../../shared/api').CapabilityCatalog,
  });
  const mediaRoutes = createMediaRoutes(mediaDir);
  const mediaRelinkService = createMediaRelinkService({
    store,
    assetsStore,
    resolveAssetsRoot,
  });
  const mediaRelinkRoutes = createMediaRelinkRoutes(mediaRelinkService);
  const localFileRoutes = createLocalFileRoutes({
    ...(picker ? { picker } : {}),
    getService: deps.getSeam,
  });
  const templateRoutes = createTemplateRoutes(templates);
  const tableRoutes = createTableRoutes(store);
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
  const videoExtractionRoutes = createVideoExtractionRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    fetcher: deps.fetcher,
    persistProjectMedia,
  });
  const videoDeconstructRoutes = createVideoDeconstructRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
  });
  const videoStoryboardRoutes = createVideoStoryboardRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
    persistProjectMedia,
  });
  const audioExtractRoutes = createAudioExtractRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
    persistProjectMedia,
  });
  const comfyBackendRoutes = deps.comfyBackend
    ? createComfyBackendRoutes(deps.comfyBackend)
    : { tryHandle: async () => null };
  const videoDepthRoutes = createVideoDepthRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    persistProjectMedia,
    resolveVideoPath: (workspaceId, videoPath) =>
      resolveVideoAbsolutePath(
        {
          store,
          mediaDir,
          getSeam: deps.getSeam,
          resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
        },
        workspaceId,
        videoPath,
      ),
  });
  const videoFrameCaptureRoutes = createVideoFrameCaptureRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
  });
  const videoTrimRoutes = createVideoTrimRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
  });
  const videoCropRoutes = createVideoCropRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
  });
  const imageReversePromptRoutes = createImageReversePromptRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
  });
  const videoCleanRegionRoutes = createVideoCleanRegionRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
  });
  const videoSeparateAvRoutes = createVideoSeparateAvRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
  });
  const videoReversePromptRoutes = createVideoReversePromptRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
  });
  const videoBreakdownRoutes = createVideoBreakdownRoutes({
    store,
    mediaDir,
    getSeam: deps.getSeam,
    resolveProjectFile: (id, rel) => assetsStore.resolveProjectFile(id, rel),
    persistProjectMedia,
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

      const fromVideoExtraction = await videoExtractionRoutes.tryHandle(method, path, req);
      if (fromVideoExtraction) return fromVideoExtraction;

      const fromVideoDeconstruct = await videoDeconstructRoutes.tryHandle(method, path, req);
      if (fromVideoDeconstruct) return fromVideoDeconstruct;

      const fromVideoStoryboard = await videoStoryboardRoutes.tryHandle(method, path, req);
      if (fromVideoStoryboard) return fromVideoStoryboard;

      const fromAudioExtract = await audioExtractRoutes.tryHandle(method, path, req);
      if (fromAudioExtract) return fromAudioExtract;

      const fromVideoDepth = await videoDepthRoutes.tryHandle(method, path, req);
      if (fromVideoDepth) return fromVideoDepth;

      const fromVideoFrameCapture = await videoFrameCaptureRoutes.tryHandle(method, path, req);
      if (fromVideoFrameCapture) return fromVideoFrameCapture;

      const fromVideoTrim = await videoTrimRoutes.tryHandle(method, path, req);
      if (fromVideoTrim) return fromVideoTrim;

      const fromVideoCrop = await videoCropRoutes.tryHandle(method, path, req);
      if (fromVideoCrop) return fromVideoCrop;

      const fromImageReversePrompt = await imageReversePromptRoutes.tryHandle(method, path, req);
      if (fromImageReversePrompt) return fromImageReversePrompt;

      const fromVideoCleanRegion = await videoCleanRegionRoutes.tryHandle(method, path, req);
      if (fromVideoCleanRegion) return fromVideoCleanRegion;

      const fromVideoSeparateAv = await videoSeparateAvRoutes.tryHandle(method, path, req);
      if (fromVideoSeparateAv) return fromVideoSeparateAv;

      const fromVideoReversePrompt = await videoReversePromptRoutes.tryHandle(method, path, req);
      if (fromVideoReversePrompt) return fromVideoReversePrompt;

      const fromVideoBreakdown = await videoBreakdownRoutes.tryHandle(method, path, req);
      if (fromVideoBreakdown) return fromVideoBreakdown;

      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        try {
          assertLocalWrite(req);
        } catch {
          return { status: 403, body: { error: 'not-local', message: 'cross-origin write refused' } };
        }
      }

      // Match order matches the original monolith: bundle/manifest,
      // workspaces, SSE/control/item/collection, capabilities, media.
      const fromBundle = await Promise.resolve(staticRoutes.tryBundle(method, path, req));
      if (fromBundle) return fromBundle;
      // ComfyUI 托管后端（Issue #3690 M2a）：写请求已过上面的本地来源校验。
      const fromComfyBackend = await comfyBackendRoutes.tryHandle(method, path, req);
      if (fromComfyBackend) return fromComfyBackend;
      const fromPreferences = await preferenceRoutes?.tryHandle(method, path, req);
      if (fromPreferences) return fromPreferences;
      const fromDirectorOperation = await directorOperationRoutes.tryHandle(method, path, req);
      if (fromDirectorOperation) return fromDirectorOperation;
      const fromDirectorAssistant = await directorAssistant.tryHandle(method, path, req);
      if (fromDirectorAssistant) return fromDirectorAssistant;
      const fromDirector = await Promise.resolve(directorRoutes.tryHandle(method, path, req));
      if (fromDirector) return fromDirector;
      const fromTable = await Promise.resolve(tableRoutes.tryHandle(method, path, req));
      if (fromTable) return fromTable;
      const fromMediaRelink = await Promise.resolve(mediaRelinkRoutes.tryHandle(method, path, req));
      if (fromMediaRelink) return fromMediaRelink;
      const fromWorkspace = await Promise.resolve(workspaceRoutes.tryHandle(method, path, req));
      if (fromWorkspace) return fromWorkspace;
      const fromProjectAssets = await Promise.resolve(projectAssetsRoutes.tryHandle(method, path, req));
      if (fromProjectAssets) return fromProjectAssets;
      const fromNodeFileReveal = await Promise.resolve(nodeFileRevealRoutes.tryHandle(method, path, req));
      if (fromNodeFileReveal) return fromNodeFileReveal;
      const fromTemplates = await Promise.resolve(templateRoutes.tryHandle(method, path, req));
      if (fromTemplates) return fromTemplates;
      const fromExecution = await Promise.resolve(executionRoutes.tryHandle(method, path, req));
      if (fromExecution) return fromExecution;
      const fromCapabilities = await Promise.resolve(staticRoutes.tryCapabilities(method, path, req));
      if (fromCapabilities) return fromCapabilities;
      const fromLocalFile = await Promise.resolve(localFileRoutes.tryHandle(method, path, req));
      if (fromLocalFile) return fromLocalFile;
      const fromMedia = await Promise.resolve(mediaRoutes.tryHandle(method, path, req));
      if (fromMedia) return fromMedia;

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
