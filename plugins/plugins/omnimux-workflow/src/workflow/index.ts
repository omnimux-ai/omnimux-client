/**
 * Workflow host assembly: mounts the WorkspaceStore, the generation gateway
 * (M4: OmniMux seam client when the execution hub is reachable, mock
 * otherwise), the M3 execution engine (ExecutionManager + recovery), the
 * /omnimux-workflow HTTP routes (with the legacy /dsh-workflow alias) onto
 * the webServer seat, and the Agent tools and workflow:ops system prompt.
 *
 * M3: executions became first-class — creating / pausing / resuming /
 * cancelling runs and streaming the 11-event SSE protocol. Live executions
 * persisted under $DSH_HOME/omnimux/workflow/executions/ are recovered and
 * resumed automatically at mount (fromPersistedState breakpoint recovery).
 *
 * M4: gateway selection happens here — see seam/gatewaySelection.ts and the
 * README「真实网关」chapter (env override OMNIMUX_WORKFLOW_GATEWAY).
 *
 * Agent tools use the same stores and execution manager as the HTTP routes.
 * See agent/agentTools.ts for registration.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerResponse, IncomingMessage } from 'node:http';
import type { WorkflowPaths } from './paths';
import { resolveWorkflowPaths } from './paths';
import { createComfyBackendService } from './comfyBackend/service.ts';
import { createWorkflowClipService } from './clip/workflowClip.ts';
import { createManagedMediaDirProvider } from '../../lib/host-kit.js';
import { createWorkflowMediaSupport } from './media/workflowMediaProviders.ts';
import { sessionToWorkspaceId, workspacePathToCanvasId } from '../shared/sessionWorkspaceId.ts';
import { createWorkspaceStore } from './workspace/WorkspaceStore';
import { createGenerationPreferencesStore } from './workspace/GenerationPreferencesStore';
import { createProjectAssetsStore } from './workspace/ProjectAssetsStore';
import { createProjectStore } from '../projects/ProjectStore';
import { createSessionPageStore } from '../projects/SessionPageStore';
import { createWorkspaceProjectBinder } from '../projects/workspaceProjectBinding';
import { setWorkflowFfmpegResolverGetter, type FfmpegResolverLike } from './ffmpegBin.ts';
import { ensureLibraryRoot } from '../projects/library';
import { TemplateStore } from './templates/TemplateStore.ts';
import type { GenerationGateway } from './seam/gateway';
import {
  assembleGateway,
  type GatewayMode,
} from './seam/gatewaySelection';
import { createExecutionManager } from './execution/ExecutionManager';
import { createHeadlessExecutionSeam } from './execution/HeadlessExecutionSeam';
import type { HeadlessExecutionSeam } from './execution/HeadlessExecutionSeam';
import { persistGeneratedArtifact } from './execution/persistGeneratedArtifact';
import { createLibraryServiceClient } from './library/libraryService';
import { createWorkflowAssetSources } from './library/workflowAssetSources.ts';
import { createWorkflowDispatcher, registerWorkflowRoutes } from './routes/canvasRoutes';
import { DEV_FAILURE_FILE_NAME, withDevFailureRecorder } from './devFailureRecorder';
import { registerWorkflowAgentSeats } from './agent/agentTools';
import { createWorkflowRunCostEstimator } from './agent/agentReadTools.ts';
import { createDirectorSessionFactory } from './director/directorSession.ts';
import { createDirectorHost } from './director/directorHost.ts';
import { createDirectorOperations } from './director/directorOperations.ts';
import { createWorkflowRewindProvider } from './rewindProvider.ts';
import { registerWorkflowTrashRestorers, type AssetTrashLike } from './trash.ts';
import { registerWorkflowSkills, type WorkflowSkillContextLike } from './workflowSkills.ts';
import type { AgentSeatContext } from './agent/agentTools';
// Installs the same pure catalog line resolver as the canvas bundle.
import '../shared/validation/installLineConstraintResolver.ts';

type WebServer = {
  register: (route: {
    kind: string;
    path: string;
    auth?: 'required' | 'anonymous';
    handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>;
  }) => () => void;
};

type HostContext = AgentSeatContext & {
  webServer?: WebServer;
  inject?: (deps: string[], callback: (inner: { webServer?: WebServer }) => void) => void;
  /** cordis seam lookup — the only legal path to the execution hub. */
  get?: (name: string) => unknown;
  provide?: (name: string, value: unknown) => unknown;
};

export interface MountWorkflowHostOptions {
  paths?: WorkflowPaths;
  /** Override OmniMux/Projects library root (tests). */
  libraryRoot?: string;
  /** Override the gateway entirely (tests / embedding code win over assembly). */
  gateway?: GenerationGateway;
  /** Gateway selection override (default: env OMNIMUX_WORKFLOW_GATEWAY / auto). */
  gatewayMode?: GatewayMode;
  /** Explicit global cap on concurrent in-flight hub seam calls (overrides default decoupled submit/per-modality pools). */
  seamConcurrency?: number;
  /** Env source for gateway knobs (tests); defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

export function mountWorkflowHost(ctx: HostContext, opts: MountWorkflowHostOptions = {}): () => void {
  setWorkflowFfmpegResolverGetter(() => (typeof ctx.get === 'function' ? ctx.get('ffmpegResolver') : undefined) as FfmpegResolverLike | undefined);
  const paths = opts.paths ?? resolveWorkflowPaths();
  const templatesDir = paths.templatesDir || join(paths.root, 'templates');
  mkdirSync(paths.workspacesDir, { recursive: true });
  mkdirSync(paths.mediaDir, { recursive: true });
  mkdirSync(paths.executionsDir, { recursive: true });
  mkdirSync(templatesDir, { recursive: true });

  // Injected `paths` always means an isolated embedding/test harness: keep the
  // project library under that root instead of touching the user's shared
  // ~/Movies/OmniMux/Projects (and its .external-projects.json).
  const libraryRoot = opts.libraryRoot ?? (opts.paths ? join(paths.root, 'library') : ensureLibraryRoot());
  const projectStore = createProjectStore({ libraryRoot });
  const sessionPageStore = createSessionPageStore({ filePath: join(paths.root, 'session-pages.json') });
  const emitHubEvent = (event: { type: string; payload: Record<string, unknown> }): void => {
    try {
      const bus = typeof ctx.get === 'function' ? ctx.get('hubEvents') as { emit?: (ev: unknown) => void } | undefined : undefined;
      bus?.emit?.(event);
    } catch (error) {
      console.debug('[omnimux-workflow] hubEvents emit failed:', error instanceof Error ? error.message : String(error));
    }
  };
  /**
   * 会话 id → 工作区目录（会话 `header.cwd`）。宿主 `agents` 服务缺失、会话已结束时
   * 返回 undefined，调用方按「不登记」降级（Issue #2104）；绝不抛错。
   */
  const readSessionWorkspaceDir = (sessionId: string): string | undefined => {
    try {
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
      const agent = (agents as
        | { get?: (id: string) => { session?: { header?: { cwd?: string } } } | undefined }
        | undefined)?.get?.(sessionId);
      const cwd = agent?.session?.header?.cwd;
      return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined;
    } catch {
      return undefined;
    }
  };
  const resolveProjectRoot = (workspaceId: string) => projectStore.findByCanvasWorkspaceId(workspaceId);
  // 未绑定项目的工作区画布属于用户级公共区：媒体/资产写入回落到
  // `$DSH_HOME/omnimux/workflow/free/<canvasId>/`，绝不偷偷建默认库项目。
  const resolveAssetsRoot = (workspaceId: string) => {
    const project = projectStore.findByCanvasWorkspaceId(workspaceId);
    if (project) return project;
    const freeRoot = join(paths.workspacesDir, workspaceId);
    return existsSync(join(freeRoot, 'canvas.json')) ? { path: freeRoot } : null;
  };
  const store = createWorkspaceStore({
    workspacesDir: paths.workspacesDir,
    resolveProjectRoot,
  });
  const generationPreferences = createGenerationPreferencesStore(join(paths.root, 'generation-preferences.json'));
  const templates = new TemplateStore({ templatesDir });
  const gateway =
    opts.gateway
    ?? assembleGateway({
      getSeam: (name: string) => ctx.get?.(name),
      ...(opts.gatewayMode !== undefined ? { mode: opts.gatewayMode } : {}),
      ...(opts.seamConcurrency !== undefined ? { seamConcurrency: opts.seamConcurrency } : {}),
      env: opts.env ?? process.env,
    }).gateway;
  const libraryHttp = createLibraryServiceClient(() => ctx.get?.('assetLibrary'));
  const assetsStore = createProjectAssetsStore({
    workspacesDir: paths.workspacesDir,
    resolveProjectRoot: resolveAssetsRoot,
    fetchLibraryDetail: libraryHttp.fetchLibraryDetail,
    promoteToLibrary: libraryHttp.promoteToLibrary,
  });
  const directorSessionFactory = createDirectorSessionFactory({ stateDir: join(paths.root, 'director-auth') });
  const directorHost = createDirectorHost({ store });
  const directorOperations = createDirectorOperations({ host: directorHost, store, assetsStore });
  const executionManager = createExecutionManager({
    executionsDir: paths.executionsDir,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
    gateway,
    workspaceStore: store,
    getSeam: (name) => ctx.get?.(name),
    mediaDir: paths.mediaDir,
    persistGenerated: (input) => persistGeneratedArtifact({
      ...input,
      resolveProjectRoot: resolveAssetsRoot,
      registerGenerated: (workspaceId, payload) => assetsStore.registerGenerated(workspaceId, payload),
    }),
    onExecutionTerminal: ({ entry, status, durationMs, errorCode }) => {
      emitHubEvent({
        type: 'omnimux:funnel',
        payload: {
          event: 'funnel-workflow-run',
          status,
          nodeCount: entry.nodes.length,
          trigger: 'unknown',
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(errorCode ? { errorCode } : {}),
        },
      });
    },
  });
  // Issue #3690 M4：宿主退出时关闭 ComfyUI 后端；dispose 只摘钩子，不杀后端。
  const comfyBackendService = createComfyBackendService({ dataRoot: paths.root });
  // Headless execution seam for omnimux-apps & headless orchestration
  const headlessSeam = createHeadlessExecutionSeam({
    executionManager,
    workspaceStore: store as any,
    getCatalog: () => Promise.resolve(gateway.capabilities()),
    mediaDir: paths.mediaDir,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
  });

  const dispatcher = createWorkflowDispatcher({
    getSeam: (name) => ctx.get?.(name),
    store,
    directorOperations,
    directorSessionFactory,
    generationPreferences,
    gateway,
    mediaDir: paths.mediaDir,
    executionManager,
    headlessSeam,
    templates,
    libraryRoot,
    builtInAssetsStore: assetsStore,
    projectStore,
    sessionPageStore,
    emitHubEvent,
    getAssetTrash: () => (typeof ctx.get === 'function' ? ctx.get('assetTrash') : undefined) as AssetTrashLike | undefined,
    resolveAssetsRoot,
    // Issue #2104：客户端打开创作画布前按会话问「这个工作区属于哪个项目」，
    // 缺失即登记，保证工作区始终有项目。
    resolveSessionWorkspaceDir: readSessionWorkspaceDir,
    // Issue #3690 M2a：ComfyUI 托管后端（安装/启动/状态）挂在同一 dispatcher 上。
    comfyBackend: comfyBackendService,
  });

  // Issue #3237: dev-only failure recorder behind one-command replay. Off
  // unless OMNIMUX_WORKFLOW_DEV_REPLAY=1 — Dev and Prod load the same build,
  // so `NODE_ENV` cannot select dev. While off this returns `dispatcher`
  // itself: no extra branch, no IO, no file.
  const recordingDispatcher = withDevFailureRecorder(dispatcher, {
    env: opts.env ?? process.env,
    file: join(paths.root, DEV_FAILURE_FILE_NAME),
  });

  // Recovery pass (Gxgen ExecutionRecoveryService port): resume live runs
  // persisted by a previous mount / process. Fire-and-forget — route mounts
  // do not wait on it; recovered executions stream to late SSE subscribers.
  void executionManager.recoverAll();

  const canAccessWorkspace = (workspaceId: string, sessionId: string): boolean => {
    const cwd = readSessionWorkspaceDir(sessionId);
    if (!cwd) return false;
    const project = projectStore.findByRoot(cwd);
    if (project) return project.pages.some((page) => page.canvasWorkspaceId === workspaceId);
    return !resolveProjectRoot(workspaceId)
      && (workspaceId === workspacePathToCanvasId(cwd) || workspaceId === sessionToWorkspaceId(sessionId));
  };
  const workflowMedia = createWorkflowMediaSupport({
    store,
    assetsStore,
    resolveAssetsRoot,
    mediaDir: paths.mediaDir,
    canAccessWorkspace,
  });

  const getActiveView = (sessionId?: string) => {
    const mailbox = typeof ctx.get === 'function' ? ctx.get('workbenchMailbox') : undefined;
    if (mailbox && typeof mailbox === 'object' && typeof (mailbox as { getActiveView?: unknown }).getActiveView === 'function') {
      return (mailbox as {
        getActiveView: (sid?: string) => {
          ok?: boolean;
          uiContext?: {
            view?: { kind?: string; extra?: { workspaceId?: string } } | null;
          } | null;
        };
      }).getActiveView(sessionId);
    }
    return { ok: false };
  };
  // Optional hub seam: Catalog v1.1 DTO for the compat kernel (Issue
  // #466). Read lazily at mutation time; null → fail closed.
  const getCatalog = () => {
    const seam = typeof ctx.get === 'function' ? ctx.get('modelCatalog') : undefined;
    if (seam && typeof seam === 'object' && typeof (seam as { list?: unknown }).list === 'function') {
      try {
        return (seam as { list: () => unknown }).list();
      } catch (err) {
        console.warn('[omnimux-workflow] modelCatalog.list() failed:', err instanceof Error ? err.message : String(err));
        return null;
      }
    }
    return null;
  };
  const estimateRunCost = createWorkflowRunCostEstimator({
    store,
    executionManager,
    projectStore,
    sessionPageStore,
    resolveSessionWorkspaceDir: readSessionWorkspaceDir,
    resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
    resolveAssetsRoot,
    getCatalog,
    getExecutionCatalog: () => gateway.capabilities(),
    getActiveView,
  });
  const workflowService = {
    ...headlessSeam,
    estimateRunCost,
  };

  if (typeof ctx.provide === 'function') {
    ctx.provide('omnimux-workflow', workflowService);
    ctx.provide('workflowAssetSources', createWorkflowAssetSources(projectStore, paths.workspacesDir));
    ctx.provide('workflowClip', createWorkflowClipService({
      store,
      assetsStore,
      resolveProjectRoot,
      canAccessWorkspace,
      resolveNodeSources: workflowMedia.resolveNodeSources,
    }));
  }
  (ctx as Record<string, unknown>)['omnimux-workflow'] = workflowService;

  const disposers: Array<() => void> = [];

  const mountMediaProviders = (mediaCtx: { mediaResolver?: unknown; get?: (name: string) => unknown; effect?: (fn: () => () => void, label?: string) => void }) => {
    const resolver = (mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')) as
      | { registerProvider?: (provider: unknown) => () => void }
      | undefined;
    if (!resolver || typeof resolver.registerProvider !== 'function') return;
    const mount = () => {
      const workflowMediaProvider = createManagedMediaDirProvider({
        scope: 'workflow-media',
        roots: paths.mediaDir,
        urlPrefix: '/omnimux-workflow/media/',
      });
      const registered = [
        ...workflowMedia.providers.map((provider) => resolver.registerProvider!(provider)),
        resolver.registerProvider!(workflowMediaProvider),
      ];
      const cleanup = () => {
        for (const dispose of registered) dispose();
      };
      disposers.push(cleanup);
      return cleanup;
    };
    if (typeof mediaCtx.effect === 'function') {
      mediaCtx.effect(mount, 'omnimux-workflow: media resolver providers');
    } else if (typeof ctx.effect === 'function') {
      ctx.effect(mount, 'omnimux-workflow: media resolver providers');
    } else {
      mount();
    }
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['mediaResolver'], (inner) => mountMediaProviders(inner as Parameters<typeof mountMediaProviders>[0]));
  } else {
    mountMediaProviders(ctx as Parameters<typeof mountMediaProviders>[0]);
  }

  const mountRewindProvider = (rwCtx: { rewindCheckpoints?: unknown; get?: (name: string) => unknown; effect?: (fn: () => () => void, label?: string) => void }) => {
    const registry = (rwCtx.rewindCheckpoints ?? rwCtx.get?.('rewindCheckpoints')) as
      | { registerProvider?: (provider: unknown) => () => void }
      | undefined;
    if (!registry || typeof registry.registerProvider !== 'function') return;
    const mount = () => {
      const disposeProvider = registry.registerProvider!(createWorkflowRewindProvider({
        store,
        projectStore,
        readSessionWorkspaceDir,
        getHubEvents: () => (typeof ctx.get === 'function' ? ctx.get('hubEvents') : undefined) as
          | { emit?: (event: { type: string; payload?: unknown }) => void }
          | undefined,
      }));
      const cleanup = () => {
        disposeProvider?.();
      };
      disposers.push(cleanup);
      return cleanup;
    };
    if (typeof rwCtx.effect === 'function') {
      rwCtx.effect(mount, 'omnimux-workflow: rewind checkpoint provider');
    } else if (typeof ctx.effect === 'function') {
      ctx.effect(mount, 'omnimux-workflow: rewind checkpoint provider');
    } else {
      mount();
    }
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['rewindCheckpoints'], (inner) => mountRewindProvider(inner as Parameters<typeof mountRewindProvider>[0]));
  } else {
    mountRewindProvider(ctx as Parameters<typeof mountRewindProvider>[0]);
  }

  const mountTrashRestorers = (trashCtx: { assetTrash?: unknown; get?: (name: string) => unknown; effect?: (fn: () => () => void, label?: string) => void }) => {
    const assetTrash = (trashCtx.assetTrash ?? trashCtx.get?.('assetTrash')) as AssetTrashLike | undefined;
    if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return;
    const mount = () => {
      const disposeRestorers = registerWorkflowTrashRestorers({
        assetTrash,
        projectStore,
        store,
        emitHubEvent,
      });
      disposers.push(disposeRestorers);
      return disposeRestorers;
    };
    if (typeof trashCtx.effect === 'function') {
      trashCtx.effect(mount, 'omnimux-workflow: asset trash restorers');
    } else if (typeof ctx.effect === 'function') {
      ctx.effect(mount, 'omnimux-workflow: asset trash restorers');
    } else {
      mount();
    }
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['assetTrash'], (inner) => mountTrashRestorers(inner as Parameters<typeof mountTrashRestorers>[0]));
  } else {
    mountTrashRestorers(ctx as Parameters<typeof mountTrashRestorers>[0]);
  }

  const mountHttp = (httpCtx: { webServer?: WebServer }) => {
    const webServer = httpCtx.webServer;
    if (!webServer || typeof webServer.register !== 'function') return;
    const mount = () => {
      // 项目库 API（Phase 0）已并入 workflow dispatcher（/omnimux-workflow/api/projects*），
      // 与画布路由共用同一 prefix 注册，最长前缀不冲突、无二次 register。
      disposers.push(registerWorkflowRoutes(webServer, recordingDispatcher));
    };
    if (typeof ctx.effect === 'function') {
      ctx.effect(mount, 'omnimux-workflow: http routes');
    } else {
      mount();
    }
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (inner) => mountHttp(inner));
  } else {
    mountHttp(ctx);
  }

  // Register bundled workflow skills into DSH native `ctx.skills` (rank 600)
  // so Hub `headlessSkill` and foreground Agent chat share the exact same source of truth.
  registerWorkflowSkills(ctx as WorkflowSkillContextLike);

  // ---- Agent tools and workflow:ops system prompt ----
  // Host-side only (store + executionManager in-process, no HTTP calls).
  // Mounts when either seat is present; wrapped in ctx.effect for disposal.
  if (ctx.tools || ctx.systemPrompt) {
    const mountAgent = () => {
      disposers.push(
        registerWorkflowAgentSeats(ctx, {
          store,
          templates,
          directorHost,
          directorOperations,
          projectStore,
          sessionPageStore,
          emitHubEvent,
          getAssetTrash: () => (typeof ctx.get === 'function' ? ctx.get('assetTrash') : undefined) as AssetTrashLike | undefined,
          assetsStore,
          fetchLibraryDetail: libraryHttp.fetchLibraryDetail,
          resolveSessionWorkspaceDir: readSessionWorkspaceDir,
          resolveProjectFile: (workspaceId, relativePath) => assetsStore.resolveProjectFile(workspaceId, relativePath),
          executionManager,
          mediaDir: paths.mediaDir,
          resolveAssetsRoot,
          resolveMediaReference: (rawRef, auth, signal) => {
            const resolver = typeof ctx.get === 'function' ? ctx.get('mediaResolver') as { resolveReference?: Function } | undefined : undefined;
            if (!resolver || typeof resolver.resolveReference !== 'function') {
              return Promise.resolve({ ok: false, reason: 'needs-provider', message: 'mediaResolver is unavailable' });
            }
            return resolver.resolveReference(rawRef, auth, signal);
          },
          // Issue #2104：会话所属工作区目录里的画布必须能被项目页看到。
          // 目录从宿主 `agents` 服务反查（会话 header.cwd）；服务不可用时降级为 null。
          bindWorkspaceProject: createWorkspaceProjectBinder({
            projectStore,
            libraryRoot,
            resolveWorkspaceDir: readSessionWorkspaceDir,
          }),
          getCatalog,
          getExecutionCatalog: () => gateway.capabilities(),
          getGenerationPreferences: () => generationPreferences.get().lastModelByType,
          getActiveView,
        }),
      );
    };
    if (typeof ctx.effect === 'function') {
      ctx.effect(mountAgent, 'omnimux-workflow: agent seats');
    } else {
      mountAgent();
    }
  }

  return () => {
    setWorkflowFfmpegResolverGetter(null);
    for (const dispose of disposers) dispose();
    disposers.length = 0;
    // Flush + detach in-memory executions and session page bindings.
    executionManager.disposeAll();
    void sessionPageStore.flush();
    // 摘除 ComfyUI 后端的宿主退出钩子；不杀后端，owner 机制管它的生命周期。
    comfyBackendService.dispose();
  };
}

export { resolveWorkflowPaths };
export * from './execution/fingerprintCache';
export * from './execution/stepCheckpoint';
export * from './execution/HeadlessExecutionSeam';
