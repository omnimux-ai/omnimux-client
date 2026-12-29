/**
 * Assistant Message Media Tail Card & Gallery DOM Renderer.
 * Renders single-item preview cards and multi-item galleries at assistant bubble tails.
 */

import { getGlobalMediaViewerStore, MEDIA_VIEWER_TAB_ID } from '@omnimux/client-shared/media-viewer-store';
import { currentSessionId } from '../workbench/host-adapter.js';
import {
  clampRatio,
  DEFAULT_VIDEO_FALLBACK_RATIO,
  STAGE_CLAMP_CONFIG,
} from './assistant-media-extract.ts';
import type { DetectedMedia } from './assistant-media-extract.ts';

function createCanvasBtn(doc: Document, label = "画布"): HTMLButtonElement {
  const canvasBtn = doc.createElement("button"); // exempt-ui01: 消息卡片悬浮画布按钮
  canvasBtn.className = "omx-chat-media-tail__canvas-btn";
  canvasBtn.title = "进入画布";
  canvasBtn.setAttribute("aria-label", "进入画布");

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(svgNS, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const circles = [
    { cx: "13.5", cy: "6.5" },
    { cx: "17.5", cy: "10.5" },
    { cx: "8.5", cy: "7.5" },
    { cx: "6.5", cy: "12.5" },
  ];
  for (const c of circles) {
    const circle = doc.createElementNS(svgNS, "circle");
    circle.setAttribute("cx", c.cx);
    circle.setAttribute("cy", c.cy);
    circle.setAttribute("r", ".5");
    circle.setAttribute("fill", "currentColor");
    svg.appendChild(circle);
  }

  const path = doc.createElementNS(svgNS, "path");
  path.setAttribute("d", "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z");
  svg.appendChild(path);

  canvasBtn.appendChild(svg);

  const span = doc.createElement("span");
  span.textContent = label;
  canvasBtn.appendChild(span);
  return canvasBtn;
}

function createVideoThumbnail(doc: Document, url: string): HTMLVideoElement {
  const video = doc.createElement('video');
  video.src = url ? `${url}#t=0.001` : '';
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  return video;
}

export function createMediaTailElement(
  items: readonly DetectedMedia[],
  doc: Document = document,
  meta?: { turn?: number | string }
): HTMLElement {
  const container = doc.createElement('div');
  container.className = 'omx-chat-media-tail';
  container.setAttribute('data-omx-media-tail', 'true');
  const resolvedTurn = meta?.turn ?? items.find((item) => item.turn !== undefined && item.turn !== null)?.turn;
  if (resolvedTurn !== undefined && resolvedTurn !== null && String(resolvedTurn) !== '') {
    container.setAttribute('data-omx-media-turn', String(resolvedTurn));
  }
  const itemIds = items.map((item) => item.id).filter((id): id is string => Boolean(id));
  if (itemIds.length > 0) {
    container.setAttribute('data-omx-media-ids', itemIds.join(','));
  }

  const triggerOpenWorkbench = async (tabId: string = MEDIA_VIEWER_TAB_ID): Promise<boolean> => {
    try {
      const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
      const wb = (win as any)?.__omnimuxWorkbench;
      if (!wb) return false;
      const openFn = wb.openWorkbench || wb.open;
      if (typeof openFn !== 'function') return false;

      const res = await openFn.call(wb, { tabId, focus: 'split' });
      return res !== false;
    } catch (err) {
      console.warn('[MediaEnhancer] openWorkbench failed:', err);
      return false;
    }
  };

  const openInSidebar = (item: DetectedMedia) => {
    const store = getGlobalMediaViewerStore();
    const media = store.addMedia({
      ...(item.id ? { id: item.id } : {}),
      url: item.url,
      type: item.type,
      title: item.title,
      sessionId: item.sessionId || currentSessionId(),
      ...(item.turn !== undefined ? { turn: item.turn } : {}),
      ...(item.source ? { source: item.source } : { source: 'chat' }),
      ...(item.canonicalKey ? { canonicalKey: item.canonicalKey } : {}),
      ...(item.filename ? { filename: item.filename } : {}),
    });
    store.setActiveId(media.id);

    void triggerOpenWorkbench(MEDIA_VIEWER_TAB_ID);
  };

  const openImagePreview = (item: DetectedMedia) => {
    const store = getGlobalMediaViewerStore();
    if (typeof store.hasFullscreenHost === 'function' && store.hasFullscreenHost()) {
      const targetType = item.type === 'video' ? 'video' : 'image';
      const matchingItems = items.filter((entry) => entry && (entry.type === 'video' ? 'video' : 'image') === targetType && entry.url);
      const savedItems = matchingItems.map((entry) => store.addMedia({
        ...(entry.id ? { id: entry.id } : {}),
        url: entry.url,
        type: entry.type,
        title: entry.title,
        sessionId: entry.sessionId || currentSessionId(),
        ...(entry.turn !== undefined ? { turn: entry.turn } : {}),
        ...(entry.source ? { source: entry.source } : { source: 'chat' }),
        ...(entry.canonicalKey ? { canonicalKey: entry.canonicalKey } : {}),
        ...(entry.filename ? { filename: entry.filename } : {}),
      }));
      const activeMatch = savedItems.find((entry) => entry.url === item.url) || savedItems[0];
      const opened = store.openFullscreenPreview({
        items: savedItems,
        activeId: activeMatch?.id,
        source: targetType === 'video' ? 'chat-assistant-video' : 'chat-media-tail',
        sessionId: activeMatch?.sessionId || currentSessionId() || null,
      });
      if (opened) return;
    }
    openInSidebar(item);
  };

  const buildCardElement = (item: DetectedMedia): HTMLElement => {
    const card = doc.createElement('div');
    card.className = 'omx-chat-media-tail__card';
    if (item.id) card.setAttribute('data-omx-media-id', item.id);
    card.title = '点击进入画布';
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');

    if (item.type === 'video') {
      const video = createVideoThumbnail(doc, item.url);
      video.className = 'omx-chat-media-tail__video';
      video.setAttribute('aria-hidden', 'true');
      card.setAttribute('aria-label', item.title || item.filename || '生成视频');
      card.appendChild(video);
    } else {
      const img = doc.createElement('img');
      img.src = item.url;
      img.alt = item.title || '生成预览';
      img.className = 'omx-chat-media-tail__img';
      card.appendChild(img);
    }

    // Pill canvas button in top-right corner (reveals on hover, matching Image 2)
    const canvasBtn = createCanvasBtn(doc);

    canvasBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openInSidebar(item);
    });

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      openImagePreview(item);
    });

    card.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        openImagePreview(item);
      }
    });

    card.appendChild(canvasBtn);
    return card;
  };

  if (items.length === 1) {
    container.appendChild(buildCardElement(items[0]));
  } else {
    // Multi-card gallery: 1 Main Stage + N Thumbnail Rail (Left Main, Right Thumbnails)
    container.classList.add('omx-chat-media-tail--gallery');
    container.setAttribute('tabindex', '0');
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', '媒体素材画廊');

    let activeIndex = 0;
    let currentGeneration = 0;

    const mainStage = doc.createElement('div');
    mainStage.className = 'omx-chat-media-tail__main';
    mainStage.setAttribute('role', 'button');
    mainStage.setAttribute('tabindex', '0');
    mainStage.title = '点击进入画布';

    const mainContent = doc.createElement('div');
    mainContent.className = 'omx-chat-media-tail__main-content';
    mainStage.appendChild(mainContent);

    // Pill canvas button in top-right corner
    const canvasBtn = createCanvasBtn(doc);
    canvasBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openInSidebar(items[activeIndex]);
    });
    mainStage.addEventListener('click', (e) => {
      e.stopPropagation();
      openImagePreview(items[activeIndex]);
    });
    mainStage.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.target !== mainStage) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        openImagePreview(items[activeIndex]);
      }
    });
    mainStage.appendChild(canvasBtn);

    const rail = doc.createElement('div');
    rail.className = 'omx-chat-media-tail__rail';

    const updateRailScrollHint = () => {
      const up = rail.scrollTop > 2;
      const down = rail.scrollTop + rail.clientHeight < rail.scrollHeight - 2;
      rail.classList.toggle('cs-up', up);
      rail.classList.toggle('cs-down', down);
    };
    rail.addEventListener('scroll', updateRailScrollHint);

    const thumbElements: HTMLElement[] = [];

    const renderActive = () => {
      const generation = ++currentGeneration;
      const item = items[activeIndex];

      // Clear previous main media and pause any video
      const prevVideo = mainContent.querySelector('video');
      if (prevVideo) {
        try {
          prevVideo.pause();
        } catch (err) {
          console.debug('[MediaEnhancer] previous video pause skipped', err);
        }
      }
      mainContent.innerHTML = '';

      if (item.type === 'video') {
        const vid = doc.createElement('video');
        vid.src = item.url;
        vid.className = 'omx-chat-media-tail__video';
        vid.controls = true;
        vid.preload = 'metadata';
        vid.setAttribute('playsinline', '');
        vid.addEventListener('click', (e) => e.stopPropagation());
        const applyVideoRatio = () => {
          if (generation !== currentGeneration) return;
          if (vid.videoWidth && vid.videoHeight) {
            mainStage.style.aspectRatio = `${clampRatio(vid.videoWidth, vid.videoHeight, STAGE_CLAMP_CONFIG)}`;
          } else {
            mainStage.style.aspectRatio = `${clampRatio(null, null, { ...STAGE_CLAMP_CONFIG, fallbackRatio: DEFAULT_VIDEO_FALLBACK_RATIO })}`;
          }
        };
        vid.addEventListener('loadedmetadata', applyVideoRatio, { once: true });
        vid.addEventListener('error', () => {
          if (generation !== currentGeneration) return;
          mainStage.style.aspectRatio = `${clampRatio(null, null, { ...STAGE_CLAMP_CONFIG, fallbackRatio: DEFAULT_VIDEO_FALLBACK_RATIO })}`;
        }, { once: true });
        if (vid.videoWidth && vid.videoHeight) {
          applyVideoRatio();
        } else {
          mainStage.style.aspectRatio = `${clampRatio(null, null, { ...STAGE_CLAMP_CONFIG, fallbackRatio: DEFAULT_VIDEO_FALLBACK_RATIO })}`;
        }
        mainContent.appendChild(vid);
      } else {
        const img = doc.createElement('img');
        img.src = item.url;
        img.alt = item.title || '生成预览';
        img.className = 'omx-chat-media-tail__img';
        const applyRatio = () => {
          if (generation !== currentGeneration) return;
          if (img.naturalWidth && img.naturalHeight) {
            mainStage.style.aspectRatio = `${clampRatio(img.naturalWidth, img.naturalHeight, STAGE_CLAMP_CONFIG)}`;
          }
        };
        img.addEventListener('load', applyRatio, { once: true });
        img.addEventListener('error', () => {
          if (generation !== currentGeneration) return;
          mainStage.style.aspectRatio = `${clampRatio(null, null, STAGE_CLAMP_CONFIG)}`;
        }, { once: true });
        if (img.complete && img.naturalWidth && img.naturalHeight) {
          applyRatio();
        } else {
          mainStage.style.aspectRatio = `${clampRatio(null, null, STAGE_CLAMP_CONFIG)}`;
        }
        mainContent.appendChild(img);
      }

      thumbElements.forEach((t, i) => {
        const isActive = i === activeIndex;
        t.classList.toggle('is-active', isActive);
        t.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });

      const activeThumb = thumbElements[activeIndex];
      if (activeThumb && typeof activeThumb.scrollIntoView === 'function') {
        try {
          const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
          activeThumb.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
        } catch (err) {
          console.debug('[MediaEnhancer] thumb scrollIntoView skipped', err);
        }
      }
      updateRailScrollHint();
    };

    items.forEach((item, index) => {
      const thumb = doc.createElement('button'); // exempt-ui01: 缩略图点选按钮
      thumb.className = 'omx-chat-media-tail__thumb';
      if (item.id) thumb.setAttribute('data-omx-media-id', item.id);
      thumb.setAttribute('type', 'button');
      thumb.setAttribute('aria-label', `查看素材 ${index + 1}: ${item.title || item.filename || ''}`);
      thumb.setAttribute('aria-selected', index === 0 ? 'true' : 'false');

      const applyThumbRatio = (w?: number | null, h?: number | null) => {
        thumb.style.aspectRatio = `${clampRatio(w, h)}`;
      };

      if (item.type === 'video') {
        const vid = createVideoThumbnail(doc, item.url);

        vid.addEventListener('loadedmetadata', () => {
          applyThumbRatio(vid.videoWidth, vid.videoHeight);
        }, { once: true });
        vid.addEventListener('error', () => {
          applyThumbRatio(null, null);
        }, { once: true });

        if (vid.videoWidth && vid.videoHeight) {
          applyThumbRatio(vid.videoWidth, vid.videoHeight);
        } else {
          applyThumbRatio(null, null);
        }

        thumb.appendChild(vid);

        const dur = doc.createElement('span');
        dur.className = 'omx-chat-media-tail__dur';
        dur.textContent = '视频';
        thumb.appendChild(dur);
      } else {
        const img = doc.createElement('img');
        img.src = item.url;
        img.alt = item.title || '';

        img.addEventListener('load', () => {
          applyThumbRatio(img.naturalWidth, img.naturalHeight);
        }, { once: true });
        img.addEventListener('error', () => {
          applyThumbRatio(null, null);
        }, { once: true });

        // 针对浏览器已缓存完成加载的图片，同步执行宽高比自适应
        if (img.complete && img.naturalWidth && img.naturalHeight) {
          applyThumbRatio(img.naturalWidth, img.naturalHeight);
        }

        thumb.appendChild(img);
      }

      thumb.addEventListener('click', (e) => {
        e.stopPropagation();
        activeIndex = index;
        renderActive();
      });

      thumbElements.push(thumb);
      rail.appendChild(thumb);
    });

    container.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        renderActive();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        activeIndex = (activeIndex + 1) % items.length;
        renderActive();
      }
    });

    renderActive();
    container.appendChild(mainStage);
    container.appendChild(rail);
  }

  return container;
}
