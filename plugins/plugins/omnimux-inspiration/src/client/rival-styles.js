/**
 * Styles of the 账号监控 tab.
 *
 * Its own style node rather than an append to `styles.js`: the two modules'
 * selectors never overlap, and a separate id keeps the injected sheet ordering
 * independent of which panel mounted first. Every colour is a `--dsw-*` token
 * and every size is on the UI10 whitelist.
 *
 * The two-column workbench styles are gone with the workbench: the account
 * dimension is a 32px trigger plus a frosted panel now, and the works render in
 * the library's own 9:16 grid, whose rules stay in `styles.js` and are shared
 * rather than copied here.
 */

export const RIVAL_STYLES_ID = 'omnimux-rival-accounts-styles'

export const RIVAL_CSS = `
.omnimux-rival-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  min-height: 0;
}
.omnimux-rival-root[data-active="false"] {
  display: none;
}

/* ── 账号筛选（多选） ───────────────────────────────────────────────── */
.omnimux-rival-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: 6px;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-filter-select {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
  cursor: pointer;
}
.omnimux-rival-filter-select:focus-visible {
  outline: 2px solid var(--dsw-alias-border-l3);
  outline-offset: 2px;
  border-radius: 5px;
}
.omnimux-rival-filter-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}
.omnimux-rival-filter-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-rival-filter-row.is-selected {
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover));
  box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary));
}
.omnimux-rival-filter-more {
  width: 20px;
  min-width: 20px;
  height: 20px;
  min-height: 20px;
  flex: none;
  opacity: 0;
  pointer-events: none;
  color: var(--dsw-alias-label-tertiary);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-filter-row:hover .omnimux-rival-filter-more,
.omnimux-rival-filter-row:focus-within .omnimux-rival-filter-more {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-rival-filter-more:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
@media (hover: none), (pointer: coarse) {
  .omnimux-rival-filter-more {
    opacity: 1;
    pointer-events: auto;
  }
}
.omnimux-rival-filter-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 13px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
}
.omnimux-rival-filter-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-rival-filter-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}
.omnimux-rival-filter-name-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
}
.omnimux-rival-filter-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  /* 单行截断：昵称过长时省略，绝不把平台/警告图标挤到第二行。 */
  flex: 0 1 auto;
  min-width: 36px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-rival-filter-jump {
  width: 18px;
  min-width: 18px;
  height: 18px;
  min-height: 18px;
  flex: none;
  opacity: 0;
  pointer-events: none;
  transform: scale(0.9);
  color: var(--dsw-alias-label-tertiary);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-filter-row:hover .omnimux-rival-filter-jump:not(:disabled),
.omnimux-rival-filter-row:focus-within .omnimux-rival-filter-jump:not(:disabled) {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}
.omnimux-rival-filter-jump:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-platform-mark {
  flex: none;
}
.omnimux-rival-filter-platform {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-specific-media-chip-bg));
  color: var(--dsw-alias-label-secondary, var(--dsw-specific-media-fg-secondary));
}
.omnimux-rival-filter-platform svg {
  width: 13px;
  height: 13px;
}
.omnimux-rival-filter-handle {
  display: block;
  max-width: 100%;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-rival-filter-warning {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 5px;
  cursor: help;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-filter-warning.is-cooling {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-rival-filter-warning.is-reimport,
.omnimux-rival-filter-warning.is-stopped {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-rival-filter-warning:hover,
.omnimux-rival-filter-warning:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: 1px solid var(--dsw-alias-border-l3);
  outline-offset: 1px;
}
.omnimux-rival-warning-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.omnimux-rival-warning-pop {
  position: fixed;
  left: var(--omnimux-tip-x);
  top: var(--omnimux-tip-y);
  z-index: 60;
  width: max-content;
  max-width: 240px;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1.45;
  white-space: normal;
  pointer-events: none;
  transform: translate(-50%, -100%);
  box-shadow: var(--dsw-shadow-lv2);
  animation: omnimux-rival-tip-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
@keyframes omnimux-rival-tip-enter {
  from { opacity: 0.92; transform: translate(-50%, calc(-100% + 4px)); }
  to { opacity: 1; transform: translate(-50%, -100%); }
}
@keyframes omnimux-rival-popover-enter {
  from { opacity: 0.94; transform: translateY(-4px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omnimux-rival-skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}

/* ── #3112 首采进度承诺与分流出口 ──────────────────────────────────── */
/* 空态动作区：主按钮与分流链接同列，垂直居中。 */
.omnimux-rival-empty-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
/* E2 细线进度条：无百分比、无计数，规格 §2.2 E2 只允许一条细线。 */
.omnimux-rival-fetch-progress {
  width: 160px;
  height: 2px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsw-alias-border-l2);
}
.omnimux-rival-fetch-progress i {
  display: block;
  width: 40%;
  height: 100%;
  border-radius: inherit;
  background: var(--dsw-alias-brand-primary);
  animation: omnimux-rival-fetch-slide 1.2s ease-in-out infinite;
}
@keyframes omnimux-rival-fetch-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(400%); }
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-rival-fetch-progress i {
    animation: none;
    width: 100%;
    opacity: .6;
  }
}
.omnimux-rival-notice {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}
.omnimux-rival-notice p {
  margin: 0;
}
.omnimux-rival-notice.is-error {
  color: var(--dsw-alias-state-error-primary);
}

/* ── 详情弹窗 ───────────────────────────────────────────────────────── */
.omnimux-rival-detail {
  --omnimux-rival-player-h: calc(min(70vh, 640px, 80vh - 78px) - 82px);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omnimux-rival-detail-cover {
  position: relative;
  width: 100%;
  max-width: 320px;
  max-height: var(--omnimux-rival-player-h);
  align-self: center;
  aspect-ratio: 9 / 16;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-module-platform);
  overflow: hidden;
}
.omnimux-rival-detail-cover > img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.omnimux-rival-detail-cover.is-player {
  /* content cap already includes a 62px header + 20px body gap (82px); the
     remaining height is what the player may occupy in the first screen. */
  width: min(100%, 560px, calc(var(--omnimux-rival-player-h) * var(--player-ratio, 0.5625)));
  max-width: 100%;
  max-height: var(--omnimux-rival-player-h);
}
.omnimux-rival-detail-cover.is-card {
  width: min(100%, 560px);
  max-width: 560px;
  height: var(--omnimux-rival-player-h);
  max-height: var(--omnimux-rival-player-h);
  aspect-ratio: auto;
}
.omnimux-rival-detail-content {
  max-height: min(70vh, 640px);
}
.omnimux-rival-detail-player-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--dsw-specific-media-pill-bg);
}
.omnimux-rival-detail-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-rival-detail-duration {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}
.omnimux-rival-detail-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.omnimux-rival-detail-title {
  margin: 0;
  font-size: 14px;
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-detail-author {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-detail-handle {
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-detail-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-detail-stat {
  display: inline-flex;
  gap: 4px;
}
.omnimux-rival-detail-stat-value {
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-detail-time {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
/* 增速口径说明行（§3.6 三句之一）。此前只有 JSX 没有规则，以浏览器默认
   p 标签呈现（margin-block:1em 与 .omnimux-rival-detail 的 flex gap 叠加），
   与原型 .detail-note 的「上分隔线 + 小字号三级色」不一致（四轴复审 O-1）。
   分隔线照原型；字号与颜色跟随相邻的 .omnimux-rival-detail-time 取房内
   12px / label-secondary，而不是原型的 11px / label-tertiary——
   两行相邻，保持同一档字号与可读对比度比逐像素贴原型更重要。 */
.omnimux-rival-detail-velocity {
  margin: 14px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}

/* ── R4 刷新按钮 + 额度角标 + D4 原因弹层（#3111） ─────────────────── */
.omnimux-rival-refresh-wrap {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}
.omnimux-rival-refresh.is-blocked {
  opacity: 0.55;
}
.omnimux-rival-reason {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  width: 248px;
  z-index: 110;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: var(--dsw-shadow-lv2, 0 10px 28px rgba(0, 0, 0, 0.5));
  font-size: 12px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
  animation: omnimux-rival-popover-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-rival-refresh.is-fresh {
  opacity: 0.75;
}
.omnimux-rival-refresh-quota {
  display: inline-flex;
  align-items: center;
  margin-left: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.omnimux-rival-refresh-quota.is-empty {
  color: var(--dsw-alias-state-warn-primary);
}
.omnimux-rival-retry-icon {
  display: none;
}
.omnimux-rival-retry-label {
  display: inline;
}
.omnimux-rival-retry.is-blocked {
  opacity: 0.55;
}

/* ── 导入弹窗 ───────────────────────────────────────────────────────── */
.omnimux-rival-import-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omnimux-rival-import-echo {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}

@media (max-width: 720px) {
  }

/* ── v2.1 瀑布流与五形态卡片（spec §9.1–§9.3） ────────────────────────── */

/* 容器：position:relative + 容器高来自 placements 累加；卡片绝对定位、
   几何全部走 CSS 变量（DOM 顺序因此可以等于排序顺序，V4）。 */
.omnimux-rival-masonry {
  position: relative;
  width: 100%;
  min-height: var(--rival-feed-height, 0px);
  height: var(--rival-feed-height, auto);
}
/* 追加分页时的骨架矩阵：贴瀑布流底下，间距与列间距同一档。 */
.omnimux-rival-loadmore {
  margin-top: 16px;
}
.omnimux-rival-card {
  position: absolute;
  left: var(--rival-card-left, 0px);
  top: var(--rival-card-top, 0px);
  width: var(--rival-card-w, 220px);
  min-height: 144px;
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  transition: border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-card:hover {
  border-color: var(--dsw-alias-border-l3);
}
.omnimux-rival-card:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
/* §9.2/B5：爆款档卡片橙红细描边 + 极轻外发光（全页唯一允许的发光，
   已处理默认态撤掉） */
.omnimux-rival-card.tier-hot {
  box-shadow:
    inset 0 0 0 1px var(--dsw-specific-velocity-hot-ring, rgba(240,69,58,.45)),
    0 0 14px var(--dsw-specific-media-glow-hot, rgba(240,69,58,.12));
}
.omnimux-rival-card.tier-hot.is-done:not(:hover) {
  box-shadow: none;
}

/* 媒体区：贴边、暗底常驻（暗房原则）；比例由数据占位（aspect-ratio 变量），
   图片加载前媒体区就已定高，加载后不跳。 */
.omnimux-rival-card-media {
  display: block;
  width: 100%;
  aspect-ratio: var(--rival-media-ratio, 1);
  object-fit: cover;
  background: var(--dsw-specific-media-ink);
  border: none;
  transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              filter var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
/* 无封面兜底（#3428）：占位沿用媒体块的几何与暗底，只把「没有封面」讲清楚；
   绝不渲染空 src 的 <img>，否则 9:16 区域就是一块黑板。 */
.omnimux-rival-card-media.omnimux-rival-media-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 0 12px;
  box-sizing: border-box;
  color: var(--dsw-specific-media-fg-secondary);
  font-size: 12px;
  line-height: 16px;
}
.omnimux-rival-media-empty .omnimux-rival-platform-mark {
  flex: 0 0 auto;
  opacity: 0.8;
}
.t-short-video:hover .omnimux-rival-card-media,
.t-long-video:hover .omnimux-rival-card-media,
.t-image:hover .omnimux-rival-card-media {
  transform: scale(1.02);
}
/* 文本卡：整卡内边距 12；text-media 内嵌媒体左右各缩进 12、圆角 8（§9.1/V6） */
.t-text,
.t-text-media {
  padding: 12px;
}
.t-text-media .omnimux-rival-card-media {
  border-radius: 8px;
  margin-top: 10px;
}

/* 标题/正文字阶：媒体类标题 13/18/500；文本类正文 14/20/400（§9.1）。
   font-family 显式声明（R7-④）：估算层的逐字形字宽表按 SF Pro /
   -apple-system 14px 标定，不显式声明会继承宿主字体、行数判据失准；
   栈与 build-demo.mjs --font-family、dsh-ui-kit GenWaveCard 同一约定。 */
.omnimux-rival-card-title-zone {
  padding: 10px 12px 12px;
}
/* 库卡片的正文区（Issue 3477：根层与合集共用）：几何必须与 rival-masonry.js
   的 MEDIA_FIRST_BODY_H 逐像素一致（上 10 + 标题 36 + 间距 6 + 元信息 18 + 下 12），
   估算与渲染一旦分叉，同排卡片就会压叠。 */
.omnimux-rival-card-body {
  padding: 10px 12px 12px;
}
.omnimux-rival-card-body .omnimux-rival-card-title {
  min-height: 36px;
}
/* 帖子卡（无媒体）：正文最多 3 行 + 元信息行，内边距 12；卡片自身不再加一层
   内边距，否则几何会比估算多 24px。 */
.omnimux-rival-card-body.is-post {
  padding: 12px;
}
.omnimux-rival-card.is-library.t-text,
.omnimux-rival-card.is-library.t-text-media {
  padding: 0;
}
.omnimux-rival-card.is-library.t-text-media .omnimux-rival-card-media {
  border-radius: 0;
  margin-top: 0;
}
.omnimux-rival-card-title {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Source Han Sans SC",
    sans-serif;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
}
.omnimux-rival-card-text {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Source Han Sans SC",
    sans-serif;
  font-size: 14px;
  line-height: 20px;
  font-weight: 400;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
}
.clamp-1 { -webkit-line-clamp: 1; }
.clamp-2 { -webkit-line-clamp: 2; }
.clamp-3 { -webkit-line-clamp: 3; }
.clamp-8 { -webkit-line-clamp: 8; }

/* 文本卡顶部胶囊行（28px，胶囊在右端；仅在有胶囊时渲染该行） */
.omnimux-rival-pill-row {
  position: relative;
  z-index: 7;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-bottom: 8px;
}

/* 增速胶囊（§3.3 + §9.1：媒体上的胶囊用 media token；文本卡中性档用
   alias token，亮色主题下仍 ≥4.5:1） */
.omnimux-rival-vpill {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.omnimux-rival-vpill svg {
  flex-shrink: 0;
}
.omnimux-rival-vpill.on-media {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 7;
}
.omnimux-rival-vpill.hot {
  background: var(--dsw-specific-velocity-hot-bg);
  color: var(--dsw-specific-velocity-hot-fg);
}
.omnimux-rival-vpill.rising {
  background: var(--dsw-specific-velocity-rising-bg);
  color: var(--dsw-specific-velocity-rising-fg);
  border: 1px solid var(--dsw-specific-velocity-rising-ring);
  backdrop-filter: blur(4px);
}
/* #3166 决策二：叠在媒体上的 rising 走暗房 token（两主题同值）——半透明
   琥珀底在亮封面上对亮琥珀字实测最劣 ~1.6:1，连大字号 3:1 底线都未过；
   不透明深琥珀底在亮封面夹具最劣实测 5.43:1（ratio_far 口径），色相仍琥珀、层级不变
   （hot > rising > 中性）。 */
.omnimux-rival-vpill.on-media.rising {
  background: var(--dsw-specific-velocity-rising-bg-media);
  color: var(--dsw-specific-velocity-rising-fg-media);
  border: 1px solid var(--dsw-specific-velocity-rising-ring-media);
}
.omnimux-rival-vpill.on-media.watch {
  background: var(--dsw-specific-media-pill-bg);
  color: var(--dsw-specific-media-fg-secondary);
  border: 1px solid var(--dsw-specific-media-border-dim);
  backdrop-filter: blur(4px);
}
.omnimux-rival-vpill.on-media.average,
.omnimux-rival-vpill.on-media.relative {
  background: var(--dsw-specific-media-pill-bg-dim);
  color: var(--dsw-specific-media-fg-dimmed);
  border: 1px solid var(--dsw-specific-media-border-faint);
  backdrop-filter: blur(4px);
}
.omnimux-rival-vpill.on-surface.watch,
.omnimux-rival-vpill.on-surface.average,
.omnimux-rival-vpill.on-surface.relative {
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l2);
  backdrop-filter: none;
}

/* 已处理样式（§9.2 状态裁决：胶囊中性化 + 媒体去色淡出 + 文字降一级，
   三处同时生效；只改颜色与滤镜不改尺寸；悬停时全部恢复；整卡 opacity 恒 1） */
.omnimux-rival-card.is-done:not(:hover) .omnimux-rival-card-media {
  filter: grayscale(1);
  opacity: 0.45;
}
.omnimux-rival-card.is-done:not(:hover) .omnimux-rival-card-title,
.omnimux-rival-card.is-done:not(:hover) .omnimux-rival-card-text {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-card.is-done:not(:hover) .omnimux-rival-vpill.on-media {
  background: var(--dsw-specific-media-pill-bg);
  color: var(--dsw-specific-media-fg-secondary);
  border: 1px solid var(--dsw-specific-media-border-dim);
  backdrop-filter: blur(4px);
}
.omnimux-rival-card.is-done:not(:hover) .omnimux-rival-vpill.on-surface {
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l2);
  backdrop-filter: none;
}

/* 悬停层（§9.2：从卡片底部向上贴底排布——作者行 → 指标行 → 三个次级 →
   满宽主钮；媒体类沿 media-overlay 渐变，文本类不透明 bg-elevated + 上沿
   20px 渐隐带，不画顶边描边、不占布局、不拦截鼠标、不改卡高） */
.omnimux-rival-card-overlay {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 6;
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.omnimux-rival-card:hover .omnimux-rival-card-overlay,
.omnimux-rival-card:focus-within .omnimux-rival-card-overlay {
  opacity: 1;
  pointer-events: auto;
}
.omnimux-rival-card-overlay.on-media {
  background: var(--dsw-specific-media-overlay);
}
.omnimux-rival-card-overlay.on-surface {
  background: var(--dsw-alias-bg-layer-2);
  border-top: 0;
}
.omnimux-rival-card-overlay.on-surface::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 100%;
  height: 20px;
  background: linear-gradient(180deg, transparent 0%, var(--dsw-alias-bg-layer-2) 100%);
  pointer-events: none;
}

.omnimux-rival-ov-author {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-rival-ov-name {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.omnimux-rival-ov-time {
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
}
.omnimux-rival-ov-match {
  margin-left: auto;
  font-size: 12px;
  font-weight: 400;
  flex-shrink: 0;
  white-space: nowrap;
}
.on-media .omnimux-rival-platform-mark {
  color: var(--dsw-specific-media-fg);
}
.on-media .omnimux-rival-ov-name {
  color: var(--dsw-specific-media-fg-strong);
}
.on-media .omnimux-rival-ov-time {
  color: var(--dsw-specific-media-fg-dimmed);
}
.on-media .omnimux-rival-ov-match {
  color: var(--dsw-specific-media-fg-dimmed);
}
.on-surface .omnimux-rival-platform-mark {
  color: var(--dsw-alias-label-secondary);
}
.on-surface .omnimux-rival-ov-name {
  color: var(--dsw-alias-label-primary);
}
.on-surface .omnimux-rival-ov-time {
  color: var(--dsw-alias-label-tertiary);
}
.on-surface .omnimux-rival-ov-match {
  color: var(--dsw-alias-label-secondary);
}

.omnimux-rival-overlay-metrics {
  /* R7-⑦（PM M3）：display:inline-flex 时 text-overflow:ellipsis 不作用于
     单文本节点（flex 项不是行内内容）——实测省略号死声明、文本被裸切
     （scroll 293 vs client 202）。改回行内块级收缩包裹 + min-width:0 等效
     约束，省略号才真正落地。 */
  display: inline-block;
  align-self: flex-start;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.on-media .omnimux-rival-overlay-metrics {
  background: var(--dsw-specific-media-badge-bg);
  backdrop-filter: blur(4px);
  color: var(--dsw-specific-media-fg);
}
.on-surface .omnimux-rival-overlay-metrics {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}

/* 操作行（§9.2：三个位置按内容宽度分配，不等分；第四位为状态静态文字或
   标为已处理；主按钮满宽 32px） */
.omnimux-rival-act-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.omnimux-rival-act-btn {
  flex: 0 1 auto;
  min-width: 0;
  height: 28px;
  padding: 0 7px;
  border-radius: 8px;
  font-size: 11px;
  white-space: nowrap;
  /* R6-③：220px 最小列宽下英文文案（"AI breakdown" clientWidth 62 /
     scrollWidth 74）会溢出按钮框并与第四位状态槽重叠 5.2px —— nowrap
     必须配溢出隐藏。overflow:hidden 留按钮级兜底；
     text-overflow 在本级是死声明（kit Button 是 display:flex、文案在
     子元素 <span class="…label"> 内，text-overflow 只作用于块容器
     自己的行内内容，触达不到 label）——省略号契约挂在下方 span 上。 */
  overflow: hidden;
}
/* R7-⑥：省略号挂到真正拥有文本的元素（kit Button 的 label span；
   :not(.omnimux-rival-vh) 排除 aria-describedby 的可视隐藏说明节点）。 */
.omnimux-rival-act-btn > span:not(.omnimux-rival-vh) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.on-media .omnimux-rival-act-btn {
  border-color: var(--dsw-specific-media-border);
  background: var(--dsw-specific-media-btn-bg);
  color: var(--dsw-specific-media-fg);
}
.on-media .omnimux-rival-act-btn:hover:not(:disabled) {
  background: var(--dsw-specific-media-btn-hover);
}
.on-surface .omnimux-rival-act-btn {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.on-surface .omnimux-rival-act-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
}
/* R6-⑨：禁用按钮的 aria-describedby 目标——文字对读屏可达、不可见。 */
.omnimux-rival-vh {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.omnimux-rival-act-slot {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
.omnimux-rival-act-state {
  height: 28px;
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  white-space: nowrap;
}
.on-media .omnimux-rival-act-state {
  color: var(--dsw-specific-media-fg-dimmed);
}
.on-surface .omnimux-rival-act-state {
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-act-primary {
  width: 100%;
  height: 32px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
}
.on-media .omnimux-rival-act-primary {
  background: var(--dsw-specific-media-fg);
  color: var(--dsw-specific-media-ink);
}
.on-media .omnimux-rival-act-primary:hover:not(:disabled) {
  background: var(--dsw-specific-media-fg-strong);
}
.on-surface .omnimux-rival-act-primary {
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
}
.on-surface .omnimux-rival-act-primary:hover:not(:disabled) {
  opacity: .88;
}
/* ── 账号监控两栏布局（#3432） ─────────────────────────────────────── */
.omnimux-rival-layout {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 16px;
  width: 100%;
  align-items: start;
}
.omnimux-rival-layout.is-single {
  grid-template-columns: minmax(0, 1fr);
}
.omnimux-rival-content {
  min-width: 0;
}
@container inspiration-stage (max-width: 760px) {
  .omnimux-rival-layout {
    grid-template-columns: 200px minmax(0, 1fr);
    gap: 12px;
  }
}
@container inspiration-stage (max-width: 620px) {
  .omnimux-rival-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

.omnimux-rival-accounts {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  position: sticky;
  /* 吸附在一级 Tab/工具栏下方：#3448 用实测的 header 高度与 scrollport 高度，
     回退到 Stage 骨架偏移变量/100vh，避免滑入 Tab 栏或超出滚动区。 */
  top: calc(var(--omnimux-rival-sticky-h, var(--stage-sticky-offset, 44px)) + 12px);
  max-height: calc(var(--omnimux-rival-scroll-h, 100vh) - var(--omnimux-rival-sticky-h, var(--stage-sticky-offset, 44px)) - 24px);
}
.omnimux-rival-accounts-head {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px 2px;
  min-width: 0;
}
.omnimux-rival-accounts-collapse-all {
  width: 24px;
  min-width: 24px;
  height: 24px;
  min-height: 24px;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-accounts-collapse-all:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-accounts-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}
.omnimux-rival-accounts-all {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-accounts-all:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-rival-accounts-all:focus-visible {
  outline: 2px solid var(--dsw-alias-border-l3);
  outline-offset: -2px;
}
.omnimux-rival-accounts-all.is-selected {
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover));
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-accounts-all-label {
  font-size: 12px;
  font-weight: 500;
}
.omnimux-rival-accounts-all-count {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-account-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 6px;
}
.omnimux-rival-account-group.is-collapsed {
  gap: 0;
}
.omnimux-rival-account-group-heading {
  margin: 0;
  display: flex;
}
.omnimux-rival-accounts .omnimux-rival-account-group-toggle {
  width: 100%;
  height: 26px;
  min-height: 26px;
  padding: 0 8px;
  border: 0;
  gap: 6px;
  justify-content: flex-start;
  border-radius: 6px;
  color: var(--dsw-alias-label-tertiary);
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-accounts .omnimux-rival-account-group-toggle:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-rival-accounts .omnimux-rival-account-group-toggle:focus-visible {
  outline-offset: -2px;
}
.omnimux-rival-accounts .omnimux-rival-account-group-toggle.has-selected,
.omnimux-rival-accounts .omnimux-rival-account-group-toggle.has-selected:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-label-primary);
}
.omnimux-rival-account-group-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 14px;
  height: 14px;
  transform: rotate(0deg);
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-account-group-chevron.is-collapsed {
  transform: rotate(-90deg);
}
.omnimux-rival-account-group-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: .04em;
  color: inherit;
}
.omnimux-rival-account-group-count {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-account-group-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omnimux-rival-menu {
  position: fixed;
  z-index: 1000;
  width: 176px;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-specific-media-pill-bg));
  box-shadow: var(--dsw-shadow-lv2, 0 8px 24px rgba(0, 0, 0, .35));
  animation: omnimux-rival-popover-enter var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-rival-menu-item {
  width: 100%;
  justify-content: flex-start;
}
.omnimux-rival-menu-item.is-danger {
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-rival-accounts-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
@container inspiration-stage (max-width: 760px) {
  .omnimux-rival-filter-jump {
    display: none;
  }
  .omnimux-rival-retry-label {
    display: none;
  }
  .omnimux-rival-retry-icon {
    display: inline-flex;
  }
}
@container inspiration-stage (max-width: 620px) {
  .omnimux-rival-accounts {
    position: static;
    max-height: 240px;
  }
}

/* ── 原生风格帖子时间线（#3432） ─────────────────────────────────── */
.omnimux-rival-timeline {
  display: flex;
  flex-direction: column;
  width: min(100%, 620px);
  /* #3565: 时间线靠左对齐；不再用 auto 外边距把列表居中。 */
  margin: 0;
}
.omnimux-rival-timeline-item {
  display: flex;
  gap: 12px;
  padding: 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-timeline-item:last-child {
  border-bottom: none;
}
/* #3565: 悬停不再改变条目背景（用户要求内容区不要 hover 交互）；
   键盘 focus-visible 仍保留可见背景，避免失去焦点提示。 */
.omnimux-rival-timeline-item:focus-visible {
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-rival-timeline-item.is-done {
  opacity: .58;
}
.omnimux-rival-timeline-avatar {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-secondary);
  font-size: 15px;
  font-weight: 600;
}
.omnimux-rival-timeline-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omnimux-rival-timeline-main {
  flex: 1;
  min-width: 0;
  position: relative;
}
.omnimux-rival-timeline-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.omnimux-rival-timeline-author {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 60%;
}
.omnimux-rival-timeline-platform {
  display: inline-flex;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-timeline-handle,
.omnimux-rival-timeline-time {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-timeline-state {
  margin-left: auto;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-timeline-body {
  margin: 6px 0 0;
  font-size: 14px;
  line-height: 21px;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  /* #3825: X 官方对超长正文折叠；默认按 --rival-timeline-body-clamp 行数截断，
     is-expanded 时还原全文。 */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--rival-timeline-body-clamp, 8);
  overflow: hidden;
}
.omnimux-rival-timeline-body.is-expanded {
  display: block;
  overflow: visible;
}
/* 显示更多/收起：与正文同字号的前景色文本链接，X 官方交互形态。 */
.omnimux-rival-timeline-expand {
  display: block;
  width: auto;
  height: auto;
  min-width: 0;
  min-height: 0;
  margin: 2px 0 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 14px;
  line-height: 21px;
  color: var(--dsw-alias-brand-primary, #1d9bf0);
  cursor: pointer;
  justify-content: flex-start;
  white-space: normal;
}
.omnimux-rival-timeline-expand:hover {
  text-decoration: underline;
}
.omnimux-rival-timeline-media {
  box-sizing: border-box;
  position: relative;
  display: flex;
  justify-content: center;
  width: fit-content;
  max-width: 100%;
  margin: 10px auto 0;
  max-height: 510px;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-specific-media-ink);
}
.omnimux-rival-timeline-media img,
.omnimux-rival-timeline-video {
  display: block;
  width: auto;
  max-width: 100%;
  height: auto;
  max-height: 510px;
  object-fit: contain;
}
.omnimux-rival-timeline-video {
  background: var(--dsw-specific-media-ink);
}
.omnimux-rival-timeline-media.is-playing {
  width: 100%;
}
.omnimux-rival-timeline-video.is-playing {
  width: 100%;
  max-height: 510px;
}
.omnimux-rival-timeline-media.is-placeholder {
  align-items: center;
  width: 320px;
  max-width: 100%;
  aspect-ratio: 9 / 16;
  max-height: 510px;
}
.omnimux-rival-timeline-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}
.omnimux-rival-timeline-media .omnimux-rival-timeline-play {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 44px;
  min-width: 44px;
  height: 44px;
  min-height: 44px;
  margin: -22px 0 0 -22px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--dsw-specific-media-pill-bg);
  border: 1px solid var(--dsw-specific-media-border-dim);
  color: var(--dsw-specific-media-fg-strong);
}
.omnimux-rival-timeline-play svg {
  width: 18px;
  height: 18px;
}
.omnimux-rival-timeline-duration {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--dsw-specific-media-pill-bg);
  color: var(--dsw-specific-media-fg-strong);
  font-size: 12px;
}
.omnimux-rival-timeline-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
  min-height: 24px;
}
.omnimux-rival-timeline-metrics {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omnimux-rival-timeline-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-rival-timeline-item:hover .omnimux-rival-timeline-actions,
.omnimux-rival-timeline-item:focus-within .omnimux-rival-timeline-actions {
  opacity: 1;
}
@media (hover: none) {
  .omnimux-rival-timeline-actions {
    opacity: 1;
  }
}
@media (max-width: 720px) {
  .omnimux-rival-timeline-foot {
    flex-wrap: wrap;
  }
  .omnimux-rival-timeline-actions {
    flex: 1 1 100%;
    flex-wrap: wrap;
    justify-content: flex-start;
  }
}
.omnimux-rival-timeline-act {
  font-size: 12px;
}
.omnimux-rival-timeline-loadmore {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  width: 100%;
}
.omnimux-rival-timeline-skel {
  height: 88px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  animation: omnimux-rival-skel-pulse 1.4s ease-in-out infinite;
}
.omnimux-rival-timeline-sentinel {
  height: 1px;
}

/* ── 官方嵌入（#3542）：时间线直接展示平台原帖 ────────────────────
   懒加载成功前宿主透明且不占位（仍是现有卡片）；成功后整卡（X/Instagram）
   替换行内自绘内容，播放器（TikTok/YouTube）只替换媒体区。 */
.omnimux-rival-timeline-embed {
  width: 100%;
  max-width: 550px;
  margin-inline: auto;
}
.omnimux-rival-timeline-embed.is-loading {
  position: absolute;
  inset-inline: 0;
  top: 0;
  width: 100%;
  opacity: 0;
  pointer-events: none;
}
.omnimux-rival-timeline-embed.is-ready {
  position: relative;
  opacity: 1;
}
.omnimux-rival-timeline-embed iframe {
  display: block;
  width: 100%;
  border: 0;
}
.omnimux-rival-timeline-embed.is-card {
  margin-block: 2px 10px;
}
.omnimux-rival-timeline-embed.is-card iframe {
  min-height: 180px;
  /* #3825: X 官方 embed 自身不带卡片外框；宿主不再叠边框/圆角/底色。 */
  border: 0;
  background: transparent;
}
.omnimux-rival-timeline-embed.is-player {
  max-width: 100%;
  margin: 0;
}
.omnimux-rival-timeline-embed.is-player iframe {
  margin: 0 auto;
  border-radius: 16px;
  background: var(--dsw-specific-media-ink);
}
.omnimux-rival-timeline-embed.is-player.is-portrait iframe {
  width: auto;
  max-width: 100%;
  height: 510px;
  max-height: 510px;
  aspect-ratio: var(--omnimux-rival-embed-ratio, 9 / 16);
}
.omnimux-rival-timeline-embed.is-player.is-landscape iframe {
  width: 100%;
  height: auto;
  max-height: 510px;
  aspect-ratio: var(--omnimux-rival-embed-ratio, 16 / 9);
}
.omnimux-rival-timeline-item.is-embed-card .omnimux-rival-timeline-avatar,
.omnimux-rival-timeline-item.is-embed-card .omnimux-rival-timeline-head,
.omnimux-rival-timeline-item.is-embed-card .omnimux-rival-timeline-body,
.omnimux-rival-timeline-item.is-embed-card .omnimux-rival-timeline-expand,
.omnimux-rival-timeline-item.is-embed-card .omnimux-rival-timeline-media {
  display: none;
}
.omnimux-rival-timeline-item.is-embed-player .omnimux-rival-timeline-media {
  width: min(100%, 550px);
  max-height: none;
  aspect-ratio: auto;
  border: 0;
  background: transparent;
}
.omnimux-rival-timeline-item.is-embed-player .omnimux-rival-timeline-media > :not(.omnimux-rival-timeline-embed) {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .omnimux-rival-timeline-skel {
    animation: omnimux-rival-skel-pulse 1.6s ease-in-out infinite;
  }
  .omnimux-rival-warning-pop,
  .omnimux-rival-reason,
  .omnimux-rival-menu {
    animation: none;
  }
  .omnimux-rival-filter-row,
  .omnimux-rival-filter-more,
  .omnimux-rival-filter-jump,
  .omnimux-rival-account-group-toggle,
  .omnimux-rival-account-group-chevron,
  .omnimux-rival-card,
  .omnimux-rival-card-media,
  .omnimux-rival-timeline-item,
  .omnimux-rival-timeline-actions {
    transition: none;
  }
}

`

/** Inject the rival stylesheet once. */
export function injectRivalStyles() {
  if (typeof document === 'undefined') return
  if (document.getElementById(RIVAL_STYLES_ID)) return
  const node = document.createElement('style')
  node.id = RIVAL_STYLES_ID
  node.textContent = RIVAL_CSS
  document.head.appendChild(node)
}
