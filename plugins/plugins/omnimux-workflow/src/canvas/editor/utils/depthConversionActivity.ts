/**
 * 深度视频转换的跨组件活跃登记（委托 derivedTaskActivity 统一真源）。
 */

import {
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from './derivedTaskActivity.ts';
import { VIDEO_DEPTH_ORIGIN } from './planVideoDepthDownstream.ts';

export function registerDepthConversion(nodeId: string): void {
  registerDerivedTask(VIDEO_DEPTH_ORIGIN, nodeId);
}

export function releaseDepthConversion(nodeId: string): void {
  releaseDerivedTask(VIDEO_DEPTH_ORIGIN, nodeId);
}

export function isDepthConversionActive(nodeId: string): boolean {
  return isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, nodeId);
}

/** Test-only: forget all in-flight registrations. */
export function clearDepthConversionActivity(): void {
  clearDerivedTaskActivity(VIDEO_DEPTH_ORIGIN);
}

/**
 * 持久化的深度节点是否「失联」：仍在 running/generating，但当前渲染器没有在跑它。
 * 只命中 `origin === 'video_depth'` 的派生节点，源视频节点不受影响。
 */
export function shouldSelfHealDepthNode(
  data: Record<string, unknown> | undefined,
  nodeId: string,
): boolean {
  return shouldSelfHealDerivedTaskNode(data, nodeId) === VIDEO_DEPTH_ORIGIN;
}
