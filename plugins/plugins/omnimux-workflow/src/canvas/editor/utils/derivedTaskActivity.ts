/**
 * 工具栏派生下游任务的统一跨组件活跃登记与失联自愈判断。
 *
 * 所有通过节点工具栏新建的异步下游任务（提取素材、语音识别、提取音频、
 * 深度视频、内容拆解表、分镜表、片段截图）共用本登记表：
 * - 请求发起前先 registerDerivedTask(origin, targetNodeId)，finally 中释放；
 * - 节点挂载时通过 shouldSelfHealDerivedTaskNode 判断是否已失联
 *   （仍停留在 running/generating，但当前渲染器没有对应活跃请求）；
 * - 就地重试时用 isDerivedTaskActive(origin, nodeId) 防重复并发提交。
 */

export const DERIVED_TASK_ORIGINS = [
  'video_extraction',
  'speech_to_text',
  'audio_extract',
  'video_depth',
  'video_deconstruct',
  'video_storyboard',
  'video_frame_capture',
] as const;

export type DerivedTaskOrigin = (typeof DERIVED_TASK_ORIGINS)[number];

const DERIVED_TASK_ORIGIN_SET = new Set<string>(DERIVED_TASK_ORIGINS);

const activeByOrigin = new Map<DerivedTaskOrigin, Set<string>>();

function getBucket(origin: DerivedTaskOrigin): Set<string> {
  let bucket = activeByOrigin.get(origin);
  if (!bucket) {
    bucket = new Set<string>();
    activeByOrigin.set(origin, bucket);
  }
  return bucket;
}

export function registerDerivedTask(origin: DerivedTaskOrigin, nodeId: string): void {
  if (!nodeId) return;
  getBucket(origin).add(nodeId);
}

export function releaseDerivedTask(origin: DerivedTaskOrigin, nodeId: string): void {
  if (!nodeId) return;
  activeByOrigin.get(origin)?.delete(nodeId);
}

export function isDerivedTaskActive(origin: DerivedTaskOrigin, nodeId: string): boolean {
  if (!nodeId) return false;
  return activeByOrigin.get(origin)?.has(nodeId) ?? false;
}

/** Test-only: forget all in-flight registrations for one or all origins. */
export function clearDerivedTaskActivity(origin?: DerivedTaskOrigin): void {
  if (origin) {
    activeByOrigin.delete(origin);
    return;
  }
  activeByOrigin.clear();
}

/**
 * 判断持久化节点是否为「失联的派生任务节点」：
 * - data.origin 属于 7 类工具栏派生来源；
 * - 仍处于 executionStatus === 'running' 或 status === 'generating'；
 * - 当前渲染器不存在该节点的活跃请求。
 *
 * 命中的话返回对应 origin，否则返回 null；源节点绝不受影响。
 */
export function shouldSelfHealDerivedTaskNode(
  data: Record<string, unknown> | undefined,
  nodeId: string,
): DerivedTaskOrigin | null {
  if (!data || !nodeId) return null;
  const origin = data.origin;
  if (typeof origin !== 'string' || !DERIVED_TASK_ORIGIN_SET.has(origin)) return null;
  const typedOrigin = origin as DerivedTaskOrigin;
  const isRunning = data.executionStatus === 'running' || data.status === 'generating';
  if (!isRunning) return null;
  if (isDerivedTaskActive(typedOrigin, nodeId)) return null;
  return typedOrigin;
}
