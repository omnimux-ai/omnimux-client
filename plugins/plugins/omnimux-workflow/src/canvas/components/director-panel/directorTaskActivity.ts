/**
 * Director task node registry & pure helpers.
 * Kept separate from DERIVED_TASK_ORIGINS / toolbarDerivedTaskContract.ts so
 * Director canvas task nodes track activity, orphan self-heal, and retry
 * metadata independently.
 */

export const DIRECTOR_TASK_ORIGINS = [
  'director_clay_video',
  'director_screenshot',
  'director_panorama',
  'director_scene_layout',
] as const;

export type DirectorTaskOrigin = (typeof DIRECTOR_TASK_ORIGINS)[number];

export const DIRECTOR_RETRY_EVENT = 'omnimux-director:retry-node';

const DIRECTOR_ORIGIN_SET: ReadonlySet<string> = new Set(DIRECTOR_TASK_ORIGINS);
const activeTasks = new Map<string, Set<string>>();

function taskKey(origin: DirectorTaskOrigin, nodeId: string): string {
  return `${origin}:${nodeId}`;
}

export function isDirectorTaskOrigin(origin: unknown): origin is DirectorTaskOrigin {
  return typeof origin === 'string' && DIRECTOR_ORIGIN_SET.has(origin);
}

export function registerDirectorTask(origin: DirectorTaskOrigin, nodeId: string): void {
  if (!nodeId) return;
  const key = taskKey(origin, nodeId);
  let set = activeTasks.get(key);
  if (!set) {
    set = new Set();
    activeTasks.set(key, set);
  }
  set.add(nodeId);
}

export function releaseDirectorTask(origin: DirectorTaskOrigin, nodeId: string): void {
  if (!nodeId) return;
  const key = taskKey(origin, nodeId);
  const set = activeTasks.get(key);
  if (!set) return;
  set.delete(nodeId);
  if (set.size === 0) activeTasks.delete(key);
}

export function isDirectorTaskActive(origin: DirectorTaskOrigin, nodeId: string): boolean {
  if (!nodeId) return false;
  const set = activeTasks.get(taskKey(origin, nodeId));
  return Boolean(set && set.size > 0);
}

export function clearAllDirectorTasks(): void {
  activeTasks.clear();
}

export interface DirectorTaskNodeLike {
  id: string;
  type?: string;
  data?: Record<string, unknown>;
}

/**
 * Determine whether a persisted Director task node is orphaned (still marked
 * generating/running on mount with no live in-memory task registration).
 */
export function shouldSelfHealDirectorTaskNode(node: DirectorTaskNodeLike): boolean {
  const origin = node?.data?.origin;
  if (!isDirectorTaskOrigin(origin)) return false;
  const status = node.data?.status;
  const executionStatus = node.data?.executionStatus;
  const looksRunning = status === 'generating' || executionStatus === 'running';
  return looksRunning && !isDirectorTaskActive(origin, node.id);
}

/**
 * Build an upfront downstream `material` (`nodeKind: 'import'`) task node and
 * `director -> material` edge for Clay Video, Screenshot, Panorama, or Scene Layout.
 */
export function buildDirectorTaskNodeAndEdge<TNode extends Record<string, unknown>, TEdge extends Record<string, unknown>>(params: {
  taskNodeId: string;
  sourceNodeId: string;
  origin: DirectorTaskOrigin;
  label: string;
  materialType: 'image' | 'video';
  position: { x: number; y: number };
  payload?: Record<string, unknown>;
}): { node: TNode; edge: TEdge } {
  const node = {
    id: params.taskNodeId,
    type: 'material',
    position: params.position,
    data: {
      nodeKind: 'import',
      label: params.label,
      materialType: params.materialType,
      origin: params.origin,
      status: 'generating',
      executionStatus: 'running',
      directorSourceNodeId: params.sourceNodeId,
      directorTaskMeta: params.payload ? { ...params.payload } : {},
      errorMessage: undefined,
    },
  } as unknown as TNode;
  const edge = {
    id: `director-task-edge-${params.taskNodeId}`,
    source: params.sourceNodeId,
    target: params.taskNodeId,
    sourceHandle: 'out',
    targetHandle: 'in',
  } as unknown as TEdge;
  return { node, edge };
}

export function buildDirectorTaskCompletePatch(patch?: Record<string, unknown>): Record<string, unknown> {
  return {
    status: 'completed',
    executionStatus: 'succeeded',
    errorMessage: undefined,
    ...(patch ?? {}),
  };
}

export function buildDirectorTaskFailPatch(error: string): Record<string, unknown> {
  return {
    status: 'failed',
    executionStatus: 'failed',
    errorMessage: error || '任务未完成，请重试',
  };
}

/**
 * Pure helper to self-heal orphaned `director_*` nodes in a node list without
 * mutating the input array or deleting failed nodes.
 */
export function selfHealDirectorTaskNodes<T extends DirectorTaskNodeLike>(
  nodes: readonly T[],
  message = '任务已中断，请重试',
): { nodes: T[]; healedIds: string[] } {
  const healedIds: string[] = [];
  const next = nodes.map((node) => {
    if (!shouldSelfHealDirectorTaskNode(node)) return node;
    healedIds.push(node.id);
    return {
      ...node,
      data: {
        ...(node.data ?? {}),
        ...buildDirectorTaskFailPatch(message),
      },
    };
  });
  return { nodes: healedIds.length > 0 ? next : [...nodes], healedIds };
}
