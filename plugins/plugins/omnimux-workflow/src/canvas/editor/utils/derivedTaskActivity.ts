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

export const IMAGE_ROTATE_ORIGIN = 'image_rotate';
export const IMAGE_CROP_ORIGIN = 'image_crop';
export const IMAGE_GRID_SPLIT_ORIGIN = 'image_grid_split';
export const IMAGE_ANNOTATE_ORIGIN = 'image_annotate';
export const IMAGE_REMOVE_WATERMARK_ORIGIN = 'image_remove_watermark';

export const DERIVED_TASK_ORIGINS = [
  'video_extraction',
  'speech_to_text',
  'audio_extract',
  'video_depth',
  'video_deconstruct',
  'video_storyboard',
  'video_frame_capture',
  'video_trim',
  'video_crop',
  'video_remove_subtitle',
  'video_separate_video',
  'video_separate_audio',
  IMAGE_ROTATE_ORIGIN,
  IMAGE_CROP_ORIGIN,
  IMAGE_GRID_SPLIT_ORIGIN,
  IMAGE_ANNOTATE_ORIGIN,
  'video_reverse_prompt',
  'video_frame_breakdown',
  'video_matting',
  'video_dubbing',
  'video_retime',
  'video_merge',
  'video_scene_split',
  IMAGE_REMOVE_WATERMARK_ORIGIN,
  'video_transcribe',
  'audio_separate_stems',
  'audio_translate',
  'video_compare',
  'image_slideshow',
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

export interface DerivedTargetActiveInput {
  workspaceId: string;
  targetNodeId: string;
  currentWorkspaceId?: string | null;
  currentNodes: Array<{ id: string; data?: Record<string, unknown> }>;
}

/**
 * 判断异步派生任务结算前，原工作区与目标下游节点是否仍有效。
 * 任一条件不满足即 fail-closed：组件已卸载 / currentWorkspaceId === null、已切换工作区、
 * 目标节点已被删除、或目标节点归属工作区不匹配。
 */
export function isDerivedTargetStillActive(input: DerivedTargetActiveInput): boolean {
  if (!input.workspaceId || !input.targetNodeId) return false;
  if (input.currentWorkspaceId !== undefined && input.currentWorkspaceId !== input.workspaceId) {
    return false;
  }
  const target = input.currentNodes.find((node) => node.id === input.targetNodeId);
  if (!target) return false;
  const rawWs = target.data?.__workspaceId;
  const targetWs = typeof rawWs === 'string' ? rawWs.trim() : '';
  if (targetWs && targetWs !== input.workspaceId) return false;
  return true;
}
