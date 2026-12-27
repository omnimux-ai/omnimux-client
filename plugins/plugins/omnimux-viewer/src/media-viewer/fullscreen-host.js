import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';

const HOST_CONTAINER_ID = 'omnimux-fullscreen-preview-host';

/**
 * 在 document.body 挂载单例全屏顶层图片预览宿主，并向共享 Store 注册 hostCount。
 * 宿主仅在 fullscreenPreview.open 为真时按需加载 client.stage.js 并创建 React root。
 *
 * @param {{ effect?: Function, locale?: { bind?: Function } }} ctx
 * @param {() => Promise<{ FullscreenImagePreview?: any }>} loadStageChunk
 */
export function mountLazyFullscreenPreviewHost(ctx, loadStageChunk) {
  if (typeof document === 'undefined' || !document.body) return;
  if (typeof ctx?.effect !== 'function') return;

  ctx.effect(() => {
    const store = getGlobalMediaViewerStore();
    const unregisterHost = store.registerFullscreenHost();
    let container = null;
    let root = null;
    let disposed = false;
    let loading = false;

    let boundLocale = null;
    let localeFailed = false;
    const t = (key) => {
      if (!boundLocale && !localeFailed) {
        try {
          boundLocale = ctx.locale?.bind?.('tool.viewer') || null;
        } catch (err) {
          localeFailed = true;
          console.warn('[omnimux-viewer] fullscreen locale bind failed:', err?.message || err);
        }
      }
      if (!boundLocale) return key;
      const val = boundLocale(key);
      return val && val !== key ? val : key;
    };

    const mountIfNeeded = () => {
      if (disposed || root || loading) return;
      const snap = store.getSnapshot?.();
      if (!snap?.fullscreenPreview?.open) return;
      loading = true;
      loadStageChunk().then((mod) => {
        loading = false;
        if (disposed || root || !mod?.FullscreenImagePreview) return;
        container = document.createElement('div');
        container.id = HOST_CONTAINER_ID;
        document.body.appendChild(container);
        root = createRoot(container);
        root.render(createElement(mod.FullscreenImagePreview, { t }));
      }).catch(() => {
        loading = false;
      });
    };

    const unsub = store.subscribe?.(mountIfNeeded);
    mountIfNeeded();

    return () => {
      disposed = true;
      unsub?.();
      try {
        root?.unmount();
      } finally {
        container?.remove();
        unregisterHost();
      }
    };
  }, 'omnimux-viewer: fullscreen image preview host');
}
