/**
 * Shared types and helpers for workflow agent tools.
 * Tool names / schemas stay in the create* factories; this file is internals only.
 */

import { join } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore';
import type { BindWorkspaceProjectFn } from '../../projects/workspaceProjectBinding';
import type {
  ExecutionManager,
  ExecutionSnapshot,
} from '../execution/ExecutionManager';
import type { CanvasWorkspaceSnapshot } from '../../shared/canvasTypes';
import type { GenerationErrorDetail } from '../../shared/api.ts';
import { normalizeGenerationErrorDetail } from '../../shared/validation/generationErrorDetail.ts';
import {
  MATERIAL_TOOLS,
  DEFAULT_MATERIAL_TOOL,
  type MaterialType,
  type MaterialTool,
} from '../../shared/graph/materialNode.ts';

export interface AgentToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => Array<{ type: string; text: string }>;
  };
  execute: (args: Record<string, unknown>, exec?: unknown) => Promise<unknown>;
}

export interface ToolsSeat {
  register: (tool: AgentToolSpec) => unknown;
}

export interface SystemPromptSeat {
  section: (spec: {
    name: string;
    order: number;
    text: string | ((assemble?: { agent?: unknown; scope?: unknown }) => string);
  }) => unknown;
}

export interface AgentSeatContext {
  tools?: ToolsSeat;
  systemPrompt?: SystemPromptSeat;
  effect?: (fn: () => unknown, label?: string) => unknown;
  /** cordis get — used for optional hub seams like workbenchMailbox */
  get?: (name: string) => unknown;
}

/** Read-only workbench viewport seam from hub (optional). */
export interface WorkbenchMailboxSeat {
  getActiveView?: (sessionId?: string) => {
    ok?: boolean;
    stale?: boolean;
    sessionId?: string | null;
    uiContext?: {
      view?: {
        kind?: string;
        extra?: { workspaceId?: string };
      } | null;
      surface?: { tabId?: string | null } | null;
    } | null;
  };
}

export interface WorkflowAgentDeps {
  store: WorkspaceStore;
  templates?: import('../templates/TemplateStore.ts').TemplateStore;
  directorHost?: import('../director/directorHost.ts').DirectorHost;
  directorOperations?: import('../director/directorOperations.ts').DirectorOperations;
  projectStore?: import('../../projects/ProjectStore.ts').ProjectStore;
  sessionPageStore?: import('../../projects/SessionPageStore.ts').SessionPageStore;
  emitHubEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  getAssetTrash?: () => import('../trash.ts').AssetTrashLike | undefined;
  assetsStore?: import('../workspace/ProjectAssetsStore.ts').ProjectAssetsStore;
  fetchLibraryDetail?: import('../workspace/ProjectAssetsStore.ts').FetchLibraryDetail;
  resolveSessionWorkspaceDir?: (sessionId: string) => string | undefined;
  executionManager: ExecutionManager;
  /** Plugin media root (absolute) — resolves media URLs to local paths. */
  mediaDir: string;
  resolveProjectFile?: import('../execution/executionMediaSource.ts').ResolveExecutionProjectFile;
  /** Project root or user-level free-canvas root for unbound canvases. */
  resolveAssetsRoot?: (workspaceId: string) => { path: string } | null;
  /** Optional Hub `mediaResolver.resolveReference` bridge for virtual media refs. */
  resolveMediaReference?: (
    rawRef: string,
    auth?: { sessionId?: string },
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; path?: string; unwrappedPath?: string; reason?: string; message?: string }>;
  /**
   * 工作区里诞生的画布必须能被项目页看到（Issue #2104）：把会话所属的既有
   * 工作区文件夹登记为项目，并把画布登记为它的一个创作页。best-effort。
   */
  bindWorkspaceProject?: BindWorkspaceProjectFn;
  /**
   * Optional last-known UI viewport (hub workbenchMailbox).
   * When present, tools may default workspace_id from view.extra.workspaceId.
   */
  getActiveView?: WorkbenchMailboxSeat['getActiveView'];
  /**
   * Optional Catalog v1.1 provider (hub `modelCatalog` seam DTO). Read at
   * mutation time — the compat kernel fails closed when it returns null.
   */
  getCatalog?: () => unknown;
  /** Execution uses the same asynchronous gateway catalog as HTTP admission. */
  getExecutionCatalog?: () => unknown | Promise<unknown>;
  getGenerationPreferences?: () => import('../../shared/generationPreferences').GenerationPreferences;
}

export {
  objectParams,
  JSON_TOOL_OUTPUT as jsonOut,
  sanitizeLosslessJson,
} from '../../../lib/host-kit.js';

export const TERMINAL_STATUSES = new Set<string>(['completed', 'error', 'cancelled']);

/** Poll interval for workflow_run wait mode. */
export const RUN_POLL_INTERVAL_MS = 250;
/** Default wait timeout (120s, per the M5 spec). */
export const DEFAULT_RUN_WAIT_TIMEOUT_MS = 120_000;
/** Text excerpt cap for node outputs in run summaries. */
export const TEXT_EXCERPT_CHARS = 240;
/** Executions overview cap for workflow_list. */
export const LIST_EXECUTIONS_LIMIT = 5;

export const MATERIAL_TYPE_ENUM = ['text', 'image', 'video', 'audio'];

export function errorBody(error: string, message: string): { error: string; message: string } {
  return { error, message };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function readString(args: Record<string, unknown>, key: string): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const value = args[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function readBoolean(args: Record<string, unknown>, key: string): boolean {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  return args[key] === true;
}

/** Media URL (public route) -> absolute local path under the media root, or imported realPath. */
export function mediaUrlToPath(url: unknown, mediaDir: string): string | null {
  if (typeof url !== 'string' || url.length === 0) return null;
  try {
    const parsed = new URL(url, 'http://127.0.0.1');
    if (parsed.pathname.endsWith('/api/local-file')) {
      const imported = parsed.searchParams.get('path');
      return imported && imported.length > 0 ? imported : null;
    }
    if (parsed.pathname.endsWith('/file') || parsed.pathname.includes('/file')) {
      const rel = parsed.searchParams.get('rel');
      if (rel && rel.length > 0) return rel;
    }
  } catch {
    // fall through to executions media mapping
  }
  const marker = '/media/';
  const index = url.indexOf(marker);
  if (index === -1 || !url.startsWith('/')) return null;
  return join(mediaDir, url.slice(index + marker.length));
}

export interface NodeRunSummary {
  nodeId: string;
  label: string;
  type: string;
  status: string;
  error?: string;
  errorDetail?: GenerationErrorDetail;
  textExcerpt?: string;
  mediaAssets?: Array<{ type: unknown; url: unknown; path: string | null }>;
}

const MEDIA_KIND: Record<string, 'video' | 'audio' | 'image'> = {
  video: 'video',
  audio: 'audio',
};

export function mediaKindFromMaterial(materialType: string | undefined): 'video' | 'audio' | 'image' {
  return MEDIA_KIND[materialType ?? ''] ?? 'image';
}

function excerptText(text: string): string {
  return text.length > TEXT_EXCERPT_CHARS
    ? `${text.slice(0, TEXT_EXCERPT_CHARS)}…`
    : text;
}

function nodeLabel(data: Record<string, unknown>, fallback: string): string {
  return typeof data.label === 'string' && data.label ? data.label : fallback;
}

/** Build the per-node result summary from a terminal (or timed-out) snapshot. */
export function summarizeNodes(
  workspace: CanvasWorkspaceSnapshot,
  nodeIds: ReadonlySet<string>,
  snapshot: ExecutionSnapshot,
  mediaDir: string,
): NodeRunSummary[] {
  const rows: NodeRunSummary[] = [];
  for (const node of workspace.nodes) {
    if (!nodeIds.has(node.id)) continue;
    const data = (node.data ?? {}) as Record<string, unknown>;
    const state = (snapshot.nodeStates[node.id] ?? {}) as Record<string, unknown>;
    const output = (snapshot.nodeOutputs[node.id] ?? {}) as Record<string, unknown>;
    const assets = Array.isArray(snapshot.mediaAssets[node.id])
      ? (snapshot.mediaAssets[node.id] as Array<Record<string, unknown>>)
      : [];

    const row: NodeRunSummary = {
      nodeId: node.id,
      label: nodeLabel(data, node.id),
      type: typeof node.type === 'string' ? node.type : 'unknown',
      status: typeof state.status === 'string' ? state.status : 'pending',
    };
    if (typeof state.error === 'string' && state.error) row.error = state.error;
    const errorDetail = normalizeGenerationErrorDetail(state.errorDetail);
    if (errorDetail) row.errorDetail = errorDetail;
    if (typeof output.text === 'string' && output.text) row.textExcerpt = excerptText(output.text);
    if (assets.length > 0) {
      row.mediaAssets = assets.map((asset) => ({
        type: asset.type,
        url: asset.url,
        path: mediaUrlToPath(asset.url, mediaDir),
      }));
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Execute a callback on a resolved workspace snapshot, or return a workspace-not-found error envelope.
 */
export function withWorkspace<T>(
  store: WorkspaceStore,
  workspaceId: string,
  fn: (snapshot: CanvasWorkspaceSnapshot) => T,
): T | { error: string; message: string } {
  let snapshot: CanvasWorkspaceSnapshot;
  try {
    snapshot = store.get(workspaceId);
  } catch {
    return errorBody('workspace-not-found', `workspace ${workspaceId} not found`);
  }
  return fn(snapshot);
}

/** Extract current canvas workspaceId from workbench viewport envelope (session-scoped when sessionId is known). */
export function readUiContextWorkspaceId(
  getActiveView?: WorkbenchMailboxSeat['getActiveView'],
  sessionId?: string,
): string | undefined {
  if (typeof getActiveView !== 'function') return undefined;
  try {
    const trimmedSessionId = typeof sessionId === 'string' && sessionId.trim() && sessionId.trim() !== 'default'
      ? sessionId.trim()
      : undefined;
    const active = trimmedSessionId ? getActiveView(trimmedSessionId) : getActiveView();
    if (trimmedSessionId && active?.sessionId && active.sessionId !== trimmedSessionId) {
      return undefined;
    }
    const view = active?.uiContext?.view;
    if (!view || typeof view !== 'object') return undefined;
    // Prefer canvas kind; still accept workspaceId when tab is workflow canvas without kind.
    const extra = view.extra;
    const id = extra && typeof extra === 'object' ? extra.workspaceId : undefined;
    if (typeof id !== 'string' || id.trim().length === 0) return undefined;
    const trimmed = id.trim();
    if (view.kind && view.kind !== 'canvas') return undefined;
    // Reject path-like values (same rule as compact serializer).
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(trimmed)) return undefined;
    return trimmed;
  } catch (err) {
    console.debug('[omnimux-workflow] readUiContextWorkspaceId failed:', err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

/** 从工作台信封取当前会话 id（画布登记要用它反查工作区目录）。 */
export function readUiContextSessionId(
  getActiveView?: WorkbenchMailboxSeat['getActiveView'],
): string | undefined {
  if (typeof getActiveView !== 'function') return undefined;
  try {
    const active = getActiveView();
    const id = (active?.uiContext as { sessionId?: string } | null | undefined)?.sessionId ?? active?.sessionId;
    if (typeof id !== 'string' || id.trim().length === 0) return undefined;
    return id.trim();
  } catch {
    return undefined;
  }
}

/** 从工具执行上下文 (exec) 中安全解析当前会话与工作区物理目录 */
export function extractSessionContext(exec: unknown): {
  sessionId?: string;
  workspaceDir?: string;
} {
  if (!exec || typeof exec !== 'object') return {};
  const e = exec as {
    agent?: {
      id?: string;
      session?: {
        id?: string;
        header?: { cwd?: string };
      };
    };
    session?: {
      id?: string;
      header?: { cwd?: string };
    };
  };
  const sessionId =
    e.agent?.session?.id ||
    (typeof e.agent?.id === 'string' && !e.agent.id.startsWith('agent-') ? e.agent.id : undefined) ||
    e.session?.id;
  const workspaceDir =
    e.agent?.session?.header?.cwd ||
    e.session?.header?.cwd;
  return {
    sessionId: typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined,
    workspaceDir: typeof workspaceDir === 'string' && workspaceDir.trim() ? workspaceDir.trim() : undefined,
  };
}

/**
 * Issue #2104：画布一旦在工作区里诞生，就把它登记成该工作区项目的创作页。
 * best-effort —— 登记不可用或失败都不得影响画布本身的操作结果。
 */
export async function bindCanvasWorkspaceProject(
  deps: Pick<WorkflowAgentDeps, 'bindWorkspaceProject' | 'getActiveView'>,
  workspaceId: string | undefined,
  title?: string | null,
  context?: { sessionId?: string; workspaceDir?: string },
): Promise<void> {
  const bind = deps.bindWorkspaceProject;
  if (typeof bind !== 'function') return;
  if (typeof workspaceId !== 'string' || workspaceId.trim() === '') return;
  const sessionId = context?.sessionId || readUiContextSessionId(deps.getActiveView) || null;
  const workspaceDir = context?.workspaceDir || null;
  try {
    await bind({
      canvasWorkspaceId: workspaceId.trim(),
      sessionId,
      workspaceDir,
      title: title ?? null,
    });
  } catch {
    // 登记是副作用，不是工具契约的一部分。
  }
}

export type WorkspaceResolutionSource =
  | 'explicit'
  | 'session-binding'
  | 'ui-context'
  | 'project-default'
  | 'name';

export interface ResolveWorkspaceOptions {
  getActiveView?: WorkbenchMailboxSeat['getActiveView'];
  projectStore?: import('../../projects/ProjectStore.ts').ProjectStore;
  sessionPageStore?: import('../../projects/SessionPageStore.ts').SessionPageStore;
  assetsStore?: import('../workspace/ProjectAssetsStore.ts').ProjectAssetsStore;
  fetchLibraryDetail?: import('../workspace/ProjectAssetsStore.ts').FetchLibraryDetail;
  resolveSessionWorkspaceDir?: (sessionId: string) => string | undefined;
  sessionContext?: { sessionId?: string; workspaceDir?: string };
}

/**
 * Resolve a workspace target with session-isolated bindings and project boundary guards.
 * Priority: explicit workspace_id > session-binding (Host SSOT) > session-scoped ui_context > project default page > unique workspace_name.
 * Never falls back to another session's viewport, "latest", or "only workspace in store".
 */
export function resolveWorkspace(
  store: WorkspaceStore,
  workspaceId: string | undefined,
  workspaceName: string | undefined,
  options?: ResolveWorkspaceOptions,
): {
  snapshot: CanvasWorkspaceSnapshot;
  source: WorkspaceResolutionSource;
} | { error: string; message: string } {
  // 解析当前会话的工作区物理目录
  let workspaceDir = options?.sessionContext?.workspaceDir;
  const sessionId = options?.sessionContext?.sessionId;
  if (!workspaceDir && sessionId && options?.resolveSessionWorkspaceDir) {
    try {
      workspaceDir = options.resolveSessionWorkspaceDir(sessionId);
    } catch (err) {
      console.debug('[omnimux-workflow] resolveSessionWorkspaceDir failed:', err instanceof Error ? err.message : String(err));
    }
  }

  const project = options?.projectStore && workspaceDir
    ? options.projectStore.findByRoot(workspaceDir)
    : null;
  const allowedProjectCanvasIds = project
    ? new Set((project.pages || []).map((p) => p.canvasWorkspaceId).filter(Boolean))
    : null;

  if (workspaceId) {
    // Boundary Guard: 校验传入的 workspaceId 是否属于当前会话项目
    if (project && allowedProjectCanvasIds && !allowedProjectCanvasIds.has(workspaceId)) {
      return errorBody(
        'outside-project-boundary',
        `workspace "${workspaceId}" does not belong to current project "${project.title}"`,
      );
    }

    const hit = withWorkspace(store, workspaceId, (snapshot) => ({
      snapshot,
      source: 'explicit' as const,
    }));
    return hit;
  }

  // Host session page binding wins over potentially stale UI viewport heartbeats.
  if (options?.sessionPageStore && sessionId) {
    if (project) {
      const bound = options.sessionPageStore.resolveForProject(sessionId, project);
      if (bound.source === 'session' && bound.page?.canvasWorkspaceId) {
        const hit = withWorkspace(store, bound.page.canvasWorkspaceId, (snapshot) => ({
          snapshot,
          source: 'session-binding' as const,
        }));
        if (!('error' in hit)) return hit;
      }
    } else {
      const binding = options.sessionPageStore.get(sessionId);
      if (binding?.canvasWorkspaceId) {
        const hit = withWorkspace(store, binding.canvasWorkspaceId, (snapshot) => ({
          snapshot,
          source: 'session-binding' as const,
        }));
        if (!('error' in hit)) return hit;
      }
    }
  }

  const fromUi = readUiContextWorkspaceId(options?.getActiveView, sessionId);
  if (fromUi) {
    if (!allowedProjectCanvasIds || allowedProjectCanvasIds.has(fromUi)) {
      const hit = withWorkspace(store, fromUi, (snapshot) => ({
        snapshot,
        source: 'ui-context' as const,
      }));
      return hit;
    }
  }

  // 兜底采用当前项目的默认创作页
  if (project) {
    const activeCanvasId =
      project.pages?.find((p) => p.id === project.activePageId)?.canvasWorkspaceId ||
      project.pages?.[0]?.canvasWorkspaceId;
    if (activeCanvasId) {
      const hit = withWorkspace(store, activeCanvasId, (snapshot) => ({
        snapshot,
        source: 'project-default' as const,
      }));
      if (!('error' in hit)) return hit;
    }
  }

  if (workspaceName) {
    const allMatches = store.list().filter((row) => row.name === workspaceName);
    const matches = allowedProjectCanvasIds
      ? allMatches.filter((row) => allowedProjectCanvasIds.has(row.id))
      : allMatches;
    const first = matches[0];
    if (matches.length === 0 || !first) {
      if (project && allMatches.length > 0) {
        return errorBody(
          'outside-project-boundary',
          `workspace "${workspaceName}" does not belong to current project "${project.title}"`,
        );
      }
      return errorBody('workspace-not-found', `no workspace named "${workspaceName}"`);
    }
    if (matches.length > 1) {
      return errorBody(
        'ambiguous-workspace-name',
        `multiple workspaces named "${workspaceName}" — pass workspace_id instead`,
      );
    }
    return withWorkspace(store, first.id, (snapshot) => ({
      snapshot,
      source: 'name' as const,
    }));
  }

  return errorBody(
    'no-current-workspace',
    'no workspace_id and no current canvas in ui_context — open a canvas tab, pass workspace_id, or call workflow_list only when the user must choose',
  );
}

/**
 * Resolve target workspace id for write tools.
 * Same priority as resolveWorkspace; returns only the id for mutate paths.
 */
export function resolveTargetWorkspaceId(
  store: WorkspaceStore,
  args: Record<string, unknown>,
  options?: ResolveWorkspaceOptions,
): { workspaceId: string; source: WorkspaceResolutionSource } | { error: string; message: string } {
  const resolved = resolveWorkspace(
    store,
    readString(args, 'workspace_id'),
    readString(args, 'workspace_name'),
    options,
  );
  if ('error' in resolved) return resolved;
  return { workspaceId: resolved.snapshot.id, source: resolved.source };
}

/** Shared parameter description for optional workspace_id on write/read tools. */
export const WORKSPACE_ID_PARAM_DESC =
  'Workspace id. Omit to target the current session bound creation page (or ui_context fallback). Use workflow_page to switch/create pages independently per session.';

export async function waitForTerminal(
  executionManager: ExecutionManager,
  executionId: string,
  timeoutMs: number,
): Promise<{ snapshot: ExecutionSnapshot | null; timedOut: boolean }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = executionManager.getSnapshot(executionId);
    if (!snapshot) return { snapshot: null, timedOut: false };
    if (TERMINAL_STATUSES.has(snapshot.status)) return { snapshot, timedOut: false };
    if (Date.now() >= deadline) return { snapshot, timedOut: true };
    await sleep(RUN_POLL_INTERVAL_MS);
  }
}

export function workspaceSummary(workspace: CanvasWorkspaceSnapshot): Record<string, unknown> {
  return {
    id: workspace.id,
    name: workspace.name,
    version: workspace.version,
    nodeCount: workspace.nodes.length,
    edgeCount: workspace.edges.length,
  };
}

/**
 * Validate a tool for a material type. Returns the tool string on success
 * (default when omitted) or an error envelope.
 */
export function resolveTool(
  materialType: MaterialType,
  tool: unknown,
): { tool: MaterialTool } | { error: string; message: string } {
  if (tool === undefined) return { tool: DEFAULT_MATERIAL_TOOL[materialType] };
  const valid = MATERIAL_TOOLS[materialType] as readonly string[];
  if (typeof tool !== 'string' || !valid.includes(tool)) {
    return errorBody(
      'invalid-args',
      `tool must be one of ${valid.join(', ')} for material_type ${materialType} (got ${JSON.stringify(tool)})`,
    );
  }
  return { tool: tool as MaterialTool };
}

export function readPosition(args: Record<string, unknown>): { x: number; y: number } | undefined {
  const raw = args.position;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const pos = raw as Record<string, unknown>;
  if (typeof pos.x !== 'number' || typeof pos.y !== 'number') return undefined;
  return { x: pos.x, y: pos.y };
}

/** Default placement: right of the rightmost node, same row cadence as the user flow. */
export function defaultNodePosition(snapshot: CanvasWorkspaceSnapshot): { x: number; y: number } {
  if (snapshot.nodes.length === 0) return { x: 120, y: 120 };
  const maxX = Math.max(...snapshot.nodes.map((node) => node.position.x));
  return { x: maxX + 420, y: 120 };
}
