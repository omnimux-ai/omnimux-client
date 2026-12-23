import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { FullscreenImagePreview } from './FullscreenImagePreview.jsx';

const HOST_CONTAINER_ID = 'omnimux-fullscreen-preview-host';

/**
 * 在 document.body 挂载单例全屏顶层图片预览宿主，并向共享 Store 注册 hostCount。
 * 宿主卸载时销毁 React root、释放 DOM 容器并注销 hostCount。
 *
 * @param {{ effect?: Function, locale?: { bind?: Function } }} ctx
 */
export function mountFullscreenPreviewHost(ctx) {
  if (typeof document === 'undefined' || !document.body) return;
  if (typeof ctx?.effect !== 'function') return;

  ctx.effect(() => {
    const store = getGlobalMediaViewerStore();
    const unregisterHost = store.registerFullscreenHost();
    const container = document.createElement('div');
    container.id = HOST_CONTAINER_ID;
    document.body.appendChild(container);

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

    const root = createRoot(container);
    root.render(createElement(FullscreenImagePreview, { t }));

    return () => {
      try {
        root.unmount();
      } finally {
        container.remove();
        unregisterHost();
      }
    };
  }, 'omnimux-viewer: fullscreen image preview host');
}
