export const GUIDE_STYLE_ID = 'omnimux-session-guide-style'
export const GUIDE_CSS = `
/* 浮层底色必须不透明：统一使用上游已定义的实体层 Token 与中性色兜底。 */
[data-omnimux-starter-host] {
  --omnimux-surface-dialog:var(--dsw-alias-bg-layer-2, var(--dsw-static-neutral-800));
}
/* 分栏弹窗右侧的雾面毛玻璃面板：24px 高斯雾化 + 82% 微透。
   默认值由宿主浮层底色派生，浅色主题得到浅色玻璃、暗色主题得到深色玻璃，
   保证 --dsw-alias-label-primary 始终压在对比度足够的底色上；
   暗色主题（宿主在 body 上打 data-ds-dark-theme）换成用户确认的 82% 微透暗色。
   两个选择器都必要：分栏弹窗经 portal 挂到 body，宿主子树上的自定义属性覆盖不到它，
   无回退的 var() 会把背景算成 transparent，右侧会整片透底。 */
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
  --omnimux-surface-glass:color-mix(in srgb, var(--dsw-alias-bg-layer-2, #2c2c2e) 82%, transparent);
  --omnimux-surface-glass-filter:blur(24px) saturate(160%);
}
@media (prefers-reduced-motion:reduce) {
  :root {
    --omnimux-motion-dur-press: 0ms;
    --omnimux-motion-dur-fast: 0ms;
    --omnimux-motion-dur-base: 0ms;
    --omnimux-motion-dur-sheet: 0ms;
    --omnimux-motion-press-scale: 1;
    --omnimux-motion-press-scale-subtle: 1;
  }
}
body[data-ds-dark-theme] {
  --omnimux-surface-glass:rgba(20, 22, 30, 0.82); /* --dsw-alias-bg-elevated-dark-override */
}
[data-omnimux-starter-host] [data-conversation-scroll] { justify-content:flex-start!important; }
[data-omnimux-starter-host] [data-composer-seat] {
  flex:1 0 auto!important; min-height:100%; display:flex; flex-direction:column;
  justify-content:flex-start!important; padding-top:56px!important; padding-bottom:32px!important; box-sizing:border-box;
}
/* 宿主内容总栈：大屏下拓展至 1200px，让下方内容与卡片网格从容展开、更有商业大作底气 */
[data-omnimux-starter-host] [class*="composerStack"] {
  flex:0 0 auto!important; display:flex; flex-direction:column; justify-content:flex-start!important;
  gap:18px; padding-bottom:0!important;
  width:100%!important;
  max-width:min(1200px, calc(100% - 32px))!important;
  margin-inline:auto!important;
}
[data-omnimux-starter-host] [class*="composerHero"] {
  flex:0 0 auto!important;
  width:100%!important;
}
[data-omnimux-starter-host] [class*="composerHero"] > :first-child {
  margin-top:36px!important;
  margin-bottom:8px!important;
  height:auto!important;
  min-height:auto!important;
}
[data-omnimux-starter-host] [data-slot="conversation.composer.bar"] > * { order:2; }

/* 输入框与工作区选择行独立收敛：优雅居中，680px 紧凑黄金打字宽度，顶部与吸底态完全同宽 */
[data-omnimux-starter-host] [data-composer-card] {
  width:100%!important;
  /* 宽度交给宿主 InputBar 的 --dsh-composer-side-clearance（16px/边）承担左右留白，
     这里只保留 680px 紧凑上限；不再叠加额外的百分比二次收缩。 */
  max-width:680px!important;
  margin-inline:auto!important;
}
/* 素材导轨贴合输入框内壁，首张卡片由自身 padding-left: 12px 严格与底栏加号按钮垂直共线靠左对齐 */
[data-omnimux-starter-host] .omx-attachment-dock {
  width:100%!important;
  max-width:100%!important;
  margin:0!important;
  box-sizing:border-box!important;
}
[data-composer-card] .omx-attachment-dock {
  width:100%!important;
  max-width:100%!important;
  margin:0!important;
  box-sizing:border-box!important;
}
/* 工作区行必须与输入框卡片同宽 680 并居中。这里刻意把 [data-phase] 与
   [data-omnimux-starter-host] 写成复合条件（同一元素上二者同时存在，由
   SessionGuide 的 closest('[data-phase]') 设置）：通用 Hero 行规则在
   composer-compact.js 里用 [data-phase='hero'] [class*="heroWorkspaceRow"]，
   同权重 !important 下谁后注入谁赢，而两份样式来自不同插件的 <style>，
   注入顺序不保证（Issue 3868 实测通用规则赢，行宽变成原生 920、左移 120）。
   多一个属性选择器让本规则在两种注入顺序下都稳定胜出。 */
[data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"] {
  /* 与输入框卡片同宽同左缘：卡片靠宿主 16px 侧边留白收边；行是同级元素（不在
     被 padding 的 InputBar 内），需自身再让出 16px/边，故整体宽度减 32px。 */
  width:calc(100% - 32px)!important;
  max-width:680px!important;
  margin-inline:auto!important;
}

/* 分栏中间栏 / 紧凑模式（会话栏简洁模式）：
   引导卡片撤场后，会话输入框优雅吸底至中间栏底部，绝不留出大片黑色死区！ */
html[data-omnimux-split-compact] .omnimux-starter-guide,
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) .omnimux-starter-guide,
.omnimux-starter-guide[data-compact="true"],
.omnimux-starter-guide.is-compact {
  padding-top:0!important;
  margin:0!important;
  width:100%!important;
  height:0!important;
  min-height:0!important;
}
html[data-omnimux-split-compact] .omnimux-starter-guide:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])),
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) .omnimux-starter-guide:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) .omnimux-starter-guide:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) .omnimux-starter-guide:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])),
.omnimux-starter-guide[data-compact="true"]:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])),
.omnimux-starter-guide.is-compact:not(:has(.omnimux-starter-notice, .omnimux-toast-pill, .omnimux-trending-undock, [role="dialog"])) {
  display:none!important;
}
html[data-omnimux-split-compact] [data-omnimux-starter-host] [data-composer-seat],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-seat] {
  justify-content:flex-end!important;
  padding-bottom:0!important;
  padding-top:0!important;
  padding-inline:0!important;
  --dsh-composer-side-clearance:16px!important;
}
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-seat] {
  --dsh-composer-side-clearance:12px!important;
}
html[data-omnimux-split-compact] [data-omnimux-starter-host] [class*="composerStack"],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host] [class*="composerStack"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [class*="composerStack"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [class*="composerStack"] {
  justify-content:flex-end!important;
  width:100%!important;
  max-width:100%!important;
  margin-inline:0!important;
  padding:0!important;
}
html[data-omnimux-split-compact] [data-omnimux-starter-host] [class*="composerHero"],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host] [class*="composerHero"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [class*="composerHero"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [class*="composerHero"] {
  width:100%!important;
  max-width:100%!important;
  padding-bottom:0!important;
  margin-inline:0!important;
}
html[data-omnimux-split-compact] [data-omnimux-starter-host] [data-composer-card],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host] [data-composer-card],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-card],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host] [data-composer-card] {
  width:100%!important;
  /* 分栏/紧凑下左右留白交给宿主 --dsh-composer-side-clearance（16px/边），
     卡片只保留 680px 紧凑上限，不再叠加 calc(100% - 24px) 造成双重收缩。 */
  max-width:680px!important;
  margin-inline:auto!important;
}
/* 宽度铁律：工作区选择行与输入框同宽 680px（Issue 2830），顶部/吸底态一致。
   行不在被 padding 的 InputBar 内，需自身让出 16px/边，与卡片同宽同左缘。 */
html[data-omnimux-split-compact] [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"] {
  width:calc(100% - 2 * var(--dsh-composer-side-clearance, 16px))!important;
  max-width:680px!important;
  margin-inline:auto!important;
}
html[data-omnimux-split-compact] [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-phase][data-omnimux-starter-host] [class*="heroWorkspaceRow"] {
  padding-left:var(--dsh-composer-side-clearance, 12px)!important;
  padding-right:var(--dsh-composer-side-clearance, 12px)!important;
  box-sizing:border-box!important;
}

/* 热门入门方式与任务指引内容区：自适应宽屏 1200px，舒展大气，层次分明 */
.omnimux-starter-guide {
  order:3;
  width:100%!important;
  max-width:1200px!important;
  box-sizing:border-box;
  margin-inline:auto;
  min-width:0;
  color:var(--dsw-alias-label-primary);
  font-family:inherit;
  font-size:13px;
  line-height:1.5;
  container-type:inline-size;
  container-name:starter-guide;
  padding-top:4px;
}
.omnimux-starter-groups { display:flex; justify-content:center; flex-wrap:wrap; row-gap:20px; width:100%; max-width:100%; margin-inline:auto; }
.omnimux-starter-group { position:relative; min-width:0; padding-inline:24px; }
.omnimux-starter-group:first-child { padding-left:4px; }
.omnimux-starter-group:last-child { padding-right:4px; }
.omnimux-starter-group:not(:last-child)::after {
  content:""; position:absolute; right:0; top:50%; height:40px; transform:translateY(-50%);
  border-right:1px solid var(--dsw-alias-border-l2);
}
.omnimux-starter-group h2 { margin:0 0 12px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:16.5px; font-weight:400; text-align:center; }
.omnimux-starter-cards { display:flex; align-items:flex-start; gap:4px; }
.omnimux-starter-cards button {
  display:flex; flex-direction:column; align-items:center; gap:6px;
  flex:none; width:72px; min-width:0; padding:8px 4px; box-sizing:border-box;
  border:0; border-radius:14px; background:transparent;
  color:var(--dsw-alias-label-secondary); text-align:center; font:inherit; font-size:11px; font-weight:400; cursor:pointer;
}
/* The requested reference uses 36px icon tiles inside 72px task buttons. */
.omnimux-starter-icon {
  display:flex; align-items:center; justify-content:center; flex:none; width:36px; height:36px;
  box-sizing:border-box; border:1px solid var(--dsw-alias-border-l2); border-radius:8px;
  background:var(--dsw-alias-bg-layer-1); box-shadow:inset 0 1px 2px var(--dsw-alias-bg-base);
  transition:background-color 120ms ease,border-color 120ms ease;
}
.omnimux-starter-icon svg { width:20px; height:20px; }
.omnimux-starter-label { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; min-height:32px; font-size:11px; font-weight:400; line-height:16px; }
.omnimux-starter-cards button:hover { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.omnimux-starter-cards button:hover .omnimux-starter-icon { border-color:var(--dsw-alias-label-secondary); }
.omnimux-starter-guide button:focus-visible {
  outline:2px solid var(--dsw-alias-label-primary); outline-offset:2px;
}
.omnimux-starter-notice button {
  box-sizing:border-box; height:32px; padding:4px 10px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px;
  font:inherit; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); cursor:pointer;
}
.omnimux-starter-notice button { margin-left:8px; }
.omnimux-starter-notice { margin-bottom:12px; }

/* ==================== 热门入门方式 (Popular Starters) ==================== */
.omnimux-popular-section {
  width: 100%;
  margin-top: 24px;
  padding-top: 0;
  border-top: 0;
}
.omnimux-popular-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin: 0 0 18px 2px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-popular-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 20px;
  width: 100%;
  box-sizing: border-box;
}
.omnimux-popular-card {
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  cursor: pointer;
  text-align: left;
  padding: 8px 8px 10px 8px;
  box-sizing: border-box;
  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  position: relative;
  outline: none;
}
.omnimux-popular-card:hover {
  transform: translateY(-3px);
  border-color: var(--dsw-alias-border-l3);
  box-shadow: 0 12px 32px var(--dsw-alias-bg-base);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-popular-card:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.omnimux-popular-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 10px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-popular-cover svg,
.omnimux-popular-cover img,
.omnimux-popular-cover-img {
  width: 100%;
  height: 100%;
  display: block;
}
.omnimux-popular-cover img,
.omnimux-popular-cover-img {
  object-fit: cover;
  transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-popular-card:hover .omnimux-popular-cover img,
.omnimux-popular-card:hover .omnimux-popular-cover-img {
  transform: scale(1.03);
}
.omnimux-popular-footer {
  padding: 0 2px;
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  background: transparent;
  width: 100%;
  box-sizing: border-box;
}
.omnimux-popular-card-title,
.omnimux-popular-footer > span:first-child {
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  line-height: 1.3;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-popular-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  margin-left: auto;
}

/* ==================== 营销洞察模态框 (Marketing Insight Modal) ==================== */
/* ==================== 通用左右分栏弹窗 (Split Modal Dialog) ==================== */
.omnimux-split-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 99999;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
  animation: omnimuxFadeIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-split-modal-wrapper {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 96vw;
  max-height: 92vh;
}
.omnimux-modal-close-btn,
.omnimux-split-modal-close {
  position: absolute;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  z-index: 100002;
  pointer-events: auto;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-base);
  box-sizing: border-box;
  padding: 0;
}
.omnimux-modal-close-btn:hover,
.omnimux-split-modal-close:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  transform: scale(1.08);
}
.omnimux-modal-close-btn:active,
.omnimux-split-modal-close:active {
  transform: scale(0.96);
}
.omnimux-modal-close-btn svg,
.omnimux-split-modal-close svg {
  pointer-events: none;
  display: block;
}

/* 外悬浮定位 (SplitModalDialog 默认) */
.omnimux-modal-close-btn.is-external,
.omnimux-split-modal-close {
  top: 0px;
  right: -50px;
}
@media (max-width: 1280px) {
  .omnimux-modal-close-btn.is-external,
  .omnimux-split-modal-close {
    top: 14px;
    right: 14px;
    background: var(--dsw-alias-bg-layer-3);
  }
}

/* 内部右上角定位 (用于单栏/普通弹窗) */
.omnimux-modal-close-btn.is-top-right {
  position: absolute;
  top: 16px;
  right: 16px;
}

/* 行内模式 */
.omnimux-modal-close-btn.is-inline {
  position: static;
  flex-shrink: 0;
}
.omnimux-split-modal-container {
  position: relative;
  width: 1140px;
  max-width: 96vw;
  height: 700px;
  max-height: 92vh;
  /* 容器自身不铺色：左栏实底 + 右栏毛玻璃各自负责可读性底座。
     容器若继续实色，右栏透出来的只会是容器自己的灰底，看不见底层网页。 */
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  display: flex;
  flex-direction: row;
  overflow: hidden;
  box-shadow: 0 24px 64px var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  animation: omnimuxScaleUp var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-split-modal-left {
  width: 480px;
  flex: none;
  border-right: 1px solid var(--dsw-alias-border-l1);
  padding: 32px 28px 24px;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-1);
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  transition: scrollbar-color 260ms ease;
}
.omnimux-split-modal-left::-webkit-scrollbar {
  width: 6px;
}
.omnimux-split-modal-left::-webkit-scrollbar-track {
  background: transparent;
}
.omnimux-split-modal-left::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 3px;
  transition: background-color 260ms ease;
}
.omnimux-split-modal-left.is-scrolling,
.omnimux-split-modal-left:hover {
  scrollbar-color: var(--dsw-alias-border-l3) transparent;
}
.omnimux-split-modal-left.is-scrolling::-webkit-scrollbar-thumb,
.omnimux-split-modal-left:hover::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l3);
}
.omnimux-split-modal-left-header {
  margin-bottom: 20px;
  flex: none;
}
.omnimux-split-modal-left-header h1 {
  font-size: 20px;
  font-weight: 700;
  color: var(--dsw-alias-label-primary);
  margin: 0 0 6px;
}
.omnimux-split-modal-left-header p {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  margin: 0;
  line-height: 1.5;
}
.omnimux-split-modal-left-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.omnimux-split-modal-right {
  flex: 1;
  padding: 32px 36px 20px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  box-sizing: border-box;
  /* 雾面毛玻璃：82% 微透暗色叠 24px 雾化，既透出底层页面，又不夺走表单文字的对比度。 */
  background: var(--omnimux-surface-glass, var(--omnimux-surface-dialog));
  backdrop-filter: var(--omnimux-surface-glass-filter, blur(24px) saturate(160%));
  -webkit-backdrop-filter: var(--omnimux-surface-glass-filter, blur(24px) saturate(160%));
}
.omnimux-split-modal-right-header {
  margin-bottom: 14px;
  flex: none;
}
.omnimux-split-modal-right-header h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin: 0;
}
.omnimux-split-modal-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  padding-right: 8px;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  transition: scrollbar-color 260ms ease;
}
.omnimux-split-modal-content::-webkit-scrollbar {
  width: 6px;
}
.omnimux-split-modal-content::-webkit-scrollbar-track {
  background: transparent;
}
.omnimux-split-modal-content::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 3px;
  transition: background-color 260ms ease;
}
.omnimux-split-modal-content.is-scrolling,
.omnimux-split-modal-content:hover {
  scrollbar-color: var(--dsw-alias-border-l3) transparent;
}
.omnimux-split-modal-content.is-scrolling::-webkit-scrollbar-thumb,
.omnimux-split-modal-content:hover::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l3);
}
.omnimux-split-modal-content::-webkit-scrollbar-thumb:hover {
  background: var(--dsw-alias-label-tertiary);
}
.omnimux-split-modal-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-top: 18px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  margin-top: 16px;
}
.omnimux-split-modal-submit,
.omnimux-insight-submit,
.omnimux-u2v-submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 40px;
  padding: 0 28px;
  border-radius: 10px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  font-size: 15px;
  font-weight: 600;
  border: 0;
  cursor: pointer;
  transition: opacity 140ms ease, transform 120ms ease;
  box-shadow: 0 4px 14px var(--dsw-alias-bg-base);
}
.omnimux-split-modal-submit:hover,
.omnimux-insight-submit:hover,
.omnimux-u2v-submit:hover {
  opacity: 0.92;
  transform: translateY(-1px);
}
.omnimux-split-modal-submit:active,
.omnimux-insight-submit:active,
.omnimux-u2v-submit:active {
  transform: translateY(0);
}

/* 兼容类名 */
.omnimux-insight-overlay { position: fixed; inset: 0; z-index: 99999; }
.omnimux-insight-modal { position: relative; }
.omnimux-insight-close { display: flex; }
.omnimux-insight-submit { display: inline-flex; }
.omnimux-insight-left-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.omnimux-insight-left-top h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin: 0;
}
.omnimux-insight-refresh {
  background: transparent;
  border: 0;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  padding: 4px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 120ms ease;
}
.omnimux-insight-refresh:hover {
  color: var(--dsw-alias-label-primary);
}
.omnimux-insight-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}
.omnimux-insight-item {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 84px;
  padding: 12px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  cursor: pointer;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  color: var(--dsw-alias-label-secondary);
  box-sizing: border-box;
}
.omnimux-insight-item:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-insight-item[aria-selected="true"] {
  border: 1.5px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
  box-shadow: 0 0 16px var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-insight-item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  color: var(--dsw-alias-brand-primary);
}
.omnimux-insight-item-header svg {
  width: 18px;
  height: 18px;
}
.omnimux-insight-arrow {
  color: var(--dsw-alias-label-tertiary);
  font-size: 14px;
}
.omnimux-insight-item[aria-selected="true"] .omnimux-insight-arrow {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-insight-item-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.omnimux-insight-right {
  flex: 1;
  padding: 20px 28px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  box-sizing: border-box;
}
.omnimux-insight-right h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin: 0 0 12px;
}
.omnimux-insight-form-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  box-sizing: border-box;
}
.omnimux-insight-header-banner {
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-insight-scenario-title {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-insight-scenario-desc {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.5;
}
.omnimux-insight-error-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  margin-bottom: 14px;
  animation: omnimuxFadeIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-insight-fields-flow {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-right: 4px;
  padding-bottom: 16px;
}
.omnimux-insight-field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-insight-field-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-insight-required-tag {
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-insight-optional-tag {
  font-size: 11px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-insight-input {
  width: 100%;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 8px 12px;
  font-family: inherit;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  outline: none;
  transition: border-color 140ms ease, background 140ms ease;
}
.omnimux-insight-input:focus {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-insight-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-insight-text-field {
  height: 38px;
}
.omnimux-insight-textarea-field {
  resize: vertical;
  min-height: 64px;
  line-height: 1.5;
}
.omnimux-insight-textarea-box {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
  box-sizing: border-box;
  transition: border-color 150ms ease;
}
.omnimux-insight-textarea-box:focus-within {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-insight-textarea {
  width: 100%;
  height: 100%;
  background: transparent;
  border: 0;
  outline: none;
  resize: none;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-primary);
  box-sizing: border-box;
}

/* ==================== 浮层提示 (Toast Pill) ==================== */
.omnimux-toast-pill {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: var(--omnimux-surface-dialog);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 12px;
  padding: 16px 24px;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 500;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  box-shadow: 0 16px 40px var(--dsw-alias-bg-base);
  z-index: 100000;
  animation: omnimuxToastCenterIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
  pointer-events: none;
}
.omnimux-toast-icon {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-brand-primary);
  display: flex;
  align-items: center;
  justify-content: center;
}

/* ==================== 视频网址模态框 (URL to Video Modal) ==================== */
.omnimux-u2v-overlay { position: fixed; inset: 0; z-index: 99999; }
.omnimux-u2v-modal { position: relative; }
.omnimux-u2v-carousel-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
  width: 100%;
}
.omnimux-u2v-carousel {
  position: relative;
  width: 100%;
  height: 380px;
  display: flex;
  align-items: center;
  justify-content: center;
  perspective: 1000px;
}
.omnimux-u2v-card {
  position: absolute;
  width: 210px;
  height: 360px;
  border-radius: 16px;
  overflow: hidden;
  background: var(--dsw-static-neutral-1000);
  transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), opacity var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  display: block;
  box-sizing: border-box;
}
.omnimux-u2v-card[data-pos="center"] {
  transform: translateX(0) scale(1) rotateY(0deg);
  z-index: 3;
  box-shadow: 0 20px 48px color-mix(in srgb, var(--dsw-static-neutral-1000) 70%, transparent), 0 0 0 1.5px color-mix(in srgb, var(--dsw-static-neutral-00) 35%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-static-neutral-00) 25%, transparent);
  opacity: 1;
}
.omnimux-u2v-card[data-pos="left"] {
  transform: translateX(-70px) scale(0.85) rotateY(16deg);
  z-index: 2;
  opacity: 0.52;
  pointer-events: none;
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 12px 28px color-mix(in srgb, var(--dsw-static-neutral-1000) 50%, transparent);
}
.omnimux-u2v-card[data-pos="right"] {
  transform: translateX(70px) scale(0.85) rotateY(-16deg);
  z-index: 2;
  opacity: 0.52;
  pointer-events: none;
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 12px 28px color-mix(in srgb, var(--dsw-static-neutral-1000) 50%, transparent);
}
.omnimux-u2v-card-badge {
  position: absolute;
  top: 12px;
  left: 12px;
  padding: 4px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-static-neutral-1000) 42%, transparent);
  color: color-mix(in srgb, var(--dsw-static-neutral-00) 95%, transparent);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
  z-index: 5;
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 0.5px solid color-mix(in srgb, var(--dsw-static-neutral-00) 22%, transparent);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--dsw-static-neutral-1000) 25%, transparent);
}
.omnimux-u2v-card-media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  background: var(--dsw-static-neutral-1000);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.omnimux-u2v-card-media svg,
.omnimux-u2v-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-u2v-card-info {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 38px 14px 14px;
  background: linear-gradient(180deg, transparent 0%, color-mix(in srgb, var(--dsw-static-neutral-1000) 40%, transparent) 45%, color-mix(in srgb, var(--dsw-static-neutral-1000) 82%, transparent) 100%);
  border-top: none;
  z-index: 4;
  pointer-events: none;
}
.omnimux-u2v-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-static-neutral-00);
  letter-spacing: -0.015em;
  line-height: 1.38;
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-static-neutral-1000) 85%, transparent), 0 2px 8px color-mix(in srgb, var(--dsw-static-neutral-1000) 50%, transparent);
}
.omnimux-u2v-card-desc {
  display: none;
}
.omnimux-u2v-nav-btn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 10;
  transition: background 120ms ease;
}
.omnimux-u2v-nav-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
}
.omnimux-u2v-nav-btn.prev { left: 10px; }
.omnimux-u2v-nav-btn.next { right: 10px; }
.omnimux-u2v-dots {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
}
.omnimux-u2v-dot {
  width: 6px;
  height: 6px;
  border-radius: 3px;
  background: var(--dsw-alias-border-l3);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), width var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
  cursor: pointer;
}
.omnimux-u2v-dot.active {
  width: 18px;
  background: var(--dsw-alias-brand-primary);
}

.omnimux-u2v-form-flow {
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
}
.omnimux-u2v-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omnimux-u2v-field-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-u2v-field-label svg {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-u2v-input {
  width: 100%;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  transition: border-color 140ms ease;
}
.omnimux-u2v-input:focus {
  border-color: var(--dsw-alias-brand-primary);
}
.omnimux-u2v-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

/* 视觉风格 3 列网格 */
.omnimux-u2v-styles-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.omnimux-u2v-style-btn {
  height: 32px;
  box-sizing: border-box;
  padding: 0 8px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-u2v-style-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l3);
}
.omnimux-u2v-style-btn[aria-checked="true"] {
  border: 1.5px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 0 10px var(--dsw-alias-state-business-tertiary);
}

/* 目标时长控件 */
.omnimux-u2v-duration-row {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 6px 12px;
  height: 40px;
  box-sizing: border-box;
}
.omnimux-u2v-auto-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  flex: none;
}
.omnimux-u2v-auto-btn[aria-pressed="true"] {
  border: 1.5px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
}
.omnimux-u2v-slider-track {
  flex: 1;
  display: flex;
  align-items: center;
  position: relative;
}
.omnimux-u2v-slider {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-layer-2);
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
  outline: none;
  margin: 0;
  transition: opacity 120ms ease;
}
.omnimux-u2v-slider.is-auto {
  opacity: 0.75;
}
.omnimux-u2v-slider:hover,
.omnimux-u2v-slider:active {
  opacity: 1;
}
.omnimux-u2v-slider::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-u2v-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  border: 2px solid var(--dsw-alias-brand-primary);
  cursor: pointer;
  margin-top: -5px;
  box-shadow: 0 1px 4px var(--dsw-alias-bg-base);
  transition: transform 120ms ease;
}
.omnimux-u2v-slider:active::-webkit-slider-thumb {
  transform: scale(1.15);
}
.omnimux-u2v-duration-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  min-width: 36px;
  text-align: right;
  flex: none;
}
.omnimux-u2v-hint {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 2px;
}

/* 画幅比例 6 选项网格 */
.omnimux-u2v-ratios-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 8px;
}
.omnimux-u2v-ratio-btn {
  height: 54px;
  box-sizing: border-box;
  padding: 6px 4px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-u2v-ratio-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.omnimux-u2v-ratio-btn[aria-checked="true"] {
  border: 1.5px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 0 10px var(--dsw-alias-state-business-tertiary);
}
.omnimux-u2v-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
}
.omnimux-u2v-ratio-box {
  width: var(--ratio-w, 24px);
  height: var(--ratio-h, 18px);
  border: 1.5px solid currentColor;
  border-radius: 2px;
  box-sizing: border-box;
}
.omnimux-u2v-ratio-text {
  font-size: 11px;
  font-weight: 500;
}

/* Popular Card Cover Illustrations */
.cover-bg-mesh { fill: var(--dsw-alias-bg-layer-2); }
.cover-bg-alt { fill: var(--dsw-alias-bg-layer-2); }
.cover-screen { fill: var(--dsw-alias-bg-layer-2); stroke: var(--dsw-alias-border-l3); }
.cover-display { fill: var(--dsw-alias-bg-base); }
.cover-brand-badge { fill: var(--dsw-alias-interactive-bg-active); stroke: var(--dsw-alias-brand-primary); }
.cover-text-white { fill: var(--dsw-alias-label-primary); font-family: inherit; }
.cover-text-muted { fill: var(--dsw-alias-label-secondary); font-family: inherit; }
.cover-node-purple { fill: var(--dsw-alias-interactive-bg-active); stroke: var(--dsw-alias-brand-primary); }
.cover-node-pink { fill: var(--dsw-alias-interactive-bg-hover); stroke: var(--dsw-alias-border-l3); }
.cover-node-blue { fill: var(--dsw-alias-bg-layer-1); stroke: var(--dsw-alias-border-l3); }
.cover-line { stroke: var(--dsw-alias-border-l2); }
.cover-stand { fill: var(--dsw-alias-border-l3); }
.cover-stand-base { fill: var(--dsw-alias-border-l2); }
.cover-circle-halo { fill: var(--dsw-alias-interactive-bg-hover); }
.cover-url-bar { fill: var(--dsw-alias-bg-layer-2); stroke: var(--dsw-alias-brand-primary); }
.cover-url-icon { stroke: var(--dsw-alias-label-secondary); fill: none; }
.cover-circle-btn { fill: var(--dsw-alias-button-primary-fill); }
.cover-play-triangle { fill: var(--dsw-alias-brand-primary); }
.cover-grid-card { fill: var(--dsw-alias-bg-layer-2); stroke: var(--dsw-alias-border-l2); }

/* ==================== 复刻爆款视频（重现病毒式广告）模态框 ==================== */
.omnimux-recreate-left-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  justify-content: center;
  align-items: center;
  position: relative;
  padding: 10px 0;
}
.omnimux-recreate-carousel-box {
  position: relative;
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  margin: auto 0;
}
.omnimux-recreate-dots {
  position: absolute;
  left: -20px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 10;
}
.omnimux-recreate-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dsw-alias-border-l2);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), height var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), border-radius var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.omnimux-recreate-dot.active {
  background: var(--dsw-alias-label-primary);
  height: 14px;
  border-radius: 3px;
}
.omnimux-recreate-nav-btn {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 20;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-shadow: 0 4px 12px var(--dsw-alias-bg-base);
}
.omnimux-recreate-nav-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  transform: scale(1.08);
}
.omnimux-recreate-nav-up {
  margin-bottom: 12px;
}
.omnimux-recreate-nav-down {
  margin-top: 12px;
}
.omnimux-recreate-stage {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-recreate-compare-card {
  position: relative;
  width: 100%;
  height: 280px;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: 0 16px 40px var(--dsw-alias-bg-base);
}
.omnimux-recreate-sample-tag {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 5;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l1);
  letter-spacing: 0.5px;
}
.omnimux-recreate-split-visual {
  display: flex;
  width: 100%;
  height: 100%;
  position: relative;
}
.omnimux-recreate-half {
  flex: 1;
  height: 100%;
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-recreate-half-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.omnimux-recreate-half-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.omnimux-recreate-placeholder-accent {
  color: var(--dsw-alias-brand-primary);
}
.omnimux-recreate-half-badge {
  position: absolute;
  bottom: 10px;
  left: 10px;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-recreate-badge-accent {
  left: auto;
  right: 10px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary);
}
.omnimux-recreate-divider-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  background: var(--dsw-alias-label-primary);
  transform: translateX(-50%);
  z-index: 4;
}
.omnimux-recreate-divider-handle {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px var(--dsw-alias-bg-base);
}

/* 右栏表单结构 */
.omnimux-recreate-form-flow {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.omnimux-recreate-field-group {
  display: flex;
  flex-direction: column;
}
.omnimux-recreate-group-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-recreate-label-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.omnimux-recreate-icon-prefix {
  display: flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-recreate-icon-sparkle {
  color: var(--dsw-alias-brand-primary);
  font-size: 14px;
}
.omnimux-recreate-required-tag {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-recreate-optional-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
}

/* 克隆模式卡片选择 */
.omnimux-clone-modes-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 8px;
}
.omnimux-clone-mode-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer;
  text-align: left;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  color: inherit;
  font-family: inherit;
}
.omnimux-clone-mode-card:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-clone-mode-card.active {
  background: var(--dsw-alias-interactive-bg-active);
  border: 1.5px solid var(--dsw-alias-brand-primary);
  box-shadow: 0 4px 16px var(--dsw-alias-bg-base);
}
.omnimux-clone-mode-icon {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  margin-top: 2px;
}
.omnimux-clone-mode-card.active .omnimux-clone-mode-icon {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-brand-primary);
}
.omnimux-clone-mode-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.omnimux-clone-mode-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-clone-mode-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.4;
}

/* 拖拽上传框与点击上传 */
.omnimux-recreate-upload-dropzone {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 18px;
  border-radius: 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-recreate-upload-dropzone:hover,
.omnimux-recreate-upload-dropzone.is-drag-over {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-recreate-upload-dropzone.has-error {
  border-color: var(--dsw-alias-state-error-primary);
}
.omnimux-recreate-upload-add-btn {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
}
.omnimux-recreate-upload-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-recreate-upload-main {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-recreate-upload-sub {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

/* 已选目标视频卡片 */
.omnimux-recreate-selected-file-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1.5px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-interactive-bg-active);
}
.omnimux-recreate-file-icon-box {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-brand-primary);
}
.omnimux-recreate-file-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-recreate-file-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-recreate-file-size {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-recreate-file-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-recreate-file-action-btn {
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-recreate-file-action-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
}
.omnimux-recreate-file-remove-btn {
  background: transparent;
  border: 0;
  padding: 6px;
  border-radius: 6px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 120ms ease;
}
.omnimux-recreate-file-remove-btn:hover {
  color: var(--dsw-alias-state-error-primary);
}

/* 文本域 */
.omnimux-recreate-textarea {
  width: 100%;
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.omnimux-recreate-textarea:focus {
  border-color: var(--dsw-alias-brand-primary);
  outline: none;
  box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}
.omnimux-recreate-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

/* 参考素材列表与药丸 */
.omnimux-recreate-ref-limit-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 6px;
}
.omnimux-recreate-ref-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.omnimux-recreate-ref-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  max-width: 240px;
}
.omnimux-recreate-ref-thumb {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
}
.omnimux-recreate-ref-icon {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-recreate-ref-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.omnimux-recreate-ref-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-recreate-ref-size {
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-recreate-ref-del-btn {
  background: transparent;
  border: 0;
  padding: 2px;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  transition: color 120ms ease;
}
.omnimux-recreate-ref-del-btn:hover {
  color: var(--dsw-alias-state-error-primary);
}

/* 错误与提交提示 */
.omnimux-recreate-field-error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
  margin-top: 4px;
}
.omnimux-recreate-footer-actions {
  display: flex;
  align-items: center;
  gap: 16px;
}
.omnimux-recreate-error-msg {
  font-size: 13px;
  color: var(--dsw-alias-state-error-primary);
  font-weight: 500;
}
.omnimux-recreate-submit-btn {
  background: var(--dsw-alias-brand-primary) !important;
  color: var(--dsw-alias-label-on-color) !important;
  box-shadow: 0 4px 16px var(--dsw-alias-interactive-bg-active) !important;
}
.omnimux-recreate-submit-btn:hover {
  opacity: 0.94;
  transform: translateY(-1px);
}

/* ==================== 批量创建广告（Bulk Create Ads）模态框 ==================== */
.omnimux-bulk-left-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  justify-content: center;
  align-items: center;
  position: relative;
  padding: 10px 0;
}
.omnimux-bulk-fan-stage {
  position: relative;
  width: 100%;
  max-width: 420px;
  height: 360px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-bulk-cards-fan {
  position: relative;
  width: 220px;
  height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-bulk-fan-slot {
  position: absolute;
  width: 100%;
  height: 100%;
  transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), opacity var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), filter var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-bulk-fan-left {
  transform: translateX(-46px) rotate(-7deg) scale(0.88);
  z-index: 1;
  opacity: 0.65;
  filter: brightness(0.72);
}
.omnimux-bulk-fan-center {
  transform: translateX(0) rotate(0deg) scale(1.02);
  z-index: 3;
  opacity: 1;
  filter: none;
}
.omnimux-bulk-fan-right {
  transform: translateX(46px) rotate(7deg) scale(0.88);
  z-index: 1;
  opacity: 0.65;
  filter: brightness(0.72);
}
.omnimux-bulk-fan-card {
  width: 100%;
  height: 100%;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: 0 16px 40px var(--dsw-alias-bg-base);
  position: relative;
  box-sizing: border-box;
}
.omnimux-bulk-sample-tag {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 5;
  font-size: 10px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l1);
  letter-spacing: 0.6px;
}
.omnimux-bulk-card-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-bulk-card-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  background: var(--dsw-alias-bg-layer-1);
}
.omnimux-bulk-nav-btn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 10;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-shadow: 0 4px 14px var(--dsw-alias-bg-base);
}
.omnimux-bulk-nav-prev {
  left: 6px;
}
.omnimux-bulk-nav-next {
  right: 6px;
}
.omnimux-bulk-nav-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  transform: translateY(-50%) scale(1.08);
}
.omnimux-bulk-dots {
  display: flex;
  gap: 8px;
  margin-top: 18px;
}
.omnimux-bulk-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-border-l2);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), width var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)), border-radius var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));
}
.omnimux-bulk-dot.active {
  background: var(--dsw-alias-label-primary);
  width: 16px;
  border-radius: 3px;
}

/* 右栏表单流 */
.omnimux-bulk-form-flow {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.omnimux-bulk-field-group {
  display: flex;
  flex-direction: column;
}
.omnimux-bulk-group-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-bulk-label-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.omnimux-bulk-icon-prefix {
  display: flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-bulk-optional-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-bulk-textarea {
  width: 100%;
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;
  margin-top: 8px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.omnimux-bulk-textarea:focus {
  border-color: var(--dsw-alias-brand-primary);
  outline: none;
  box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}
.omnimux-bulk-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

/* 上传卡片与素材列表 */
.omnimux-bulk-upload-dropzone {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 18px;
  border-radius: 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-bulk-upload-dropzone:hover {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-bulk-upload-add-btn {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
}
.omnimux-bulk-upload-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-bulk-upload-main {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-bulk-upload-sub {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-bulk-ref-limit-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 6px;
}
.omnimux-bulk-ref-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.omnimux-bulk-ref-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  max-width: 240px;
}
.omnimux-bulk-ref-thumb {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
}
.omnimux-bulk-ref-icon {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-bulk-ref-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.omnimux-bulk-ref-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnimux-bulk-ref-size {
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-bulk-ref-del-btn {
  background: transparent;
  border: 0;
  padding: 2px;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  transition: color 120ms ease;
}
.omnimux-bulk-ref-del-btn:hover {
  color: var(--dsw-alias-state-error-primary);
}

/* 画幅比例网格 */
.omnimux-bulk-ratios-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 10px;
  margin-top: 8px;
}
.omnimux-bulk-ratio-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px 6px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-bulk-ratio-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}
.omnimux-bulk-ratio-btn.active {
  background: var(--dsw-alias-bg-layer-3);
  border: 1.5px solid var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: 0 2px 8px var(--dsw-alias-bg-base);
}
.omnimux-bulk-ratio-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}
.omnimux-bulk-ratio-text {
  font-size: 12px;
}

/* 时长滑块 */
.omnimux-bulk-duration-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omnimux-bulk-duration-badge {
  padding: 2px 10px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omnimux-bulk-slider-box {
  display: flex;
  flex-direction: column;
  margin-top: 10px;
}
.omnimux-bulk-slider {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-layer-2);
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
  margin: 0;
}
.omnimux-bulk-slider-labels {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 6px;
}

/* 步进计数器 */
.omnimux-bulk-stepper-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omnimux-bulk-stepper-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-bulk-stepper-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  margin: 0;
}
.omnimux-bulk-stepper {
  display: inline-flex;
  align-items: center;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 2px;
}
.omnimux-bulk-stepper-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 16px;
  font-weight: 600;
  transition: background 120ms ease;
}
.omnimux-bulk-stepper-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-3);
}
.omnimux-bulk-stepper-btn:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: not-allowed;
}
.omnimux-bulk-stepper-value {
  min-width: 32px;
  text-align: center;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

/* 底部操作栏 */
.omnimux-bulk-footer-container {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.omnimux-bulk-submit-btn {
  width: 100%;
  height: 40px;
  border-radius: 10px;
  background: var(--dsw-alias-brand-primary) !important;
  color: var(--dsw-alias-label-on-color) !important;
  font-size: 15px;
  font-weight: 600;
  border: 0;
  cursor: pointer;
  transition: opacity 140ms ease, transform 120ms ease;
  box-shadow: 0 4px 16px var(--dsw-alias-interactive-bg-active) !important;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.omnimux-bulk-submit-btn:hover {
  opacity: 0.94;
  transform: translateY(-1px);
}
.omnimux-bulk-error-msg {
  font-size: 13px;
  color: var(--dsw-alias-state-error-primary);
  font-weight: 500;
}

@keyframes omnimuxFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omnimuxScaleUp {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes omnimuxToastCenterIn {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.96); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}

@container starter-guide (max-width:920px) {
  .omnimux-starter-group, .omnimux-starter-group:first-child, .omnimux-starter-group:last-child { padding-inline:12px; }
  .omnimux-starter-group::after { display:none; }
  .omnimux-popular-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .omnimux-insight-modal { height: 92vh; }
  .omnimux-insight-body { flex-direction: column; }
  .omnimux-insight-left { width: 100%; border-right: 0; border-bottom: 1px solid var(--dsw-alias-border-l1); max-height: 240px; }
}
@media (prefers-reduced-motion:reduce) {
  .omnimux-starter-icon,
  .omnimux-popular-card,
  .omnimux-popular-cover img,
  .omnimux-popular-cover-img,
  .omnimux-modal-close-btn,
  .omnimux-split-modal-close,
  .omnimux-insight-item,
  .omnimux-u2v-card,
  .omnimux-u2v-dot,
  .omnimux-u2v-style-btn,
  .omnimux-u2v-auto-btn,
  .omnimux-u2v-slider,
  .omnimux-u2v-slider::-webkit-slider-thumb,
  .omnimux-u2v-ratio-btn,
  .omnimux-recreate-dot,
  .omnimux-recreate-nav-btn,
  .omnimux-clone-mode-card,
  .omnimux-recreate-upload-dropzone,
  .omnimux-recreate-file-action-btn,
  .omnimux-bulk-fan-slot,
  .omnimux-bulk-nav-btn,
  .omnimux-bulk-dot,
  .omnimux-bulk-upload-dropzone,
  .omnimux-bulk-ratio-btn,
  .omnimux-bulk-submit-btn {
    transition: none;
  }
  .omnimux-split-modal-overlay,
  .omnimux-split-modal-container,
  .omnimux-insight-error-banner,
  .omnimux-insight-modal,
  .omnimux-toast-pill {
    animation: none;
  }
}

/* ==================== 爆款对标视频与一键复刻 (Trending Videos, Ready to Replicate) ==================== */
.omnimux-trending {
  --omnimux-trending-accent-0:var(--dsw-alias-brand-primary);
  --omnimux-trending-accent-1:var(--dsw-alias-state-error-primary);
  --omnimux-trending-accent-2:var(--dsw-alias-state-business-primary);
  --omnimux-trending-accent-3:var(--dsw-alias-state-warn-primary);
  --omnimux-trending-cover-base:var(--dsw-static-neutral-900);
  --omnimux-trending-cover-deep:var(--dsw-static-neutral-1000);
  --omnimux-trending-cover-soft:color-mix(in srgb, var(--dsw-static-neutral-00) 7%, transparent);
  --omnimux-trending-cover-hover:color-mix(in srgb, var(--dsw-static-neutral-00) 24%, transparent);
  --omnimux-trending-cover-line:color-mix(in srgb, var(--dsw-static-neutral-00) 16%, transparent);
  --omnimux-trending-cover-text:color-mix(in srgb, var(--dsw-static-neutral-00) 92%, transparent);
  --omnimux-trending-cover-text-strong:var(--dsw-static-neutral-00);
  --omnimux-trending-card-scrim:color-mix(in srgb, var(--dsw-static-neutral-1000) 55%, transparent);
  --omnimux-trending-card-scrim-strong:color-mix(in srgb, var(--dsw-static-neutral-1000) 92%, transparent);
  --omnimux-trending-region-bg:color-mix(in srgb, var(--dsw-static-neutral-1000) 45%, transparent);
  --omnimux-trending-metric-muted:color-mix(in srgb, var(--dsw-static-neutral-00) 45%, transparent);
  /* 浮层底色必须不透明：统一使用上游已定义的 bg-layer-3 实体层 Token。 */
  --omnimux-trending-menu-bg:var(--dsw-alias-bg-layer-3, var(--dsw-static-neutral-800));
  --omnimux-trending-menu-ring:var(--dsw-alias-border-l2);
  --omnimux-trending-menu-shadow:color-mix(in srgb, var(--dsw-static-neutral-1000) 55%, transparent);
  /* 示例数据标注：底色同样必须不透明；描边用标签色混合，浅色主题下也可见。
     封面用的 cover-line 是「白 16%」，只适用于深色封面之上，不能拿来当页面底上的描边。 */
  --omnimux-trending-chip-bg:var(--dsw-alias-bg-layer-3, var(--dsw-static-neutral-800));
  --omnimux-trending-chip-line:color-mix(in srgb, var(--dsw-alias-label-tertiary) 42%, transparent);
  /* 吸顶栏遮罩：底色取自 design.md 的页面主背景 Token（深色 #111113 / 浅色 #fff），
     并以近乎不透明的权重混合——卡片从下方穿行时必须被彻底挡住，
     毛玻璃只负责边缘过渡，不承担遮字职责。 */
  --omnimux-trending-sticky-fade:color-mix(in srgb, var(--dsw-alias-bg-base) 88%, transparent);
  --omnimux-trending-sticky-solid:color-mix(in srgb, var(--dsw-alias-bg-base) 94%, transparent);
  /* 吸附偏移：宿主顶部若有自己的吸顶条，由宿主覆盖本变量让开高度，避免两条吸顶互相压盖 */
  --omnimux-trending-sticky-top:0px;
  width:100%!important;
  max-width:1200px!important;
  box-sizing:border-box;
  margin:32px auto 8px;
  min-width:0;
  container-type:inline-size;
  container-name:trending;
  color:var(--dsw-alias-label-primary);
  font-size:13px;
  line-height:1.5;
}
.omnimux-trending-head {
  display:flex; flex-direction:column; gap:6px; margin-bottom:12px;
  -webkit-app-region:no-drag!important;
}

/* 吸顶栏：双 Tab 与当前 Tab 的工具栏共用一条 sticky 容器。
   1. position:sticky 相对最近的滚动祖先（宿主会话滚动列）吸附，不劫持滚动；
   2. z-index 卡在「卡片(0~10)」之上、「下拉浮层(60)」之下，弹层永远压得住吸顶栏；
   3. 底色近乎不透明 + backdrop-filter，暗色模式下卡片文字不会透上来；
   4. 显式声明 no-drag，防御桌面端全局 header 拖拽样式误伤。 */
.omnimux-trending-sticky-header {
  position:sticky; top:var(--omnimux-trending-sticky-top); z-index:30;
  overflow:visible;
  padding:12px 0 0;
  -webkit-app-region:no-drag!important;
  background:var(--omnimux-trending-sticky-solid);
  -webkit-backdrop-filter:blur(12px) saturate(140%);
  backdrop-filter:blur(12px) saturate(140%);
  border-bottom:1px solid transparent;
  transition:border-color 200ms ease-out, box-shadow 200ms ease-out;
}
@media (prefers-reduced-transparency: reduce) {
  .omnimux-trending-sticky-header {
    background:var(--dsw-alias-bg-base);
    -webkit-backdrop-filter:none;
    backdrop-filter:none;
  }
}
/* 边缘柔化：吸顶栏与卡片之间不留硬切线，只做 12px 的渐隐过渡 */
.omnimux-trending-sticky-header::after {
  content:''; position:absolute; left:0; right:0; top:100%; height:12px;
  pointer-events:none;
  background:linear-gradient(to bottom, var(--omnimux-trending-sticky-fade), transparent);
}
/* 有工具栏时才画分隔线：只有双 Tab 时一条线会显得多余 */
.omnimux-trending-sticky-header.is-with-toolbar {
  border-bottom-color:var(--dsw-alias-border-l1);
}
.omnimux-trending-sticky-toolbar { position:relative; z-index:1; }
/* 工具栏进入吸顶栏后不再自带外边距，间距交给容器统一控制 */
.omnimux-trending-sticky-toolbar > .omnimux-trending-toolbar { margin-bottom:12px; }
.omnimux-trending-sticky-toolbar > .omnimux-skills-chips-bar { margin-bottom:12px; }

/* 无限滚动哨兵：加载中给一行骨架，取完给温和的末尾提示 */
.omnimux-trending-sentinel {
  display:flex; flex-direction:column; align-items:center; gap:10px;
  padding:20px 0 8px; margin-top:4px;
}
.omnimux-trending-feed-hint, .omnimux-trending-feed-end, .omnimux-trending-feed-failed {
  margin:0; font-size:12px; line-height:18px;
  color:var(--dsw-alias-label-tertiary);
}
.omnimux-trending-feed-end {
  display:flex; align-items:center; gap:10px; width:100%;
  justify-content:center;
}
.omnimux-trending-feed-end::before, .omnimux-trending-feed-end::after {
  content:''; flex:1 1 auto; max-width:72px; height:1px;
  background:var(--dsw-alias-border-l1);
}
.omnimux-trending-feed-skeleton {
  display:grid; gap:16px; width:100%;
  grid-template-columns:repeat(2, minmax(0, 1fr));
}
.omnimux-trending-feed-skeleton-card {
  position:relative; aspect-ratio:9/16; overflow:hidden;
  border-radius:16px; background:var(--omnimux-trending-cover-base);
  border:1px solid var(--dsw-alias-border-l1);
  opacity:0.55;
}
.omnimux-trending-feed-shimmer {
  position:absolute; inset:0;
  background:linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--dsw-static-neutral-00) 6%, transparent) 50%, transparent 100%);
  animation:omnimux-skeleton-shimmer 1.8s infinite cubic-bezier(0.4, 0, 0.2, 1);
  pointer-events:none;
}
@container trending (min-width:640px) {
  .omnimux-trending-feed-skeleton { grid-template-columns:repeat(3, minmax(0, 1fr)); }
}
@container trending (min-width:880px) {
  .omnimux-trending-feed-skeleton { grid-template-columns:repeat(4, minmax(0, 1fr)); }
}
@container trending (min-width:1080px) {
  .omnimux-trending-feed-skeleton { grid-template-columns:repeat(5, minmax(0, 1fr)); }
}
.omnimux-trending-title {
  display:flex; align-items:center; gap:8px;
  margin:0; font-size:18px; font-weight:700; letter-spacing:-0.01em;
  color:var(--dsw-alias-label-primary);
}
.omnimux-trending-source-badge {
  display:inline-flex; align-items:center; flex:none; padding:1px 7px; border-radius:999px;
  font-size:11px; font-weight:600; letter-spacing:0;
  color:var(--dsw-alias-label-secondary);
  background:var(--omnimux-trending-chip-bg);
  border:1px solid var(--omnimux-trending-chip-line);
}
.omnimux-trending-subtitle {
  margin:0; font-size:13px; color:var(--dsw-alias-label-tertiary); max-width:760px;
}

/* 导航双 Tab：创作灵感 / Skill */
.omnimux-guide-tabs {
  display:flex; align-items:center; gap:28px;
}
.omnimux-guide-tab {
  background:none; border:none; padding:0 0 8px 0;
  font-size:18px; font-weight:700; letter-spacing:-0.01em;
  color:var(--dsw-alias-label-tertiary); cursor:pointer;
  position:relative; display:inline-flex; align-items:center; gap:8px;
  transition:color 160ms ease; font-family:inherit;
}
.omnimux-guide-tab:hover { color:var(--dsw-alias-label-secondary); }
.omnimux-guide-tab.is-active { color:var(--dsw-alias-label-primary); }
.omnimux-guide-tab.is-active::after {
  content:''; position:absolute; left:0; right:0; bottom:0; height:2px;
  background:var(--dsw-alias-label-primary); border-radius:2px;
}

/* 技能分类胶囊栏 */
.omnimux-skills-chips-bar {
  display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:16px;
}
.omnimux-skills-chip {
  background:var(--omnimux-trending-chip-bg);
  border:1px solid var(--omnimux-trending-chip-line);
  color:var(--dsw-alias-label-secondary);
  border-radius:999px; padding:5px 14px;
  font-size:12px; line-height:16px; cursor:pointer;
  transition:background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  font-family:inherit;
  display:inline-flex; align-items:center; gap:6px;
}
.omnimux-skills-chip:hover {
  border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
}
.omnimux-skills-chip.is-active {
  background:var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-3));
  border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
  font-weight:600;
}

/* 技能专区分组容器与标题行 (1:1 对标 Creatify) */
.omnimux-creatify-sections-wrap {
  display:flex; flex-direction:column; gap:28px; width:100%;
}
.omnimux-creatify-section {
  display:flex; flex-direction:column; gap:12px; width:100%;
}
.omnimux-creatify-section-header {
  display:flex; align-items:center; justify-content:space-between;
}
.omnimux-creatify-section-title {
  font-size:13px; line-height:18px; font-weight:600; letter-spacing:0.02em;
  color:var(--dsw-alias-label-secondary);
}
.omnimux-creatify-see-all-btn {
  display:inline-flex; align-items:center; gap:4px; font-size:12px;
  color:var(--dsw-alias-label-secondary, rgba(255,255,255,0.7));
  background:transparent; border:none; cursor:pointer;
  transition:color 150ms ease;
}
.omnimux-creatify-see-all-btn:hover {
  color:var(--dsw-alias-brand-primary);
}

/* Plan A 工作台技能卡片（严格限定在 .omnimux-skill-card 作用域内，绝不污染 omnimux-market） */
.omnimux-tpl-card.is-skill-card {
  flex:0 0 240px;
  aspect-ratio:16 / 10;
  min-height:152px;
  border:0;
  background:transparent;
  box-shadow:none;
  border-radius:14px;
  overflow:visible;
}
.omnimux-tpl-card.is-skill-card .omnimux-skill-card {
  height:100%;
  min-height:152px;
  aspect-ratio:auto;
  padding:12px 14px;
  border-radius:14px;
}
.omnimux-tpl-card.is-skill-card .omnimux-skill-card-title {
  font-size:14px;
}
.omnimux-tpl-card.is-skill-card .omnimux-skill-card-summary {
  margin-top:4px;
  font-size:12px;
  line-height:1.4;
}
.omnimux-tpl-card.is-skill-card .omx-skill-card-footer {
  padding-top:8px;
}

/* 技能卡片网格：基准 4 列，响应式折叠 */
.omnimux-skills-grid {
  display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:14px;
}
.omnimux-skills-grid--spaced {
  margin-top:16px;
}
@media (max-width: 1100px) {
  .omnimux-skills-grid { grid-template-columns:repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 820px) {
  .omnimux-skills-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 520px) {
  .omnimux-skills-grid { grid-template-columns:repeat(1, minmax(0, 1fr)); }
}
.omnimux-skill-card {
  position:relative; width:100%; aspect-ratio:3 / 2; min-height:152px;
  padding:14px 16px 12px; border-radius:14px; overflow:hidden;
  background-color:var(--dsw-alias-card-fill);
  border:1px solid var(--dsw-alias-border-l2);
  box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-static-neutral-1000) 8%, transparent);
  display:flex; flex-direction:column; align-items:stretch; text-align:left; box-sizing:border-box;
  cursor:pointer; user-select:none;
  container-type:inline-size; container-name:guide-skill-card;
  transition:border-color 160ms ease, transform 160ms ease, background-color 160ms ease, box-shadow 160ms ease;
}
.omnimux-skill-card:hover {
  transform:translateY(-2px);
  background-color:var(--dsw-alias-card-fill-hover);
  border-color:color-mix(in srgb, var(--skill-aura-accent, var(--dsw-alias-border-l4)) 38%, var(--dsw-alias-border-l4));
  box-shadow:0 4px 12px color-mix(in srgb, var(--dsw-static-neutral-1000) 6%, transparent);
}
body[data-ds-dark-theme] .omnimux-skill-card:hover {
  box-shadow:0 8px 20px color-mix(in srgb, var(--dsw-static-neutral-1000) 24%, transparent);
}
.omnimux-skill-card:focus-visible,
.omnimux-skill-card:has(.omnimux-skill-card-btn:focus-visible) {
  outline:2px solid var(--dsw-alias-border-selected);
  outline-offset:2px;
}
.omnimux-skill-card-btn:focus-visible {
  outline:2px solid var(--dsw-alias-border-selected);
  outline-offset:2px;
}
.omnimux-skill-card.is-active {
  border-color:var(--dsw-alias-border-selected);
  background-color:var(--dsw-alias-card-fill-hover);
}
.omnimux-skill-card .omx-skill-card-aura {
  position:absolute; inset:0; width:100%; height:100%; pointer-events:none; opacity:0.85;
  transition:opacity 180ms ease;
}
body:not([data-ds-dark-theme]) .omnimux-skill-card .omx-skill-card-aura {
  opacity:0.65;
}
.omnimux-skill-card:hover .omx-skill-card-aura {
  opacity:1;
}
.omnimux-skill-card .omnimux-creatify-dot-overlay {
  position:absolute; inset:0;
  background-image:radial-gradient(circle, var(--dsw-alias-border-l4) 1px, transparent 1px);
  background-size:14px 14px; mix-blend-mode:overlay; pointer-events:none; opacity:0.55;
  mask-image:radial-gradient(ellipse 80% 70% at 96% 0%, var(--dsw-static-neutral-1000) 0%, transparent 72%);
  -webkit-mask-image:radial-gradient(ellipse 80% 70% at 96% 0%, var(--dsw-static-neutral-1000) 0%, transparent 72%);
}
.omnimux-skill-card .omx-skill-card-header {
  position:relative; z-index:1; display:flex; align-items:flex-start; justify-content:space-between; gap:8px; min-width:0;
}
.omnimux-skill-card .omnimux-skill-card-title {
  margin:0; min-width:0;
  font-size:15px; font-weight:600; line-height:1.35; letter-spacing:-0.01em;
  color:var(--dsw-alias-label-primary); text-align:left; text-wrap:balance;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere;
}
.omnimux-skill-card .omx-skill-card-badges {
  flex:none; display:inline-flex; align-items:center; gap:4px;
}
.omnimux-skill-card .omnimux-creatify-badge-hot {
  display:inline-flex; align-items:center; justify-content:center;
  width:22px; height:22px; border-radius:6px;
  background:color-mix(in srgb, var(--dsw-static-amber-500) 16%, transparent);
  color:var(--dsw-static-amber-600);
}
body[data-ds-dark-theme] .omnimux-skill-card .omnimux-creatify-badge-hot {
  color:var(--dsw-static-amber-400);
}
.omnimux-skill-card .omnimux-creatify-badge-new {
  display:inline-flex; align-items:center; justify-content:center;
  height:22px; padding:0 7px; border-radius:6px;
  background:color-mix(in srgb, var(--dsw-static-deepseek-500) 14%, transparent);
  color:var(--dsw-static-deepseek-500); font-size:11px; font-weight:600;
}
body[data-ds-dark-theme] .omnimux-skill-card .omnimux-creatify-badge-new {
  color:var(--dsw-static-deepseek-400);
}
.omnimux-skill-card .omnimux-skill-card-summary {
  position:relative; z-index:1; margin:6px 0 0;
  font-size:13px; line-height:1.45; color:var(--dsw-alias-label-secondary); text-wrap:pretty;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere;
}
.omnimux-skill-card .omx-skill-card-footer {
  position:relative; z-index:1; margin-top:auto; padding-top:10px;
  display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0;
}
.omnimux-skill-card .omx-skill-card-category {
  font-size:12px; line-height:16px; color:var(--dsw-alias-label-secondary);
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0;
}
body[data-ds-dark-theme] .omnimux-skill-card .omx-skill-card-category {
  color:var(--dsw-alias-label-tertiary);
}
.omnimux-skill-card-btn {
  flex:none; display:inline-flex; align-items:center; justify-content:center; gap:5px;
  height:28px; min-height:28px; padding:0 10px; border-radius:999px; corner-shape:round;
  background:var(--dsw-alias-interactive-bg-hover);
  border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
  font:inherit; font-size:12px; font-weight:500; line-height:1;
  cursor:pointer; white-space:nowrap; box-sizing:border-box;
  transition:background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 120ms ease;
}
.omnimux-skill-card:hover .omnimux-skill-card-btn,
.omnimux-skill-card:focus-within .omnimux-skill-card-btn {
  border-color:var(--dsw-alias-border-l4);
  background:var(--dsw-alias-interactive-bg-active);
}
.omnimux-skill-card-btn:hover {
  background:var(--dsw-alias-button-primary-fill);
  border-color:var(--dsw-alias-button-primary-fill);
  color:var(--dsw-alias-label-primary-foreground);
}
.omnimux-skill-card-btn:active {
  transform:scale(0.96);
}
.omnimux-skill-card.is-active .omnimux-skill-card-btn {
  background:var(--dsw-alias-button-primary-fill);
  border-color:var(--dsw-alias-button-primary-fill);
  color:var(--dsw-alias-label-primary-foreground);
}
.omnimux-skill-card-btn-icon { display:inline-flex; align-items:center; width:13px; height:13px; flex:none; }
.omnimux-skill-card-btn-icon > svg { width:13px; height:13px; }
.omnimux-skill-card-btn-label { white-space:nowrap; }
@container guide-skill-card (max-width: 172px) {
  .omnimux-skill-card-btn-label { display:none; }
  .omnimux-skill-card-btn { width:28px; height:28px; padding:0; border-radius:50%; corner-shape:round; gap:0; }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-skill-card, .omnimux-skill-card .omx-skill-card-aura, .omnimux-skill-card-btn { transition:none !important; }
}

/* 复合筛选工具栏 */
.omnimux-trending-toolbar {
  display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;
  padding:8px 12px; margin-bottom:16px;
  border:1px solid var(--dsw-alias-border-l1); border-radius:14px;
  background:var(--dsw-alias-bg-layer-1);
}
.omnimux-trending-toolbar-left { display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; }
.omnimux-trending-toolbar-right { display:flex; align-items:center; gap:12px; margin-left:auto; }
.omnimux-trending-select-with-info, .omnimux-trending-range { display:inline-flex; align-items:center; gap:4px; }
.omnimux-trending-range-icon { display:inline-flex; width:14px; height:14px; color:var(--dsw-alias-label-tertiary); }
.omnimux-trending-range-icon > svg { width:14px; height:14px; }
.omnimux-trending-info-mark {
  display:inline-flex; width:13px; height:13px; color:var(--dsw-alias-label-tertiary);
  opacity:0.7; cursor:help;
}
.omnimux-trending-info-mark > svg { width:13px; height:13px; }
.omnimux-trending-select { min-width:0; }
.omnimux-trending-select-field { position:relative; display:inline-flex; }

/* 轻量下拉：触发器 + role=listbox 弹层 */
.omnimux-trending-select-trigger {
  display:inline-flex; align-items:center; gap:6px; height:32px; box-sizing:border-box;
  padding:0 10px; cursor:pointer; font:inherit; font-size:12px; font-weight:600;
  border:0; border-radius:10px; background:transparent;
  color:var(--dsw-alias-label-secondary);
  transition:background-color 160ms ease-out, color 160ms ease-out;
  max-width:220px;
}
.omnimux-trending-select-trigger:hover { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary); }
.omnimux-trending-select-trigger[aria-expanded="true"] { background:var(--dsw-alias-interactive-bg-active); color:var(--dsw-alias-label-primary); }
.omnimux-trending-select-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.omnimux-trending-select-caret { display:inline-flex; width:14px; height:14px; opacity:0.75; }
.omnimux-trending-select-caret > svg { width:14px; height:14px; }
.omnimux-trending-select-menu {
  position:absolute; top:calc(100% + 6px); z-index:60;
  left:0; min-width:100%; max-height:280px; overflow-y:auto;
  margin:0; padding:4px; list-style:none;
  border:1px solid var(--omnimux-trending-menu-ring); border-radius:12px;
  background:var(--omnimux-trending-menu-bg);
  box-shadow:0 12px 32px var(--omnimux-trending-menu-shadow);
}
.omnimux-trending-select.is-end .omnimux-trending-select-menu { left:auto; right:0; }
.omnimux-trending-select-option {
  display:block; width:100%; box-sizing:border-box; text-align:left;
  padding:6px 10px; cursor:pointer; font:inherit; font-size:12px;
  border:0; border-radius:8px; background:transparent;
  color:var(--dsw-alias-label-secondary); white-space:nowrap;
}
.omnimux-trending-select-option:hover { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary); }
.omnimux-trending-select-option.is-active { color:var(--dsw-alias-brand-primary); font-weight:600; }
.omnimux-trending-reset {
  appearance:none; border:0; background:transparent; cursor:pointer; padding:4px 6px;
  font:inherit; font-size:12px; color:var(--dsw-alias-brand-primary); border-radius:8px;
}
.omnimux-trending-reset:hover { background:var(--dsw-alias-interactive-bg-hover); }

/* 骨架屏与卡片入场动画 */
@keyframes omnimux-skeleton-shimmer {
  0% { transform:translateX(-100%); }
  100% { transform:translateX(100%); }
}
@keyframes omnimux-grid-fade-in {
  from { opacity:0; transform:translateY(6px); }
  to { opacity:1; transform:translateY(0); }
}

/* 卡片矩阵 */
.omnimux-trending-grid {
  display:grid; gap:16px;
  grid-template-columns:repeat(2, minmax(0, 1fr));
}
.omnimux-trending-grid.omnimux-trending-grid-enter {
  animation:omnimux-grid-fade-in 300ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.omnimux-trending-grid.is-refreshing {
  opacity:0.65;
  transition:opacity 180ms ease-out;
}

/* 卡内多图轮播：叠放交叉淡入 + 悬停浮现左右翻图按钮 */
.omnimux-trending-cover-img.is-carousel-layer {
  opacity:0;
  z-index:1;
}
.omnimux-trending-cover-img.is-carousel-layer.is-loaded {
  opacity:1;
}
.omnimux-trending-card-carousel-nav {
  position:absolute; top:50%; z-index:4;
  display:inline-flex; align-items:center; justify-content:center;
  width:30px; height:30px; border-radius:999px;
  border:1px solid var(--omnimux-trending-cover-line);
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 72%, transparent);
  color:var(--dsw-static-neutral-00);
  backdrop-filter:blur(10px);
  cursor:pointer;
  opacity:0; pointer-events:none;
  transform:translateY(-50%) scale(0.9);
  transition:opacity 200ms ease-out, transform 200ms ease-out, background-color 160ms ease-out;
}
.omnimux-trending-card-carousel-nav.is-prev { left:8px; }
.omnimux-trending-card-carousel-nav.is-next { right:8px; }
.omnimux-trending-card-carousel-nav > svg { width:16px; height:16px; }
/* 悬停或键盘聚焦时按钮才浮现：静置的卡片保持零控件噪点 */
.omnimux-trending-card:hover .omnimux-trending-card-carousel-nav,
.omnimux-trending-card:focus-within .omnimux-trending-card-carousel-nav {
  opacity:1; pointer-events:auto;
  transform:translateY(-50%) scale(1);
}
.omnimux-trending-card-carousel-nav:hover {
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 88%, transparent);
  transform:translateY(-50%) scale(1.08);
}
.omnimux-trending-card-carousel-dots {
  position:absolute; left:50%; top:14px; z-index:3;
  display:inline-flex; align-items:center; gap:4px;
  transform:translateX(-50%);
  opacity:0;
  transition:opacity 200ms ease-out;
  pointer-events:none;
}
.omnimux-trending-card:hover .omnimux-trending-card-carousel-dots,
.omnimux-trending-card:focus-within .omnimux-trending-card-carousel-dots {
  opacity:1;
}
.omnimux-trending-carousel-dot {
  display:block; width:5px; height:5px; border-radius:999px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 40%, transparent);
  transition:background-color 180ms ease-out, width 180ms ease-out;
}
.omnimux-trending-carousel-dot.is-active {
  width:14px;
  background:var(--dsw-static-neutral-00);
}

/* 爆款对标横向轮播视图 */
.omnimux-trending-carousel-wrapper {
  position:relative; width:100%; overflow:hidden;
  border-radius:16px;
  animation:omnimux-grid-fade-in 300ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.omnimux-trending-carousel-track {
  display:flex; gap:16px; overflow-x:auto;
  scroll-behavior:smooth;
  scroll-snap-type:x mandatory;
  padding:4px 2px 14px;
  scrollbar-width:none; -ms-overflow-style:none;
}
.omnimux-trending-carousel-track::-webkit-scrollbar {
  display:none;
}
.omnimux-trending-carousel-slide {
  flex:0 0 calc((100% - 4 * 16px) / 5);
  min-width:180px; max-width:280px;
  scroll-snap-align:start;
}
@media (max-width: 1200px) {
  .omnimux-trending-carousel-slide {
    flex:0 0 calc((100% - 3 * 16px) / 4);
  }
}
@media (max-width: 900px) {
  .omnimux-trending-carousel-slide {
    flex:0 0 calc((100% - 2 * 16px) / 3);
  }
}
@media (max-width: 640px) {
  .omnimux-trending-carousel-slide {
    flex:0 0 calc((100% - 16px) / 2);
  }
}

/* 轮播左右切换按钮：悬停浮现，圆形毛玻璃质感 */
.omnimux-trending-carousel-nav {
  position:absolute; top:50%; z-index:10;
  display:inline-flex; align-items:center; justify-content:center;
  width:38px; height:38px; border-radius:999px;
  border:1px solid var(--omnimux-trending-cover-line);
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 78%, transparent);
  color:var(--dsw-static-neutral-00);
  backdrop-filter:blur(12px);
  cursor:pointer;
  box-shadow:0 6px 20px var(--omnimux-trending-menu-shadow);
  opacity:0; pointer-events:none;
  transform:translateY(-50%) scale(0.88);
  transition:opacity 220ms ease-out, transform 220ms ease-out, background-color 160ms ease-out;
}
.omnimux-trending-carousel-nav.is-prev { left:10px; }
.omnimux-trending-carousel-nav.is-next { right:10px; }

/* 鼠标悬停轮播区域时，可用按钮平滑显现 */
.omnimux-trending-carousel-wrapper:hover .omnimux-trending-carousel-nav:not(:disabled) {
  opacity:1; pointer-events:auto;
  transform:translateY(-50%) scale(1);
}
.omnimux-trending-carousel-nav:hover {
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 90%, transparent);
  transform:translateY(-50%) scale(1.06);
}
.omnimux-trending-carousel-nav:disabled {
  opacity:0 !important; pointer-events:none !important;
}
.omnimux-trending-carousel-nav > svg {
  width:20px; height:20px;
}

/* 视图格式切换胶囊 */
.omnimux-trending-view-switch {
  display:inline-flex; align-items:center; gap:2px;
  padding:3px; border-radius:10px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 4%, transparent);
  border:1px solid var(--omnimux-trending-cover-line);
}
.omnimux-trending-view-btn {
  display:inline-flex; align-items:center; justify-content:center;
  width:26px; height:26px; border-radius:7px;
  border:0; background:transparent; cursor:pointer;
  color:var(--dsw-alias-label-tertiary);
  transition:background-color 160ms ease-out, color 160ms ease-out;
}
.omnimux-trending-view-btn > svg {
  width:14px; height:14px;
}
.omnimux-trending-view-btn:hover {
  color:var(--dsw-alias-label-primary);
  background:var(--dsw-alias-interactive-bg-hover);
}
.omnimux-trending-view-btn.is-active {
  color:var(--dsw-alias-label-primary);
  background:var(--dsw-alias-interactive-bg-active);
}
.omnimux-trending-card {
  position:relative; display:block; aspect-ratio:9/16; overflow:hidden;
  border-radius:16px; background:var(--omnimux-trending-cover-base);
  border:1px solid var(--dsw-alias-border-l1);
  isolation:isolate;
  transition:border-color 200ms ease-out;
  content-visibility:auto;
  contain-intrinsic-size:200px 355px;
}
/* 当前被吸底输入框接管的样本：用描边高亮代替「禁用」，用户仍可随时改选其它卡片 */
.omnimux-trending-card.is-active { border-color:var(--dsw-alias-brand-primary); }
.omnimux-trending-card-media {
  position:absolute; inset:0; transition:transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-trending-card:hover .omnimux-trending-card-media,
.omnimux-trending-card:focus-within .omnimux-trending-card-media { transform:scale(1.015); }
.omnimux-trending-cover-svg {
  position:absolute; inset:0; width:100%; height:100%; display:block; object-fit:cover;
}
.omnimux-trending-cover-img {
  position:absolute; inset:0; width:100%; height:100%; display:block; object-fit:cover;
  opacity:0; transition:opacity 240ms cubic-bezier(0.16, 1, 0.3, 1);
}
.omnimux-trending-cover-img.is-loaded {
  opacity:1;
}
.omnimux-trending-cover-video {
  position:absolute; inset:0; width:100%; height:100%; display:block; object-fit:cover;
  opacity:0; transition:opacity 240ms cubic-bezier(0.16, 1, 0.3, 1);
  pointer-events:none; z-index:1;
}
.omnimux-trending-cover-video.is-playing {
  opacity:1;
}

/* 爆款对标极简骨架屏与微光扫描 */
.omnimux-trending-skeleton-grid { pointer-events:none; user-select:none; }
.omnimux-trending-skeleton-card {
  position:relative; display:block; aspect-ratio:9/16; overflow:hidden;
  border-radius:16px; background:var(--omnimux-trending-cover-base);
  border:1px solid var(--dsw-alias-border-l1);
  isolation:isolate;
}
.omnimux-trending-skeleton-shimmer {
  position:absolute; inset:0;
  background:linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--dsw-static-neutral-00) 6%, transparent) 50%, transparent 100%);
  animation:omnimux-skeleton-shimmer 1.8s infinite cubic-bezier(0.4, 0, 0.2, 1);
  pointer-events:none;
}
.omnimux-trending-skeleton-top {
  position:absolute; top:12px; left:12px;
}
.omnimux-trending-skeleton-badge {
  display:block; width:38px; height:20px; border-radius:999px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 9%, transparent);
}
.omnimux-trending-skeleton-body {
  position:absolute; inset-inline:0; bottom:0; padding:12px;
  display:flex; flex-direction:column; gap:10px;
  background:linear-gradient(to top, var(--omnimux-trending-card-scrim-strong), transparent);
}
.omnimux-trending-skeleton-metrics {
  display:grid; grid-template-columns:repeat(2, minmax(0, 1fr));
  border-bottom:1px solid var(--omnimux-trending-cover-line); padding-bottom:10px;
}
.omnimux-trending-skeleton-metric-box {
  display:flex; flex-direction:column; align-items:center; gap:4px;
}
.omnimux-trending-skeleton-metric-box.is-divider {
  border-left:1px solid var(--omnimux-trending-cover-line);
}
.omnimux-trending-skeleton-metric-val {
  display:block; width:44px; height:14px; border-radius:4px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 12%, transparent);
}
.omnimux-trending-skeleton-metric-lbl {
  display:block; width:32px; height:9px; border-radius:3px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 7%, transparent);
}
.omnimux-trending-skeleton-title-lines {
  display:flex; flex-direction:column; gap:6px;
}
.omnimux-trending-skeleton-title-line {
  display:block; height:12px; border-radius:4px;
  background:color-mix(in srgb, var(--dsw-static-neutral-00) 10%, transparent);
}
.omnimux-trending-skeleton-title-line.is-long { width:84%; }
.omnimux-trending-skeleton-title-line.is-short { width:58%; }
.omnimux-trending-card-topshade {
  position:absolute; inset-inline:0; top:0; height:22%;
  background:linear-gradient(to bottom, var(--omnimux-trending-card-scrim), transparent);
  pointer-events:none;
}
.omnimux-trending-card-shade {
  position:absolute; inset-inline:0; bottom:0; height:48%;
  background:linear-gradient(to top, var(--omnimux-trending-card-scrim-strong), transparent);
  pointer-events:none;
}
.omnimux-trending-card-region {
  position:absolute; left:12px; top:12px; max-width:70%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  padding:3px 9px; border-radius:999px; font-size:11px; font-weight:500;
  color:var(--omnimux-trending-cover-text); background:var(--omnimux-trending-region-bg);
  border:1px solid var(--omnimux-trending-cover-line); backdrop-filter:blur(8px);
}
.omnimux-trending-card-playing-indicator {
  position:absolute; right:12px; top:12px; z-index:2;
  display:inline-flex; align-items:flex-end; justify-content:center; gap:2.5px;
  width:24px; height:24px; padding-bottom:5px; box-sizing:border-box;
  border-radius:999px;
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 65%, transparent);
  backdrop-filter:blur(8px);
  border:1px solid var(--omnimux-trending-cover-line);
  pointer-events:none;
}
.omnimux-trending-playing-bar {
  display:block; width:2px; height:6px; border-radius:1px;
  background:var(--dsw-static-neutral-00);
}
.omnimux-trending-playing-bar.is-tall {
  height:12px;
}
.omnimux-trending-playing-bar:last-child {
  height:8px;
}

/* 悬停态右上角平台标签 Badge (对标灵感社区) */
.omnimux-trending-card-platform-badge {
  position:absolute; right:12px; top:12px; z-index:2;
  padding:3px 9px; border-radius:999px; font-size:11px; font-weight:600;
  color:var(--omnimux-trending-cover-text);
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 60%, transparent);
  border:1px solid var(--omnimux-trending-cover-line);
  backdrop-filter:blur(8px);
  opacity:0; transform:translateY(-4px); pointer-events:none;
  transition:opacity 200ms ease-out, transform 200ms ease-out;
}
.omnimux-trending-card:hover .omnimux-trending-card-platform-badge,
.omnimux-trending-card:focus-within .omnimux-trending-card-platform-badge {
  opacity:1; transform:translateY(0);
}

/* 悬停态居中半透明白色圆形播放按钮 (对标灵感社区) */
.omnimux-trending-card-center-play {
  position:absolute; top:50%; left:50%; z-index:3;
  width:44px; height:44px; margin-top:-22px; margin-left:-22px;
  border-radius:50%; border:none; padding:0;
  display:flex; align-items:center; justify-content:center;
  background:#ffffff; /* exempt-ui03: 视频封面居中播放按钮特化高可见纯白底 */
  color:#000000; /* exempt-ui03: 居中播放按钮黑色三角图标 */
  box-shadow:0 4px 16px color-mix(in srgb, var(--dsw-static-neutral-1000) 25%, transparent);
  backdrop-filter:blur(8px);
  -webkit-backdrop-filter:blur(8px);
  cursor:pointer;
  opacity:0; transform:scale(0.85); pointer-events:none;
  transition:opacity 240ms cubic-bezier(0.16, 1, 0.3, 1), transform 240ms cubic-bezier(0.16, 1, 0.3, 1), background-color 150ms ease;
}
.omnimux-trending-card:hover .omnimux-trending-card-center-play,
.omnimux-trending-card:focus-within .omnimux-trending-card-center-play {
  opacity:1; transform:scale(1); pointer-events:auto;
}
.omnimux-trending-card-center-play:hover {
  background:rgba(255, 255, 255, 0.9); /* exempt-ui03: 悬停态高亮白底微光 */
  transform:scale(1.08);
}
.omnimux-trending-center-play-icon {
  display:inline-flex; width:22px; height:22px;
  align-items:center; justify-content:center;
  margin-left:2px; /* 视觉微调使三角居中 */
  color:#000000; /* exempt-ui03: 黑色三角图标 */
}
.omnimux-trending-center-play-icon svg {
  width:22px; height:22px;
  fill:#000000; /* exempt-ui03: 黑色三角图标 */
}

.omnimux-trending-card-body {
  position:absolute; inset-inline:0; bottom:0; padding:12px;
  opacity:1; transform:translateY(0);
  transition:opacity 240ms ease-out, transform 240ms ease-out;
}
.omnimux-trending-card:hover .omnimux-trending-card-body,
.omnimux-trending-card:focus-within .omnimux-trending-card-body {
  opacity:0; transform:translateY(8px); pointer-events:none;
}
.omnimux-trending-card-metrics {
  display:grid; grid-template-columns:repeat(2, minmax(0, 1fr));
  border-bottom:1px solid var(--omnimux-trending-cover-line); padding-bottom:10px;
}
.omnimux-trending-card-metric { min-width:0; padding-inline:10px; text-align:center; }
.omnimux-trending-card-metric.is-divider { border-left:1px solid var(--omnimux-trending-cover-line); }
.omnimux-trending-card-metric-value {
  margin:0; font-size:13px; font-weight:700; line-height:1.35;
  color:var(--omnimux-trending-cover-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
}
.omnimux-trending-card-metric-label {
  display:block; margin-top:2px; font-size:9px; font-weight:500;
  letter-spacing:0.06em; text-transform:uppercase; color:var(--omnimux-trending-metric-muted);
}
.omnimux-trending-card-title {
  margin:8px 0 0; min-height:34px;
  font-size:12px; font-weight:500; line-height:17px; color:var(--omnimux-trending-cover-text);
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}

/* 兼容既有动作类名 */
.omnimux-trending-card-action {
  display:none;
}

/* 悬停操作浮层（Overlay） */
.omnimux-trending-card-overlay {
  position:absolute; inset-inline:0; bottom:0; z-index:3;
  padding:12px; box-sizing:border-box;
  display:flex; flex-direction:column; gap:10px;
  background:linear-gradient(to top, var(--omnimux-trending-card-scrim-strong) 0%, color-mix(in srgb, var(--dsw-static-neutral-1000) 65%, transparent) 60%, transparent 100%);
  opacity:0; transform:translateY(12px); pointer-events:none;
  transition:opacity 240ms ease-out, transform 240ms ease-out;
}
.omnimux-trending-card:hover .omnimux-trending-card-overlay,
.omnimux-trending-card:focus-within .omnimux-trending-card-overlay {
  opacity:1; transform:translateY(0); pointer-events:auto;
}
.omnimux-trending-card-overlay-actions {
  display:flex; align-items:center; gap:6px; width:100%;
}
.omnimux-trending-overlay-btn {
  display:inline-flex; align-items:center; justify-content:center; gap:4px;
  flex:1 1 0; min-width:0; width:100%; white-space:nowrap;
  height:28px; min-height:28px; max-height:28px;
  padding:0 6px; box-sizing:border-box; cursor:pointer;
  border-radius:9999px;
  border:1px solid transparent;
  font-size:12px; font-weight:550; line-height:16px;
  transition:background-color 120ms ease-out, color 120ms ease-out, border-color 120ms ease-out, transform 120ms cubic-bezier(0.16, 1, 0.3, 1);
  -webkit-app-region:no-drag;
}
.omnimux-trending-btn-icon {
  display:inline-flex; width:14px; height:14px; flex:none;
  align-items:center; justify-content:center;
}
.omnimux-trending-btn-icon svg {
  width:14px; height:14px; flex:none;
}
.omnimux-trending-btn-label,
.omnimux-trending-overlay-btn > span:not(.omnimux-trending-btn-icon) {
  min-width:0;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.omnimux-trending-overlay-btn.is-secondary {
  flex:1 1 0; min-width:0; width:100%; white-space:nowrap;
  height:28px; padding:0 6px; border-radius:9999px;
  background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);
  border:1px solid var(--dsw-alias-border-l3);
}
.omnimux-trending-overlay-btn.is-secondary:hover:not(:disabled) {
  background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 92%, var(--dsw-alias-label-primary) 8%);
  border-color:var(--dsw-alias-border-l4);
}
.omnimux-trending-overlay-btn.is-secondary:active:not(:disabled) {
  background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 86%, var(--dsw-alias-label-primary) 14%);
  border-color:var(--dsw-alias-border-l4);
}
.omnimux-trending-overlay-btn.is-primary {
  flex:1 1 0; min-width:0; width:100%; white-space:nowrap;
  height:28px; padding:0 6px; border-radius:9999px;
  background:var(--dsw-alias-label-primary);
  color:var(--dsw-alias-bg-base);
  border:1px solid transparent;
  box-shadow:0 2px 8px color-mix(in srgb, var(--dsw-static-neutral-1000) 15%, transparent);
}
.omnimux-trending-overlay-btn .omnimux-trending-btn-icon,
.omnimux-trending-overlay-btn .omnimux-trending-btn-icon svg {
  color:inherit;
  stroke:currentColor;
}
.omnimux-trending-overlay-btn.is-primary:hover:not(:disabled) {
  background:color-mix(in srgb, var(--dsw-alias-label-primary) 92%, var(--dsw-alias-bg-base) 8%);
}
.omnimux-trending-overlay-btn.is-primary:active:not(:disabled) {
  background:color-mix(in srgb, var(--dsw-alias-label-primary) 86%, var(--dsw-alias-bg-base) 14%);
}
.omnimux-trending-overlay-btn:focus-visible {
  outline:2px solid var(--dsw-alias-label-primary) !important;
  outline-offset:2px;
  box-shadow:0 0 0 2px var(--dsw-alias-bg-base);
}
.omnimux-trending-overlay-btn:active:not(:disabled) {
  transform:scale(0.96);
}
@media (prefers-reduced-motion:reduce) {
  .omnimux-trending-overlay-btn,
  .omnimux-trending-overlay-btn:active:not(:disabled) {
    transition:none;
    transform:none;
  }
}
.omnimux-trending-card-overlay-title {
  margin:0; font-size:12px; font-weight:500; line-height:16px;
  color:var(--omnimux-trending-cover-text);
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
}

/* 视频详情弹窗 TrendingDetailModal 样式 */
.omnimux-trending-modal-overlay {
  position:fixed; inset:0; z-index:9999;
  background:var(--dsw-alias-bg-mask-1);
  display:flex; align-items:center; justify-content:center;
  padding:20px; box-sizing:border-box;
  animation:omnimux-modal-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-trending-modal-container {
  position:relative; width:100%; max-width:760px; max-height:88vh;
  display:flex; flex-direction:column;
  background:var(--omnimux-surface-dialog);
  border:1px solid var(--dsw-alias-border-l2);
  border-radius:16px;
  box-shadow:0 12px 36px color-mix(in srgb, var(--dsw-static-neutral-1000) 35%, transparent);
  overflow:hidden;
  animation:omnimux-modal-scale-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
@keyframes omnimux-modal-fade-in {
  from { opacity:0; }
  to { opacity:1; }
}
@keyframes omnimux-modal-scale-in {
  from { opacity:0; transform:scale(0.96); }
  to { opacity:1; transform:scale(1); }
}
.omnimux-trending-modal-header {
  padding:16px 20px; border-bottom:1px solid var(--dsw-alias-border-l1);
  display:flex; align-items:center; justify-content:space-between;
}
.omnimux-trending-modal-title {
  margin:0; font-size:16px; font-weight:600; color:var(--dsw-alias-label-primary);
}
.omnimux-trending-modal-content {
  display:grid; grid-template-columns:260px minmax(0, 1fr);
  gap:20px; padding:20px; overflow-y:auto; flex:1 1 auto;
}
.omnimux-trending-modal-player-box {
  width:100%; aspect-ratio:9/16; background:var(--omnimux-trending-cover-base);
  border-radius:12px; overflow:hidden; position:relative;
  border:1px solid var(--dsw-alias-border-l1);
}
.omnimux-trending-modal-video-wrap,
.omnimux-trending-modal-carousel-wrap,
.omnimux-trending-modal-cover-wrap,
.omnimux-trending-modal-fallback-wrap {
  width:100%; height:100%; position:relative;
}
.omnimux-trending-modal-video,
.omnimux-trending-modal-cover {
  width:100%; height:100%; object-fit:cover; display:block;
}
.omnimux-trending-modal-slide-nav {
  position:absolute; top:50%; margin-top:-16px;
  width:32px; height:32px; border-radius:50%; border:none;
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 55%, transparent);
  color:var(--dsw-static-neutral-00);
  display:flex; align-items:center; justify-content:center;
  cursor:pointer; backdrop-filter:blur(6px); z-index:2;
  transition:background-color 150ms ease;
}
.omnimux-trending-modal-slide-nav:hover {
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 80%, transparent);
}
.omnimux-trending-modal-slide-nav.is-prev { left:8px; }
.omnimux-trending-modal-slide-nav.is-next { right:8px; }
.omnimux-trending-modal-slide-counter {
  position:absolute; bottom:8px; left:50%; transform:translateX(-50%);
  padding:2px 8px; border-radius:999px; font-size:11px;
  background:color-mix(in srgb, var(--dsw-static-neutral-1000) 60%, transparent);
  color:var(--dsw-static-neutral-00); backdrop-filter:blur(4px);
}
.omnimux-trending-modal-fallback-text {
  width:100%; height:100%; display:flex; align-items:center; justify-content:center;
  font-size:32px; /* exempt-ui10: 弹窗大画幅首字母兜底封面 */
  font-weight:700; color:var(--dsw-alias-label-tertiary);
}
.omnimux-trending-modal-meta-box {
  display:flex; flex-direction:column; gap:14px; min-width:0;
}
.omnimux-trending-modal-platform-row {
  display:flex; align-items:center; gap:8px;
}
.omnimux-trending-modal-badge {
  padding:3px 8px; border-radius:999px; font-size:11px; font-weight:600;
  background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary);
  border:1px solid var(--dsw-alias-border-l1);
}
.omnimux-trending-modal-region-badge {
  padding:3px 8px; border-radius:999px; font-size:11px; font-weight:500;
  background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary);
}
.omnimux-trending-modal-video-title {
  margin:0; font-size:15px; font-weight:600; line-height:1.45;
  color:var(--dsw-alias-label-primary);
  word-break:break-word;
}
.omnimux-trending-modal-metrics {
  display:flex; gap:16px; padding:12px; border-radius:10px;
  background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1);
}
.omnimux-trending-modal-metric {
  display:flex; flex-direction:column; gap:4px; flex:1 1 0;
}
.omnimux-trending-modal-metric-label {
  font-size:11px; color:var(--dsw-alias-label-tertiary);
}
.omnimux-trending-modal-metric-val {
  font-size:16px; font-weight:700; color:var(--dsw-alias-label-primary);
}
.omnimux-trending-modal-script-section {
  display:flex; flex-direction:column; gap:8px; flex:1 1 auto;
}
.omnimux-trending-modal-script-header {
  display:flex; align-items:center; justify-content:space-between;
}
.omnimux-trending-modal-script-title {
  font-size:13px; font-weight:600; color:var(--dsw-alias-label-secondary);
}
.omnimux-trending-modal-copy-btn {
  display:flex; align-items:center; gap:4px; padding:3px 8px;
  border-radius:6px; border:1px solid var(--dsw-alias-border-l1);
  background:transparent; color:var(--dsw-alias-label-secondary);
  font:inherit; font-size:11px; cursor:pointer;
  transition:background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-trending-modal-copy-btn:hover {
  background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary);
}
.omnimux-trending-modal-script-body {
  padding:12px; border-radius:8px; background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1); max-height:160px; overflow-y:auto;
}
.omnimux-trending-modal-script-body p {
  margin:0; font-size:12px; line-height:1.5; color:var(--dsw-alias-label-secondary);
  white-space:pre-wrap;
}
.omnimux-trending-modal-footer {
  padding:14px 20px; border-top:1px solid var(--dsw-alias-border-l1);
  display:flex; align-items:center; justify-content:flex-end; gap:10px;
  background:var(--dsw-alias-bg-layer-1);
}
.omnimux-trending-modal-btn {
  height:32px; padding-inline:14px; border-radius:8px; box-sizing:border-box;
  font:inherit; font-size:13px; font-weight:500; cursor:pointer;
  display:flex; align-items:center; gap:6px; border:1px solid transparent;
  transition:background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-trending-modal-btn.is-secondary {
  background:transparent; border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
}
.omnimux-trending-modal-btn.is-secondary:hover {
  background:var(--dsw-alias-bg-layer-2);
}
.omnimux-trending-modal-btn.is-primary {
  background:var(--dsw-alias-label-primary);
  color:var(--dsw-alias-label-primary-inverted);
}
.omnimux-trending-modal-btn.is-primary:hover {
  opacity:0.92;
}


/* 矢量封面：六个构图原型 */
.omnimux-trending-cover-svg[data-accent="0"] { --omnimux-trending-accent:var(--omnimux-trending-accent-0); }
.omnimux-trending-cover-svg[data-accent="1"] { --omnimux-trending-accent:var(--omnimux-trending-accent-1); }
.omnimux-trending-cover-svg[data-accent="2"] { --omnimux-trending-accent:var(--omnimux-trending-accent-2); }
.omnimux-trending-cover-svg[data-accent="3"] { --omnimux-trending-accent:var(--omnimux-trending-accent-3); }
.omnimux-trending-cover-base { fill:var(--omnimux-trending-cover-base); }
.omnimux-trending-cover-slat { fill:var(--omnimux-trending-cover-soft); }
.omnimux-trending-cover-skin { fill:var(--omnimux-trending-accent); opacity:0.55; }
.omnimux-trending-cover-garment { fill:var(--omnimux-trending-accent); opacity:0.85; }
.omnimux-trending-cover-seam { stroke:var(--omnimux-trending-cover-deep); stroke-width:1; opacity:0.45; }
.omnimux-trending-cover-outline { fill:none; stroke:var(--omnimux-trending-cover-line); stroke-width:1; }
.omnimux-trending-cover-layer-1 { fill:var(--omnimux-trending-accent); opacity:0.28; }
.omnimux-trending-cover-layer-2 { fill:var(--omnimux-trending-accent); opacity:0.5; }
.omnimux-trending-cover-layer-3 { fill:var(--omnimux-trending-accent); opacity:0.78; }
.omnimux-trending-cover-tagline { fill:var(--omnimux-trending-cover-soft); }
.omnimux-trending-cover-scale { stroke:var(--omnimux-trending-cover-line); stroke-width:1; }
.omnimux-trending-cover-ring-outer { fill:var(--omnimux-trending-accent); opacity:0.22; }
.omnimux-trending-cover-ring-inner { fill:var(--omnimux-trending-accent); opacity:0.55; }
.omnimux-trending-cover-core { fill:var(--omnimux-trending-accent); }
.omnimux-trending-cover-axis { stroke:var(--omnimux-trending-cover-line); stroke-width:1; stroke-dasharray:3 4; }
.omnimux-trending-cover-teeth { stroke:var(--omnimux-trending-accent); stroke-width:2.5; opacity:0.7; }
.omnimux-trending-cover-before { fill:var(--omnimux-trending-cover-deep); }
.omnimux-trending-cover-after { fill:var(--omnimux-trending-accent); opacity:0.8; }
.omnimux-trending-cover-divider { stroke:var(--omnimux-trending-cover-text); stroke-width:1.4; opacity:0.85; }
.omnimux-trending-cover-handle { fill:var(--omnimux-trending-cover-base); stroke:var(--omnimux-trending-cover-text); stroke-width:1; }
.omnimux-trending-cover-handle-arrow { stroke:var(--omnimux-trending-cover-text); stroke-width:1.2; fill:none; }
.omnimux-trending-cover-halo { fill:var(--omnimux-trending-accent); opacity:0.25; }
.omnimux-trending-cover-product { fill:var(--omnimux-trending-accent); opacity:0.9; }
.omnimux-trending-cover-product-cap { fill:var(--omnimux-trending-cover-text); opacity:0.8; }
.omnimux-trending-cover-label { fill:var(--omnimux-trending-cover-base); opacity:0.55; }
.omnimux-trending-cover-shadow { fill:var(--omnimux-trending-cover-deep); opacity:0.6; }
.omnimux-trending-cover-box { fill:var(--omnimux-trending-accent); opacity:0.62; }
.omnimux-trending-cover-box-fold { stroke:var(--omnimux-trending-cover-deep); stroke-width:1.2; fill:none; opacity:0.7; }
.omnimux-trending-cover-item-1 { fill:var(--omnimux-trending-accent); opacity:0.45; }
.omnimux-trending-cover-item-2 { fill:var(--omnimux-trending-accent); opacity:0.9; }
.omnimux-trending-cover-item-3 { fill:var(--omnimux-trending-accent); opacity:0.65; }

/* 空态 */
.omnimux-trending-empty {
  display:flex; flex-direction:column; align-items:center; gap:10px; padding:40px 16px;
  border:1px dashed var(--dsw-alias-border-l2); border-radius:16px;
  color:var(--dsw-alias-label-tertiary);
}
.omnimux-trending-empty > p { margin:0; font-size:13px; }
.omnimux-trending-empty-hint { font-size:12px; opacity:0.75; max-width:520px; text-align:center; }

/* 复刻接管：不复制任何控件，只把原生输入框搬到会话视口底部。
   附件、专家、模型、发送仍全部来自官方 Host，行为与 Hero 完全一致。
   宽度铁律：吸底输入框与顶部同宽 680px（Issue 2830，提交 0b917e92e）。 */
[data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-card] {
  position:fixed!important;
  left:var(--omnimux-dock-left, 0px)!important;
  width:var(--omnimux-dock-width, 100%)!important;
  max-width:min(680px, calc(100% - 24px))!important;
  margin:0!important;
  bottom:var(--omnimux-dock-bottom, 20px)!important;
  z-index:45!important;
  transition:left 200ms cubic-bezier(0.16, 1, 0.3, 1), width 200ms cubic-bezier(0.16, 1, 0.3, 1);
}
/* 工作区行留在 Hero：输入框已经搬走，它不该继续悬空显示 */
[data-omnimux-starter-host][data-omnimux-dock-open] [class*="heroWorkspaceRow"] {
  opacity:0!important; pointer-events:none!important;
}
/* 吸底状态下宿主滚动底座动态安全垫高：
   彻底避让 fixed 钉底的输入框与收起气泡，并留出 56px 现代 SaaS 呼吸间距，
   确保长列表（模板、货架、灵感）滚到底部时，最底排卡片与操作按钮清晰可见且可交互。
   无论常规全屏态还是分栏紧凑态，均以此动态垫高为最高优先级！ */
[data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-seat],
html[data-omnimux-split-compact] [data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-seat],
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host][data-omnimux-dock-open] [data-composer-seat] {
  padding-bottom: calc(var(--omnimux-dock-bottom, 20px) + var(--omnimux-dock-card-height, 168px) + 56px) !important;
}
/* 归还原生输入框。原生输入框没有「取消」概念，这是接管期间唯一的自绘控件。 */
.omnimux-trending-undock {
  position:fixed; z-index:46;
  left:calc(var(--omnimux-dock-left, 0px) + var(--omnimux-dock-width, 100%));
  bottom:calc(var(--omnimux-dock-bottom, 20px) + var(--omnimux-dock-card-height, 168px) + 8px);
  transform:translateX(calc(-100% - 4px));
  display:inline-flex; align-items:center; gap:4px;
  height:26px; box-sizing:border-box; padding:0 10px; cursor:pointer;
  font:inherit; font-size:12px; white-space:nowrap;
  border:1px solid var(--omnimux-trending-menu-ring); border-radius:999px;
  background:var(--omnimux-trending-menu-bg);
  color:var(--dsw-alias-label-secondary);
  transition:left 200ms cubic-bezier(0.16, 1, 0.3, 1), bottom 200ms cubic-bezier(0.16, 1, 0.3, 1), color 160ms ease-out;
}
.omnimux-trending-undock:hover { color:var(--dsw-alias-label-primary); }
.omnimux-trending-undock-icon { display:inline-flex; width:12px; height:12px; }
.omnimux-trending-undock-icon > svg { width:12px; height:12px; }

@container trending (min-width:640px) {
  .omnimux-trending-grid { grid-template-columns:repeat(3, minmax(0, 1fr)); }
}
@container trending (min-width:880px) {
  .omnimux-trending-grid { grid-template-columns:repeat(4, minmax(0, 1fr)); }
}
@container trending (min-width:1080px) {
  .omnimux-trending-grid { grid-template-columns:repeat(5, minmax(0, 1fr)); }
}
@container trending (max-width:639px) {
  .omnimux-trending-toolbar { align-items:stretch; }
  .omnimux-trending-toolbar-right { margin-left:0; }
}
@media (prefers-reduced-motion:reduce) {
  .omnimux-trending-card-media, .omnimux-trending-card-body, .omnimux-trending-card-action,
  .omnimux-trending-card, .omnimux-trending-card-overlay, .omnimux-trending-cover-img,
  .omnimux-trending-modal-copy-btn, .omnimux-trending-modal-btn,
  .omnimux-trending-carousel-dot { transition:none; }
  .omnimux-trending-feed-shimmer,
  .omnimux-trending-skeleton-shimmer,
  .omnimux-trending-grid.omnimux-trending-grid-enter,
  .omnimux-trending-carousel-wrapper,
  .omnimux-trending-modal-overlay,
  .omnimux-trending-modal-container { animation:none; }
  .omnimux-trending-carousel-track { scroll-behavior:auto; }
}

/* Explore Templates Section & Shelves */
.omnimux-explore-templates-root { display:flex; flex-direction:column; gap:20px; margin-top:28px; isolation:isolate; }
.omnimux-explore-header-row { margin-bottom:8px; }
.omnimux-explore-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin: 0;
}
.omnimux-explore-main-title { font-size:18px; font-weight:700; color:var(--dsw-alias-label-primary); margin:0; }
.omnimux-explore-filter-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
  position: sticky;
  top: 0;
  z-index: 80;
  /* 实心纯色背景：直接消费宿主页面根底色变量 --dsw-alias-bg-base；
     100% 实心绝对不透明，彻底杜绝下方穿行卡片透字/透图；
     色值与页面主背景严格 1:1 一致，双主题自动对齐，静止时完全无缝融入底色、零色差、零死黑色块 */
  background: var(--dsw-alias-bg-base, #111113);
  padding: 8px 0 4px;
}

/* 一级导航：圆角矩形（非胶囊）、无边框、无背景、专属图标、激活显深底 */
.omnimux-explore-primary-tabs { display:flex; align-items:center; gap:6px; overflow-x:auto; padding:2px 0; scrollbar-width:none; }
.omnimux-explore-primary-tabs::-webkit-scrollbar { display:none; }
.omnimux-explore-primary-tab {
  height:36px; padding:0 12px; border-radius:8px; border:none; background:transparent;
  color:var(--dsw-alias-label-secondary); font:inherit; font-size:14px; font-weight:500;
  cursor:pointer; display:inline-flex; align-items:center; justify-content:center; gap:7px;
  white-space:nowrap; transition:background 0.15s ease, color 0.15s ease; user-select:none;
}
.omnimux-explore-primary-tab svg { width:15px; height:15px; stroke-width:1.9; flex-shrink:0; opacity:0.85; }
.omnimux-explore-primary-tab:hover { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary); }
.omnimux-explore-primary-tab:hover svg { opacity:1; }
.omnimux-explore-primary-tab.active { background:var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.12)); color:var(--dsw-alias-label-primary); font-weight:600; }
.omnimux-explore-primary-tab.active svg { opacity:1; stroke-width:2.1; }

/* 二级导航：极简下划线文本选项卡（Underline Tabs） */
.omnimux-explore-sub-tabs {
  display:flex; align-items:center; gap:16px; overflow-x:auto; padding:4px 0 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1); scrollbar-width:none;
}
.omnimux-explore-sub-tabs::-webkit-scrollbar { display:none; }
.omnimux-explore-sub-tab {
  height:30px; padding:0 4px; border:none; background:transparent;
  color:var(--dsw-alias-label-secondary); font:inherit; font-size:13px; font-weight:500;
  cursor:pointer; display:inline-flex; align-items:center; justify-content:center;
  white-space:nowrap; transition:color 0.15s ease; user-select:none; position:relative;
}
.omnimux-explore-sub-tab:hover { color:var(--dsw-alias-label-primary); }
.omnimux-explore-sub-tab.active { color:var(--dsw-alias-label-primary); font-weight:600; }
.omnimux-explore-sub-tab.active::after {
  content:''; position:absolute; bottom:-10px; left:0; right:0; height:2px;
  background:var(--dsw-alias-label-primary); border-radius:2px;
}

.omnimux-explore-pills-row { display:flex; gap:8px; overflow-x:auto; padding-bottom:6px; scrollbar-width:none; }
.omnimux-explore-pills-row::-webkit-scrollbar { display:none; }
.omnimux-explore-pill-btn {
  background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);
  padding:6px 14px;
  border-radius:20px;
  font-size:12px;
  font-weight:500;
  cursor:pointer;
  white-space:nowrap;
  display:inline-flex;
  align-items:center;
  gap:6px;
  transition:background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-explore-pill-btn:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l3); }
.omnimux-explore-pill-btn.active {
  background:var(--dsw-alias-label-primary);
  color:var(--dsw-alias-bg-base);
  border-color:var(--dsw-alias-label-primary);
  font-weight:600;
}
.omnimux-explore-badge-new {
  background:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary);
  font-size:9px;
  font-weight:700;
  padding:1px 5px;
  border-radius:4px;
}

/* Tab 栏下方内容容器视口规范（当前契约：唯一滚动归属 = 官方 [data-conversation-scroll]）：
   - shelves 保持视口最小高度撑开，使「加号 → 从 X 库选择」在少卡时也能 0ms 贴顶；
   - grid-view-wrap 只做布局容器，卡片越多页面越长，纵向滚动全部由宿主滚动底座承接。
     内层再开滚动条会形成「双滚动条 + 滚轮陷阱」：滚轮被内层吃掉、页面不动，
     也不会驱动 useComposerDocking 的吸底阈值（Issue 3628）。
   下方 .omnimux-explore-grid-view-wrap 的视口上限 + 内部滚动声明是历史标准，由
   picker-sticky-docking.test.js 的样式契约断言锁定（旧标准变更须独立审查），
   当前探索区改由修饰类 .omnimux-explore-grid-view-flow 显式声明新契约。 */
.omnimux-explore-shelves-view {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  min-height: calc(100vh - 152px);
  padding-bottom: 0;
}
.omnimux-explore-grid-view-wrap {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  max-height: calc(100vh - 120px);
  overflow-y: auto;
}
/* 新会话探索区当前契约（Issue 3628）：网格容器不设视口上限、不自开滚动条，
   高度只由内容决定，滚轮与滚动条一律归官方滚动底座。 */
.omnimux-explore-grid-view-wrap.omnimux-explore-grid-view-flow {
  max-height: none;
  overflow-y: visible;
  /* 素材库换 Tab 时至少占满一屏（与 shelves 同一套算法）：卡片少或正在换库时
     下方自然留白，页面高度不塌，浏览器就不会把 scrollTop 夹回顶部。 */
  min-height: calc(100vh - 152px);
}
[data-omnimux-starter-host][data-omnimux-dock-open] .omnimux-explore-grid-view-wrap.omnimux-explore-grid-view-flow {
  min-height: calc(100vh - 120px - (var(--omnimux-dock-bottom, 20px) + var(--omnimux-dock-card-height, 168px) + 56px));
}
/* 换库刷新中：旧卡片留在原位并淡化，新数据到了再替换。界面本体就是回执，
   不叠加载骨架、不塌高度。 */
.omnimux-explore-grid-view-wrap[data-refreshing='true'] {
  opacity: 0.45;
  transition: opacity 120ms ease-out;
}

[data-omnimux-starter-host][data-omnimux-dock-open] .omnimux-explore-shelves-view {
  min-height: calc(100vh - 120px - (var(--omnimux-dock-bottom, 20px) + var(--omnimux-dock-card-height, 168px) + 56px));
}
.omnimux-explore-shelves-view {
  gap: 36px;
}
.omnimux-shelf-section { display:flex; flex-direction:column; position:relative; }
.omnimux-shelf-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; }
.omnimux-shelf-title-wrap { display:flex; align-items:baseline; gap:12px; }
.omnimux-shelf-heading { font-size:16px; font-weight:600; color:var(--dsw-alias-label-primary); margin:0; }
.omnimux-shelf-subheading { font-size:12px; color:var(--dsw-alias-label-tertiary); }
.omnimux-shelf-btn-view-all {
  background:transparent;
  border:none;
  color:var(--dsw-alias-label-secondary);
  font-size:13px;
  font-weight:500;
  display:inline-flex;
  align-items:center;
  gap:4px;
  cursor:pointer;
  padding:4px 8px;
  border-radius:6px;
  transition:color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-shelf-btn-view-all:hover { color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-2); }
.omnimux-shelf-view-arrow { display:inline-flex; }

/* Shelf Grid - 默认 5 列大卡片排版 */
.omnimux-shelf-grid {
  display:grid;
  grid-template-columns:repeat(5, minmax(0, 1fr));
  gap:16px;
  width:100%;
}
@media (max-width: 1200px) {
  .omnimux-shelf-grid {
    grid-template-columns:repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 960px) {
  .omnimux-shelf-grid {
    grid-template-columns:repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .omnimux-shelf-grid {
    grid-template-columns:repeat(2, minmax(0, 1fr));
    gap:12px;
  }
}
@media (max-width: 420px) {
  .omnimux-shelf-grid {
    grid-template-columns:repeat(1, minmax(0, 1fr));
    gap:10px;
  }
}

/* Template Card - 现代化竖版短视频卡片 (9:16 短视频黄金比例，自适应大卡片) */
.omnimux-tpl-card {
  width:100%;
  min-width:0;
  aspect-ratio:9 / 16;
  border-radius:12px;
  position:relative;
  cursor:pointer;
  display:flex;
  flex-direction:column;
  justify-content:flex-end;
}
.omnimux-tpl-card:not(.is-skill-card) {
  background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l2);
  overflow:hidden;
  transition:border-color 0.25s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}
.omnimux-tpl-card:not(.is-skill-card):hover {
  border-color:var(--dsw-alias-brand-primary);
  box-shadow:0 8px 24px var(--dsw-alias-bg-base);
}
.omnimux-tpl-media-box { position:relative; width:100%; height:100%; overflow:hidden; }
.omnimux-tpl-img { width:100%; height:100%; object-fit:cover; transition:transform 0.4s ease; }
.omnimux-tpl-card:hover .omnimux-tpl-img { transform:scale(1.04); }
.omnimux-tpl-video { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; pointer-events:none; transition:opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)); }
.omnimux-tpl-video.is-preview-pending { opacity:0; }
.omnimux-tpl-card:focus-within .omnimux-tpl-hover-action { opacity:1; transform:translateY(0); pointer-events:auto; }
.omnimux-tpl-card:focus-within .omnimux-tpl-bottom-bar { transform:translateY(-44px); }
@media (hover:none) {
  .omnimux-tpl-card .omnimux-tpl-hover-action { opacity:1; transform:translateY(0); pointer-events:auto; }
  .omnimux-tpl-card .omnimux-tpl-bottom-bar { transform:translateY(-44px); }
}
.omnimux-tpl-placeholder {
  width:100%;
  height:100%;
  background:var(--dsw-alias-bg-layer-1);
  display:flex;
  flex-direction:column;
  align-items:center;
  justify-content:center;
  padding:16px;
  text-align:center;
  gap:8px;
}
.omnimux-tpl-ph-icon { display:inline-flex; color:var(--dsw-alias-brand-primary); }
.omnimux-tpl-ph-title { font-size:12px; font-weight:600; color:var(--dsw-alias-label-secondary); }

.omnimux-tpl-top-tag {
  position:absolute;
  top:8px;
  left:8px;
  background:var(--dsw-alias-bg-mask-1);
  backdrop-filter:blur(8px);
  color:var(--dsw-alias-label-primary);
  font-size:10px;
  font-weight:500;
  padding:3px 8px;
  border-radius:4px;
  border:1px solid var(--dsw-alias-border-l1);
  z-index:2;
}
.omnimux-tpl-platform-tag {
  position:absolute;
  top:8px;
  right:8px;
  background:var(--dsw-alias-bg-mask-1);
  backdrop-filter:blur(6px);
  color:var(--dsw-alias-brand-primary);
  font-size:10px;
  font-weight:600;
  padding:3px 7px;
  border-radius:4px;
  border:1px solid var(--dsw-alias-border-l2);
  z-index:2;
}
.omnimux-tpl-gradient-layer {
  position:absolute;
  bottom:0;
  left:0;
  right:0;
  height:65%;
  background:linear-gradient(180deg, transparent 0%, var(--omnimux-trending-cover-deep) 100%);
  z-index:2;
  pointer-events:none;
}
/* 悬停时整张卡片铺一层半透明黑，文字保持纯白。颜色写在卡片上，不借用只在别的区块才有的变量。 */
.omnimux-tpl-card:not(.is-skill-card) {
  --omnimux-tpl-dim:color-mix(in srgb, var(--dsw-static-neutral-1000, #000) 55%, transparent);
}
.omnimux-tpl-card:not(.is-skill-card)::after {
  content:"";
  position:absolute;
  inset:0;
  z-index:5;
  border-radius:inherit;
  pointer-events:none;
  background:var(--omnimux-tpl-dim);
  opacity:0;
  transition:opacity 240ms ease;
}
.omnimux-tpl-card:not(.is-skill-card):hover::after,
.omnimux-tpl-card:not(.is-skill-card):focus-within::after {
  opacity:1;
}
.omnimux-tpl-bottom-bar {
  position:absolute;
  bottom:0;
  left:0;
  right:0;
  z-index:6;
  padding:14px;
  display:flex;
  flex-direction:column;
  gap:4px;
  transform:translateY(0);
  transition:transform 300ms cubic-bezier(0.16, 1, 0.3, 1);
}
.omnimux-tpl-card:hover .omnimux-tpl-bottom-bar {
  transform:translateY(-44px);
}
.omnimux-tpl-metrics-row {
  display:flex;
  justify-content:space-around;
  align-items:center;
  margin-bottom:6px;
  text-align:center;
  border-bottom:1px solid var(--omnimux-trending-cover-line);
  padding-bottom:6px;
}
.omnimux-tpl-metric-col { flex:1; }
.omnimux-tpl-metric-value {
  display:block;
  font-size:13px;
  font-weight:700;
  color:var(--omnimux-trending-cover-text);
  line-height:1.2;
}
.omnimux-tpl-metric-label {
  display:block;
  font-size:9px;
  color:var(--omnimux-trending-metric-muted);
  margin-top:2px;
}
.omnimux-tpl-title {
  font-size:13px;
  font-weight:600;
  color:var(--omnimux-trending-cover-text);
  display:-webkit-box;
  -webkit-line-clamp:2;
  -webkit-box-orient:vertical;
  overflow:hidden;
  line-height:1.35;
}
.omnimux-tpl-card:not(.is-skill-card):hover .omnimux-tpl-title,
.omnimux-tpl-card:not(.is-skill-card):focus-within .omnimux-tpl-title,
.omnimux-tpl-card:not(.is-skill-card):hover .omnimux-tpl-prompt-preview,
.omnimux-tpl-card:not(.is-skill-card):focus-within .omnimux-tpl-prompt-preview,
.omnimux-tpl-card:not(.is-skill-card):hover .omnimux-tpl-metric-value,
.omnimux-tpl-card:not(.is-skill-card):focus-within .omnimux-tpl-metric-value {
  color:var(--dsw-static-neutral-00);
  text-shadow:none;
}
.omnimux-tpl-prompt-preview {
  display:none;
  margin:0;
  font-size:11px;
  font-weight:400;
  line-height:1.4;
  color:var(--omnimux-trending-cover-text);
  -webkit-line-clamp:4;
  -webkit-box-orient:vertical;
  overflow:hidden;
}
.omnimux-tpl-card:hover .omnimux-tpl-prompt-preview {
  display:-webkit-box;
}

/* 悬停平滑浮现的毛玻璃复刻操作栏：默认隐藏，强对比度高光背景 */
.omnimux-tpl-hover-action {
  position:absolute;
  inset-inline:12px;
  bottom:10px;
  z-index:6;
  opacity:0;
  transform:translateY(10px);
  pointer-events:none;
  transition:opacity 240ms ease, transform 240ms cubic-bezier(0.16, 1, 0.3, 1);
}
.omnimux-tpl-card:hover .omnimux-tpl-hover-action {
  opacity:1;
  transform:translateY(0);
  pointer-events:auto;
}
.omnimux-tpl-hover-action .omnimux-trending-recreate-btn {
  width:100%;
  height:36px;
  display:flex;
  align-items:center;
  justify-content:center;
  gap:6px;
  box-sizing:border-box;
  cursor:pointer;
  border-radius:9999px;
  font:inherit;
  font-size:12px;
  font-weight:600;
  color:var(--dsw-static-neutral-00);
  background:var(--dsw-alias-bg-mask-2);
  border:1px solid var(--dsw-alias-border-l3);
  backdrop-filter:blur(14px);
  box-shadow:0 4px 14px var(--dsw-alias-bg-base);
  transition:background-color 180ms ease, color 180ms ease, border-color 180ms ease, transform 180ms ease;
}
.omnimux-tpl-hover-action .omnimux-trending-recreate-btn:hover:not(:disabled) {
  background:var(--dsw-alias-bg-mask-1) !important;
  color:var(--dsw-static-neutral-00) !important;
  border-color:var(--dsw-alias-border-l2) !important;
  box-shadow:0 6px 18px var(--dsw-alias-bg-base);
  transform:scale(1.02);
}
.omnimux-tpl-card[data-template-type="app"] .omnimux-tpl-hover-action .omnimux-trending-recreate-btn {
  background:color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-bg-mask-2));
  border-color:var(--dsw-alias-border-l3);
  color:var(--dsw-static-neutral-00);
}
.omnimux-tpl-card[data-template-type="app"] .omnimux-tpl-hover-action .omnimux-trending-recreate-btn:hover:not(:disabled) {
  background:color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, var(--dsw-alias-bg-mask-1)) !important;
  color:var(--dsw-static-neutral-00) !important;
  border-color:var(--dsw-alias-border-l2) !important;
}

/* Grid View */
.omnimux-tpl-grid-view { display:flex; flex-direction:column; gap:18px; }
.omnimux-tpl-grid-header { display:flex; align-items:baseline; justify-content:space-between; margin-bottom:12px; }
.omnimux-tpl-grid-title-wrap { display:flex; align-items:baseline; gap:10px; }
.omnimux-tpl-grid-heading { font-size:18px; font-weight:600; color:var(--dsw-alias-label-primary); margin:0; }
.omnimux-tpl-grid-count { font-size:13px; color:var(--dsw-alias-label-tertiary); font-weight:400; }
.omnimux-tpl-grid-desc { font-size:12px; color:var(--dsw-alias-label-tertiary); }
.omnimux-tpl-btn-back {
  background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);
  font-size:12px;
  padding:6px 14px;
  border-radius:6px;
  cursor:pointer;
  display:inline-flex;
  align-items:center;
  gap:6px;
  transition:background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-tpl-btn-back:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l3); }
.omnimux-tpl-full-grid {
  display:grid;
  grid-template-columns:repeat(5, minmax(0, 1fr));
  gap:16px;
  width:100%;
}
@media (max-width: 1200px) {
  .omnimux-tpl-full-grid {
    grid-template-columns:repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 960px) {
  .omnimux-tpl-full-grid {
    grid-template-columns:repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .omnimux-tpl-full-grid {
    grid-template-columns:repeat(2, minmax(0, 1fr));
    gap:12px;
  }
}
@media (max-width: 420px) {
  .omnimux-tpl-full-grid {
    grid-template-columns:repeat(1, minmax(0, 1fr));
    gap:10px;
  }
}
.omnimux-tpl-grid-view[data-category="skills"] .omnimux-tpl-full-grid {
  grid-template-columns:repeat(auto-fill, minmax(240px, 1fr));
}
.omnimux-tpl-grid-footer { display:flex; justify-content:center; align-items:center; padding:24px 0 12px; }
.omnimux-tpl-btn-loadmore {
  background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);
  font-size:12px;
  padding:8px 24px;
  border-radius:20px;
  cursor:pointer;
  transition:color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-tpl-btn-loadmore:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l3); }
.omnimux-tpl-grid-all-loaded { font-size:12px; color:var(--dsw-alias-label-tertiary); }

/* Drawer Detail */
.omnimux-tpl-drawer-overlay {
  position:fixed;
  top:0;
  left:0;
  right:0;
  bottom:0;
  background:var(--dsw-alias-bg-mask-1);
  z-index:200;
  display:flex;
  align-items:center;
  justify-content:center;
  animation:omnimux-modal-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-tpl-drawer-modal {
  background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l2);
  border-radius:16px;
  width:780px;
  max-width:92vw;
  max-height:88vh;
  display:flex;
  flex-direction:column;
  overflow:hidden;
  box-shadow:0 24px 60px var(--dsw-alias-bg-base);
  animation:omnimux-modal-scale-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-tpl-drawer-header {
  padding:16px 24px;
  border-bottom:1px solid var(--dsw-alias-border-l1);
  display:flex;
  justify-content:space-between;
  align-items:center;
}
.omnimux-tpl-drawer-title { font-size:16px; font-weight:600; color:var(--dsw-alias-label-primary); margin:0; }
.omnimux-tpl-drawer-subtitle { font-size:12px; color:var(--dsw-alias-label-tertiary); margin-top:2px; display:flex; gap:6px; }
.omnimux-tpl-drawer-close {
  background:transparent;
  border:none;
  color:var(--dsw-alias-label-secondary);
  font-size:18px;
  cursor:pointer;
  display:inline-flex;
}
.omnimux-tpl-drawer-close:hover { color:var(--dsw-alias-label-primary); }
.omnimux-tpl-drawer-body {
  padding:24px;
  overflow-y:auto;
  display:grid;
  grid-template-columns:240px 1fr;
  gap:24px;
}
.omnimux-tpl-drawer-media-wrap {
  position:relative;
  width:100%;
  aspect-ratio:9 / 16;
  background:var(--dsw-alias-bg-layer-1);
  border-radius:8px;
  overflow:hidden;
  border:1px solid var(--dsw-alias-border-l1);
}
.omnimux-tpl-drawer-img { width:100%; height:100%; object-fit:cover; }
.omnimux-tpl-drawer-ph { width:100%; height:100%; display:flex; align-items:center; justify-content:center; color:var(--dsw-alias-brand-primary); }
.omnimux-tpl-drawer-r2-note { font-size:11px; color:var(--dsw-alias-label-tertiary); margin-top:8px; text-align:center; }
.omnimux-tpl-drawer-section { display:flex; flex-direction:column; gap:4px; margin-bottom:14px; }
.omnimux-tpl-sec-title { font-size:12px; font-weight:600; color:var(--dsw-alias-label-secondary); text-transform:uppercase; margin:0; }
.omnimux-tpl-sec-p { font-size:13px; color:var(--dsw-alias-label-primary); line-height:1.5; margin:0; }
.omnimux-tpl-prompt-box {
  background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);
  border-radius:8px;
  padding:12px;
  font-size:12px;
  font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color:var(--dsw-alias-brand-primary);
  line-height:1.6;
  white-space:pre-wrap;
  max-height:140px;
  overflow-y:auto;
  margin:0;
}
.omnimux-tpl-slot-guide-box {
  font-size:12px;
  color:var(--dsw-alias-label-primary);
  background:var(--dsw-alias-bg-layer-3);
  padding:8px 12px;
  border-radius:6px;
}
.omnimux-tpl-drawer-footer {
  padding:14px 24px;
  border-top:1px solid var(--dsw-alias-border-l1);
  display:flex;
  justify-content:flex-end;
  gap:12px;
  background:var(--dsw-alias-bg-layer-2);
}
.omnimux-tpl-btn-secondary {
  background:transparent;
  border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);
  padding:8px 16px;
  border-radius:6px;
  cursor:pointer;
  font-size:13px;
}
.omnimux-tpl-btn-secondary:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l3); }
.omnimux-tpl-btn-primary {
  background:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-bg-base);
  border:none;
  padding:8px 20px;
  border-radius:6px;
  font-size:13px;
  font-weight:600;
  cursor:pointer;
  display:inline-flex;
  align-items:center;
  gap:6px;
}
.omnimux-tpl-btn-primary:hover { opacity:0.92; }

.omnimux-library-stage-status {
  margin: 40px auto 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 120px;
}
.omnimux-library-stage-retry {
  height:32px; padding:0 12px; border-radius:8px; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2); background:transparent;
  color:var(--dsw-alias-label-primary); font:inherit; font-size:13px;
}
.omnimux-library-stage-grid {
  display:grid; grid-template-columns:repeat(auto-fill, minmax(180px, 1fr));
  gap:16px; align-items:start; align-content:start;
  flex:1 1 auto; min-height:0; overflow:auto;
}
.omnimux-library-stage-grid.is-mixed {
  grid-template-columns:repeat(auto-fill, minmax(210px, 1fr));
}
.omnimux-library-stage-cell { min-width:0; }
.omnimux-library-stage-cell.is-trending { max-width:240px; }

[data-omnimux-starter-host][data-omnimux-dock-open] [data-omnimux-skill-picker],
[data-omnimux-starter-host][data-omnimux-dock-open] .sh-picker-trigger {
  display:inline-flex;
}
@media (prefers-reduced-motion:reduce) {
  .omnimux-skills-chip,
  .omnimux-explore-pill-btn,
  .omnimux-shelf-btn-view-all,
  .omnimux-tpl-card:not(.is-skill-card),
  .omnimux-tpl-img,
  .omnimux-tpl-video,
  .omnimux-tpl-hover-action,
  .omnimux-tpl-bottom-bar,
  .omnimux-tpl-btn-back,
  .omnimux-tpl-btn-loadmore {
    transition:none;
  }
  .omnimux-tpl-drawer-overlay,
  .omnimux-tpl-drawer-modal {
    animation:none;
  }
}
`

export function installGuideStyles(doc) {
  const style = doc.createElement('style')
  style.id = GUIDE_STYLE_ID
  style.textContent = GUIDE_CSS
  doc.head.appendChild(style)
  return () => style.remove()
}

/**
 * 幂等确保 creatify/session-guide 样式在指定文档存在（跨宿主兜底用）。
 * 素材工作台等独立宿主不保证 omnimux-inspiration 已 mount，
 * 调用方在渲染技能卡前调用一次即可；已注入时直接返回。
 */
export function ensureGuideStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || doc.getElementById(GUIDE_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = GUIDE_STYLE_ID
  style.textContent = GUIDE_CSS
  doc.head?.appendChild(style)
}
