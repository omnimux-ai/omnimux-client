/**
 * Unified Toast facade backed by `canvasNoticeService` & `CanvasNoticeHost`.
 *
 * Inside the canvas, `CanvasNoticeHost` is already mounted once in `CanvasEditor`.
 * Outside the canvas (e.g. isolated unit/DOM tests), `#wf-toast-root` is lazily mounted
 * on demand so there is always at most one top-center notification stack.
 */

import { canvasNoticeService } from '../editor/notices/canvasNoticeService.ts';
import { ensureFallbackNoticeHost } from '../editor/notices/fallbackNoticeHost.tsx';

export type ToastType = 'success' | 'warning' | 'error' | 'info';

function show(type: ToastType, content: string, durationMs?: number): void {
  ensureFallbackNoticeHost();
  const resolvedTtl = durationMs ?? (type === 'error' || type === 'warning' ? 4000 : 2800);
  canvasNoticeService.publish({
    kind: 'toast',
    level: type,
    message: content,
    ttlMs: resolvedTtl,
    dedupeKey: `toast:${type}:${content}`,
  });
}

export const toast = {
  success: (content: string, durationMs?: number) => show('success', content, durationMs),
  warning: (content: string, durationMs?: number) => show('warning', content, durationMs),
  error: (content: string, durationMs?: number) => show('error', content, durationMs),
  info: (content: string, durationMs?: number) => show('info', content, durationMs),
};
