/**
 * 工具栏派生下游节点统一契约与无重叠槽位计算。
 *
 * 全部 7 个节点工具栏派生操作共享同一规则：
 * 1. 按钮只作为纯触发器（不切换进行中文字、不因任务运行禁用、不写源节点状态）；
 * 2. 每次点击新建独立下游节点并建立 out -> in 连线（继承父分组并按需扩张包围盒）；
 * 3. 无配置参数的工具（当前 7 个）采用 `immediate` 模式立即在新建卡片内执行；
 *    未来带配置参数的工具采用 `configure-before-run` 模式，新建空白配置卡并选中展开面板，
 *    用户确认参数提交后再开始执行；
 * 4. 失败或中断后的重试留在对应下游卡片内就地重跑，不新建重复节点。
 */

import type { DerivedTaskOrigin } from './derivedTaskActivity.ts';

export type ToolbarDerivedExecutionMode = 'immediate' | 'configure-before-run';

export interface ToolbarDerivedActionSpec {
  id: string;
  origin: DerivedTaskOrigin;
  executionMode: ToolbarDerivedExecutionMode;
  spawnPolicy: 'always-create';
  buttonShowsTaskStatus: false;
  sourceNodeMutation: 'none';
}

export const TOOLBAR_DERIVED_ACTION_REGISTRY: readonly ToolbarDerivedActionSpec[] = [
  {
    id: 'extract-video',
    origin: 'video_extraction',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'speech-to-text',
    origin: 'speech_to_text',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'extract-audio',
    origin: 'audio_extract',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'depth-video',
    origin: 'video_depth',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'deconstruct-video',
    origin: 'video_deconstruct',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'storyboard-video',
    origin: 'video_storyboard',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'capture-frame',
    origin: 'video_frame_capture',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'clip-trim',
    origin: 'video_trim',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-crop',
    origin: 'video_crop',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'remove-subtitle',
    origin: 'video_remove_subtitle',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'separate-av-video',
    origin: 'video_separate_video',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'separate-av-audio',
    origin: 'video_separate_audio',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-rotate',
    origin: 'image_rotate',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-crop',
    origin: 'image_crop',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-grid-split',
    origin: 'image_grid_split',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-annotate',
    origin: 'image_annotate',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'reverse-prompt',
    origin: 'video_reverse_prompt',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'frame-breakdown',
    origin: 'video_frame_breakdown',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'smart-matting',
    origin: 'video_matting',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'multilingual-dub',
    origin: 'video_dubbing',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-retime',
    origin: 'video_retime',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-merge',
    origin: 'video_merge',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-scene-split',
    origin: 'video_scene_split',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-remove-watermark',
    origin: 'image_remove_watermark',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-transcribe',
    origin: 'video_transcribe',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'audio-separate-stems',
    origin: 'audio_separate_stems',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'audio-translate',
    origin: 'audio_translate',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'video-compare',
    origin: 'video_compare',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
  {
    id: 'image-slideshow',
    origin: 'image_slideshow',
    executionMode: 'immediate',
    spawnPolicy: 'always-create',
    buttonShowsTaskStatus: false,
    sourceNodeMutation: 'none',
  },
] as const;

export interface DerivedSlotGraphNode {
  id: string;
  parentId?: string;
  position?: { x: number; y: number };
}

export interface FindDerivedDownstreamPositionInput {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  nodeWidth?: number;
  estimatedHeight?: number;
  parentGroupId?: string;
  currentNodes: DerivedSlotGraphNode[];
  horizontalGap?: number;
  preferredYOffset?: number;
  rowStep?: number;
  overlapX?: number;
  overlapY?: number;
  maxSteps?: number;
}

/**
 * 在源节点右侧同分组作用域内查找第一个不与已有节点重叠的纵向空槽。
 */
export function findDerivedDownstreamPosition(
  input: FindDerivedDownstreamPositionInput,
): { x: number; y: number } {
  const sourceWidth =
    Number.isFinite(input.sourceNodeWidth) && input.sourceNodeWidth > 0
      ? input.sourceNodeWidth
      : 350;
  const horizontalGap =
    typeof input.horizontalGap === 'number' && Number.isFinite(input.horizontalGap)
      ? input.horizontalGap
      : 120;
  const preferredYOffset =
    typeof input.preferredYOffset === 'number' && Number.isFinite(input.preferredYOffset)
      ? input.preferredYOffset
      : 0;
  const estimatedHeight =
    typeof input.estimatedHeight === 'number' && Number.isFinite(input.estimatedHeight) && input.estimatedHeight > 0
      ? input.estimatedHeight
      : 260;
  const rowStep =
    typeof input.rowStep === 'number' && Number.isFinite(input.rowStep) && input.rowStep > 0
      ? input.rowStep
      : Math.max(estimatedHeight + 48, 360);
  const overlapX =
    typeof input.overlapX === 'number' && Number.isFinite(input.overlapX) && input.overlapX > 0
      ? input.overlapX
      : 420;
  const overlapY =
    typeof input.overlapY === 'number' && Number.isFinite(input.overlapY) && input.overlapY > 0
      ? input.overlapY
      : estimatedHeight;
  const maxSteps =
    typeof input.maxSteps === 'number' && Number.isFinite(input.maxSteps) && input.maxSteps > 0
      ? input.maxSteps
      : 50;

  const targetX = input.sourcePosition.x + sourceWidth + horizontalGap;
  const overlapsAnyNode = (y: number): boolean =>
    input.currentNodes.some((node) => {
      if (!node.position || node.id === input.sourceNodeId) return false;
      if (input.parentGroupId && node.parentId !== input.parentGroupId) return false;
      if (!input.parentGroupId && node.parentId) return false;
      return Math.abs(node.position.x - targetX) < overlapX && Math.abs(node.position.y - y) < overlapY;
    });

  let targetY = input.sourcePosition.y + preferredYOffset;
  for (let step = 0; step < maxSteps && overlapsAnyNode(targetY); step += 1) {
    targetY += rowStep;
  }

  return { x: targetX, y: targetY };
}
