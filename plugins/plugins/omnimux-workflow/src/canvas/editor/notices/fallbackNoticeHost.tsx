/**
 * Fallback notice host mount helper — keeps `canvasNoticeService.ts` React-free while ensuring
 * isolated renders (e.g. standalone ConfigPanel / StyleLibraryModal tests stubbing `ui/toast`)
 * still lazily mount a single `#wf-toast-root` with `<CanvasNoticeHost isFallbackRoot />`.
 */

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { canvasNoticeService } from './canvasNoticeService.ts';
import { CanvasNoticeHost } from './CanvasNoticeHost.tsx';

let fallbackRoot: Root | null = null;
let fallbackEl: HTMLElement | null = null;

export function ensureFallbackNoticeHost(): void {
  if (typeof document === 'undefined') return;
  if (canvasNoticeService.hasMountedHost()) return;
  const existing = document.getElementById('wf-toast-root');
  if (existing && fallbackRoot && fallbackEl === existing) return;

  const container = existing ?? document.createElement('div');
  if (!existing) {
    container.id = 'wf-toast-root';
    document.body.appendChild(container);
  }
  fallbackEl = container;
  fallbackRoot = createRoot(container);
  fallbackRoot.render(<CanvasNoticeHost service={canvasNoticeService} isFallbackRoot />);
}

canvasNoticeService.setFallbackHostMount(ensureFallbackNoticeHost);
