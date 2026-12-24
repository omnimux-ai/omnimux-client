/**
 * Composer compact (screens 1-2): adapt the official conversation composer to a
 * narrowed session column. Overlay only — no fork, no second composer, no
 * conversation-slot replacement. Selectors deliberately rely on data attributes
 * and `[class*=...]` substring matches because official CSS modules are hashed.
 *
 * Three density levels are driven by the live width of the composer card:
 *   full  (>= 560px) — everything shown; model seat shows icon + "模型" text
 *   short (>= 460px) — effort hidden; model seat stays icon + "模型" text while
 *                      row free space stays comfortable, else collapses to 28px icon
 *   icon  (<  460px) — toolbar icons only; model seat collapses to 28px icon
 *
 * Also owns the empty-state anchor (logo+tagline mid, input pinned to the
 * bottom, Codex-style) and the conversation-column min-width guard.
 */

import {
  COMPOSER_COMPACT_ATTR,
  releaseInlineComposerGeometry,
  measureInlineComposerDemand,
} from '@omnimux/client-shared/composer-geometry'
import {
  COMPOSER_COMPACT_DENSITY,
  COMPOSER_COMPACT_FULL_MIN_PX,
  COMPOSER_COMPACT_SHORT_MIN_PX,
  COMPOSER_COMPACT_CONVERSATION_MIN_PX,
  COMPOSER_WORKSPACE_MAX_WIDTH_PX,
  hostWindow,
  hostDocument,
  MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  resolveModelTriggerLabel,
  syncModelTriggerLocale,
  estimateModelExpandedWidth,
  findModelTriggerButton,
  measureRowRequiredWidth,
  resolveModelButtonCompact,
  syncModelButtonCompact,
  resetModelButtonCompactState,
  composerDensityForWidth,
  findComposerTarget,
  syncHeroWorkspaceRowToCard,
  syncInlineComposerWidths,
  syncPermissionTriggerChrome,
  applyComposerDensity,
  resetInlineComposerWidths,
} from './composer-density-layout.js'
import {
  schedulePlaceMentionMenu,
  cancelScheduledPlaceMentionMenu,
  sanitizeThumbnailUrl,
  captureComposerSelection,
  placeMentionMenu,
} from './composer-mention-menu.js'

export {
  COMPOSER_COMPACT_ATTR,
  releaseInlineComposerGeometry,
  measureInlineComposerDemand,
  COMPOSER_COMPACT_DENSITY,
  COMPOSER_COMPACT_FULL_MIN_PX,
  COMPOSER_COMPACT_SHORT_MIN_PX,
  COMPOSER_COMPACT_CONVERSATION_MIN_PX,
  COMPOSER_WORKSPACE_MAX_WIDTH_PX,
  MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  resolveModelTriggerLabel,
  syncModelTriggerLocale,
  estimateModelExpandedWidth,
  findModelTriggerButton,
  measureRowRequiredWidth,
  resolveModelButtonCompact,
  syncModelButtonCompact,
  resetModelButtonCompactState,
  composerDensityForWidth,
  syncHeroWorkspaceRowToCard,
  syncInlineComposerWidths,
  syncPermissionTriggerChrome,
  applyComposerDensity,
  schedulePlaceMentionMenu,
  cancelScheduledPlaceMentionMenu,
  sanitizeThumbnailUrl,
  captureComposerSelection,
  placeMentionMenu,
}
export const COMPOSER_COMPACT_STYLE_ID = 'omnimux-composer-compact-chrome'

export const COMPOSER_COMPACT_CSS = `
/* (B4) conversation column keeps a minimum width — dragging the split anywhere
   below this is clamped by workbenchSplitMaxPanelPx; this guards the CSS side. */
html:not([data-omnimux-conversation-collapsed]) [class*="centerCol"]{
  min-width:${COMPOSER_COMPACT_CONVERSATION_MIN_PX}px!important;
}
/* The plugin manager and group chat replace the conversation. A 390px viewport leaves 338px beside the rail. */
html:not([data-omnimux-conversation-collapsed]) [class*="centerCol"]:has([data-plugin-panel]),
html:not([data-omnimux-conversation-collapsed]) [class*="centerCol"]:has([data-panel-id="omnimux-bots:room"]){
  min-width:0!important;
}

/* Reserve equal scrollbar gutters so the content stays centered in the column. */
[data-conversation-scroll]{
  scrollbar-gutter:stable both-edges;
}
/* Overlay views reserve the same clearance as both chat scrollbar gutters. */
[data-conversation-scroll]:has([data-conversation-composer-overlay]) > [data-composer-seat]{
  left:var(--dsh-scrollbar-width);
}

/* 非全屏（分屏）模式下，迎宾区靠左上角独立图层对齐排布 */
html[data-omnimux-split-compact] .omnimux-welcome-header,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) .omnimux-welcome-header,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) .omnimux-welcome-header {
  position:absolute!important;
  top:28px!important;
  left:24px!important;
  right:24px!important;
  width:auto!important;
  max-width:calc(100% - 48px)!important;
  margin:0!important;
  padding:0!important;
  z-index:10!important;
  display:flex!important;
  align-items:center!important;
  gap:12px!important;
}
html[data-omnimux-split-compact] .omnimux-welcome-texts,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) .omnimux-welcome-texts,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) .omnimux-welcome-texts {
  width:auto!important;
  flex:1 1 auto!important;
  min-width:0!important;
}
html[data-omnimux-split-compact] .omnimux-welcome-title,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) .omnimux-welcome-title,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) .omnimux-welcome-title {
  font-size:18px!important;
  line-height:24px!important;
  font-weight:600!important;
  white-space:nowrap!important;
  overflow:hidden!important;
  text-overflow:ellipsis!important;
}
html[data-omnimux-split-compact] .omnimux-welcome-subtitle,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) .omnimux-welcome-subtitle,
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) .omnimux-welcome-subtitle {
  font-size:13px!important;
  line-height:18px!important;
  white-space:nowrap!important;
  overflow:hidden!important;
  text-overflow:ellipsis!important;
}
/* 隐藏非全屏模式下输入框上方的空居中外壳，确保输入框紧凑贴底（使用语义级 display:none 杜绝零高度负溢出） */
html[data-omnimux-split-compact] [data-phase='hero'] [class*="composerHero"] > :first-child:not(.omnimux-welcome-header),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="composerHero"] > :first-child:not(.omnimux-welcome-header),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="composerHero"] > :first-child:not(.omnimux-welcome-header) {
  display:none!important;
}

/* 非全屏（分栏）模式下：输入框两侧紧凑收敛至12px，严格对齐工作区行左侧，消除底部悬空 */
html[data-omnimux-split-compact] [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-composer-seat],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-composer-seat] {
  padding-bottom:0!important;
  padding-top:0!important;
  --dsh-composer-side-clearance:12px!important;
}
html[data-omnimux-split-compact] [data-phase='hero'] [class*="composerHero"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="composerHero"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="composerHero"] {
  padding-bottom:0!important;
  width:100%!important;
  max-width:100%!important;
  margin-inline:0!important;
}
html[data-omnimux-split-compact] [data-phase='hero'] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="heroWorkspaceRow"],
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-phase='hero'] [class*="heroWorkspaceRow"] {
  width:100%!important;
  max-width:100%!important;
  margin-inline:0!important;
  padding-left:var(--dsh-composer-side-clearance, 12px)!important;
  padding-right:var(--dsh-composer-side-clearance, 12px)!important;
  box-sizing:border-box!important;
}

/* 底部统计与上下文计量已由 OmniMux 隐藏，收起空 dock 避免残留 26px（min-height:22px + padding-top:4px）空白带。 */
[data-composer-seat] [data-composer-dock]{
  display:none!important;
}
/* 输入框底部间距与左右 --dsh-composer-side-clearance 保持一致（活跃会话、无引导页 Hero 及分栏吸底态）。 */
[data-composer-seat] div:has(> [data-composer-card]){
  padding-bottom:var(--dsh-composer-side-clearance, 16px)!important;
}
/* 宽屏欢迎页（starter-host 展示下方引导卡片）输入框位于顶部而非贴底，保持原生 0 底部内边距。 */
[data-omnimux-starter-host] [data-composer-seat] div:has(> [data-composer-card]){
  padding-bottom:0!important;
}
html[data-omnimux-split-compact] [data-omnimux-starter-host]:not([data-omnimux-dock-open]) [data-composer-seat] div:has(> [data-composer-card]),
html:is([data-omnimux-composer-density='short'], [data-omnimux-composer-density='icon']) [data-omnimux-starter-host]:not([data-omnimux-dock-open]) [data-composer-seat] div:has(> [data-composer-card]),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) .dshDesktopFrame:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host]:not([data-omnimux-dock-open]) [data-composer-seat] div:has(> [data-composer-card]),
html[data-omnimux-rightbar-open="true"]:not([data-omnimux-rightbar-fullscreen="true"]) [class*="frame"]:not([data-rightbar-collapsed="true"]) [data-omnimux-starter-host]:not([data-omnimux-dock-open]) [data-composer-seat] div:has(> [data-composer-card]){
  padding-bottom:var(--dsh-composer-side-clearance, 16px)!important;
}

/* 迎宾打招呼头部样式 */
.omnimux-welcome-header{
  display:flex;
  align-items:center;
  gap:12px;
  margin-bottom:16px;
  user-select:none;
}
.omnimux-welcome-logo{
  width:36px;
  height:36px;
  border-radius:10px;
  flex-shrink:0;
  overflow:hidden;
  display:flex;
  align-items:center;
  justify-content:center;
}
.omnimux-welcome-logo svg{
  width:100%;
  height:100%;
  display:block;
}
.omnimux-welcome-texts{
  display:flex;
  flex-direction:column;
  gap:2px;
}
.omnimux-welcome-title{
  font-size:20px;
  font-weight:600;
  line-height:26px;
  color:var(--dsw-alias-label-primary, currentColor);
  letter-spacing:-0.2px;
}
.omnimux-welcome-subtitle{
  font-size:13px;
  line-height:18px;
  color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}

/* (B1) hero (no session yet): the whole stack is what the official scrollBody
   justify-content:center used to center. Pin the input bar to the bottom and
   let the HeroShell (logo + tagline) float centered in the leftover space
   (Codex reference). No transform centering — it would become a containing
   block for position:fixed descendants of the hero. */
[data-phase='hero'] [data-conversation-scroll]{
  justify-content:flex-start!important;
}
[data-phase='hero'] [data-composer-seat]{
  flex:1 1 auto;
  min-height:100%;
  display:flex;
  flex-direction:column;
  justify-content:flex-end;
}
[data-phase='hero'] [class*="composerHero"]{
  flex:1 1 auto;
  width:100%;
  align-self:stretch;
  justify-content:flex-end;
  padding-bottom:0;
}
/* First child of composerHero = HeroShell (logo + tagline): eat the leftover
   space and centre within it. */
[data-phase='hero'] [class*="composerHero"] > :first-child{
  margin-top:auto;
  margin-bottom:auto;
  height:auto!important;
  min-height:0;
}
/* A hidden preview badge must not leave an empty grid track beside the title. */
[data-phase='hero'] [class*="headline"]:has(> [class*="previewBadge"][data-omnimux-hide]){
  grid-template-columns:auto auto;
}

/* Collapse empty input-dock item in hero phase so it does not consume a flex gap. */
[data-phase='hero'] [data-slot="conversation.input.dock"] > div:empty{
  display:none!important;
}

/* Match the input bar's clearance even when a narrow column limits card width. */
[data-phase='hero'] [class*="heroWorkspaceRow"]{
  width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px))!important;
  max-width:var(--dsh-chat-content-width)!important;
  min-width:0;
  margin-top:0!important;
  margin-bottom:-8px!important;
  margin-left:auto!important;
  margin-right:auto!important;
  padding-left:0!important;
  padding-right:0!important;
  box-sizing:border-box!important;
  flex-wrap:nowrap;
  overflow:hidden;
  position:relative!important;
  left:0!important;
}
/* Size the workspace trigger to its content, capped beside the Agent preset. */
[data-phase='hero'] [class*="heroWorkspaceRow"] > button[aria-label][aria-haspopup='menu'][aria-expanded]:first-child{
  flex:0 1 auto;
  min-width:0;
  max-width:min(100%,${COMPOSER_WORKSPACE_MAX_WIDTH_PX}px)!important;
  overflow:hidden;
}
[data-phase='hero'] [class*="heroWorkspaceRow"] > button[aria-label][aria-haspopup='menu'][aria-expanded]:first-child > span{
  min-width:0;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}

/* (B3) density: short — non-model triggers truncate; model seat remains icon +
   localized "模型" text unless row net free space drops below 24px (Scheme D). */
html[data-omnimux-composer-density='short'] [data-composer-card] [class*="triggerLabel"]{
  max-width:88px;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
html[data-omnimux-composer-density='short'] [data-composer-card] [class*="triggerEffort"],
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="triggerEffort"]{
  display:none;
}

/* Permission chip: keep its native triggerIcon, drop the text label (icon density). */
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="trigger"]:has([class*="triggerIcon"]) [class*="triggerLabel"]{
  display:none;
}
/*
 * Model seat (conversation.input.model): display a 14px 3D layer glyph + fixed
 * localized "模型" / "Model" label when the composer has comfortable room, and
 * collapse to a 28px icon-only button when cardWidth < 460px, inline density is
 * icon, or true toolbar free space drops below threshold (data-omnimux-model-compact).
 * Native triggerLabel / triggerEffort / chevron stay hidden while title and
 * aria-label retain the selected model name and reasoning effort.
 * triggerIcon stays visible in both states so sprite health checks pass.
 */
/* Model seat (conversation.input.model) 3D 立体模型层图标数据源，声明于卡片根部以供所有子级继承；同时声明容器查询上下文（Issue #2302） */
[data-composer-card]{
  container-type:inline-size;
  container-name:composer-card;
  --omnimux-model-icon:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none'%3E%3Cpath d='M12.92 2.26L19.43 5.77C20.19 6.18 20.19 7.35 19.43 7.76L12.92 11.27C12.34 11.58 11.66 11.58 11.08 11.27L4.57 7.76C3.81 7.35 3.81 6.18 4.57 5.77L11.08 2.26C11.66 1.95 12.34 1.95 12.92 2.26Z' stroke='%23fff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M3.61 10.13L9.66 13.16C10.41 13.54 10.89 14.31 10.89 15.15V20.87C10.89 21.7 10.02 22.23 9.28 21.86L3.23 18.83C2.48 18.45 2 17.68 2 16.84V11.12C2 10.29 2.87 9.76 3.61 10.13Z' stroke='%23fff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M20.39 10.13L14.34 13.16C13.59 13.54 13.11 14.31 13.11 15.15V20.87C13.11 21.7 13.98 22.23 14.72 21.86L20.77 18.83C21.52 18.45 22 17.68 22 16.84V11.12C22 10.29 21.13 9.76 20.39 10.13Z' stroke='%23fff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
/* 模型选择按钮默认无背景底块，hover 时提供柔和反馈；自适应缩短名称防止折行（Issue #2192） */
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']{
  background:transparent!important;
  border:none!important;
  box-shadow:none!important;
  min-width:28px!important;
  max-width:220px;
  flex-shrink:1!important;
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerLabel"]{
  max-width:120px;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
  display:inline-block;
  vertical-align:middle;
}
@media (max-width: 768px){
  [data-composer-card] [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerLabel"]{
    max-width:88px;
  }
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:hover:not(:disabled){
  background:var(--dsw-alias-interactive-bg-hover)!important;
  color:var(--dsw-alias-label-primary)!important;
}
/* 宽松态：图标 + 固定短文案胶囊（对齐左侧技能按钮度量，不受上游 row[data-model-compact] 误触发影响） */
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]){
  box-sizing:border-box;
  width:auto;
  height:28px;
  min-width:28px;
  max-width:220px;
  padding:0 8px;
  border-radius:24px;
  justify-content:center;
  align-items:center;
  gap:4px;
  color:var(--dsw-alias-label-secondary);
  font-size:13px;
  font-weight:500;
  line-height:20px;
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]) [class*="triggerLabel"],
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]) [class*="triggerEffort"],
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]) [class*="chevron"]{
  display:none!important;
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])::after{
  content:var(--omnimux-model-trigger-label, "模型");
  display:inline-block;
  white-space:nowrap;
  line-height:20px;
}
/* 紧凑态：卡片窄于 460px 或底栏净余空间不足时切换为 28×28 纯图标按钮 */
[data-composer-card][data-omnimux-model-compact="true"] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]),
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]){
  width:28px!important;
  height:28px!important;
  min-width:28px!important;
  max-width:28px!important;
  padding:0!important;
  justify-content:center!important;
  gap:0!important;
}
[data-composer-card][data-omnimux-model-compact="true"] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])::after,
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])::after{
  display:none!important;
  content:none!important;
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])::before{
  content:'';
  display:block;
  width:14px;
  height:14px;
  flex:0 0 14px;
  background-color:currentColor;
  -webkit-mask-image:var(--omnimux-model-icon);
  mask-image:var(--omnimux-model-icon);
  -webkit-mask-size:contain;
  mask-size:contain;
  -webkit-mask-repeat:no-repeat;
  mask-repeat:no-repeat;
  -webkit-mask-position:center;
  mask-position:center;
}
/* 官方 triggerIcon (IconDataOutline16) 遮蔽其原有子路径并重载为 3D 立体模型层图标 */
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerIcon"]{
  display:inline-block!important;
  vertical-align:middle!important;
  width:14px!important;
  height:14px!important;
  flex:0 0 14px!important;
  background-color:currentColor!important;
  -webkit-mask-image:var(--omnimux-model-icon)!important;
  mask-image:var(--omnimux-model-icon)!important;
  -webkit-mask-size:contain!important;
  mask-size:contain!important;
  -webkit-mask-repeat:no-repeat!important;
  mask-repeat:no-repeat!important;
  -webkit-mask-position:center!important;
  mask-position:center!important;
}
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerIcon"] *{
  display:none!important;
}
/* 当模型选择按钮自身已有原生 triggerIcon 或模型图标时，禁止 ::before 伪元素生成图标，杜绝双图标并存 */
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerIcon"])::before,
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has(> svg:not([class*="chevron"]))::before {
  display:none!important;
  content:none!important;
}
/* 原生 triggerIcon 在宽松胶囊与紧凑按钮中保持零外边距居中 */
[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"]) [class*="triggerIcon"]{
  margin:0!important;
  flex-shrink:0!important;
}
/* Text-only toolbar buttons become icon-sized. Never touch the .add (plus)
   button — it is already an icon. */
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="tools"] > button:not([class*="add"]){
  font-size:0;
  width:28px;
  height:28px;
  min-width:28px;
  padding:0;
  justify-content:center;
}
html[data-omnimux-composer-density='icon'] [data-composer-card] [class*="tools"] > button:not([class*="add"]) svg{
  width:14px;
  height:14px;
}
/* Keep the toolbar single-row: the official .row wraps, which drops the
   trailing cluster onto a second line and deforms the card.
   Issue 517: scope to the card's direct-child toolbar only. A descendant
   [class*="row"] also matches the scrollport grow wrapper because "grow"
   contains "row", forcing white-space:nowrap and a horizontal scrollbar at
   360px. Direct child + :has(> [class*="tools"]) keeps the rule off grow
   and other card children. Never widen this back to a descendant selector. */
html[data-omnimux-composer-density='icon'] [data-composer-card] > [class*="row"]:has(> [class*="tools"]){
  flex-wrap:nowrap!important;
  white-space:nowrap;
}
/* Keep toolbar and trailing cluster single-row across all densities so model seat and tools never wrap onto two lines (Issue 2192). */
[data-composer-card] > [class*="row"]:has(> [class*="trailing"]){
  flex-wrap:nowrap!important;
}
[data-composer-card] [class*="tools"]{
  min-width:0;
  flex:1 1 auto;
}
[data-composer-card] [class*="tools"]{
  overflow:hidden;
}
[data-composer-card] [class*="tools"] [data-slot="conversation.input.left"]{
  min-width:0;
  display:inline-flex;
  align-items:center;
  flex-shrink:1;
}
/* Order composer toolbar: + (0) -> left slots incl. Skills (1) -> modes / permission icon (2). */
[data-composer-card] [class*="tools"] > button[class*="add"]{
  order:0;
}
[data-composer-card] [class*="tools"] > [data-slot="conversation.input.left"],
[data-composer-card] [class*="tools"] > [data-slot-name="conversation.input.left"]{
  order:1;
}
[data-composer-card] [class*="tools"] > [data-slot="conversation.input.left"]:empty{
  display:none!important;
}
[data-composer-card] [class*="tools"] > [class*="modes"]{
  order:2;
  display:inline-flex;
  align-items:center;
  gap:6px;
  flex:0 0 auto;
}
/* Compact 28x28 icon trigger strictly scoped to the permission slot so PlanChip stays untouched. */
[data-composer-card] [data-slot="conversation.input.permission"] button{
  display:inline-flex!important;
  align-items:center!important;
  justify-content:center!important;
  height:28px!important;
  min-width:28px!important;
  border:0!important;
  box-shadow:none!important;
  border-radius:9999px!important;
  corner-shape:round!important;
  background:transparent!important;
  color:var(--dsw-alias-label-secondary)!important;
  flex:0 0 auto!important;
  box-sizing:border-box!important;
  cursor:pointer!important;
  outline:none!important;
  transition:background-color var(--omnimux-motion-dur-fast,140ms) var(--omnimux-motion-ease-out,cubic-bezier(0.16,1,0.3,1)),color var(--omnimux-motion-dur-fast,140ms) var(--omnimux-motion-ease-out,cubic-bezier(0.16,1,0.3,1)),transform var(--omnimux-motion-dur-press,90ms) var(--omnimux-motion-ease-out,cubic-bezier(0.16,1,0.3,1))!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:has([class*="triggerIcon"]){
  width:28px!important;
  max-width:28px!important;
  padding:0!important;
  gap:0!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:has([class*="triggerIcon"]) [class*="triggerLabel"],
[data-composer-card] [data-slot="conversation.input.permission"] button:has([class*="triggerIcon"]) [class*="chevron"]{
  display:none!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button [class*="triggerIcon"]{
  display:inline-flex!important;
  align-items:center!important;
  justify-content:center!important;
  margin:0!important;
  flex:0 0 auto!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button [class*="triggerIcon"] svg{
  width:15px!important;
  height:15px!important;
  display:block!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:hover:not(:disabled),
[data-composer-card] [data-slot="conversation.input.permission"] button[aria-expanded="true"],
[data-composer-card] [data-slot="conversation.input.permission"] button:has([class*="chevronOpen"]){
  background:var(--dsw-alias-interactive-bg-hover)!important;
  color:var(--dsw-alias-label-primary)!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:active:not(:disabled){
  transform:scale(var(--omnimux-motion-press-scale,0.96))!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:focus-visible{
  box-shadow:0 0 0 2px var(--omnimux-accent-ring,var(--dsw-alias-state-business-primary))!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button:disabled{
  color:var(--dsw-alias-label-dimmed)!important;
  opacity:0.45!important;
  cursor:default!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button[data-omnimux-permission-risk="high"]{
  color:var(--dsw-alias-state-error-primary)!important;
}
[data-composer-card] [data-slot="conversation.input.permission"] button[data-omnimux-permission-risk="high"]:hover:not(:disabled),
[data-composer-card] [data-slot="conversation.input.permission"] button[data-omnimux-permission-risk="high"][aria-expanded="true"],
[data-composer-card] [data-slot="conversation.input.permission"] button[data-omnimux-permission-risk="high"]:has([class*="chevronOpen"]){
  background:var(--dsw-alias-interactive-bg-hover-danger)!important;
  color:var(--dsw-alias-state-error-primary)!important;
}
[data-composer-card] [class*="trailing"]{
  flex-shrink:0;
  display:inline-flex;
  align-items:center;
}

/* @ 菜单默认钉在输入框上方。输入框靠近页面顶部时改从下方展开，避免被顶出屏幕。
   严格限定仅对 @ 引用菜单生效（通过识别 [data-omnimux-mention-menu] 或内含素材项），绝不影响斜杠/模型/加号等其他菜单。 */
[data-composer-card] [data-trigger-menu][data-omnimux-mention-menu],
[data-composer-card] [data-trigger-menu]:has([data-source="material"]),
[data-composer-card] [data-trigger-menu]:has([id^="dsh-slash-option-material-"]){
  bottom:auto!important;
  top:calc(100% + 4px)!important;
}
[data-composer-card][data-omnimux-mention-up] [data-trigger-menu][data-omnimux-mention-menu],
[data-composer-card][data-omnimux-mention-up] [data-trigger-menu]:has([data-source="material"]),
[data-composer-card][data-omnimux-mention-up] [data-trigger-menu]:has([id^="dsh-slash-option-material-"]){
  top:auto!important;
  bottom:calc(100% + 4px)!important;
}
/* 素材行开头的缩略图。地址写在行的 data-omnimux-thumb 上。 */
[data-trigger-menu] [role="option"][data-omnimux-thumb]::before{
  content:"";
  width:32px;
  height:32px;
  border-radius:6px;
  flex:none;
  background:var(--dsw-alias-bg-layer-3) center/cover no-repeat;
  background-image:var(--omnimux-thumb);
  display:inline-block;
}

/* 纯 CSS 容器查询自适应兜底：当卡片宽度变窄时原生即时收敛（Issue #2302） */
@container composer-card (max-width: 559px){
  [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerLabel"]{
    max-width:88px;
  }
  [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerEffort"]{
    display:none!important;
  }
}
@container composer-card (max-width: 459px){
  [class*="trailing"] button[aria-haspopup='menu']{
    width:28px!important;
    height:28px!important;
    min-width:28px!important;
    max-width:28px!important;
    padding:0!important;
    justify-content:center!important;
    gap:0!important;
  }
  [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerLabel"],
  [class*="trailing"] button[aria-haspopup='menu'] [class*="triggerEffort"],
  [class*="trailing"] button[aria-haspopup='menu'] [class*="chevron"]{
    display:none!important;
  }
  [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])::after{
    display:none!important;
    content:none!important;
  }
  [class*="tools"] .sh-picker-trigger{
    width:28px!important;
    min-width:28px!important;
    max-width:28px!important;
    padding:0!important;
    justify-content:center!important;
  }
  [class*="tools"] .sh-picker-trigger-label{
    display:none!important;
  }
}
`

/** @type {ResizeObserver | null} */
let composerResizeObserver = null
/** @type {(() => void) | null} */
let composerResizeListener = null
/** @type {MutationObserver | null} */
let composerMountObserver = null
/** @type {MutationObserver | null} */
let composerLangObserver = null
/** @type {MutationObserver | null} */
const composerContentObservers = new Map()
let pendingInlineCards = new Set()
let pendingAllCards = false
/** @type {Element | null} */
let observedTarget = null
/** @type {Document | null} */
let observerDoc = null
/** 待执行的帧回调句柄（rAF id；退化为微任务时用 0 作哨兵，null 表示没有排队）。 */
let densityFrame = null
/** 安装代次：卸载/重建后让已排队的回调失效。 */
let densityFrameToken = 0

/**
 * Inject (idempotently) the composer-compact CSS `<style>`.
 * @param {Document | undefined} [doc]
 */
export function ensureComposerCompactChrome(doc = hostDocument()) {
  if (!doc?.head) return null
  let style = doc.getElementById(COMPOSER_COMPACT_STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = COMPOSER_COMPACT_STYLE_ID
    doc.head.append(style)
  }
  if (style.textContent !== COMPOSER_COMPACT_CSS) style.textContent = COMPOSER_COMPACT_CSS
  return style
}

function observeComposerToolbars(doc) {
  const cards = new Set(doc.querySelectorAll?.('[data-composer-card]') || [])
  for (const [card, entry] of composerContentObservers) {
    const row = card.querySelector?.(':scope > [class*="row"]:has(> [class*="tools"])')
    if (!cards.has(card) || !card.isConnected || row !== entry.row || card.closest?.('[data-composer-seat]') !== entry.seat) {
      entry.observer?.disconnect()
      entry.resize?.disconnect()
      composerContentObservers.delete(card)
      scheduleComposerDensity(doc, card)
    }
  }
  for (const card of cards) {
    if (composerContentObservers.has(card)) continue
    const row = card.querySelector?.(':scope > [class*="row"]:has(> [class*="tools"])')
    if (!row) continue
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
        syncPermissionTriggerChrome(doc)
        scheduleComposerDensity(doc, card)
      }) : null
    observer?.observe(row, {
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-label', 'title'],
      subtree: true,
    })
    const resize = typeof globalThis.ResizeObserver === 'function'
      ? new globalThis.ResizeObserver(() => scheduleComposerDensity(doc, card)) : null
    const seat = card.closest?.('[data-composer-seat]')
    if (seat) resize?.observe(seat)
    resize?.observe(card)
    composerContentObservers.set(card, { row, seat, observer, resize })
    scheduleComposerDensity(doc, card)
  }
}

function observeComposerTarget(doc, target) {
  if (observedTarget === target && composerResizeObserver) return
  if (composerResizeObserver) {
    try { composerResizeObserver.disconnect() } catch { /* ignore */ }
    composerResizeObserver = null
  }
  observedTarget = target
  const RO = globalThis.ResizeObserver
  if (typeof RO === 'function' && target) {
    composerResizeObserver = new RO(() => { scheduleComposerDensity(doc) })
    composerResizeObserver.observe(target)
    const seat = target.closest?.('[data-composer-seat]')
    if (seat) composerResizeObserver.observe(seat)
  }
}

/**
 * 把 ResizeObserver 回调里的密度写入推迟到下一帧。
 *
 * 密度档位本身就改写输入框卡片的布局：在 RO 交付周期内同步写 html 属性，会让被观测的
 * 卡片在同一周期里再次改变尺寸，触发宿主浏览器的
 * `ResizeObserver loop completed with undelivered notifications.` 告警。
 * 推迟一帧后尺寸变化落到下一个正常交付周期；同帧多次触发合并为一次，
 * 取不到 requestAnimationFrame 时退到微任务；resize 兜底复用同一调度。
 * @param {Document | undefined} doc
 */
function scheduleComposerDensity(doc, card = null) {
  if (card) pendingInlineCards.add(card)
  else pendingAllCards = true
  if (densityFrame !== null) return
  const token = densityFrameToken
  const run = () => {
    densityFrame = null
    if (token !== densityFrameToken || observerDoc !== doc) return
    const changedCards = pendingAllCards ? null : pendingInlineCards
    pendingInlineCards = new Set()
    pendingAllCards = false
    applyComposerDensity(doc, changedCards)
  }
  const win = hostWindow()
  if (typeof win?.requestAnimationFrame === 'function') {
    densityFrame = win.requestAnimationFrame(run)
    return
  }
  densityFrame = 0
  if (typeof queueMicrotask === 'function') queueMicrotask(run)
  else run()
}

/** 撤销尚未执行的帧回调，并让已排队的微任务失效（代次自增）。 */
function cancelScheduledComposerDensity() {
  if (densityFrame === null) return
  const handle = densityFrame
  densityFrame = null
  densityFrameToken += 1
  if (typeof handle === 'number' && handle > 0) {
    const win = hostWindow()
    if (typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(handle) } catch { /* ignore */ }
    }
  }
}

/**
 * Start observing the composer width and keep `data-omnimux-composer-density`
 * fresh. A continuous MutationObserver re-binds whenever the card mounts, unmounts,
 * or gets re-created by React (Issue #2302). Returns a disposer.
 * @param {Document | undefined} [doc]
 * @returns {() => void}
 */
export function installComposerCompactObserver(doc = hostDocument()) {
  if (!doc) return () => {}
  if (observerDoc === doc && (composerResizeObserver || composerResizeListener || composerMountObserver)) {
    return uninstallComposerCompactObserver
  }
  uninstallComposerCompactObserver()
  observerDoc = doc

  const target = findComposerTarget(doc)
  if (target) {
    observeComposerTarget(doc, target)
  }
  observeComposerToolbars(doc)
  syncPermissionTriggerChrome(doc)

  // 持续监听挂载变动：无论切换会话还是 React 重新渲染 Card，保持自愈重新绑定（Issue #2302）
  if (typeof MutationObserver !== 'undefined') {
    composerMountObserver = new MutationObserver(() => {
      observeComposerToolbars(doc)
      syncPermissionTriggerChrome(doc)
      const next = findComposerTarget(doc)
      schedulePlaceMentionMenu(doc)
      if (next && (next !== observedTarget || !observedTarget?.isConnected)) {
        observeComposerTarget(doc, next)
        scheduleComposerDensity(doc)
      } else if (!next && observedTarget) {
        observeComposerTarget(doc, null)
        scheduleComposerDensity(doc)
      }
    })
    const root = doc.body || doc.documentElement
    if (root) composerMountObserver.observe(root, { childList: true, subtree: true })
    if (doc.documentElement) {
      composerLangObserver = new MutationObserver(() => {
        scheduleComposerDensity(doc)
      })
      composerLangObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['lang'] })
    }
  }

  // 视口 resize 监听常驻作为兜底保障（包括无 RO 环境或视口跳变）
  if (!composerResizeListener) {
    composerResizeListener = () => { scheduleComposerDensity(doc); schedulePlaceMentionMenu(doc) }
    const win = hostWindow()
    if (win?.addEventListener) {
      win.addEventListener('resize', composerResizeListener)
    }
  }

  applyComposerDensity(doc)
  schedulePlaceMentionMenu(doc)
  return uninstallComposerCompactObserver
}

/** Tear down the observer (RO, fallback resize listener, mount watcher). */
export function uninstallComposerCompactObserver() {
  resetInlineComposerWidths()
  cancelScheduledComposerDensity()
  cancelScheduledPlaceMentionMenu()
  if (composerResizeObserver) {
    try { composerResizeObserver.disconnect() } catch { /* ignore */ }
    composerResizeObserver = null
  }
  if (composerResizeListener) {
    const win = hostWindow()
    if (win?.removeEventListener) win.removeEventListener('resize', composerResizeListener)
    composerResizeListener = null
  }
  if (composerMountObserver) {
    try { composerMountObserver.disconnect() } catch { /* ignore */ }
    composerMountObserver = null
  }
  if (composerLangObserver) {
    composerLangObserver.disconnect()
    composerLangObserver = null
  }
  for (const entry of composerContentObservers.values()) {
    entry.observer?.disconnect()
    entry.resize?.disconnect()
  }
  composerContentObservers.clear()
  pendingInlineCards.clear()
  pendingAllCards = false
  observedTarget = null
  observerDoc = null
}

/** Test-only: drop state, the style tag, and the `<html>` density attr. */
export function resetComposerCompactForTests() {
  uninstallComposerCompactObserver()
  cancelScheduledComposerDensity()
  cancelScheduledPlaceMentionMenu()
  const doc = hostDocument()
  const root = doc?.documentElement
  if (root && typeof root.removeAttribute === 'function') {
    root.removeAttribute(COMPOSER_COMPACT_ATTR)
  }
  resetInlineComposerWidths(doc)
  if (root?.style?.removeProperty) {
    try {
      root.style.removeProperty('--omnimux-composer-card-width')
      root.style.removeProperty('--omnimux-composer-card-offset')
      root.style.removeProperty(MODEL_TRIGGER_LABEL_VAR)
    } catch { /* ignore */ }
  }
  const style = doc?.getElementById?.(COMPOSER_COMPACT_STYLE_ID)
  if (style && typeof style.remove === 'function') style.remove()
}
