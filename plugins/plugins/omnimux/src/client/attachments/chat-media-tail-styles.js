/**
 * Styles for Assistant Message Media Tail in chat bubbles.
 * Follows OmniMux design tokens (--dsw-alias-*).
 */

export const CHAT_MEDIA_TAIL_STYLE_ID = 'omnimux-chat-media-tail-styles';

export const CHAT_MEDIA_TAIL_CSS = `
:root {
  --omnimux-motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --omnimux-motion-ease-spatial: cubic-bezier(0.32, 0.72, 0, 1);
  --omnimux-motion-ease-exit: cubic-bezier(0.32, 0, 0.67, 0);
  --omnimux-motion-ease-linear: linear;
  --omnimux-motion-dur-press: 90ms;
  --omnimux-motion-dur-fast: 140ms;
  --omnimux-motion-dur-base: 200ms;
  --omnimux-motion-dur-sheet: 260ms;
  --omnimux-motion-press-scale: 0.96;
  --omnimux-motion-press-scale-subtle: 0.985;
}
@media (prefers-reduced-motion: reduce) {
  :root {
    --omnimux-motion-dur-press: 0ms;
    --omnimux-motion-dur-fast: 0ms;
    --omnimux-motion-dur-base: 0ms;
    --omnimux-motion-dur-sheet: 0ms;
    --omnimux-motion-press-scale: 1;
    --omnimux-motion-press-scale-subtle: 1;
  }
}

/* ========================================================
   1. 助手消息尾部图片预览卡片 (Message Tail Preview Card)
   ======================================================== */
.omx-chat-media-tail {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 360px;
  user-select: none;
}

.omx-chat-media-tail--gallery {
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  position: relative !important;
  box-sizing: border-box !important;
  width: fit-content !important;
  max-width: 100% !important;
  height: auto !important;
  max-height: min(440px, 50vh) !important;
  min-height: 0 !important;
  padding-right: 106px !important;
  overflow: hidden !important;
  outline: none !important;
}

.omx-chat-media-tail__main {
  position: relative;
  flex: 0 1 auto !important;
  width: auto !important;
  min-width: 0;
  height: auto;
  max-height: min(440px, 50vh);
  border-radius: 12px;
  overflow: hidden;
  background: transparent !important;
  border: none !important;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 消息卡片微投影 */
  cursor: pointer;
  outline: none;
}

.omx-chat-media-tail__main-content {
  width: auto;
  height: auto;
  position: relative;
  overflow: hidden;
}

.omx-chat-media-tail__main-content img,
.omx-chat-media-tail__main-content video {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: min(440px, 50vh);
  object-fit: contain;
  background: transparent !important;
  border-radius: 10px;
  display: block;
}

.omx-chat-media-tail__rail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 96px;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
  height: auto;
  padding: 2px 3px 2px 3px;
  overscroll-behavior-y: contain;
  scrollbar-width: none;
}

.omx-chat-media-tail__rail::-webkit-scrollbar {
  display: none;
}

.omx-chat-media-tail__rail.cs-down {
  mask-image: linear-gradient(to bottom, black 0, black calc(100% - 16px), transparent 100%); /* exempt-ui03: 缩图栏下边缘滚动渐隐遮罩 */
  -webkit-mask-image: linear-gradient(to bottom, black 0, black calc(100% - 16px), transparent 100%); /* exempt-ui03: 缩图栏下边缘滚动渐隐遮罩 */
}

.omx-chat-media-tail__rail.cs-up {
  mask-image: linear-gradient(to bottom, transparent 0, black 16px, black 100%); /* exempt-ui03: 缩图栏上边缘滚动渐隐遮罩 */
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 16px, black 100%); /* exempt-ui03: 缩图栏上边缘滚动渐隐遮罩 */
}

.omx-chat-media-tail__rail.cs-up.cs-down {
  mask-image: linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 16px), transparent 100%); /* exempt-ui03: 缩图栏两端滚动渐隐遮罩 */
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 16px), transparent 100%); /* exempt-ui03: 缩图栏两端滚动渐隐遮罩 */
}

.omx-chat-media-tail__thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 4/3;
  border-radius: 8px;
  overflow: hidden;
  padding: 0;
  margin: 0;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
  opacity: 0.68;
  flex: 0 0 auto;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  outline: none;
}

.omx-chat-media-tail__thumb:hover {
  opacity: 0.95;
  border-color: var(--dsw-alias-border-l3);
}

.omx-chat-media-tail__thumb.is-active,
.omx-chat-media-tail__thumb[aria-selected="true"] {
  opacity: 1;
  border-color: var(--dsw-alias-brand-primary) !important;
  box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary) !important;
}

.omx-chat-media-tail__thumb img,
.omx-chat-media-tail__thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.omx-chat-media-tail__dur {
  position: absolute;
  right: 4px;
  bottom: 4px;
  font-size: 9px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  color: var(--dsw-alias-label-primary-foreground);
  background: var(--dsw-alias-bg-mask-1);
  pointer-events: none;
}

.omx-chat-media-tail__grid {
  display: flex;
  gap: 8px;
  width: 100%;
}

.omx-chat-media-tail__card {
  flex: 0 1 auto;
  width: fit-content;
  max-width: 100%;
  border-radius: 14px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  border: none !important;
  outline: none !important;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 消息卡片微投影 */
  cursor: pointer;
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  position: relative;
}

.omx-chat-media-tail__card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 8px 24px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 消息卡片悬浮微投影 */
}

.omx-chat-media-tail__canvas-btn {
  position: absolute;
  top: auto;
  bottom: 10px;
  right: 10px;
  z-index: 3;
  height: 26px;
  max-width: calc(100% - 20px);
  padding: 0 11px 0 9px;
  border-radius: 9999px;
  background: rgba(20, 20, 24, 0.85); /* exempt-ui03: 磨砂深黑胶囊底色 */
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.14); /* exempt-ui03: 胶囊高光描边 */
  color: #ffffff; /* exempt-ui03: 胶囊按钮纯白字体 */
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35); /* exempt-ui03: 悬浮按钮投影 */
  opacity: 0;
  pointer-events: none;
  transform: translateY(2px) scale(0.96);
  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-chat-media-tail__card:hover .omx-chat-media-tail__canvas-btn {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0) scale(1);
}

.omx-chat-media-tail__canvas-btn:hover {
  background: rgba(36, 36, 42, 0.95); /* exempt-ui03: 悬浮加亮底色 */
  border-color: rgba(255, 255, 255, 0.28); /* exempt-ui03: 胶囊悬浮高亮描边 */
  transform: translateY(0) scale(1.02);
}

.omx-chat-media-tail__card > .omx-chat-media-tail__img,
.omx-chat-media-tail__card > .omx-chat-media-tail__video {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: min(360px, 48vh);
  object-fit: contain;
  display: block;
}

.omx-chat-media-tail__grid .omx-chat-media-tail__card {
  flex: 1;
  width: auto;
}

.omx-chat-media-tail__grid .omx-chat-media-tail__img {
  width: 100%;
  height: 140px;
  object-fit: cover;
  display: block;
}

@media (prefers-reduced-motion: reduce) {
  .omx-chat-media-tail__thumb,
  .omx-chat-media-tail__card,
  .omx-chat-media-tail__canvas-btn {
    transition: none !important;
  }
}
`;

export function injectChatMediaTailStyles(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc) return;
  if (doc.getElementById(CHAT_MEDIA_TAIL_STYLE_ID)) return;
  const tag = doc.createElement('style');
  tag.id = CHAT_MEDIA_TAIL_STYLE_ID;
  tag.textContent = CHAT_MEDIA_TAIL_CSS;
  doc.head.appendChild(tag);
}
