/**
 * User Message Attachments Enhancer
 * 在用户消息卡片左上角上方依次展示发送时附带的附件（图片/视频/音频/文件）。
 */
import { currentSessionId } from '../workbench/host-adapter.js';
import { submittedAttachmentStore } from './submittedAttachmentStore.ts';
import { resolveProductPreview } from '@omnimux/client-shared/product-attachment-sync';
import {
  hasExplicitVideoExtension,
  isVideoAttachment,
  normalizeAttachmentPreviewUrl,
  PREVIEW_ATTACHMENT_EVENT,
  resolveAttachmentPreviewTarget,
  resolveMediaThumbMode,
  seekVideoFirstFrame,
  withVideoFirstFrameHash,
  type PreviewTarget,
} from './media-detector.ts';
import type { ConversationAttachment } from './types.ts';

const USER_BUBBLE_SELECTOR = 'div[class*="userRow"] div[class*="bubble"], div[class*="userStack"] div[class*="bubble"]';
const RAIL_CONTAINER_CLASS = 'omx-user-attachments-rail';
const ENHANCED_ATTR = 'data-omx-user-attachments';
const STYLES_ID = 'omx-user-attachments-styles';
/** 官方宿主在用户气泡上方渲染的大图/文件附件行（MessageItem.attachmentRow）。 */
const NATIVE_ATTACHMENTS_SELECTOR = '[data-message-attachments]';
const HIDDEN_NATIVE_ATTR = 'data-omx-native-attachments-hidden';

const STYLES_CSS = `
.${RAIL_CONTAINER_CLASS} {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  justify-content: flex-start;
  align-self: flex-start;
  width: 100%;
  box-sizing: border-box;
}

/* OmniMux 已在上方挂紧凑素材轨时，隐藏官方大图附件行，避免同一份素材显示两次。 */
${NATIVE_ATTACHMENTS_SELECTOR}[${HIDDEN_NATIVE_ATTR}="true"] {
  display: none !important;
}

.omx-user-att-card {
  position: relative;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  user-select: none;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-user-att-card:hover {
  transform: translateY(-1px);
}

/* 图像与视频缩略图卡片 */
.omx-user-att-card--media {
  width: 44px;
  min-width: 44px;
  height: 44px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
}

.omx-user-att-card--media img,
.omx-user-att-card--media video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}

.omx-user-att-card--clickable {
  cursor: pointer;
}

.omx-user-att-card--clickable:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}

.omx-user-att-card--placeholder .omx-user-att-play-badge {
  display: none;
}

/* 视频播放小图标与角标 */
.omx-user-att-play-badge {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-mask-3, rgba(0, 0, 0, 0.6)); /* exempt-ui03 半透明视频蒙层 */
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary-foreground, #ffffff); /* exempt-ui03 高反差图标色 */
  pointer-events: none;
}

.omx-user-att-play-badge svg {
  width: 10px;
  height: 10px;
  fill: currentColor;
  margin-left: 1px;
}

.omx-user-att-duration {
  position: absolute;
  bottom: 2px;
  right: 2px;
  font-size: 9px;
  line-height: 1;
  padding: 2px 3px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-mask-3, rgba(0, 0, 0, 0.7)); /* exempt-ui03 半透明时长角标底色 */
  color: var(--dsw-alias-label-primary-foreground, #ffffff); /* exempt-ui03 高反差文字色 */
  font-family: ui-monospace, monospace;
}

/* 文件/文档/表格/音频胶囊 */
.omx-user-att-card--file {
  height: 30px;
  padding: 0 10px 0 6px;
  gap: 6px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: default;
  max-width: 200px;
}

.omx-user-att-ext-badge {
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
  font-family: ui-monospace, monospace;
}

.omx-user-att-title {
  font-size: 12px;
  line-height: 1;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 文件夹专属附件微卡片 */
.omx-user-att-card--folder {
  display: inline-flex;
  align-items: center;
  height: 40px;
  gap: 8px;
  padding: 4px 10px 4px 5px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: default;
  user-select: none;
  max-width: 220px;
}

.omx-user-att-card__folder-icon {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

/* 商品专属附件微卡片 (缩略图 + 商品名称 + 关联商品角标) */
.omx-user-att-card--product {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 5px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: default;
  user-select: none;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  max-width: 280px;
}

.omx-user-att-card--product:hover {
  transform: translateY(-1px);
  border-color: var(--dsw-alias-brand-primary);
}

.omx-user-att-card__thumb-wrapper {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-3);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}

.omx-user-att-card__thumb-wrapper img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.omx-user-att-card__info {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.omx-user-att-card__name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.omx-user-att-card__badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.2;
}

.omx-user-att-card__badge svg {
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  .omx-user-att-card,
  .omx-user-att-card--product {
    transition: none;
  }
  .omx-user-att-card:hover,
  .omx-user-att-card--product:hover {
    transform: none;
  }
}
`;

function ensureStyles(doc: Document) {
  if (doc.getElementById(STYLES_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLES_ID;
  style.textContent = STYLES_CSS;
  doc.head.appendChild(style);
}

function bindCardPreviewInteraction(
  card: HTMLElement,
  att: ConversationAttachment,
  previewTarget: PreviewTarget | null,
  doc: Document,
  sessionId?: string | null,
): void {
  if (!previewTarget) return;
  card.classList.add('omx-user-att-card--clickable');
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `预览 ${att.title || '附件'}`);

  const openPreview = () => {
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!win || typeof win.dispatchEvent !== 'function') return;
    const EventCtor = (win as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent || CustomEvent;
    win.dispatchEvent(
      new EventCtor(PREVIEW_ATTACHMENT_EVENT, {
        detail: {
          target: previewTarget,
          sessionId: sessionId || undefined,
        },
      }),
    );
  };

  card.addEventListener('click', openPreview);
  card.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPreview();
    }
  });
}

function createMediaVideoElement(
  url: string,
  doc: Document,
  onFailed: () => void,
): HTMLVideoElement {
  const video = doc.createElement('video');
  video.src = withVideoFirstFrameHash(url);
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.addEventListener('loadedmetadata', () => {
    seekVideoFirstFrame(video, 'userMessageAttachmentsEnhancer');
  });
  video.onerror = () => {
    video.remove();
    onFailed();
  };
  return video;
}

/**
 * 构造单个附件展示卡片 DOM
 */
export function createAttachmentCardElement(
  att: ConversationAttachment,
  doc: Document = document,
  sessionId?: string | null,
): HTMLElement {
  const previewTarget = resolveAttachmentPreviewTarget(att, 'submitted');
  const extImage = Boolean(att.extension && /^(PNG|JPG|JPEG|WEBP|GIF|SVG|BMP|ICO|AVIF|HEIC|TIFF)$/i.test(att.extension));
  const extVideo = Boolean(att.extension && /^(MP4|MOV|AVI|MKV|WEBM|M4V|FLV)$/i.test(att.extension));
  // An `asset`/`audio` row can still carry a real image (multimodal 图像+音频):
  // when the preview is an image URL/data-URI, render the thumbnail instead of a
  // file/AUDIO pill. Pure audio (no image preview) keeps the audio pill.
  const preview = normalizeAttachmentPreviewUrl(att.previewUrl);
  const previewIsImage = Boolean(preview) && (
    preview.startsWith('data:image/')
    || /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic|tiff)(?:[?#]|$)/i.test(preview)
  );
  const previewIsVideo = Boolean(preview) && /\.(mp4|mov|avi|mkv|webm|m4v|flv)(?:[?#]|$)/i.test(preview);
  const assetLike = att.kind === 'asset' || att.kind === 'audio';
  const isImage = att.kind === 'image' || extImage || (assetLike && previewIsImage && !previewIsVideo);
  const isVideo = isVideoAttachment(att) || extVideo || (assetLike && previewIsVideo);
  const isProduct = att.kind === 'product';
  const isFolder = att.kind === 'folder';

  if (isFolder) {
    const card = doc.createElement('div');
    card.className = 'omx-user-att-card omx-user-att-card--folder';
    card.setAttribute('data-omnimux-attachment-kind', 'folder');
    card.title = att.absolutePath || att.relativePath || att.title || '文件夹';

    const iconWrap = doc.createElement('div');
    iconWrap.className = 'omx-user-att-card__folder-icon';
    iconWrap.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h2.6l1.3 1.5h5.7A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z"/><path d="M2 6.6h12"/></svg>';

    const info = doc.createElement('div');
    info.className = 'omx-user-att-card__info';

    const name = doc.createElement('span');
    name.className = 'omx-user-att-card__name';
    name.textContent = att.title || '文件夹';

    const badge = doc.createElement('span');
    badge.className = 'omx-user-att-card__badge';
    badge.textContent = '文件夹';

    info.appendChild(name);
    info.appendChild(badge);
    card.appendChild(iconWrap);
    card.appendChild(info);
    return card;
  }

  // 1. 优先为商品附件渲染专属商品微卡片（缩略图 + 商品名称 + 关联商品角标）
  if (isProduct) {
    const card = doc.createElement('div');
    card.className = 'omx-user-att-card omx-user-att-card--product';
    card.title = att.title ? `关联商品: ${att.title}` : '关联商品';

    const thumbWrap = doc.createElement('div');
    thumbWrap.className = 'omx-user-att-card__thumb-wrapper';

    let previewUrl = preview;
    if (!previewUrl) {
      previewUrl = normalizeAttachmentPreviewUrl(resolveProductPreview(att.metadata?.product || att));
    }

    if (previewUrl && !previewUrl.endsWith('.json')) {
      const img = doc.createElement('img');
      img.src = previewUrl;
      img.alt = att.title || '商品封面';
      img.loading = 'lazy';
      img.onerror = () => {
        img.remove();
        thumbWrap.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
      };
      thumbWrap.appendChild(img);
    } else {
      thumbWrap.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
    }

    const info = doc.createElement('div');
    info.className = 'omx-user-att-card__info';

    const name = doc.createElement('span');
    name.className = 'omx-user-att-card__name';
    name.textContent = att.title || '关联商品';

    const badge = doc.createElement('span');
    badge.className = 'omx-user-att-card__badge';
    badge.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> 关联商品';

    info.appendChild(name);
    info.appendChild(badge);

    card.appendChild(thumbWrap);
    card.appendChild(info);

    bindCardPreviewInteraction(card, att, previewTarget, doc, sessionId);
    return card;
  }

  if (isImage || isVideo) {
    const card = doc.createElement('div');
    card.className = 'omx-user-att-card omx-user-att-card--media';
    card.title = att.title || '媒体文件';

    const mediaSrc = normalizeAttachmentPreviewUrl(
      att.previewUrl || (!isVideo ? att.relativePath : ''),
    );
    const thumbMode = resolveMediaThumbMode({
      kind: att.kind,
      previewUrl: mediaSrc,
      extension: att.extension,
      sourcePlugin: att.sourcePlugin,
      duration: att.duration,
    });

    const markPlaceholder = () => {
      card.classList.add('omx-user-att-card--placeholder');
    };

    const appendImage = (allowVideoFallback: boolean) => {
      const img = doc.createElement('img');
      img.src = mediaSrc;
      img.alt = att.title || '';
      img.loading = 'lazy';
      img.onerror = () => {
        img.remove();
        if (allowVideoFallback) {
          const fallbackVideo = createMediaVideoElement(mediaSrc, doc, markPlaceholder);
          card.insertBefore(fallbackVideo, card.firstChild);
        } else {
          markPlaceholder();
        }
      };
      card.appendChild(img);
    };

    if (mediaSrc) {
      if (thumbMode === 'video') {
        const video = createMediaVideoElement(mediaSrc, doc, () => {
          if (!hasExplicitVideoExtension(mediaSrc)) {
            const fallbackImg = doc.createElement('img');
            fallbackImg.src = mediaSrc;
            fallbackImg.alt = att.title || '';
            fallbackImg.loading = 'lazy';
            fallbackImg.onerror = () => {
              fallbackImg.remove();
              markPlaceholder();
            };
            card.insertBefore(fallbackImg, card.firstChild);
          } else {
            markPlaceholder();
          }
        });
        card.appendChild(video);
      } else {
        appendImage(isVideo);
      }
    }

    if (isVideo) {
      const play = doc.createElement('span');
      play.className = 'omx-user-att-play-badge';
      play.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
      card.appendChild(play);

      if (att.duration) {
        const dur = doc.createElement('span');
        dur.className = 'omx-user-att-duration';
        dur.textContent = att.duration;
        card.appendChild(dur);
      }
    }

    bindCardPreviewInteraction(card, att, previewTarget, doc, sessionId);
    return card;
  }

  // 文件/表格/音频胶囊
  const card = doc.createElement('div');
  card.className = 'omx-user-att-card omx-user-att-card--file';
  card.title = att.title || '附件文件';

  const ext = doc.createElement('span');
  ext.className = 'omx-user-att-ext-badge';
  ext.textContent = (att.extension || 'FILE').slice(0, 5);

  const title = doc.createElement('span');
  title.className = 'omx-user-att-title';
  title.textContent = att.title || '未命名附件';

  card.appendChild(ext);
  card.appendChild(title);

  bindCardPreviewInteraction(card, att, previewTarget, doc, sessionId);
  return card;
}

/**
 * 隐藏用户行内的官方大图附件行（与 OmniMux 紧凑素材轨重复）。
 * 作用域限定在 userRow/userStack，不影响助手消息。
 */
export function hideNativeMessageAttachments(scope: Element | null): number {
  if (!scope || typeof (scope as Element).querySelectorAll !== 'function') return 0;
  const row = (scope as Element).closest?.('div[class*="userRow"], div[class*="userStack"]') || scope;
  const natives = Array.from((row as Element).querySelectorAll<HTMLElement>(NATIVE_ATTACHMENTS_SELECTOR));
  let hidden = 0;
  for (const node of natives) {
    if (node.getAttribute(HIDDEN_NATIVE_ATTR) === 'true') continue;
    // 只隐藏真正的官方附件行，不碰 OmniMux 自己的 rail
    if (node.classList.contains(RAIL_CONTAINER_CLASS) || node.getAttribute('data-omx-user-attachments-rail') === 'true') {
      continue;
    }
    node.setAttribute(HIDDEN_NATIVE_ATTR, 'true');
    hidden += 1;
  }
  return hidden;
}

/**
 * 扫描并增强会话流中的用户气泡
 */
export function scanAndEnhanceUserAttachments(root: Element | Document = document): number {
  const doc = (root as Document).defaultView ? (root as Document) : (root as Element).ownerDocument || document;
  ensureStyles(doc);

  const bubbles = Array.from(root.querySelectorAll<HTMLElement>(USER_BUBBLE_SELECTOR));
  if (bubbles.length === 0) return 0;

  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  const sessionId = (win as any)?.__omnimuxWorkbench?.getSnapshot?.()?.sessionId || currentSessionId() || 'default';
  let enhancedCount = 0;

  bubbles.forEach((bubble, index) => {
    if (bubble.getAttribute(ENHANCED_ATTR) === 'true') {
      // 已增强：仍要对账隐藏官方大图行（宿主可能晚于我们重绘）
      hideNativeMessageAttachments(bubble.parentElement || bubble);
      return;
    }

    // 检查气泡文本
    const text = bubble.textContent || '';
    const attachments = submittedAttachmentStore.getTurnForBubble(sessionId, text, index);

    if (attachments && attachments.length > 0) {
      // 在气泡上方创建 rail
      const rail = doc.createElement('div');
      rail.className = RAIL_CONTAINER_CLASS;
      rail.setAttribute('data-omx-user-attachments-rail', 'true');

      for (const att of attachments) {
        rail.appendChild(createAttachmentCardElement(att, doc, sessionId));
      }

      // 插入到消息卡片正上方
      const parent = bubble.parentElement;
      if (parent) {
        parent.insertBefore(rail, bubble);
        bubble.setAttribute(ENHANCED_ATTR, 'true');
        hideNativeMessageAttachments(parent);
        enhancedCount += 1;
      }
    }
  });

  return enhancedCount;
}

/**
 * 安装用户消息附件增强器全局监听
 */
export function installUserMessageAttachmentsEnhancer(doc: Document = (typeof document !== 'undefined' ? document : null as any)): () => void {
  if (!doc || typeof doc.querySelector !== 'function') return () => {};

  ensureStyles(doc);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const debouncedScan = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const scrollEl = doc.querySelector('[data-conversation-scroll]');
      scanAndEnhanceUserAttachments(scrollEl || doc);
    }, 50);
  };

  const handleSubmitted = () => {
    debouncedScan();
    // 延迟补充扫描一次，等待 DSH 虚拟列表完成首次 DOM 渲染
    setTimeout(debouncedScan, 150);
    setTimeout(debouncedScan, 400);
  };

  const Observer = doc.defaultView?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
  let observer: MutationObserver | null = null;

  if (Observer) {
    observer = new Observer(() => {
      debouncedScan();
    });
    observer.observe(doc.body || doc.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  win?.addEventListener?.('omnimux:user-message-submitted', handleSubmitted);

  // 初始扫描
  debouncedScan();

  return () => {
    if (timer) clearTimeout(timer);
    observer?.disconnect?.();
    win?.removeEventListener?.('omnimux:user-message-submitted', handleSubmitted);
  };
}
