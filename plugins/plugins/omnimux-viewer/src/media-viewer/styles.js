/**
 * Styles for Media Viewer Stage & Composer.
 * Follows OmniMux design tokens (--dsw-alias-*).
 */

export const MEDIA_VIEWER_STYLE_ID = 'omnimux-media-viewer-styles';

export const MEDIA_VIEWER_CSS = `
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
@keyframes omx-pop {
  from { opacity: 0; transform: translateY(4px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omx-fade-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes omx-slot-notice-in {
  from { opacity: 0; transform: translateX(-50%) translateY(-6px) scale(0.97); }
  to { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
}
@keyframes omx-annotation-popover-in {
  from { opacity: 0; transform: translate(-14px, -100%) scale(0.96); }
  to { opacity: 1; transform: translate(-14px, -100%) scale(1); }
}
.omx-mv-generation-tasks { display: flex; flex-wrap: wrap; justify-content: center; gap: 16px; padding: 16px; width: 100%; box-sizing: border-box; flex: 0 0 auto; }
.omx-mv-viewport[data-has-generation] { flex-direction: column; justify-content: flex-start; }
.omx-mv-viewport[data-has-generation] > .omx-mv-single-stage { flex: 0 0 auto; }
.omx-mv-generation-tasks:empty { display: none; }
.omx-mv-generation-task { width: min(100%, 480px); overflow: hidden; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.omx-mv-generation-task__label { padding: 12px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.omx-mv-generation-task > .omx-generating-box { height: 240px; position: relative; }
.omx-mv-generation-task > img, .omx-mv-generation-task > video { display: block; width: 100%; max-height: 480px; object-fit: contain; }

/* GenWaveCard 点阵动效卡撑满 .omx-generating-box 容器 */
.omx-generating-box .omx-genwave-fill { width: 100%; max-width: none; height: 100%; }

/* ========================================================
   2. 右侧媒体工作台容器与工具栏 (Media Viewer Stage)
   ======================================================== */
.omx-media-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  position: relative;
}

.omx-mv-toolbar {
  height: 46px;
  padding: 0 16px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  flex-shrink: 0;
  z-index: 10;
}

.omx-mv-toolbar__center {
  grid-column: 2;
  justify-self: center;
  display: flex;
  align-items: center;
  gap: 6px;
}

.omx-mv-toolbar__right {
  grid-column: 3;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 6px;
}

.omx-mv-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-interactive-bg-hover);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l3);
}

/* 图标专用按钮：与缩放按钮同高，方形、只在中间放图标 */
.omx-mv-btn--icon {
  width: 28px;
  padding: 0;
  justify-content: center;
  gap: 0;
}

.omx-mv-stage-wrapper {
  flex: 1;
  display: flex;
  overflow: hidden;
  position: relative;
}

/* ========================================================
   3. 单图大画布与左上角 1:1 居中悬浮缩略图栏 (Single Stage & Floating Rail)
   ======================================================== */
.omx-mv-single-stage {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding:
    var(--omnimux-mv-stage-pad-top, 16px)
    var(--omnimux-mv-stage-pad-right, 24px)
    var(--omnimux-mv-stage-pad-bottom, 168px)
    var(--omnimux-mv-stage-pad-left, 24px);
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
  user-select: none;
}

.omx-mv-single-stage[data-has-thumbnails="true"] {
  --omnimux-mv-stage-pad-left: 84px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-single-stage {
  --omnimux-mv-stage-pad-top: 12px;
  --omnimux-mv-stage-pad-right: 16px;
  --omnimux-mv-stage-pad-bottom: 156px;
  --omnimux-mv-stage-pad-left: 16px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-single-stage[data-has-thumbnails="true"] {
  --omnimux-mv-stage-pad-right: 12px;
  --omnimux-mv-stage-pad-left: 76px;
}

/* 去胶囊外壳：缩略图列贴画布左侧从顶到底，超出时自身纵向滚动（滚轮由 stage 监听放行） */
.omx-mv-thumbnails-rail {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 68px;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 6px;
  z-index: 30;
  scrollbar-width: none;
  overscroll-behavior-y: contain;
  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-thumbnails-rail::-webkit-scrollbar {
  display: none;
}

.omx-mv-thumbnails-rail__item {
  position: relative;
  overflow: hidden;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-2);
  aspect-ratio: 1 / 1;
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  flex-shrink: 0;
}

/* 可选（非当前）状态：1:1 正方形、更小、清晰透亮（无压暗滤镜，确保内容清晰可读）、左右绝对居中 */
.omx-mv-thumbnails-rail__item.inactive,
.omx-mv-thumbnails-rail__item:not(.active) {
  width: 38px;
  height: 38px;
  border-radius: 9px;
  opacity: 0.72;
  border: 1px solid var(--dsw-alias-border-l2);
}

.omx-mv-thumbnails-rail__item.inactive:hover,
.omx-mv-thumbnails-rail__item:not(.active):hover {
  opacity: 0.95;
  transform: scale(1.06);
  border-color: var(--dsw-alias-border-l3);
}

/* 当前选中状态：1:1 正方形、极简克制白边（无刺眼漫射发光光晕）、左右居中 */
.omx-mv-thumbnails-rail__item.active {
  width: 50px;
  height: 50px;
  border-radius: 11px;
  opacity: 1;
  border: 2px solid var(--dsw-alias-label-primary) !important;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-layer-1) !important; /* exempt-ui03: 选中态微投影 */
  transform: scale(1);
}

.omx-mv-thumbnails-rail__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}

.omx-mv-thumbnails-rail__play-icon {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-base);
  opacity: 0.85;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
  pointer-events: none;
  border: 1px solid var(--dsw-alias-border-l3);
}


/* ========================================================
   4. 大图/大视频居中视口 (Main Display Viewport)
   ======================================================== */
.omx-mv-viewport {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 24px;
  position: relative;
  background: var(--dsw-alias-bg-base);
}

.omx-mv-stage-wrapper .omx-mv-viewport {
  padding: 0 !important;
  overflow: hidden !important;
}

.omx-mv-display {
  border-radius: var(--dsw-radius-md, 12px);
  overflow: visible;
  border: none !important;
  outline: none !important;
  box-shadow: none;
  max-width: 100%;
  max-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  transform-origin: center center;
}

.omx-mv-display img {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: calc(100vh - 120px);
  object-fit: contain;
  display: block;
  border: none !important;
  outline: none !important;
  border-radius: var(--dsw-radius-md, 12px);
}

/* ========================================================
   6. 底部居中悬浮输入框 (仅在两栏模式浮现)
   ======================================================== */
.omx-mv-composer {
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  width: 640px;
  max-width: calc(100% - 100px);
  background: var(--dsw-alias-bg-layer-2);
  backdrop-filter: blur(20px);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 18px;
  box-shadow: 0 20px 48px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 悬浮输入框投影 */
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  z-index: 100;
  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-composer.hidden {
  display: none !important;
}

.omx-mv-composer__elapsed {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.omx-mv-composer__body {
  display: flex;
  align-items: center;
  gap: 12px;
}

.omx-mv-composer__thumb {
  width: 56px;
  height: 56px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l3);
  flex-shrink: 0;
}

.omx-mv-composer__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.omx-mv-composer__textarea {
  flex: 1;
  background: transparent;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  resize: none;
  min-height: 26px;
}

.omx-mv-composer__textarea:focus,
.omx-mv-composer__textarea:focus-visible {
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
}

.omx-mv-composer__bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-top: 1px solid var(--dsw-alias-border-l1);
  padding-top: 8px;
}

.omx-mv-composer__bottom-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.omx-mv-composer__perm-pill {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-interactive-bg-hover);
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
}

.omx-mv-composer__bottom-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.omx-mv-composer__model-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
}

.omx-mv-composer__send-btn {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border: none;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-composer__send-btn:hover {
  transform: scale(1.06);
}

/* ========================================================
   7. 生成中任务卡 (GeneratingStateCard → GenWaveCard 点阵动效)
   ======================================================== */
.omx-generating-box {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--dsw-alias-bg-layer-2);
  position: relative;
  overflow: hidden;
}

/* ========================================================
   7. 图片局部打点评论标注 (Image Annotations & Popover)
   ======================================================== */
.omx-mv-btn--comment {
  height: 28px;
  padding: 0 12px;
  border-radius: 9999px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-btn--comment:hover {
  background: var(--dsw-alias-bg-layer-3);
  border-color: var(--dsw-alias-border-l3);
}

.omx-mv-btn--comment.active {
  background: #2563eb !important; /* exempt-ui03: 标注激活态经典亮蓝高光 */
  border: 1px solid #2563eb !important; /* exempt-ui03: 蓝框 */
  color: #ffffff !important; /* exempt-ui03: 激活态纯白高亮字 */
  box-shadow: 0 2px 10px rgba(37, 99, 235, 0.4) !important; /* exempt-ui03: 激活微光晕 */
}

/* 顶栏评论状态胶囊 */
.omx-mv-toolbar-comments-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--dsw-alias-bg-layer-2);
  padding: 3px 6px 3px 12px;
  border-radius: 9999px;
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}

.omx-mv-toolbar-comments-bar__count {
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--dsw-alias-label-primary);
  user-select: none;
  white-space: nowrap;
}

.omx-mv-toolbar-comments-bar__btn-send {
  height: 22px;
  padding: 0 10px;
  border-radius: 9999px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border: none;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
}

.omx-mv-toolbar-comments-bar__btn-close {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

/* 画布大图打点图层 */
.omx-mv-display.is-annotating {
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'%3E%3Cpath d='M14 2C7.37 2 2 7.15 2 13.5c0 3.1 1.28 5.92 3.39 7.97L4 26l5.22-1.38C10.74 25.07 12.33 25.5 14 25.5c6.63 0 12-5.15 12-11.5S20.63 2 14 2z' fill='%232563eb' stroke='%23ffffff' stroke-width='2'/%3E%3Cpath d='M14 9v10M9 14h10' stroke='%23ffffff' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") 14 14, crosshair !important; /* exempt-ui03: 自定义气泡指针数据源 */
}

.omx-mv-annotation-layer {
  position: absolute;
  inset: 0;
  pointer-events: auto;
  z-index: 15;
}

/* 蓝色圆角气泡标记 (Pin) 对标图2/3/4 */
.omx-mv-annotation-pin {
  position: absolute;
  width: 28px;
  height: 28px;
  border-radius: 50% 50% 50% 4px; /* 气泡下尖角 */
  background: #2563eb !important; /* exempt-ui03: 经典亮蓝打点底色 */
  color: #ffffff !important; /* exempt-ui03: 图钉纯白数字 */
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  border: 2px solid #ffffff !important; /* exempt-ui03: 白色高亮外边框 */
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4) !important; /* exempt-ui03: 阴影 */
  transform: translate(-50%, -100%);
  cursor: pointer;
  user-select: none;
  transition: transform 0.15s cubic-bezier(0.16, 1, 0.3, 1);
}

.omx-mv-annotation-pin:hover {
  transform: translate(-50%, -100%) scale(1.1);
}

/* 弹出输入框 (Popover) 对标图3/4 - 无边框极简黑底胶囊 */
.omx-mv-annotation-popover {
  position: absolute;
  top: 0;
  left: 0;
  transform: translate(-14px, -100%);
  display: flex;
  align-items: center;
  background: var(--dsw-alias-bg-layer-2);
  padding: 4px 6px 4px 5px;
  border-radius: 9999px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5); /* exempt-ui03: 弹窗投影 */
  border: 1px solid var(--dsw-alias-border-l2) !important;
  outline: none !important;
  z-index: 20;
  gap: 8px;
  min-width: 240px;
  max-width: 340px;
  animation: omx-annotation-popover-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}

.omx-mv-annotation-popover__badge {
  width: 24px;
  height: 24px;
  border-radius: 50% 50% 50% 4px;
  background: #2563eb !important; /* exempt-ui03: 经典亮蓝徽标底色 */
  color: #ffffff !important; /* exempt-ui03: 徽标白字 */
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  border: 1.5px solid #ffffff !important; /* exempt-ui03: 徽标白描边 */
  flex-shrink: 0;
}

.omx-mv-annotation-popover__input {
  flex: 1;
  background: transparent !important;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  color: #ffffff !important; /* exempt-ui03: 纯白输入字 */
  font-size: 13px;
  line-height: 1.4;
  padding: 4px 0;
}

.omx-mv-annotation-popover__submit {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #ffffff; /* exempt-ui03: 提交按钮白底 */
  color: #000000; /* exempt-ui03: 黑色箭头 */
  border: none;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-annotation-popover__submit:hover {
  transform: scale(1.08);
}

/* 底部原生输入框内嵌挂件 (Composer Attachment Bar) 对标图5/6与红框精准位置 */
.omx-composer-comment-bar {
  order: -1 !important;
  width: 100%;
  padding: 10px 14px 2px 14px;
  display: flex;
  align-items: center;
  box-sizing: border-box;
}

.omx-mv-composer-attachment {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: 9999px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid rgba(37, 99, 235, 0.4) !important; /* exempt-ui03: 亮蓝微光圈 */
  color: #60a5fa !important; /* exempt-ui03: 亮蓝文字 */
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-composer-attachment:hover {
  background: var(--dsw-alias-bg-layer-3);
  border-color: #2563eb !important; /* exempt-ui03: 亮蓝边框 */
}

.omx-mv-composer-attachment__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #60a5fa !important; /* exempt-ui03: 蓝色加号 */
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
}

.omx-mv-composer-attachment__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  color: var(--dsw-alias-label-tertiary);
  margin-left: 2px;
  border: none;
  background: transparent;
  cursor: pointer;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-composer-attachment__close:hover {
  color: var(--dsw-alias-label-primary);
}

.omx-mv-composer-attachment:hover {
  background: var(--dsw-alias-bg-layer-3);
}

.omx-mv-composer-attachment__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  color: var(--dsw-alias-label-tertiary);
  margin-left: 2px;
}
.omx-mv-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 12px;
  user-select: none;
}
.omx-mv-empty-state__icon {
  opacity: 0.4;
}
.omx-mv-empty-state__text {
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
}

/* ========================================================
   8. 图像/视频生成专用输入面板与画布级联参数浮层 (MediaViewerComposer)
   ======================================================== */
.omx-mv-composer-root {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  width: calc(100% - 24px);
  max-width: 860px;
  z-index: 60;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  padding: 14px 16px 12px;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.65); /* exempt-ui03: 悬浮面板深度阴影 */
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  transition: border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-composer-root:focus-within {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px rgba(121, 97, 242, 0.25), 0 20px 48px rgba(0, 0, 0, 0.7); /* exempt-ui03: 极光紫微光焦点与深度阴影 */
}

/* 素材卡槽：默认竖版比例 (40×56px 按钮边框线)。位置只通过 --slot-* 变量传入，不写内联尺寸。 */
.omx-slot-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 60px;
}
.omx-slot-group {
  position: relative;
  height: 60px;
  flex: none;
}
.omx-slot-fan {
  position: relative;
  height: 58px;
  width: var(--slot-fan-width);
}
.omx-slot-card,
.omx-slot-btn,
.omx-slot-add {
  position: absolute;
  top: 2px;
  left: 0;
  width: 40px !important;
  height: 56px !important;
  min-width: 40px !important;
  border-radius: 8px !important;
  transform: translateX(var(--slot-shift, 0px));
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box !important;
}
.omx-slot-badge-mark {
  position: absolute;
  top: 3px;
  left: 3px;
  z-index: 6;
  font-size: 9px;
  line-height: 1.2;
  font-weight: 600;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-primary);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 0.5px solid var(--dsw-alias-border-l3);
  box-shadow: 0 2px 5px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 角标微阴影 */
  pointer-events: none;
}
.omx-slot-group.is-piled:not(.is-open) .omx-slot-btn,
.omx-slot-group.is-piled:not(.is-open) .omx-slot-add { transform: translateX(62px); }
.omx-slot-group.is-piled:not(.is-open) .omx-slot-card.is-depth-0 { transform: translate(2px, 2px) rotate(0deg); }
.omx-slot-group.is-piled:not(.is-open) .omx-slot-card.is-depth-1 { transform: translate(-2px, 4px) rotate(-6deg); }
.omx-slot-group.is-piled:not(.is-open) .omx-slot-card.is-depth-2 { transform: translate(5px, 5px) rotate(5deg); }
.omx-slot-card {
  z-index: var(--slot-z, 1);
  overflow: visible;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2) !important;
  box-shadow: 0 4px 14px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 叠卡层次 */
}
.omx-slot-card:hover,
.omx-slot-card:focus-within {
  z-index: 20;
  box-shadow: 0 6px 18px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 叠卡层次 */
}
.omx-slot-card-media.is-previewable {
  cursor: pointer;
}
.omx-slot-card:has(.omx-slot-card-media.is-previewable):hover {
  border-color: var(--dsw-alias-border-l3) !important;
}
.omx-slot-card-media.is-previewable:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.omx-slot-card-media {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 7px;
  overflow: hidden;
}
.omx-slot-card.is-depth-1 { transform: translate(var(--slot-shift), 5px) rotate(-6deg); }
.omx-slot-card.is-depth-2 { transform: translate(var(--slot-shift), 6px) rotate(5deg); }
.omx-slot-group.is-open .omx-slot-card { transform: translateX(var(--slot-shift, 0px)); }
.omx-slot-card.is-hidden { opacity: 0; pointer-events: none; }
.omx-slot-card img,
.omx-slot-card video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: 0;
  pointer-events: none;
  -webkit-user-drag: none;
}
.omx-slot-audio {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
}
.omx-slot-duration {
  position: absolute;
  bottom: 3px;
  left: 3px;
  z-index: 5;
  padding: 0 3px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-mask-photo, var(--dsw-alias-bg-mask-3));
  color: var(--dsw-alias-label-on-color);
  font-size: 9px;
  font-weight: 500;
  line-height: 12px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.omx-slot-remove {
  position: absolute;
  top: -6px;
  right: -6px;
  z-index: 8;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  padding: 0;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-button-contrast-fill);
  border: 1px solid var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary-inverted);
  box-shadow: var(--dsw-shadow-lv1);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transform: scale(0.85);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-slot-remove::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  corner-shape: round;
}
.omx-slot-card:hover .omx-slot-remove,
.omx-slot-card:focus-within .omx-slot-remove {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}
.omx-slot-group .omx-slot-card .omx-slot-remove:hover {
  background: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-on-color);
  transform: scale(1.06);
}
.omx-slot-remove:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
@media (hover: none), (pointer: coarse) {
  .omx-slot-group.is-open .omx-slot-remove {
    opacity: 1;
    pointer-events: auto;
    transform: scale(1);
  }
}
button.omx-slot-btn,
button.omx-slot-add,
.omx-slot-btn,
.omx-slot-add {
  z-index: 8;
  width: 40px !important;
  height: 56px !important;
  min-width: 40px !important;
  border-width: 1px !important;
  border-style: dashed !important;
  border-color: var(--dsw-alias-border-l3) !important;
  border-radius: 8px !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-secondary) !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  cursor: pointer !important;
  padding: 0 !important;
  box-sizing: border-box !important;
}
button.omx-slot-btn:hover,
button.omx-slot-add:hover,
.omx-slot-btn:hover,
.omx-slot-add:hover {
  background: var(--dsw-alias-bg-layer-3) !important;
  border-color: var(--dsw-alias-border-l4) !important;
  color: var(--dsw-alias-label-primary) !important;
  transform: translateY(-1px) translateX(var(--slot-shift, 0px));
  box-shadow: 0 4px 12px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 卡槽悬浮微光 */
}
.omx-slot-btn svg,
.omx-slot-add svg {
  width: 20px !important;
  height: 20px !important;
  color: var(--dsw-alias-label-secondary);
  transition: color 180ms ease, transform 180ms ease;
}
.omx-slot-btn:hover svg,
.omx-slot-add:hover svg {
  color: var(--dsw-alias-label-primary);
  transform: scale(1.08);
}

/* 组合规则锁定（如 H3 音频不能单独输入）：保持可见可悬停，title 给契约提示 */
.omx-slot-btn.is-locked {
  opacity: 0.45;
  cursor: not-allowed !important;
}
.omx-slot-btn.is-locked:hover {
  background: var(--dsw-alias-bg-layer-2) !important;
  border-color: var(--dsw-alias-border-l3) !important;
  color: var(--dsw-alias-label-secondary) !important;
  transform: translateX(var(--slot-shift, 0px));
  box-shadow: none;
}
.omx-slot-btn.is-locked:hover svg {
  color: var(--dsw-alias-label-secondary);
  transform: none;
}

/* 视频模式首帧/尾帧成对空卡槽：加号上置 + 槽名下置 + 微倾斜（仅空态 add 按钮，填入素材后回正） */
.omx-slot-group.is-frame-first .omx-slot-btn,
.omx-slot-group.is-frame-last .omx-slot-btn {
  flex-direction: column !important;
  gap: 3px !important;
}
.omx-slot-group.is-frame-first .omx-slot-btn {
  transform: translateX(var(--slot-shift, 0px)) rotate(-5deg);
}
.omx-slot-group.is-frame-last .omx-slot-btn {
  transform: translateX(var(--slot-shift, 0px)) rotate(5deg);
}
.omx-slot-group.is-frame-first .omx-slot-btn:hover {
  transform: translateY(-1px) translateX(var(--slot-shift, 0px)) rotate(-5deg);
}
.omx-slot-group.is-frame-last .omx-slot-btn:hover {
  transform: translateY(-1px) translateX(var(--slot-shift, 0px)) rotate(5deg);
}
.omx-slot-group.is-frame .omx-slot-btn svg {
  width: 14px !important;
  height: 14px !important;
}
.omx-slot-btn-label {
  font-size: 10px;
  line-height: 1.2;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  pointer-events: none;
}
.omx-slot-group.is-frame .omx-slot-btn:hover .omx-slot-btn-label {
  color: var(--dsw-alias-label-primary);
}
.omx-slot-swap {
  display: flex;
  align-items: center;
  align-self: center;
  color: var(--dsw-alias-label-dimmed);
  flex: none;
  pointer-events: none;
}
.omx-slot-swap svg {
  display: block;
}
.omx-slot-count {
  position: absolute;
  left: 30px;
  bottom: 0px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  font-size: 11px;
  font-weight: 650;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9;
}
.omx-slot-file { display: none; }
.omx-composer-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-bottom: 6px;
}
.omx-slot-modes {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
}
.omx-slot-mode {
  height: 28px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 0 10px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-slot-mode:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-slot-mode.is-active {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 3px var(--dsw-alias-bg-layer-1); /* exempt-ui03: 模式胶囊微阴影 */
}
.omx-slot-mode svg {
  color: currentColor;
  flex-shrink: 0;
}
.omx-slot-notice {
  position: fixed;
  top: 22px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 14px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45); /* exempt-ui03: 顶部提示浮层 */
  animation: omx-slot-notice-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omx-mv-prompt-row {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
}
.omx-mv-prompt-row .omx-slot-row {
  display: flex;
  align-items: flex-start;
  flex-shrink: 0;
  min-height: 56px;
  max-width: calc(100% - 140px);
  overflow-x: auto;
  overflow-y: visible;
  scrollbar-width: none;
  padding: 8px 8px 8px 6px;
  margin: -8px -2px -8px -6px;
}
.omx-mv-prompt-row .omx-slot-row::-webkit-scrollbar {
  display: none;
}
.omx-mv-prompt-row .omx-mv-prompt-box {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
}
@media (max-width: 480px) {
  .omx-mv-prompt-row {
    flex-direction: column;
  }
  .omx-mv-prompt-row .omx-slot-row {
    max-width: calc(100% + 6px);
  }
}
.omx-mv-ref-row {
  display: flex;
  align-items: center;
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
}

.omx-mv-ref-row::-webkit-scrollbar {
  display: none;
}

.omx-mv-ref-thumb {
  width: 56px;
  height: 56px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  overflow: hidden;
  position: relative;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-ref-thumb:hover {
  transform: translateY(-2px);
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 4px 12px rgba(121, 97, 242, 0.25); /* exempt-ui03: 悬浮高亮微光 */
}

.omx-mv-ref-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.omx-mv-ref-tag {
  position: absolute;
  bottom: 2px;
  left: 2px;
  background: rgba(0, 0, 0, 0.75); /* exempt-ui03: 引用标签暗黑半透明底 */
  color: var(--dsw-alias-label-primary);
  font-size: 9px;
  padding: 1px 4px;
  border-radius: 4px;
}

.omx-mv-prompt-box {
  width: 100%;
}

.omx-mv-prompt-textarea {
  width: 100%;
  height: 52px;
  min-height: 52px;
  /* 10 行可见：ceil(10 × 14px × 1.6 + 4) = 228px，与 prompt-textarea-height.js 同一公式 */
  max-height: 228px;
  overflow-y: auto;
  background: transparent;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-family: inherit;
  line-height: 1.6;
  resize: none;
  box-sizing: border-box;
  white-space: pre-wrap;
  word-break: break-word;
  cursor: text;
  padding: 2px 0;
}

.omx-mv-prompt-textarea:focus,
.omx-mv-prompt-textarea:focus-visible {
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
}

.omx-mv-prompt-textarea::placeholder,
.omx-mv-prompt-textarea:empty::before {
  color: var(--dsw-alias-label-tertiary);
}

.omx-mv-prompt-textarea:empty::before {
  content: attr(data-placeholder);
  pointer-events: none;
  display: block;
}

.omx-prompt-token {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  vertical-align: -3px;
  margin: 0 3px;
  padding: 2px 10px 2px 4px;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 12px);
  user-select: none;
  cursor: default;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-prompt-token:hover {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l3);
}

.omx-prompt-token__thumb {
  width: 18px;
  height: 18px;
  border-radius: var(--dsw-radius-sm, 8px);
  object-fit: cover;
  flex-shrink: 0;
  display: block;
}

.omx-prompt-token__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}

.omx-prompt-token__label {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

@keyframes omx-mv-mention-in-top {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes omx-mv-mention-in-bottom {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.omx-mv-mention-popover {
  position: fixed;
  z-index: 2147482650;
  box-sizing: border-box;
  left: var(--omx-mv-mention-left, 12px);
  top: var(--omx-mv-mention-top, auto);
  bottom: var(--omx-mv-mention-bottom, auto);
  width: var(--omx-mv-mention-width, 280px);
  max-width: calc(100vw - 24px);
  max-height: var(--omx-mv-mention-max-height, 320px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg, 16px);
  box-shadow: var(--dsw-shadow-lv3, var(--dsw-elevation-prominent));
  padding: 6px;
}

.omx-mv-mention-popover[data-placement="top"] {
  transform-origin: bottom left;
  animation: omx-mv-mention-in-top var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
}

.omx-mv-mention-popover[data-placement="bottom"] {
  transform-origin: top left;
  animation: omx-mv-mention-in-bottom var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
}

.omx-mv-mention-popover__header {
  flex: 0 0 auto;
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  padding: 4px 8px 6px;
  user-select: none;
}

.omx-mv-mention-popover__list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.omx-mv-mention-popover__empty {
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  padding: 12px;
  text-align: center;
}

.omx-mv-mention-popover__empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 8px 8px 12px;
}

.omx-mv-mention-popover__action {
  height: 30px;
  padding: 0 14px;
  border-radius: 9999px;
  corner-shape: round;
  border: none;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-mention-popover__action:hover {
  background: var(--dsw-alias-interactive-bg-active);
}

.omx-mv-mention-popover__action:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

.omx-mv-mention-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 4px 8px 4px 4px;
  border: none;
  background: transparent;
  border-radius: 10px;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  box-sizing: border-box;
  flex-shrink: 0;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-mention-item--highlighted {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-hover));
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
}

.omx-mv-mention-item:active {
  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));
}

.omx-mv-mention-item:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));
  outline-offset: -2px;
}

.omx-mv-mention-item__thumb-wrap {
  position: relative;
  width: 32px;
  height: 32px;
  border-radius: 6px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-module-platform);
}

.omx-mv-mention-item__thumb-wrap::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);
}

.omx-mv-mention-item__thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 20%;
  display: block;
}

.omx-mv-mention-item__icon-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
}

.omx-mv-mention-item__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: currentColor;
  flex-shrink: 0;
}

.omx-mv-mention-item__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
  gap: 1px;
}

.omx-mv-mention-item__name {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-mv-mention-item__meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-mv-mention-item__match {
  background: transparent;
  color: var(--omnimux-accent-on-container, var(--dsw-alias-state-business-primary));
  font-weight: 600;
}

.omx-mv-mention-item__role {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  flex-shrink: 0;
  white-space: nowrap;
}

.omx-mv-mention-item__kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-secondary));
  opacity: 0;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-mention-item--highlighted .omx-mv-mention-item__kbd {
  opacity: 0.78;
}

.omx-mv-mention-item--highlighted .omx-mv-mention-item__meta,
.omx-mv-mention-item--highlighted .omx-mv-mention-item__role {
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
  opacity: 0.86;
}

@media (prefers-reduced-motion: reduce) {
  .omx-prompt-token,
  .omx-mv-mention-item,
  .omx-mv-mention-item__kbd,
  .omx-mv-mention-popover__action {
    transition: none;
  }

  .omx-mv-mention-popover {
    animation: none;
  }
}

.omx-mv-toolbar-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: nowrap;
}

.omx-mv-toolbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  flex: 1;
  min-width: 0;
}

/* 「生成方式 / 模型 / 参数」三件套的容器：抽出共享控件前后必须是同一套单行布局。
   三个子节点都是 .omx-popover-anchor（块级盒），容器不设弹性布局就会各占一行。 */
.omx-media-config-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  min-width: 0;
}

/* 当前模型回执：只在快捷方式消费方渲染，给一个克制的次要文字样式 */
.omx-media-config-summary {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.omx-capsule-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-capsule-trigger svg {
  display: block;
  flex-shrink: 0;
  vertical-align: middle;
}

.omx-capsule-trigger:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
}

.omx-capsule-trigger.is-active {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-brand-primary);
}

.omx-capsule-trigger.is-active .omx-chevron-icon {
  transform: rotate(180deg);
}

.omx-chevron-icon {
  color: var(--dsw-alias-label-tertiary);
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-param-compact-label { display: none; }

.omx-capsule-divider {
  width: 1px;
  height: 18px;
  background: var(--dsw-alias-border-l1);
  margin: 0 2px;
  flex-shrink: 0;
}

.omx-dot {
  display: inline-block;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1;
  margin: 0 1px;
  user-select: none;
}

.omx-param-duration-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  line-height: 1;
}

.omx-popover-anchor {
  position: relative;
}

.omx-popover-shell {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.75), 0 2px 10px rgba(0, 0, 0, 0.4); /* exempt-ui03: 浮层暗黑微光阴影 */
  z-index: 160;
  display: flex;
  animation: omx-pop var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
  box-sizing: border-box;
}

.omx-op-mode-popover {
  min-width: 150px;
  padding: 6px;
  flex-direction: column;
  gap: 3px;
  background: var(--dsw-alias-bg-layer-2);
}

.omx-menu-row {
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  width: 100%;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-menu-row:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}

.omx-menu-row.is-selected {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-brand-primary);
  font-weight: 600;
}

/* 截图二：级联模型面板 */
.omx-cascade-panel {
  width: 760px;
  height: 340px;
  overflow: hidden;
  padding: 0;
  flex-direction: row;
  background: var(--dsw-alias-bg-layer-2);
}

.omx-cascade-col {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
  box-sizing: border-box;
}

.omx-col-brand {
  width: 180px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  padding: 6px;
  gap: 2px;
  background: rgba(0, 0, 0, 0.2); /* exempt-ui03: 品牌列分栏底色 */
}

.omx-brand-tile {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 10px;
  cursor: pointer;
  font-size: 13px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  width: 100%;
  text-align: left;
  box-sizing: border-box;
}

.omx-brand-tile:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-brand-tile.is-active {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
  font-weight: 500;
}

.omx-brand-tile:focus-visible,
.omx-model-card-tile:focus-visible,
.omx-version-row:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));
  outline-offset: -2px;
}

.omx-cascade-indicators {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.omx-cascade-disclosure {
  color: var(--dsw-alias-label-tertiary);
  opacity: 0.55;
  flex-shrink: 0;
}

.omx-brand-tile.is-active .omx-cascade-disclosure,
.omx-model-card-tile.is-active .omx-cascade-disclosure {
  color: currentColor;
  opacity: 0.95;
}

.omx-brand-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omx-col-model {
  width: 250px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  padding: 6px;
  gap: 2px;
}

.omx-model-card-tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 10px;
  cursor: pointer;
  text-align: left;
  width: 100%;
  background: transparent;
  border: 1px solid transparent;
  color: var(--dsw-alias-label-secondary);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-model-card-tile:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-model-card-tile.is-active {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
}

.omx-model-card-head {
  font-size: 13px;
  font-weight: 500;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.omx-model-card-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  line-height: 1.35;
}

.omx-col-version {
  flex: 1;
  padding: 6px;
  gap: 2px;
}

.omx-version-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  padding: 6px 10px 4px;
}

.omx-version-row {
  width: 100%;
  color: inherit;
  font: inherit;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 10px;
  border-radius: 10px;
  cursor: pointer;
  border: 1px solid transparent;
  background: transparent;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-version-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.omx-version-row.is-active {
  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
}

.omx-version-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  flex-wrap: wrap;
}

.omx-version-name {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.omx-version-pts {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.omx-version-badge {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.omx-version-tag {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

/* 截图三：模型参数配置面板 */
.omx-params-panel {
  width: min(480px, calc(100vw - 24px));
  max-height: min(460px, calc(100vh - 140px));
  overflow-y: auto;
  padding: 18px 20px;
  flex-direction: column;
  gap: 16px;
  background: var(--dsw-alias-bg-layer-2);
}

.omx-param-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.omx-param-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

.omx-mode-track {
  height: 32px;
  padding: 2px;
  gap: 2px;
  background: var(--dsw-alias-card-fill);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  display: flex;
  align-items: center;
  box-sizing: border-box;
}

.omx-mode-pill {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 400;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  word-break: keep-all;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
  cursor: pointer;
}

.omx-mode-pill:not(.is-active):not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-mode-pill.is-active {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25); /* exempt-ui03: 激活态分段胶囊微阴影 */
}

.omx-choice-tile-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.omx-choice-tile {
  min-height: 32px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-choice-tile:not(.is-active):not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.omx-choice-tile.is-active {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.omx-mode-pill.is-readonly,
.omx-choice-tile.is-readonly {
  cursor: default;
  opacity: 0.85;
}

.omx-mode-pill.is-active.is-readonly,
.omx-choice-tile.is-active.is-readonly {
  border-color: var(--dsw-alias-border-l3);
}

.omx-duration-auto-btn {
  flex: 0 0 auto;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.omx-inline-flex-center {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  line-height: 1;
  vertical-align: middle;
}
.omx-inline-flex-center svg {
  display: block;
  flex-shrink: 0;
  width: 12px;
  height: 12px;
  color: currentColor;
}
.omx-inline-flex-center span {
  font-size: 12px;
  line-height: 1;
}

.omx-ratio-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 8px;
}

.omx-ratio-card {
  padding: 0;
  color: inherit;
  font: inherit;
  height: 64px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-ratio-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
}

.omx-ratio-card.is-active {
  background: var(--dsw-alias-interactive-bg-active);
  border: 1.5px solid var(--dsw-alias-label-primary);
}

.omx-ratio-wire-box {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.omx-ratio-wire {
  border: 1.5px solid var(--dsw-alias-label-secondary);
  border-radius: 2px;
  box-sizing: border-box;
  display: block;
}

.omx-ratio-card.is-active .omx-ratio-wire {
  border-color: var(--dsw-alias-label-primary);
}

.ratio-1-1 { width: 16px; height: 16px; }
.ratio-16-9 { width: 20px; height: 11px; }
.ratio-9-16 { width: 11px; height: 20px; }
.ratio-4-3 { width: 18px; height: 14px; }
.ratio-3-4 { width: 14px; height: 18px; }
.ratio-21-9 { width: 20px; height: 9px; }
.ratio-auto { width: 16px; height: 12px; border-style: dashed; }
.ratio-adaptive { width: 16px; height: 12px; border-style: dashed; }

.omx-ratio-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.omx-ratio-card.is-active .omx-ratio-label {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}

.omx-clarity-sound-row {
  display: flex;
  align-items: flex-start;
  gap: 20px;
}

.omx-clarity-sound-row--wrap {
  flex-wrap: wrap;
  gap: 14px 16px;
}

.omx-clarity-sound-row--wrap > .omx-param-subcol {
  min-width: 112px;
}

@media (max-width: 520px) {
  .omx-mv-toolbar-bar {
    position: relative;
    flex-wrap: wrap;
  }

  .omx-media-config-controls {
    flex-wrap: wrap;
    width: 100%;
  }

  .omx-capsule-divider {
    display: none;
  }

  .omx-popover-anchor {
    position: static;
  }

  .omx-capsule-trigger {
    max-width: 100%;
  }

  .omx-cascade-panel {
    left: 0;
    right: 0;
    bottom: calc(100% + 8px);
    max-width: 100%;
    overflow-x: auto;
  }

  .omx-params-panel {
    left: 0;
    right: 0;
    bottom: calc(100% + 8px);
    width: 100%;
    max-width: 100%;
    max-height: min(440px, calc(100vh - 140px));
    padding: 14px;
  }

  .omx-ratio-grid {
    grid-template-columns: repeat(4, 1fr);
  }

  .omx-clarity-sound-row {
    flex-direction: column;
    gap: 12px;
  }

  .omx-param-subcol {
    width: 100%;
  }
}

.omx-param-subcol {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.omx-duration-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.omx-duration-header-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.omx-duration-align-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

.omx-duration-align-btn:hover:not(.is-active):not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-duration-align-btn.is-active {
  border-color: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
  background: var(--omnimux-accent-container, var(--dsw-alias-state-business-tertiary));
  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));
}

.omx-duration-align-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.omx-duration-val-text {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
}

.omx-duration-range-input {
  width: 100%;
  accent-color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

.omx-duration-limits {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.omx-mv-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.omx-send-cta-btn {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}

.omx-send-cta-btn:hover {
  transform: scale(1.05);
  box-shadow: 0 0 16px rgba(121, 97, 242, 0.25); /* exempt-ui03: 提交按钮悬浮高亮微光 */
}

.omx-send-cta-btn:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

/* ========================================================
   8. 外置垂直模式切换胶囊与参考选择面板 (Interactive Spec)
   ======================================================== */
.omx-mv-composer-outer {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: flex-end;
  gap: 10px;
  width: calc(100% - 24px);
  max-width: 920px;
  z-index: 60;
}

/* 输入框卡片作为选择素材弹层的定位容器：弹层 left/right:0 与输入框左右对齐，不含左侧切换栏 */
.omx-mv-composer-outer .omx-mv-composer-root {
  position: relative;
  transform: none;
  width: auto;
  flex: 1;
  /* 基础规则的居中偏移在 relative 下会生效，必须归零，否则输入框被推离切换栏 */
  left: auto;
  bottom: auto;
}

.omx-external-mode-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 6px 4px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 20px;
  flex-shrink: 0;
  margin-bottom: 2px;
}

.omx-external-mode-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  padding: 0;
}

.omx-external-mode-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-external-mode-btn.is-active {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.omx-external-mode-text {
  font-size: 9px;
  line-height: 1;
  font-weight: 500;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-outer {
  width: calc(100% - 20px);
  bottom: 10px;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-outer .omx-mv-composer-root {
  width: 100%;
}

.omx-media-viewer[data-layout-compact="true"] .omx-external-mode-rail {
  align-self: flex-start;
  flex-direction: row;
  padding: 3px;
  gap: 3px;
  border-radius: 9999px;
  corner-shape: round;
  margin-bottom: 0;
}

.omx-media-viewer[data-layout-compact="true"] .omx-external-mode-btn {
  flex-direction: row;
  width: auto;
  height: 28px;
  padding: 0 11px;
  gap: 5px;
  border-radius: 9999px;
  corner-shape: round;
}

.omx-media-viewer[data-layout-compact="true"] .omx-external-mode-btn svg {
  width: 14px;
  height: 14px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-external-mode-text {
  font-size: 12px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-prompt-textarea {
  max-height: 108px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-outer .omx-mv-composer-root {
  min-inline-size: 0;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-mv-toolbar-bar,
.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-media-config-controls {
  flex-wrap: nowrap;
  gap: 6px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-mv-toolbar-left {
  flex: 1 1 auto;
  min-width: 0;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-media-config-controls > .omx-popover-anchor {
  min-width: 0;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-capsule-trigger {
  max-width: 100%;
  overflow: hidden;
  flex-shrink: 1;
  padding: 0 8px;
}

.omx-media-viewer[data-layout-compact="true"] .omx-mv-composer-root .omx-mv-toolbar-right {
  flex-shrink: 0;
  margin-inline-start: 0;
}

@media (max-width: 520px) {
  .omx-mv-composer-outer {
    width: calc(100% - 20px);
    bottom: 10px;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }

  .omx-mv-composer-outer .omx-mv-composer-root {
    width: 100%;
  }

  .omx-external-mode-rail {
    align-self: flex-start;
    flex-direction: row;
    padding: 3px;
    gap: 3px;
    border-radius: 9999px;
    corner-shape: round;
    margin-bottom: 0;
  }

  .omx-external-mode-btn {
    flex-direction: row;
    width: auto;
    height: 28px;
    padding: 0 11px;
    gap: 5px;
    border-radius: 9999px;
    corner-shape: round;
  }

  .omx-external-mode-btn svg {
    width: 14px;
    height: 14px;
  }

  .omx-external-mode-text {
    font-size: 12px;
  }

  .omx-mv-prompt-textarea {
    max-height: 108px;
  }
}

.omx-ref-picker-popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  right: 0;
  z-index: 120;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: omx-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}

.omx-ref-picker-header {
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}

.omx-ref-picker-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
}

.omx-ref-picker-tab {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-ref-picker-tab:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.omx-ref-picker-tab.is-active {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 500;
}

.omx-ref-picker-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.omx-ref-picker-filter-mine {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.omx-ref-picker-filter-text {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.omx-ref-picker-switch {
  width: 28px;
  height: 16px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  position: relative;
  cursor: pointer;
  padding: 0;
  transition: background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)),
              border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}

.omx-ref-picker-switch.is-checked {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}

.omx-ref-picker-switch-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}

.omx-ref-picker-switch.is-checked .omx-ref-picker-switch-thumb {
  transform: translateX(12px);
}

.omx-ref-picker-close-btn {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.omx-ref-picker-close-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

/* 内容区：本地 Tab 上传卡固定在左侧，右侧网格为独立两行高滚动区；
   高度刚好容纳两行（90px×2 + 行距 10px = 190px），不留多余空白 */
.omx-ref-picker-cloud-search {
  display: flex;
  flex: none;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 12px 0;
}
.omx-ref-picker-cloud-search button {
  min-block-size: 36px;
}
@media (max-width: 480px) {
  .omx-mv-composer-outer .omx-mv-composer-root {
    min-inline-size: 0;
  }
  .omx-mv-composer-root .omx-mv-toolbar-bar,
  .omx-mv-composer-root .omx-media-config-controls {
    flex-wrap: nowrap;
    gap: 6px;
  }
  .omx-mv-composer-root .omx-mv-toolbar-left {
    flex: 1 1 auto;
    min-width: 0;
  }
  .omx-mv-composer-root .omx-media-config-controls > .omx-popover-anchor {
    min-width: 0;
  }
  .omx-mv-composer-root .omx-capsule-trigger {
    max-width: 100%;
    overflow: hidden;
    flex-shrink: 1;
    padding: 0 8px;
  }
  .omx-mv-composer-root .omx-mv-toolbar-right {
    flex-shrink: 0;
    margin-inline-start: 0;
  }
  .omx-ref-picker-cloud-search button,
  .omx-ref-picker-cloud-search [class*="SearchField-root"] {
    min-block-size: 44px;
  }
  .omx-ref-picker-cloud-search [class*="SearchField-input"] {
    font-size: 16px;
  }
}
.omx-ref-picker-body {
  padding: 12px 14px;
  display: flex;
  align-items: stretch;
  gap: 10px;
}

.omx-ref-picker-grid {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
  grid-auto-rows: 90px;
  gap: 10px;
  align-content: start;
  height: 190px;
  overflow-y: auto;
  overflow-x: hidden;
}

.omx-ref-picker-upload-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  grid-row: span 2;
  grid-column: span 1;
  align-self: stretch;
  width: 120px;
  min-width: 120px;
  min-height: 190px;
  height: auto;
  flex-shrink: 0;
  border: 1px dashed var(--dsw-alias-border-l3);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  padding: 8px;
  box-sizing: border-box;
}

.omx-ref-picker-upload-card:hover {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omx-ref-picker-upload-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.omx-ref-picker-upload-text {
  font-size: 12px;
  line-height: 1.2;
  text-align: center;
  font-weight: 500;
}

.omx-ref-picker-asset-card {
  position: relative;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  border-radius: 8px;
  overflow: hidden;
  transition: transform 0.15s ease, opacity 0.15s ease;
}

.omx-ref-picker-asset-card:hover {
  transform: translateY(-2px);
}

.omx-ref-picker-asset-card.is-incompatible {
  opacity: 0.48;
}

.omx-ref-picker-asset-card.is-selected .omx-ref-picker-asset-thumb {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}

.omx-ref-picker-asset-thumb {
  position: relative;
  width: 100%;
  height: 90px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  box-sizing: border-box;
}

.omx-ref-picker-asset-thumb.is-ratio-square {
  aspect-ratio: 1 / 1;
}

.omx-ref-picker-asset-thumb.is-ratio-square img,
.omx-ref-picker-asset-thumb.is-ratio-square video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.omx-ref-picker-asset-thumb.is-ratio-natural {
  display: flex;
  align-items: center;
  justify-content: center;
}

.omx-ref-picker-asset-thumb.is-ratio-natural img,
.omx-ref-picker-asset-thumb.is-ratio-natural video {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  display: block;
}

/* 缩略图：加载完成前保留骨架底色，加载完成后 200ms 淡入 */
.omx-ref-picker-asset-thumb img {
  opacity: 0;
  transition: opacity 0.2s ease;
}

.omx-ref-picker-asset-thumb video {
  opacity: 0;
  transition: opacity 0.2s ease;
}

.omx-ref-picker-asset-thumb img.is-loaded {
  opacity: 1;
}

.omx-ref-picker-asset-thumb video.is-loaded {
  opacity: 1;
}

.omx-ref-picker-audio-thumb {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}


.omx-ref-picker-check-btn {
  position: absolute;
  top: 5px;
  right: 5px;
  z-index: 4;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 999px;
  border: 1.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-ref-picker-check-btn.is-checked {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
}

.omx-ref-picker-footer {
  min-height: 38px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}

.omx-ref-picker-contract-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.omx-ref-picker-contract-chip {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.omx-ref-picker-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.omx-ref-picker-selected-count {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.omx-ref-picker-mode-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}

.omx-ref-picker-mode-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.omx-ref-picker-confirm-btn {
  height: 26px;
  padding: 0 12px;
  border-radius: 6px;
  border: none;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.omx-ref-picker-confirm-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 首次加载骨架卡：与素材卡同尺寸、同圆角、同间距，灰底 + 轻微扫光 */
.omx-ref-picker-asset-thumb.is-skeleton {
  position: relative;
  background: var(--dsw-alias-bg-layer-2);
}

.omx-ref-picker-asset-thumb.is-skeleton::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, var(--dsw-alias-bg-layer-3) 50%, transparent 80%);
  animation: omx-ref-picker-skeleton-sweep 1.4s ease-in-out infinite;
}

@keyframes omx-ref-picker-skeleton-sweep {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(100%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .omx-ref-picker-asset-thumb.is-skeleton::after,
  .omx-popover-shell,
  .omx-ref-picker-popover,
  .omx-slot-notice,
  .omx-mv-annotation-popover,
  .wf-organic-shimmer__distortion,
  .wf-organic-shimmer__mask {
    animation: none;
  }
  .omx-ref-picker-asset-thumb img,
  .omx-ref-picker-asset-thumb video {
    transition: none;
    opacity: 1;
  }
  .omx-mv-btn,
  .omx-mv-thumbnails-rail,
  .omx-mv-thumbnails-rail__item,
  .omx-mv-composer,
  .omx-mv-composer__send-btn,
  .omx-mv-btn--comment,
  .omx-mv-annotation-pin,
  .omx-mv-annotation-popover__submit,
  .omx-mv-composer-attachment,
  .omx-mv-composer-attachment__close,
  .omx-mv-composer-root,
  .omx-slot-card,
  .omx-slot-btn,
  .omx-slot-add,
  .omx-slot-remove,
  .omx-slot-mode,
  .omx-mv-ref-thumb,
  .omx-capsule-trigger,
  .omx-chevron-icon,
  .omx-menu-row,
  .omx-brand-tile,
  .omx-model-card-tile,
  .omx-version-row,
  .omx-mode-pill,
  .omx-choice-tile,
  .omx-ratio-card,
  .omx-send-cta-btn,
  .omx-external-mode-btn,
  .omx-ref-picker-tab,
  .omx-ref-picker-switch,
  .omx-ref-picker-switch-thumb,
  .omx-ref-picker-upload-card,
  .omx-ref-picker-asset-card,
  .omx-ref-picker-check-btn,
  .omx-ref-picker-mode-btn,
  .omx-ref-picker-confirm-btn,
  .omx-media-slot,
  .omx-media-result,
  .omx-media-slot__shimmer-wrap,
  .omx-thumb-task-slot,
  .omx-mv-failure-card__retry {
    transition: none !important;
  }
  .omx-slot-group .omx-slot-card .omx-slot-remove:hover {
    transform: scale(1);
  }
}

.omx-ref-picker-empty-tip {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}

/* ========================================================
   创作画布同款流体微光体系 (100% 零文字、纯视觉、无边框)
   ======================================================== */
@keyframes wf-organic-shimmer-sweep {
  0% {
    transform: translate3d(-69.697%, -69.697%, 0);
  }
  100% {
    transform: translate3d(0, 0, 0);
  }
}

.omx-media-viewer {
  --wf-shimmer-dur: 4200ms;
  --wf-shimmer-ease: linear;
  --wf-shimmer-direction: alternate;
  --wf-shimmer-band-factor: 26%;
  --wf-shimmer-band: calc(var(--wf-shimmer-band-factor) * 0.848);
  --wf-shimmer-bg-opacity: 1;
  --wf-shimmer-glow-blur: 24px;
  --wf-shimmer-border-opacity: 1;
  --wf-shimmer-stage-bg: var(--dsw-alias-bg-layer-1);
  --wf-shimmer-stage-rgb: 21, 21, 23;
  --wf-shimmer-svg-url: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22600%22%20viewBox%3D%220%200%20600%20600%22%20preserveAspectRatio%3D%22none%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22wf_shm_g%22%20gradientUnits%3D%22userSpaceOnUse%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%22600%22%20y2%3D%22600%22%3E%3Cstop%20offset%3D%220.0000%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%221%22%2F%3E%3Cstop%20offset%3D%220.3236%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%221%22%2F%3E%3Cstop%20offset%3D%220.4008%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%220.75%22%2F%3E%3Cstop%20offset%3D%220.4603%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%220.3%22%2F%3E%3Cstop%20offset%3D%220.5000%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%220%22%2F%3E%3Cstop%20offset%3D%220.5397%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%220.3%22%2F%3E%3Cstop%20offset%3D%220.5992%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%220.75%22%2F%3E%3Cstop%20offset%3D%220.6764%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%221%22%2F%3E%3Cstop%20offset%3D%221.0000%22%20stop-color%3D%22%23222226%22%20stop-opacity%3D%221%22%2F%3E%3C%2FlinearGradient%3E%3Cfilter%20id%3D%22wf_shm_w%22%20x%3D%22-10%25%22%20y%3D%22-10%25%22%20width%3D%22120%25%22%20height%3D%22120%25%22%3E%3CfeTurbulence%20type%3D%22fractalNoise%22%20baseFrequency%3D%220.009%200.015%22%20numOctaves%3D%222%22%20seed%3D%227%22%20result%3D%22n%22%2F%3E%3CfeDisplacementMap%20in%3D%22SourceGraphic%22%20in2%3D%22n%22%20scale%3D%2246%22%20xChannelSelector%3D%22R%22%20yChannelSelector%3D%22G%22%2F%3E%3CfeGaussianBlur%20stdDeviation%3D%225%22%2F%3E%3C%2Ffilter%3E%3C%2Fdefs%3E%3Crect%20x%3D%22-70%22%20y%3D%22-70%22%20width%3D%22740%22%20height%3D%22740%22%20fill%3D%22url(%23wf_shm_g)%22%20filter%3D%22url(%23wf_shm_w)%22%2F%3E%3C%2Fsvg%3E");
}

.wf-organic-shimmer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--wf-shimmer-stage-bg);
  overflow: hidden;
  isolation: isolate;
  box-sizing: border-box;
  pointer-events: none;
}

.wf-organic-shimmer__canvas {
  position: absolute;
  inset: -20px;
  pointer-events: none;
}

.wf-organic-shimmer__field {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(130px 90px at 20% 15%, rgba(40, 140, 255, 0.22), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(110px 80px at 65% 25%, rgba(255, 50, 100, 0.2), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(90px 110px at 30% 55%, rgba(50, 200, 80, 0.18), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(120px 90px at 75% 65%, rgba(180, 40, 240, 0.2), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(90px 80px at 45% 85%, rgba(255, 120, 40, 0.18), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(80px 80px at 10% 85%, rgba(30, 185, 170, 0.16), transparent); /* exempt-ui03 organic shimmer */
  opacity: var(--wf-shimmer-bg-opacity, 1);
  pointer-events: none;
}

.wf-organic-shimmer__distortion {
  position: absolute;
  top: 0;
  left: 0;
  width: 330%;
  height: 330%;
  background-image: var(--wf-shimmer-svg-url);
  background-size: 100% 100%;
  background-repeat: no-repeat;
  transform: translate3d(-69.697%, -69.697%, 0);
  animation: wf-organic-shimmer-sweep var(--wf-shimmer-dur, 4200ms) var(--wf-shimmer-ease, linear) infinite var(--wf-shimmer-direction, alternate);
  will-change: transform;
  pointer-events: none;
}

.wf-organic-shimmer__glow-layer {
  position: absolute;
  inset: -20px;
  z-index: 1;
  pointer-events: none;
}

.wf-organic-shimmer__glow-wrap {
  position: absolute;
  inset: 0;
  opacity: 0.85;
  pointer-events: none;
}

.wf-organic-shimmer__glow-deep,
.wf-organic-shimmer__glow-border {
  position: absolute;
  inset: 20px;
  border-radius: inherit;
  pointer-events: none;
}

.wf-organic-shimmer__glow-deep {
  background:
    radial-gradient(55px 31px at 33% -7.4%, rgba(255, 50, 100, 0.45), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(47px 27px at 12% -5%, rgba(40, 140, 255, 0.38), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(31px 55px at 2.1% 68.3%, rgba(50, 200, 80, 0.42), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(140px 25px at 74.4% 100%, rgba(100, 70, 255, 0.45), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(66px 20px at 55% 100%, rgba(40, 140, 255, 0.38), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(58px 25px at 93.9% 0%, rgba(255, 120, 40, 0.48), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(40px 38px at 100% 27.1%, rgba(180, 40, 240, 0.42), transparent); /* exempt-ui03 organic shimmer */
  box-shadow: inset 0 0 calc(var(--wf-shimmer-glow-blur, 24px) * 3) calc(var(--wf-shimmer-glow-blur, 24px) / 2) rgba(90, 90, 100, 0.12); /* exempt-ui03 organic shimmer */
  filter: blur(var(--wf-shimmer-glow-blur, 24px));
  mask-image:
    linear-gradient(white, transparent 26px, transparent calc(100% - 26px), white),
    linear-gradient(to right, white, transparent 26px, transparent calc(100% - 26px), white);
  mask-composite: add;
  -webkit-mask-composite: source-over;
}

.wf-organic-shimmer__glow-border {
  padding: 1.5px;
  opacity: 1;
  background:
    radial-gradient(42px 24px at 33% -7.4%, rgba(255, 50, 100, 0.7), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(36px 21px at 12% -5%, rgba(40, 140, 255, 0.6), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(24px 42px at 2.1% 68.3%, rgba(50, 200, 80, 0.65), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(108px 19px at 74.4% 100%, rgba(100, 70, 255, 0.68), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(44px 19px at 93.9% 0%, rgba(255, 120, 40, 0.75), transparent), /* exempt-ui03 organic shimmer */
    radial-gradient(31px 29px at 100% 27.1%, rgba(180, 40, 240, 0.65), transparent); /* exempt-ui03 organic shimmer */
  mask:
    linear-gradient(white 0 0) content-box exclude,
    linear-gradient(white 0 0);
  -webkit-mask:
    linear-gradient(white 0 0) content-box,
    linear-gradient(white 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}

.wf-organic-shimmer__mask {
  position: absolute;
  top: 0;
  left: 0;
  width: 330%;
  height: 330%;
  background-image: linear-gradient(
    135deg,
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 1) 0%, /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 1) calc(50% - var(--wf-shimmer-band, 22%) * 1.4), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 0.94) calc(50% - var(--wf-shimmer-band, 22%) * 1), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 0.82) calc(50% - var(--wf-shimmer-band, 22%) * 0.6), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 0.55) calc(50% - var(--wf-shimmer-band, 22%) * 0.25), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 0) 50%, /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 0.5) calc(50% + var(--wf-shimmer-band, 22%) * 0.18), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 1) calc(50% + var(--wf-shimmer-band, 22%) * 0.35), /* exempt-ui03 organic shimmer */
    rgba(var(--wf-shimmer-stage-rgb, 21, 21, 23), 1) 100% /* exempt-ui03 organic shimmer */
  );
  transform: translate3d(-69.697%, -69.697%, 0);
  animation: wf-organic-shimmer-sweep var(--wf-shimmer-dur, 4200ms) var(--wf-shimmer-ease, linear) infinite var(--wf-shimmer-direction, alternate);
  will-change: transform;
  pointer-events: none;
}

/* 原位卡槽（自适应素材比例、绝对无边框线） */
.omx-media-slot {
  position: relative;
  overflow: hidden;
  border-radius: var(--dsw-radius-md, 12px);
  border: none !important;
  outline: none !important;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: none;
  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-media-slot:not(.omx-media-slot--media) {
  width: min(520px, var(--omnimux-mv-stage-max-w, 100%), var(--omnimux-mv-stage-max-h, calc(100vh - 220px)));
  height: min(520px, var(--omnimux-mv-stage-max-w, 100%), var(--omnimux-mv-stage-max-h, calc(100vh - 220px)));
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="1:1"] {
  width: min(520px, var(--omnimux-mv-stage-max-w, 100%), var(--omnimux-mv-stage-max-h, calc(100vh - 220px)));
  height: min(520px, var(--omnimux-mv-stage-max-w, 100%), var(--omnimux-mv-stage-max-h, calc(100vh - 220px)));
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="16:9"] {
  width: min(780px, var(--omnimux-mv-stage-max-w, 80vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 16 / 9));
  height: calc(min(780px, var(--omnimux-mv-stage-max-w, 80vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 16 / 9)) * 9 / 16);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="9:16"] {
  height: min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 16 / 9));
  width: calc(min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 16 / 9)) * 9 / 16);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="4:3"] {
  width: min(640px, var(--omnimux-mv-stage-max-w, 75vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 4 / 3));
  height: calc(min(640px, var(--omnimux-mv-stage-max-w, 75vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 4 / 3)) * 3 / 4);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="3:4"] {
  height: min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 4 / 3));
  width: calc(min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 4 / 3)) * 3 / 4);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="3:2"] {
  width: min(660px, var(--omnimux-mv-stage-max-w, 78vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 3 / 2));
  height: calc(min(660px, var(--omnimux-mv-stage-max-w, 78vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 3 / 2)) * 2 / 3);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="2:3"] {
  height: min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 3 / 2));
  width: calc(min(520px, var(--omnimux-mv-stage-max-h, calc(100vh - 220px)), calc(var(--omnimux-mv-stage-max-w, 80vw) * 3 / 2)) * 2 / 3);
}

.omx-media-slot:not(.omx-media-slot--media)[data-ratio="21:9"] {
  width: min(820px, var(--omnimux-mv-stage-max-w, 82vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 21 / 9));
  height: calc(min(820px, var(--omnimux-mv-stage-max-w, 82vw), calc(var(--omnimux-mv-stage-max-h, calc(100vh - 220px)) * 21 / 9)) * 9 / 21);
}

.omx-media-result {
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 300ms cubic-bezier(0.16, 1, 0.3, 1);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
  border-radius: inherit;
  overflow: hidden;
  border: none !important;
  outline: none !important;
}

.omx-media-result.active {
  opacity: 1;
}

.omx-media-result img,
.omx-media-result video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  border: none !important;
  outline: none !important;
}

/* 完成态媒体紧贴真实画面尺寸，取消固定方框与外围投影，确保圆角直接裁切画面四角 */
.omx-media-slot.omx-media-slot--media {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  border-radius: var(--dsw-radius-md, 12px);
  overflow: hidden;
  background: transparent;
  box-shadow: none;
  line-height: 0;
}

.omx-media-slot.omx-media-slot--media > .omx-media-result,
.omx-media-result.omx-media-result--media {
  position: static;
  inset: auto;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  border-radius: inherit;
  overflow: hidden;
  background: transparent;
}

.omx-media-slot.omx-media-slot--media > .omx-media-result > img,
.omx-media-slot.omx-media-slot--media > .omx-media-result > video {
  width: auto;
  height: auto;
  max-width: var(--omnimux-mv-stage-max-w, 100%);
  max-height: var(--omnimux-mv-stage-max-h, max(180px, calc(100vh - 260px)));
  object-fit: contain;
  display: block;
  border-radius: inherit;
  border: none !important;
  outline: none !important;
  background: transparent;
}

.omx-media-slot__shimmer-wrap {
  position: absolute;
  inset: 0;
  z-index: 1;
  transition: opacity 300ms cubic-bezier(0.16, 1, 0.3, 1);
  opacity: 1;
  pointer-events: none;
  border-radius: inherit; /* 把 .omx-media-slot 的 14px 圆角传给内部 .omx-generating-box */
}

/* 生成中卡槽不投影：投影在父级 .omx-media-slot 上，只移除含 shimmer-wrap
   的生成中态，不动生成完成态大图卡槽的投影（Chromium 105+ 支持 :has） */
.omx-media-slot:has(> .omx-media-slot__shimmer-wrap) {
  box-shadow: none;
}

.omx-media-slot__shimmer-wrap.fade-out {
  opacity: 0;
}

/* 缩略图流光小卡槽 (无文字、无边框) */
.omx-thumb-task-slot {
  position: relative;
  overflow: hidden;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-2);
  aspect-ratio: 1 / 1;
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-radius var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  border: none !important;
  outline: none !important;
}

.omx-thumb-task-slot.active {
  width: 50px;
  height: 50px;
  border-radius: 11px;
  box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary) !important;
}

/* 失败缩略块：静态弱化错误色纯色块，无流光、无文字图标（Issue #3011） */
.omx-thumb-task-slot--failed {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
}

/* 失败任务卡（Issue #3011）：与生成中卡同槽位，原因 ≤2 行省略 + 可选「重试」 */
.omx-mv-failure-card {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  background: var(--dsw-alias-bg-layer-2);
  border-radius: inherit;
  box-sizing: border-box;
}

/* 失败卡槽不投影：与生成中态一致，投影只留在完成态大图卡槽 */
.omx-media-slot:has(> .omx-mv-failure-card) {
  box-shadow: none;
}

.omx-mv-failure-card__reason {
  margin: 0;
  max-width: 80%;
  font-size: 13px;
  line-height: 18px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: break-all;
}

.omx-mv-failure-card__retry {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
  border: 1px solid var(--dsw-alias-border-l2);
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omx-mv-failure-card__retry:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-3);
  border-color: var(--dsw-alias-border-l3);
}

.omx-mv-failure-card__retry:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary);
}

.omx-mv-failure-card__retry:disabled {
  opacity: 0.5;
  cursor: default;
}

.omx-mv-failure-card__retry:active:not(:disabled) {
  transform: scale(0.96);
  transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes omx-chat-locate-ring {
  0% {
    outline: 2px solid var(--dsw-alias-brand-primary);
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 34%, transparent);
  }
  50% {
    outline: 2px solid var(--dsw-alias-brand-primary);
    box-shadow: 0 0 0 6px color-mix(in srgb, var(--dsw-alias-brand-primary) 0%, transparent);
  }
  100% {
    outline: 2px solid var(--dsw-alias-brand-primary);
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 0%, transparent);
  }
}

.omx-chat-locate-highlight {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 4px;
  border-radius: var(--dsw-radius-md, 12px);
  animation: omx-chat-locate-ring 1.05s ease-out 2;
}

@media (prefers-reduced-motion: reduce) {
  .omx-chat-locate-highlight {
    animation: none;
  }
}

`;

export function injectMediaViewerStyles(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc) return;
  if (doc.getElementById(MEDIA_VIEWER_STYLE_ID)) return;
  const tag = doc.createElement('style');
  tag.id = MEDIA_VIEWER_STYLE_ID;
  tag.textContent = MEDIA_VIEWER_CSS;
  doc.head.appendChild(tag);
}
