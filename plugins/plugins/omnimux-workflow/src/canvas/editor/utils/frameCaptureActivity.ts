/**
 * 片段截图请求的跨组件活跃登记（委托 derivedTaskActivity 统一真源）。
 */

import {
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from './derivedTaskActivity.ts';
import { VIDEO_FRAME_CAPTURE_ORIGIN } from './planVideoFrameCaptureDownstream.ts';

export function registerFrameCapture(nodeId: string): void {
  registerDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, nodeId);
}

export function releaseFrameCapture(nodeId: string): void {
  releaseDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, nodeId);
}

export function isFrameCaptureActive(nodeId: string): boolean {
  return isDerivedTaskActive(VIDEO_FRAME_CAPTURE_ORIGIN, nodeId);
}

/** Test-only: forget all in-flight registrations. */
export function clearFrameCaptureActivity(): void {
  clearDerivedTaskActivity(VIDEO_FRAME_CAPTURE_ORIGIN);
}

export function shouldSelfHealFrameCaptureNode(
  data: Record<string, unknown> | undefined,
  nodeId: string,
): boolean {
  return shouldSelfHealDerivedTaskNode(data, nodeId) === VIDEO_FRAME_CAPTURE_ORIGIN;
}
