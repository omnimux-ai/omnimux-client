/**
 * 片段截图请求的跨组件活跃登记（镜像 depthConversionActivity.ts）。
 *
 * 页面重载或宿主重启后，仍停留 `executionStatus: 'running'` 且无本渲染器活跃请求的
 * `origin === 'video_frame_capture'` 图片节点会被收敛为可重试错误态。
 */

import { VIDEO_FRAME_CAPTURE_ORIGIN } from './planVideoFrameCaptureDownstream.ts';

const activeFrameCaptures = new Set<string>();

export function registerFrameCapture(nodeId: string): void {
  if (nodeId) activeFrameCaptures.add(nodeId);
}

export function releaseFrameCapture(nodeId: string): void {
  if (nodeId) activeFrameCaptures.delete(nodeId);
}

export function isFrameCaptureActive(nodeId: string): boolean {
  return activeFrameCaptures.has(nodeId);
}

/** Test-only: forget all in-flight registrations. */
export function clearFrameCaptureActivity(): void {
  activeFrameCaptures.clear();
}

export function shouldSelfHealFrameCaptureNode(
  data: Record<string, unknown> | undefined,
  nodeId: string,
): boolean {
  if (!data) return false;
  if (data.origin !== VIDEO_FRAME_CAPTURE_ORIGIN) return false;
  if (data.executionStatus !== 'running') return false;
  return !activeFrameCaptures.has(nodeId);
}
